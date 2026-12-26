import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { OpusMenu } from './ui';

afterEach(() => {
  cleanup();
});

function Harness() {
  return (
    <OpusMenu
      label="Account"
      trigger={(props) => (
        <button type="button" aria-label="Account menu" {...props}>
          Account
        </button>
      )}
    >
      {(close) => (
        <button type="button" role="menuitem" onClick={close}>
          Sign out
        </button>
      )}
    </OpusMenu>
  );
}

// OpusMenu is not a native popover: its outside-mousedown close is the
// dismiss source for the lib/popover same-gesture guard. A press whose
// mousedown already closed the menu must not re-open it via the click
// that ends the same press.
describe('OpusMenu same-gesture echo guard', () => {
  it('outside-mousedown close is not undone by the follow-up trigger click', () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Account menu' });
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(screen.getByRole('menu', { name: 'Account' })).toBeInTheDocument();

    // Fresh press starts (pointerdown), the outside mousedown closes the
    // menu, then the click ending the press lands on the trigger.
    fireEvent.pointerDown(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu', { name: 'Account' })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.queryByRole('menu', { name: 'Account' })).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    // A fresh press reopens on the first tap.
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(screen.getByRole('menu', { name: 'Account' })).toBeInTheDocument();
  });

  it('trigger toggles closed normally and reopens without a pointerdown', () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Account menu' });
    fireEvent.click(trigger);
    expect(screen.getByRole('menu', { name: 'Account' })).toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.queryByRole('menu', { name: 'Account' })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.getByRole('menu', { name: 'Account' })).toBeInTheDocument();
  });
});
