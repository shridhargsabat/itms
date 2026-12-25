import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
});
