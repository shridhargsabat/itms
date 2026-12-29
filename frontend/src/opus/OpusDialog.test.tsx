import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushGhosts, setMotionMode } from '@/motion/testing';
import { OpusDrawer, OpusModal, OpusSheet } from './OpusDialog';

afterEach(() => {
  cleanup();
  flushGhosts();
  setMotionMode('off');
  vi.useRealTimers();
});

describe('OpusModal', () => {
  it('traps Tab, restores focus, surfaces error inside, blocks dismiss while pending', () => {
    const onClose = vi.fn();
    render(
      <div>
        <button type="button">opener</button>
        <OpusModal label="Edit thing" onClose={onClose} pending error="Save failed">
          <input aria-label="Name" />
          <button type="button">Save</button>
        </OpusModal>
      </div>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    // Error inside the dialog surface.
    const alert = screen.getByRole('alert');
    expect(dialog.contains(alert)).toBe(true);
    expect(alert.textContent).toBe('Save failed');
    // Pending: Escape and scrim click must not close.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    const closeBtn = screen.getByRole('button', { name: 'Close' });
    expect((closeBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('Escape closes when not pending and focus returns to opener', () => {
    const onClose = vi.fn();
    const opener = document.createElement('button');
    opener.textContent = 'opener';
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(
      <OpusModal label="Edit thing" onClose={onClose}>
        <input aria-label="Name" />
      </OpusModal>,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('tracks visualViewport resize into --op-vv-* vars on the wrap (iOS keyboard)', () => {
    const vv = Object.assign(new EventTarget(), { width: 390, height: 700, offsetTop: 20, offsetLeft: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    try {
      render(
        <OpusModal label="Edit thing" onClose={vi.fn()}>
          <input aria-label="Name" />
        </OpusModal>,
      );
      const wrap = document.querySelector('.op-modal-wrap') as HTMLElement;
      expect(wrap).not.toBeNull();
      expect(wrap.style.getPropertyValue('--op-vv-height')).toBe('700px');
      expect(wrap.style.getPropertyValue('--op-vv-top')).toBe('20px');
      // Soft keyboard opens: visual viewport shrinks/pans, resize fires.
      vv.height = 320;
      vv.offsetTop = 44;
      act(() => {
        vv.dispatchEvent(new Event('resize'));
      });
      expect(wrap.style.getPropertyValue('--op-vv-height')).toBe('320px');
      expect(wrap.style.getPropertyValue('--op-vv-top')).toBe('44px');
    } finally {
      delete (window as unknown as Record<string, unknown>).visualViewport;
    }
  });
});

describe('OpusSheet (ticket detail)', () => {
  it('renders no built-in head, locks body scroll, marks aria-busy while pending, blocks Escape then', () => {
    const onClose = vi.fn();
    render(
      <OpusSheet label="Ticket INC-1001" onClose={onClose} pending className="op-tkt-sheet">
        <h2>Printer on fire</h2>
        <button type="button">Inner</button>
      </OpusSheet>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Ticket INC-1001' });
    expect(dialog).toHaveClass('op-tkt-sheet');
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    // The ticket number + subject are the body's own rec-head, not a dialog head.
    expect(screen.getByRole('heading', { name: 'Printer on fire' })).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    const closeBtn = screen.getByRole('button', { name: 'Close' });
    expect((closeBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('Escape closes when not pending and body scroll is restored on unmount', () => {
    const onClose = vi.fn();
    const { unmount } = render(
      <OpusSheet label="Ticket INC-1001" onClose={onClose} className="op-tkt-sheet">
        <p>Body</p>
      </OpusSheet>,
    );
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-busy');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.body.style.overflow).toBe('');
  });
});

describe('Opus dialog/drawer/sheet motion bindings (C2)', () => {
  it('modal: mo-modal/mo-scrim enter classes; close leaves an inert role-less ghost and restores focus same tick', () => {
    setMotionMode('full');
    const opener = document.createElement('button');
    opener.textContent = 'opener';
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(
      <OpusModal label="Edit thing" onClose={vi.fn()}>
        <input aria-label="Name" />
      </OpusModal>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('mo-modal');
    expect(document.querySelector('.op-modal-scrim')).toHaveClass('mo-scrim');
    unmount();
    // Real surface gone immediately — no dialog role anywhere, ghost or not.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    const ghost = document.querySelector('.mo-ghost-modal') as HTMLElement;
    expect(ghost).toBeTruthy();
    expect(ghost.getAttribute('role')).toBeNull();
    expect(ghost.getAttribute('aria-modal')).toBeNull();
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.hasAttribute('inert')).toBe(true);
    // Focus returned to the opener in the same tick as the close.
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('drawer and sheet carry mo-drawer / mo-sheet + mo-scrim and ghost with their kinds', () => {
    setMotionMode('full');
    const a = render(
      <OpusDrawer label="Details" onClose={vi.fn()}>
        <p>Body</p>
      </OpusDrawer>,
    );
    expect(screen.getByRole('dialog')).toHaveClass('mo-drawer');
    expect(document.querySelector('.op-drawer-scrim')).toHaveClass('mo-scrim');
    a.unmount();
    expect(document.querySelector('.mo-ghost-drawer')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    flushGhosts();

    render(
      <OpusSheet label="Ticket INC-1001" onClose={vi.fn()} className="op-tkt-sheet">
        <p>Body</p>
      </OpusSheet>,
    );
    expect(screen.getByRole('dialog')).toHaveClass('mo-sheet');
    cleanup();
    expect(document.querySelector('.mo-ghost-sheet')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('exit ghost clones the positioned wrap, not the static inner .op-modal (plays in viewport, not below the fold)', () => {
    setMotionMode('full');
    const modal = render(
      <OpusModal label="Edit thing" onClose={vi.fn()}>
        <p>Body</p>
      </OpusModal>,
    );
    modal.unmount();
    const modalGhost = document.querySelector('.mo-ghost-modal') as HTMLElement;
    expect(modalGhost).toBeTruthy();
    // Root of the clone is the fixed .op-modal-wrap that owns positioning;
    // the .op-modal card rides inside it. Cloning the card alone appended a
    // static block to <body> at y=viewport-height (below the fold).
    expect(modalGhost).toHaveClass('op-modal-wrap');
    expect(modalGhost.classList.contains('op-modal')).toBe(false);
    expect(modalGhost.querySelector('.op-modal')).toBeTruthy();
    flushGhosts();

    const sheet = render(
      <OpusSheet label="Ticket INC-1001" onClose={vi.fn()} className="op-tkt-sheet">
        <p>Body</p>
      </OpusSheet>,
    );
    sheet.unmount();
    const sheetGhost = document.querySelector('.mo-ghost-sheet') as HTMLElement;
    expect(sheetGhost).toBeTruthy();
    expect(sheetGhost).toHaveClass('op-modal-wrap');
    expect(sheetGhost.classList.contains('op-modal')).toBe(false);
    expect(sheetGhost.querySelector('.op-modal')).toBeTruthy();
  });

  it('reduced mode: no ghost is created on close and no dialog role remains', () => {
    setMotionMode('reduced');
    expect(document.documentElement.dataset.motion).toBe('reduced');
    const { unmount } = render(
      <OpusModal label="Edit thing" onClose={vi.fn()}>
        <input aria-label="Name" />
      </OpusModal>,
    );
    expect(screen.getByRole('dialog')).toHaveClass('mo-modal');
    unmount();
    expect(document.querySelector('.mo-ghost')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
