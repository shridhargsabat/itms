import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleModal } from './ConsoleDialog';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
