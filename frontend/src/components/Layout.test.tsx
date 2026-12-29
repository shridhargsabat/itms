import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Layout from './Layout';
import * as api from '@/api/client';
import { setMotionMode } from '@/motion/testing';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  setMotionMode('off');
});

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getUnreadCount: () => Promise.resolve({ unread: 0 }),
    getNotifications: () => Promise.resolve({ items: [], total: 0 }),
    getRoles: vi.fn(),
  };
});

beforeEach(() => {
  vi.mocked(api.getRoles).mockResolvedValue([
    { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
    { code: 'AGENT', name: 'IT Support Engineer', description: '', tier: 'staff', is_system: true, active: true, user_count: 2 },
  ]);
});

function renderLayout(role = 'ADMIN') {
  localStorage.setItem('itms_user', JSON.stringify({ name: 'Aarav Gupta', email: 'aarav@example.com', role }));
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

describe('Layout role display name', () => {
  it('shows the API role name for an AGENT user in the profile chip, not the raw code', async () => {
    renderLayout('AGENT');
    expect(await screen.findByText('IT Support Engineer')).toBeInTheDocument();
    expect(screen.queryByText('AGENT')).not.toBeInTheDocument();
  });

  it('falls back to the built-in label while the roles query is still loading', () => {
    vi.mocked(api.getRoles).mockImplementation(() => new Promise(() => {}));
    renderLayout('AGENT');
    expect(screen.getByText('IT Support Engineer')).toBeInTheDocument();
    expect(screen.queryByText('AGENT')).not.toBeInTheDocument();
  });
});

describe('Layout Audit Log nav wiring (#277 prod path)', () => {
  it('shows Audit Log to a custom staff-tier role from getRoles', async () => {
    vi.mocked(api.getRoles).mockResolvedValue([
      { code: 'OPS_LEAD', name: 'Ops Lead', description: '', tier: 'staff', is_system: false, active: true, user_count: 1 },
    ]);
    renderLayout('OPS_LEAD');
    expect(await screen.findByRole('link', { name: /Audit Log/ })).toBeTruthy();
  });

  it('hides Audit Log when getRoles returns only a requester-tier role', async () => {
    vi.mocked(api.getRoles).mockResolvedValue([
      { code: 'HELPDESK', name: 'Helpdesk', description: '', tier: 'requester', is_system: false, active: true, user_count: 1 },
      { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', is_system: true, active: true, user_count: 3 },
    ]);
    renderLayout('HELPDESK');
    expect(await screen.findByText('Helpdesk')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Audit Log/ })).toBeNull();
  });
});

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

describe('Layout shell motion (C13)', () => {
  it('sidebar and main carry no layout transition (no width/margin animation, plan M16)', () => {
    renderLayout();
    const aside = document.querySelector('aside');
    const main = document.querySelector('main');
    expect(aside).not.toBeNull();
    expect(main).not.toBeNull();
    expect(aside?.className).not.toContain('transition-all');
    expect(main?.className).not.toContain('transition-all');
    // Collapse state still swaps width instantly via w-60/w-16 classes.
    expect(aside?.className).toMatch(/w-(60|16)/);
  });

  it('route outlet renders through PageTransition (data-mo-page)', () => {
    renderLayout();
    expect(document.querySelector('[data-mo-page]')).not.toBeNull();
  });

  it('renders the shell and route outlet immediately in reduced mode (F3)', () => {
    setMotionMode('reduced');
    renderLayout();
    expect(document.documentElement.dataset.motion).toBe('reduced');
    // PageTransition still wraps the outlet (its entrance is CSS-gated:
    // opacity fade in reduced, pinned in motion-css); shell chrome and
    // the outlet content are present with no animation gating.
    expect(document.querySelector('[data-mo-page]')).not.toBeNull();
    expect(document.querySelector('aside')).not.toBeNull();
    expect(document.querySelector('main')).not.toBeNull();
    expect(screen.getByRole('button', { name: /profile: aarav gupta/i })).toBeInTheDocument();
  });

  it('profile popover surface carries the shared mo-menu entrance', () => {
    const { menu } = openProfile();
    expect(menu.className).toContain('mo-menu');
  });
});
