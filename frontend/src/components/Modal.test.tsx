import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Modal from './Modal';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);

/**
 * jsdom does not implement showModal/close, top-layer focus containment, or
 * the Escape→`cancel` translation — the Modal component reflects `open` for
 * tests, and these tests dispatch the `cancel` event the browser would fire
 * on Escape. Real focus containment is owned by the browser (showModal) and
 * asserted structurally here (native <dialog>, open state).
 */
function fireCancel(dialog: HTMLElement) {
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
}

describe('Modal native dialog semantics (MWG wave-C dialog migration)', () => {
  it('renders a native modal <dialog> labelled by its title', () => {
    render(
      <Modal title="Create asset" onClose={() => {}}>
        body
      </Modal>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAccessibleName('Create asset');
    expect(dialog).toHaveAttribute('aria-labelledby', 'modal-title');
    // MWG dialog: native semantics must not be re-declared.
    expect(dialog).not.toHaveAttribute('role');
    expect(dialog).not.toHaveAttribute('aria-modal');
  });

  it('carries the data-modal layer marker with the classic z-60 default', () => {
    render(
      <Modal title="M" onClose={() => {}}>
        body
      </Modal>,
    );
    const dialog = screen.getByRole('dialog') as HTMLElement;
    expect(dialog).toHaveAttribute('data-modal', 'true');
    expect(dialog.style.zIndex).toBe('60');
  });

  it('honours a custom zIndex for nested-over-drawer confirms (FE-01)', () => {
    render(
      <Modal title="Confirm" onClose={() => {}} zIndex={80}>
        body
      </Modal>,
    );
    const dialog = screen.getByRole('dialog') as HTMLElement;
    expect(dialog.closest('[data-modal]')).toBe(dialog);
    expect((dialog.closest('[data-modal]') as HTMLElement).style.zIndex).toBe('80');
  });

  it('moves focus inside on mount and restores it on close', () => {
    // NOTE: trigger is focused BEFORE the modal mounts — focus restore
    // captures document.activeElement at mount time.
    render(<button>trigger</button>);
    const trigger = screen.getByText('trigger') as HTMLElement;
    trigger.focus();

    const modal = render(
      <Modal title="M" onClose={() => {}}>
        <button>inner</button>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog');
    // initial focus moves inside the dialog on mount
    expect(dialog.contains(document.activeElement)).toBe(true);

    // unmount restores focus to the trigger
    modal.unmount();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on cancel (browser Escape) without a native close desync', () => {
    const onClose = vi.fn();
    render(
      <Modal title="M" onClose={onClose}>
        <button>inner</button>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    fireCancel(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
    // cancel is preventDefaulted: React owns the unmount (parent state), so
    // the dialog must NOT close natively underneath the mounted tree.
    expect(dialog.open).toBe(true);
  });

  it('ignores cancel while a select listbox owns Escape', () => {
    const onClose = vi.fn();
    render(
      <>
        <div role="listbox">
          <div role="option" aria-selected="true">
            x
          </div>
        </div>
        <Modal title="M" onClose={onClose}>
          <button>inner</button>
        </Modal>
      </>,
    );
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    // Real sequence: menu takes the Escape keydown (capture arms
    // suppression), closes, then the browser fires cancel — the modal stays.
    fireEvent.keyDown(window, { key: 'Escape' });
    fireCancel(dialog);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
  });

  it('ignores cancel while an AI panel owns Escape, then closes on the next Escape', () => {
    const onClose = vi.fn();
    render(
      <>
        <div data-ai-panel-open="true">ai panel</div>
        <Modal title="M" onClose={onClose}>
          <button>inner</button>
        </Modal>
      </>,
    );
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    fireEvent.keyDown(window, { key: 'Escape' });
    fireCancel(dialog);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
    // Panel gone → the next Escape closes the modal (no stale suppression).
    document.querySelector('[data-ai-panel-open]')?.removeAttribute('data-ai-panel-open');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireCancel(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on overlay click but not on panel click', () => {
    const onClose = vi.fn();
    render(
      <Modal title="M" onClose={onClose}>
        <button>inner</button>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog');
    // Panel clicks never dismiss…
    fireEvent.click(screen.getByRole('button', { name: 'inner' }));
    expect(onClose).not.toHaveBeenCalled();
    // …but the scrim does.
    const scrim = dialog.querySelector('.backdrop-blur-md') as HTMLElement;
    expect(scrim).not.toBeNull();
    fireEvent.click(scrim);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not let a menu-owned Escape swallow the NEXT Escape', () => {
    const onClose = vi.fn();
    render(
      <>
        <div role="listbox">
          <div role="option" aria-selected="true">
            x
          </div>
        </div>
        <Modal title="M" onClose={onClose}>
          <button>inner</button>
        </Modal>
      </>,
    );
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    // Escape #1: the menu owns the keydown (suppression arms), the menu
    // preventDefaults so NO cancel fires, then the menu unmounts.
    fireEvent.keyDown(window, { key: 'Escape' });
    // Simulate the menu unmounting (direct detach breaks RTL cleanup, so
    // strip the role instead — the presence check keys off it).
    screen.getByRole('listbox').removeAttribute('role');
    // Escape #2: no menu — the verdict must recompute to false so the
    // cancel closes. A stale `true` would swallow this close (wave-C bug).
    fireEvent.keyDown(window, { key: 'Escape' });
    fireCancel(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale task-queued close event while still open', () => {
    const onClose = vi.fn();
    render(
      <Modal title="M" onClose={onClose}>
        <button>inner</button>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    // `close` events are task-queued: one from an earlier generation (e.g.
    // the StrictMode dev remount cleanup) can land after a re-showModal.
    dialog.dispatchEvent(new Event('close'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('still syncs React on a genuine native close', () => {
    const onClose = vi.fn();
    render(
      <Modal title="M" onClose={onClose}>
        <button>inner</button>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps form submit working inside the dialog', () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const onClose = vi.fn();
    render(
      <Modal title="M" onClose={onClose}>
        <form onSubmit={onSubmit}>
          <input name="field" aria-label="Field" defaultValue="v" />
          <button type="submit">Save</button>
        </form>
      </Modal>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    // Plain forms (no method="dialog") never close the modal on submit.
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('Modal preventClose (R4-FE-05, issue 313)', () => {
  it('ignores scrim, X, backdrop and Escape/cancel while preventClose is set', () => {
    const onClose = vi.fn();
    render(
      <Modal title="M" onClose={onClose} preventClose>
        <button>inner</button>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    const closeBtn = screen.getByRole('button', { name: 'Close' });
    expect(closeBtn).toBeDisabled();

    fireEvent.click(closeBtn);
    const scrim = dialog.querySelector('.backdrop-blur-md') as HTMLElement;
    fireEvent.click(scrim);
    fireEvent.click(dialog); // backdrop path (target === dialog)
    fireEvent.keyDown(window, { key: 'Escape' });
    fireCancel(dialog);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
  });

  it('re-enables dismissal once preventClose clears (pending settled)', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal title="M" onClose={onClose} preventClose>
        <button>inner</button>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    fireCancel(dialog);
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <Modal title="M" onClose={onClose}>
        <button>inner</button>
      </Modal>,
    );
    expect(screen.getByRole('button', { name: 'Close' })).not.toBeDisabled();
    fireCancel(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
