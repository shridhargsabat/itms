import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ThemeToggle from './ThemeToggle';
vi.mock('@/api/client', () => ({ setThemePref: () => Promise.resolve() }));
afterEach(cleanup);
describe('theme dropdown', () => {
  it('lists all 14 themes grouped, applies on click', () => {
    render(<ThemeToggle />);
    fireEvent.click(screen.getByRole('button', { name: /theme/i }));
    expect(screen.getByText('Design')).toBeInTheDocument();
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.getByText('Classic')).toBeInTheDocument();
    ['Paper','Bold','Shell','Terminal','Liquid Glass Light','Liquid Glass Dark',
     'Ledgerly Light','Clarity Dark'].forEach((label) =>
      expect(screen.getByRole('menuitemradio', { name: new RegExp(label) })).toBeInTheDocument());
    // Exact-string matches: 'Liquid Glass (Auto)' contains regex-significant
    // parens (new RegExp would never match the literal label), and /Ledgerly/
    // would also match 'Ledgerly Light' (getByRole throws on multiple).
    // Same for /Clarity/ vs 'Clarity Dark', and /Console/ vs 'Console (Ops)'.
    expect(screen.getByRole('menuitemradio', { name: 'Liquid Glass (Auto)' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Ledgerly' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Clarity' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Console' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Calm' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Console (Ops)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Console' }));
    expect(localStorage.getItem('itms_theme')).toBe('console');
  });
  it('opens downward by default, upward with direction="up" (measured-fixed native popover)', () => {
    const { unmount } = render(<ThemeToggle />);
    fireEvent.click(screen.getByRole('button', { name: /theme/i }));
    const down = screen.getByRole('menu') as HTMLElement;
    expect(down.getAttribute('popover')).toBe('auto');
    expect(down.style.position).toBe('fixed');
    expect(down.style.top).not.toBe('');
    expect(down.style.top).not.toBe('auto');
    expect(down.style.bottom).toBe('auto');
    unmount();
    render(<ThemeToggle direction="up" />);
    fireEvent.click(screen.getByRole('button', { name: /theme/i }));
    const up = screen.getByRole('menu') as HTMLElement;
    expect(up.getAttribute('popover')).toBe('auto');
    expect(up.style.position).toBe('fixed');
    expect(up.style.bottom).not.toBe('');
    expect(up.style.bottom).not.toBe('auto');
    expect(up.style.top).toBe('auto');
  });
  it('syncs closed when the browser natively dismisses the popover (light-dismiss/Escape)', () => {
    render(<ThemeToggle />);
    const trigger = screen.getByRole('button', { name: /theme/i });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu') as HTMLElement;
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // Emulate the browser closing the popover (outside light-dismiss or
    // Escape): hidePopover() fires `toggle`, which must sync React state.
    act(() => { menu.hidePopover(); });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
  it('Escape on the trigger closes the open menu', () => {
    render(<ThemeToggle />);
    const trigger = screen.getByRole('button', { name: /theme/i });
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
  it('clicking the trigger toggles the menu closed', () => {
    render(<ThemeToggle />);
    const trigger = screen.getByRole('button', { name: /theme/i });
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
