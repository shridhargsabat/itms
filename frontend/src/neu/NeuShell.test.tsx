import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NeuShell from './NeuShell';
import { setMotionMode } from '@/motion/testing';

afterEach(() => { cleanup(); setMotionMode('off'); vi.restoreAllMocks(); });

const { mockMetrics, mockRoles } = vi.hoisted(() => ({ mockMetrics: vi.fn(), mockRoles: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getDashboardMetrics: (...a: unknown[]) => mockMetrics(...a), getRoles: (...a: unknown[]) => mockRoles(...a) };
});
vi.mock('@/components/BottomNav', () => ({ default: () => <nav data-testid="bottom-nav" aria-label="Bottom navigation" /> }));
vi.mock('@/components/NotificationsBell', () => ({ default: () => <button type="button" aria-label="Notifications">bell</button> }));
vi.mock('@/components/ThemeToggle', () => ({ default: () => <button type="button" aria-label="Toggle theme">theme</button> }));
vi.mock('@/components/UpdateToast', () => ({ default: () => null }));

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'Ada Admin', role: 'ADMIN', department: 'IT' }));
  mockRoles.mockResolvedValue([
    { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
  ]);
  mockMetrics.mockResolvedValue({
    overdue_tickets: 0, asset_count: 42, open_tickets: 7, high_priority_count: 1, in_stock_count: 15,
    warranty_alerts_count: 0, onboarding_overdue: 0, open_requests: 0, license_alerts: 0,
    tickets_by_priority: [], assets_by_status: [],
  });
});

function renderShell(path = '/assets') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<NeuShell />}>
            <Route path="/" element={<div>home</div>} />
            <Route path="/assets" element={<div>assets page</div>} />
            <Route path="/tickets" element={<div>tickets page</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('NeuShell', () => {
  it('renders grouped nav with every glass route reachable for an admin', async () => {
    renderShell();
    for (const label of ['Dashboard', 'Assets', 'Warranty', 'Licenses', 'Tickets', 'Requests', 'Knowledge', 'Join/Leave', 'Scan', 'Labels', 'CMDB', 'Reports', 'Audit Log', 'Masters', 'Settings']) {
      expect(await screen.findByRole('link', { name: new RegExp(label) })).toBeTruthy();
    }
    expect(screen.getByText('assets page')).toBeTruthy();
  });

  it('marks the current route active (pressed neu-nav) and shows live counts + user footer', async () => {
    renderShell('/assets');
    const assetsLink = await screen.findByRole('link', { name: /Assets/ });
    await waitFor(() => expect(assetsLink.textContent).toContain('42'));
    expect(assetsLink.className).toContain('neu-nav');
    expect(assetsLink.className).toContain('on');
    const ticketsLink = await screen.findByRole('link', { name: /Tickets/ });
    await waitFor(() => expect(ticketsLink.textContent).toContain('7'));
    expect(screen.getByText('Ada Admin')).toBeTruthy();
    expect(screen.getByText(/Administrator/)).toBeTruthy();
    expect(screen.getAllByLabelText('Sign out').length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('Toggle theme').length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText(/Notifications/).length).toBeGreaterThan(0);
  });

  it('renders the mobile bottom nav + neu topbar (hidden on lg via neu.css classes)', async () => {
    renderShell();
    expect(await screen.findByTestId('bottom-nav')).toBeTruthy();
    // Mobile topbar is present in the DOM; neu.css hides it at >=1024px and
    // hides the sidebar below it (the small-viewport classes requirement).
    expect(document.querySelector('.neu-topbar')).toBeTruthy();
    expect(document.querySelector('.neu-side')).toBeTruthy();
    expect(document.querySelector('.neu-ground.neu-root')).toBeTruthy();
  });

  it('links the user footer (and mobile topbar) to /account', async () => {
    renderShell();
    const links = await screen.findAllByRole('link', { name: 'Account settings' });
    expect(links.length).toBeGreaterThan(0);
    links.forEach((l) => expect(l.getAttribute('href')).toBe('/account'));
  });

  it('hides admin-only routes for non-admins', async () => {
    localStorage.setItem('itms_user', JSON.stringify({ id: 'u2', email: 'e@x.com', name: 'Emp', role: 'EMPLOYEE', department: 'IT' }));
    renderShell();
    expect(await screen.findByRole('link', { name: /Assets/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Masters/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Licenses/ })).toBeNull();
  });

  // #277 prod path: roles.data must reach visibleNavGroups or a custom
  // staff-tier role never sees Audit Log in the real shell.
  it('shows Audit Log to a custom staff-tier role from getRoles (#277)', async () => {
    localStorage.setItem('itms_user', JSON.stringify({ id: 'u3', email: 'ops@x.com', name: 'Ops Lead', role: 'OPS_LEAD', department: 'IT' }));
    mockRoles.mockResolvedValue([
      { code: 'OPS_LEAD', name: 'Ops Lead', description: '', tier: 'staff', is_system: false, active: true, user_count: 1 },
    ]);
    renderShell();
    expect(await screen.findByRole('link', { name: /Audit Log/ })).toBeTruthy();
  });

  it('hides Audit Log when getRoles returns only a requester-tier role (#277)', async () => {
    localStorage.setItem('itms_user', JSON.stringify({ id: 'u4', email: 'hd@x.com', name: 'Help Desk', role: 'HELPDESK', department: 'IT' }));
    mockRoles.mockResolvedValue([
      { code: 'HELPDESK', name: 'Helpdesk', description: '', tier: 'requester', is_system: false, active: true, user_count: 1 },
    ]);
    renderShell();
    expect(await screen.findByText(/Helpdesk/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Audit Log/ })).toBeNull();
  });

  it('routes render through PageTransition (data-mo-page) at final state in reduced mode (C13)', async () => {
    setMotionMode('reduced');
    renderShell('/assets');
    const page = await screen.findByText('assets page');
    const wrapper = document.querySelector('[data-mo-page]');
    expect(wrapper).not.toBeNull();
    expect(wrapper?.contains(page)).toBe(true);
    expect(document.documentElement.dataset.motion).toBe('reduced');
  });
});
