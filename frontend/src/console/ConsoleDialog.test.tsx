import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsoleDrawer, ConsoleModal } from './ConsoleDialog';
import { flushGhosts, setMotionMode } from '@/motion/testing';

afterEach(() => { cleanup(); flushGhosts(); setMotionMode('off'); vi.useRealTimers(); vi.restoreAllMocks(); });

beforeEach(() => {
  vi.useRealTimers();
  setMotionMode('off');
});

function Harness({ pending = false, onClose }: { pending?: boolean; onClose: () => void }) {
  return (
    <ConsoleModal label="Register License" onClose={onClose} pending={pending}>
      <button type="button">Inner action</button>
      <input aria-label="Software name" />
    </ConsoleModal>
  );
}

describe('ConsoleModal dialog contract', () => {
  it('renders an aria-modal dialog labelled by its heading and moves focus inside', () => {
    render(<Harness onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Register License' })).toBeTruthy();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('Escape closes when nothing is pending', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape and the close button are inert while a mutation is pending', () => {
    const onClose = vi.fn();
    render(<Harness pending onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Close' }).hasAttribute('disabled')).toBe(true);
  });

  it('Tab from the last focusable element cycles back to the first inside the dialog', () => {
    render(<Harness onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog');
    const focusables = dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])');
    const last = focusables[focusables.length - 1];
    last.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(focusables[0]);
  });

  it('restores focus to the opener on close', () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open';
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(<Harness onClose={vi.fn()} />);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

/**
 * C13 family-dialog motion: console modal/drawer take the shared mo-*
 * entrances (console tempo — fast/terse tokens, no press scale) and
 * close through inert exit ghosts in full mode; reduced mode renders
 * the final state with no ghost.
 */
const flushMicro = () => act(async () => {});

function expectGhostsGone() {
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(document.querySelector('.mo-ghost')).toBeNull();
}

function MotionModalHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open console modal
      </button>
      {open && (
        <ConsoleModal label="Console motion modal" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </ConsoleModal>
      )}
    </>
  );
}

function MotionDrawerHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open console drawer
      </button>
      {open && (
        <ConsoleDrawer label="Console motion drawer" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </ConsoleDrawer>
      )}
    </>
  );
}

describe('ConsoleDialog motion (C13)', () => {
  it('modal: mo-modal/mo-scrim entrance, ghost without dialog role on close, removed within 1s', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<MotionModalHarness />);
    const opener = screen.getByRole('button', { name: 'Open console modal' });
    opener.focus();
    fireEvent.click(opener);
    await flushMicro();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('mo-modal');
    expect(dialog.className).toContain('con-modal');
    expect(document.querySelector('.con-modal-scrim.mo-scrim')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.mo-ghost')).not.toBeNull();
    expect(document.activeElement).toBe(opener);
    expectGhostsGone();
  });

  it('drawer: mo-drawer/mo-scrim entrance and ghost exit', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<MotionDrawerHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open console drawer' }));
    await flushMicro();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('mo-drawer');
    expect(document.querySelector('.con-drawer-scrim.mo-scrim')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expectGhostsGone();
  });

  it('reduced mode: dialog at final state, no ghost on close', async () => {
    setMotionMode('reduced');
    render(<MotionModalHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open console modal' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('mo-modal');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.mo-ghost')).toBeNull();
  });
});
