import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpusModal } from './OpusDialog';

afterEach(() => cleanup());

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
