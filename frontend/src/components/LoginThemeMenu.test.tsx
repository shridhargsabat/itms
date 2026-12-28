import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LoginThemeMenu from './LoginThemeMenu';
import Login from '@/views/Login';
import { setThemeModeLocal } from '@/lib/theme';
// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly:
// with several tests per file one render would otherwise leak into the next.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
});
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getOAuthStatus: () => Promise.resolve({ enabled: false, client_id_set: false }) };
});
const fetchSpy = vi.spyOn(globalThis, 'fetch');
describe('login theme menu', () => {
  it('switches theme locally without any network call', () => {
    render(<LoginThemeMenu />);
    fireEvent.click(screen.getByRole('button', { name: /login theme/i }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Terminal/ }));
    expect(localStorage.getItem('itms_theme')).toBe('terminal');
    expect(document.documentElement.classList.contains('theme-terminal')).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
  it('lists all 17 themes grouped design/new/classic, legacy included', () => {
    render(<LoginThemeMenu />);
    fireEvent.click(screen.getByRole('button', { name: /login theme/i }));
    expect(screen.getByText('Design')).toBeInTheDocument();
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.getByText('Classic')).toBeInTheDocument();
    const items = screen.getAllByRole('menuitemradio');
    expect(items).toHaveLength(17);
    ['Paper', 'Bold', 'Shell', 'Terminal', 'Liquid Glass Light', 'Liquid Glass Dark',
      'Ledgerly Light', 'Clarity Dark'].forEach((label) =>
      expect(screen.getByRole('menuitemradio', { name: new RegExp(label) })).toBeInTheDocument());
    // Exact-string matches: 'Liquid Glass (Auto)' contains regex-significant
    // parens, /Ledgerly/ would also match 'Ledgerly Light', /Clarity/ would
    // also match 'Clarity Dark', and /Console/ would match 'Console (Ops)'.
    expect(screen.getByRole('menuitemradio', { name: 'Liquid Glass (Auto)' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Ledgerly' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Clarity' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Console' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Calm' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Console (Ops)' })).toBeInTheDocument();
  });
  it('selecting a legacy theme stays local with no network call', () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    render(<LoginThemeMenu />);
    fireEvent.click(screen.getByRole('button', { name: /login theme/i }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Liquid Glass Dark' }));
    expect(localStorage.getItem('itms_theme')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('theme-terminal')).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
  it('chip is theme-agnostic and fixed to the corner (non-opus families)', () => {
    // Audit #29: opus is the one exception (icon-only opus-token button,
    // pinned below); every other family keeps the fixed dark chip.
    setThemeModeLocal('calm-light');
    render(<LoginThemeMenu />);
    const trigger = screen.getByRole('button', { name: /login theme/i });
    // Fixed corner placement…
    expect(trigger.className).toContain('fixed');
    expect(trigger.className).toContain('bottom-4');
    expect(trigger.className).toContain('right-4');
    // …with fixed dark-chip colors, never theme tokens (readable on every skin).
    expect(trigger.className).toContain('bg-zinc-900');
    expect(trigger.className).toContain('text-zinc-100');
    expect(trigger.className).not.toContain('bg-surface');
    expect(trigger.className).not.toContain('text-primary');
  });
  it('opus modes render the icon-only opus-token trigger, not the black chip (audit #29)', () => {
    setThemeModeLocal('opus-dark');
    render(<LoginThemeMenu />);
    const trigger = screen.getByRole('button', { name: /login theme: opus dark/i });
    // Icon-only button in opus tokens: no text label, no zinc chip colours.
    expect(trigger).toHaveClass('op-login-theme-btn');
    expect(trigger.className).not.toContain('bg-zinc-900');
    expect(trigger.textContent.trim()).toBe('');
    expect(trigger.querySelector('svg')).not.toBeNull();
    // The open panel matches (opus surface, opus items, checked marked).
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu');
    expect(menu).toHaveClass('op-login-theme-menu');
    expect(menu.className).not.toContain('bg-zinc-900');
    const onItem = screen.getByRole('menuitemradio', { name: /opus dark/i });
    expect(onItem).toHaveClass('op-login-theme-item');
    expect(onItem).toHaveClass('on');
    // Picking a non-opus family restores the agnostic dark chip.
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Calm' }));
    expect(localStorage.getItem('itms_theme')).toBe('calm-light');
    expect(screen.getByRole('button', { name: /login theme/i })).toHaveClass('bg-zinc-900');
  });
  it('selecting a theme re-routes the login skin', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><Login /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /login theme/i }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Terminal/ }));
    expect(await screen.findByRole('button', { name: /signin\.sh/i })).toBeInTheDocument();
  });
  it('renders the menu as a native popover and syncs closed on native dismiss', () => {
    render(<LoginThemeMenu />);
    const trigger = screen.getByRole('button', { name: /login theme/i });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu') as HTMLElement;
    expect(menu.getAttribute('popover')).toBe('auto');
    expect(menu.hasAttribute('data-popover-open')).toBe(true);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // Emulate browser light-dismiss/Escape: hidePopover() → `toggle` sync.
    act(() => { menu.hidePopover(); });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
  it('Escape on the menu closes it', () => {
    render(<LoginThemeMenu />);
    fireEvent.click(screen.getByRole('button', { name: /login theme/i }));
    const menu = screen.getByRole('menu');
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
