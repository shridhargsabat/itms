import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Layout from './Layout';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getUnreadCount: () => Promise.resolve({ unread: 0 }),
    getNotifications: () => Promise.resolve({ items: [], total: 0 }),
  };
});

function renderLayout() {
  localStorage.setItem('itms_user', JSON.stringify({ name: 'Aarav Gupta', email: 'aarav@example.com', role: 'ADMIN' }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/']}>
        <Layout />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function openProfile() {
  renderLayout();
  const chip = screen.getByRole('button', { name: /profile: aarav gupta/i });
  fireEvent.click(chip);
  const menu = screen.getByRole('menu', { name: 'Profile' }) as HTMLElement;
  return { chip, menu };
}

describe('Layout profile popover (Task 16, MWG wave C)', () => {
  it('opens as a measured-fixed native popover above the chip', () => {
    const { chip, menu } = openProfile();
    expect(menu.getAttribute('popover')).toBe('auto');
    expect(menu.hasAttribute('data-popover-open')).toBe(true);
    expect(menu.style.position).toBe('fixed');
    expect(menu.style.bottom).not.toBe('');
    expect(menu.style.margin).toBe('0px');
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Change password' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /collapse|expand/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('native light-dismiss syncs closed', () => {
    const { chip, menu } = openProfile();
    // Emulate the browser closing the popover (outside light-dismiss):
    // hidePopover() fires `toggle`, which must sync React state.
    act(() => { menu.hidePopover(); });
    expect(screen.queryByRole('menu', { name: 'Profile' })).not.toBeInTheDocument();
    expect(chip).toHaveAttribute('aria-expanded', 'false');
  });

  it('Escape closes the popover', () => {
    const { chip, menu } = openProfile();
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Profile' })).not.toBeInTheDocument();
    expect(chip).toHaveAttribute('aria-expanded', 'false');
  });

  it('clicking the chip toggles the popover closed', () => {
    const { chip } = openProfile();
    fireEvent.click(chip);
    expect(screen.queryByRole('menu', { name: 'Profile' })).not.toBeInTheDocument();
    expect(chip).toHaveAttribute('aria-expanded', 'false');
  });

  it('choosing a menu item closes the popover', () => {
    openProfile();
    fireEvent.click(screen.getByRole('menuitem', { name: /collapse|expand/i }));
    expect(screen.queryByRole('menu', { name: 'Profile' })).not.toBeInTheDocument();
  });
});
