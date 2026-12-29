import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusApps from './OpusApps';
import OpusAppsGate from './OpusAppsGate';
import { setMotionMode } from '@/motion/testing';
import type { DiscoveredApp } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  setMotionMode('off');
});

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const h = vi.hoisted(() => ({
  listApps: vi.fn(),
  createApp: vi.fn(),
  updateApp: vi.fn(),
  deleteApp: vi.fn(),
  listUsers: vi.fn(),
  getRoles: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

const ROLES = [
  { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
  { code: 'AGENT', name: 'IT Support Engineer', description: '', tier: 'staff', is_system: true, active: true, user_count: 1 },
  { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', is_system: true, active: true, user_count: 1 },
];

function app(over: Partial<DiscoveredApp> & Pick<DiscoveredApp, 'id' | 'name' | 'status'>): DiscoveredApp {
  return {
    purpose: 'team chat', uses_ai: false, users_count: 12, monthly_cost: 30,
    source: 'Expense claims', risk: 'MEDIUM', risk_note: 'Stores chat history',
    owner_id: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
    ...over,
  };
}

const NOTION = app({ id: 'app-1', name: 'Notion', status: 'NEW' });
const CHATGPT = app({ id: 'app-2', name: 'ChatGPT', status: 'IN_REVIEW', purpose: 'AI writing', uses_ai: true, users_count: 1, monthly_cost: 0, risk: 'HIGH', risk_note: 'Prompts may leave the company network', owner_id: 'u-owner' });
const SLACK = app({ id: 'app-3', name: 'Slack', status: 'APPROVED', purpose: 'messaging', owner_id: 'u-owner' });
const TORRENT = app({ id: 'app-4', name: 'TorrentClient', status: 'BLOCKED', purpose: 'file sharing', risk: 'HIGH' });

function renderApps() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/apps']}>
        <OpusApps />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u-agent', email: 'agent@itms.local', name: 'Agent', role: 'AGENT', department: 'IT' }));
  h.getRoles.mockResolvedValue(ROLES);
  h.listUsers.mockResolvedValue({ items: [{ id: 'u-owner', name: 'Olivia Owner' }], total: 1 });
  h.listApps.mockImplementation(async (params?: { status?: string }) => {
    const all = [NOTION, CHATGPT, SLACK, TORRENT];
    const items = all.filter((a) => a.status === params?.status);
    return { items, total: items.length };
  });
  h.updateApp.mockResolvedValue({ ...NOTION, status: 'APPROVED' });
  h.createApp.mockResolvedValue(app({ id: 'app-new', name: 'Linear', status: 'NEW' }));
  h.deleteApp.mockResolvedValue(undefined);
});

describe('OpusApps', () => {
  it('renders undecided + decided sections with the decision count and people/cost line', async () => {
    renderApps();
    expect(await screen.findByText(/2 need a decision\./)).toBeTruthy();
    expect(screen.getByText(/team chat\. 12 people use it, ₹30 a month\./)).toBeTruthy();
    expect(screen.getByText(/AI writing\. 1 person uses it, free\./)).toBeTruthy();
    expect(screen.getByText('Decided')).toBeTruthy();
    expect(screen.getAllByText('Approved').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Blocked').length).toBeGreaterThan(0);
    // Server-filtered per status, never one unfiltered page partitioned client-side.
    expect(h.listApps).toHaveBeenCalledWith(expect.objectContaining({ status: 'NEW' }));
    expect(h.listApps).toHaveBeenCalledWith(expect.objectContaining({ status: 'APPROVED' }));
  });

  it('Approve PATCHes {status: APPROVED} and toasts the decision', async () => {
    renderApps();
    await screen.findByText('Notion');
    const group = screen.getByRole('group', { name: 'Decide Notion' });
    fireEvent.click(within(group).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(h.updateApp).toHaveBeenCalledWith('app-1', { status: 'APPROVED' }));
    expect(await screen.findByText('Notion: approved')).toBeTruthy();
  });

  it('C11: deciding moves the row undecided→decided via AnimatedList without stealing focus', async () => {
    setMotionMode('full');
    let decided = false;
    h.updateApp.mockImplementation(async () => {
      decided = true;
      return { ...NOTION, status: 'APPROVED' };
    });
    h.listApps.mockImplementation(async (params?: { status?: string }) => {
      const notion = decided ? { ...NOTION, status: 'APPROVED' as const } : NOTION;
      const all = [notion, CHATGPT, SLACK, TORRENT];
      const items = all.filter((a) => a.status === params?.status);
      return { items, total: items.length };
    });
    renderApps();
    await screen.findByText('Notion');
    expect(document.querySelectorAll('[data-mo-list="animated"]')).toHaveLength(2);
    const approveBtn = within(screen.getByRole('group', { name: 'Decide Notion' })).getByRole('button', { name: 'Approve' });
    approveBtn.focus();
    expect(document.activeElement).toBe(approveBtn);
    fireEvent.click(approveBtn);
    // Row leaves the undecided list…
    await waitFor(
      () => {
        expect(screen.queryByRole('group', { name: 'Decide Notion' })).toBeNull();
      },
      { timeout: 4000 },
    );
    // …and lands in the Decided list.
    const decidedList = document.querySelector('.op-apps-decided');
    expect(decidedList?.textContent).toContain('Notion');
    // Focus was not stolen by the moving row.
    expect(document.activeElement).toBe(document.body);
  });

  it('C11: reduced motion renders both lists plainly with content present', async () => {
    setMotionMode('reduced');
    renderApps();
    expect(await screen.findByText('Notion')).toBeTruthy();
    expect(screen.getByText('Decided')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-mo-list="plain"]')).toHaveLength(2);
  });

  it('a failed status change alerts inside the surface and claims nothing changed', async () => {
    h.updateApp.mockRejectedValue(new Error('boom-apps'));
    renderApps();
    await screen.findByText('Notion');
    fireEvent.click(within(screen.getByRole('group', { name: 'Decide Notion' })).getByRole('button', { name: 'Approve' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t update Notion');
    expect(alert.textContent).toContain('boom-apps');
    expect(alert.textContent).toContain('The app is unchanged.');
  });

  it('detail drawer shows facts incl. owner name join and “No owner yet”', async () => {
    renderApps();
    await screen.findByText('Notion');
    fireEvent.click(screen.getByRole('button', { name: 'Open ChatGPT details' }));
    const drawer = await screen.findByRole('dialog', { name: 'ChatGPT' });
    expect(within(drawer).getByText('Olivia Owner')).toBeTruthy();
    expect(within(drawer).getByText('Expense claims')).toBeTruthy();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close ChatGPT' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'ChatGPT' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Open Notion details' }));
    const drawer2 = await screen.findByRole('dialog', { name: 'Notion' });
    expect(within(drawer2).getByText('No owner yet')).toBeTruthy();
  });

  it('Add app validates name and non-negative numbers before POSTing', async () => {
    renderApps();
    await screen.findByText('Notion');
    fireEvent.click(screen.getByRole('button', { name: /Add app/ }));
    const modal = await screen.findByRole('dialog', { name: 'Add app' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Add app' }));
    expect(await within(modal).findByText('Name is required')).toBeTruthy();
    expect(h.createApp).not.toHaveBeenCalled();

    fireEvent.change(within(modal).getByLabelText(/App name/), { target: { value: 'Linear' } });
    fireEvent.change(within(modal).getByLabelText(/Monthly cost/), { target: { value: '-5' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Add app' }));
    expect(await within(modal).findByText('Monthly cost must be 0 or more')).toBeTruthy();
    expect(h.createApp).not.toHaveBeenCalled();
  });

  it('Add app POSTs the register fields with status NEW', async () => {
    renderApps();
    await screen.findByText('Notion');
    fireEvent.click(screen.getByRole('button', { name: /Add app/ }));
    const modal = await screen.findByRole('dialog', { name: 'Add app' });
    fireEvent.change(within(modal).getByLabelText(/App name/), { target: { value: 'Linear' } });
    fireEvent.change(within(modal).getByLabelText(/People using it/), { target: { value: '7' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Add app' }));
    await waitFor(() =>
      expect(h.createApp).toHaveBeenCalledWith(expect.objectContaining({ name: 'Linear', status: 'NEW', users_count: 7 })),
    );
  });

  it('empty register differs from the loading and error states', async () => {
    h.listApps.mockResolvedValue({ items: [], total: 0 });
    renderApps();
    expect(await screen.findByText(/No apps in the register yet/)).toBeTruthy();

    cleanup();
    h.listApps.mockRejectedValue(new Error('boom-list'));
    renderApps();
    expect(await screen.findByText('Couldn’t load apps.')).toBeTruthy();
    expect(screen.getByText('boom-list')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(h.listApps.mock.calls.length).toBeGreaterThan(4));
  });

  it('shows a loading status while sections are in flight', async () => {
    h.listApps.mockReturnValue(new Promise(() => {}));
    renderApps();
    expect(await screen.findAllByText('Loading…')).toBeTruthy();
    expect(screen.queryByText(/No apps in the register yet/)).toBeNull();
  });

  it('employees get the in-surface staff panel and no list calls fire', async () => {
    localStorage.setItem('itms_user', JSON.stringify({ id: 'u-emp', email: 'e@x.com', name: 'Emp', role: 'EMPLOYEE', department: 'IT' }));
    renderApps();
    expect(await screen.findByText('This register is for IT staff')).toBeTruthy();
    expect(h.listApps).not.toHaveBeenCalled();
  });

  it('Approved filter renders only approved rows — no blocked rows from cache', async () => {
    renderApps();
    // All four sections settle first, so the BLOCKED query is cached; the
    // filter then disables it, which must not leak its rows into Approved.
    expect(await screen.findByText('TorrentClient')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approved' }));
    await waitFor(() => expect(screen.queryByText('TorrentClient')).toBeNull());
    expect(screen.getByText('Slack')).toBeTruthy();
    expect(screen.queryByText('Notion')).toBeNull();
  });

  it('Blocked filter renders only blocked rows — no approved rows from cache', async () => {
    renderApps();
    expect(await screen.findByText('Slack')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Blocked' }));
    await waitFor(() => expect(screen.queryByText('Slack')).toBeNull());
    expect(screen.getByText('TorrentClient')).toBeTruthy();
    expect(screen.queryByText('Notion')).toBeNull();
  });

  it('Needs decision filter with zero undecided apps shows an empty state, not a blank page', async () => {
    h.listApps.mockImplementation(async (params?: { status?: string }) => {
      const items = [SLACK, TORRENT].filter((a) => a.status === params?.status);
      return { items, total: items.length };
    });
    renderApps();
    expect(await screen.findByText('Slack')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Needs decision' }));
    expect(await screen.findByText('No apps need a decision right now')).toBeTruthy();
    expect(screen.queryByText('Slack')).toBeNull();
    expect(screen.queryByText('TorrentClient')).toBeNull();
  });

  it('Needs decision filter with undecided apps lists them and hides decided rows', async () => {
    renderApps();
    expect(await screen.findByText('Notion')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Needs decision' }));
    await waitFor(() => expect(screen.queryByText('Slack')).toBeNull());
    expect(screen.getByText('Notion')).toBeTruthy();
    expect(screen.getByText('ChatGPT')).toBeTruthy();
    expect(screen.queryByText('TorrentClient')).toBeNull();
    expect(screen.queryByText('No apps need a decision right now')).toBeNull();
  });

  it('search rides the server params in every section queryKey', async () => {
    renderApps();
    await screen.findByText('Notion');
    fireEvent.change(screen.getByLabelText('Find an app'), { target: { value: 'not' } });
    await waitFor(
      () => expect(h.listApps).toHaveBeenCalledWith(expect.objectContaining({ status: 'NEW', search: 'not' })),
      { timeout: 3000 },
    );
  });
});

describe('OpusAppsGate', () => {
  function renderGate(path = '/apps') {
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/apps" element={<OpusAppsGate />} />
            <Route path="/" element={<div>home page</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('renders OpusApps in the opus family', async () => {
    localStorage.setItem('itms_theme', 'opus-light');
    renderGate();
    expect(await screen.findByText(/2 need a decision\./, {}, { timeout: 5000 })).toBeTruthy();
  });

  it('redirects to / in a non-opus family (no glass fallback)', async () => {
    localStorage.setItem('itms_theme', 'light');
    renderGate();
    expect(await screen.findByText('home page')).toBeTruthy();
    expect(screen.queryByText('Apps people started using')).toBeNull();
  });
});
