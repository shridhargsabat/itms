import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusOnboarding from './OpusOnboarding';
import { setMotionMode } from '@/motion/testing';
import type { Asset, License, OnboardingEvent, OnboardingTask } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  setMotionMode('off');
  document.querySelectorAll('[data-mo-celebrate]').forEach((el) => el.remove());
});

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const h = vi.hoisted(() => ({
  getOnboardingEvents: vi.fn(),
  getOnboardingDetail: vi.fn(),
  createOnboardingEvent: vi.fn(),
  updateOnboardingEvent: vi.fn(),
  deleteOnboardingEvent: vi.fn(),
  addOnboardingTask: vi.fn(),
  updateOnboardingTask: vi.fn(),
  deleteOnboardingTask: vi.fn(),
  listAssets: vi.fn(),
  getLicenses: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function isoOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

const EV: OnboardingEvent = {
  id: 'ev-1', event_type: 'ONBOARDING', person_name: 'Priya Sharma',
  person_email: 'priya@example.com', start_date: isoOffset(3), notes: null,
  status: 'OPEN', created_by: null, created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-01T00:00:00Z',
  total_tasks: 3, done_tasks: 1, overdue_tasks: 2,
};

const EV_OFF: OnboardingEvent = {
  ...EV, id: 'ev-2', event_type: 'OFFBOARDING', person_name: 'Rahul Verma',
  person_email: 'rahul@example.com', start_date: isoOffset(-2), status: 'CLOSED',
  done_tasks: 1, overdue_tasks: 0,
};

function task(over: Partial<OnboardingTask> & Pick<OnboardingTask, 'id' | 'title' | 'category'>): OnboardingTask {
  return {
    event_id: 'ev-1', due_date: null, status: 'PENDING', asset_id: null, asset_tag: null,
    note: null, completed_by: null, completed_at: null, created_at: '2026-08-01T00:00:00Z',
    ...over,
  };
}

const TASKS: OnboardingTask[] = [
  task({ id: 'task-asset', title: 'Assign laptop', category: 'ASSET', asset_id: 'a1', asset_tag: 'AST-0001' }),
  task({ id: 'task-lic', title: 'Allocate Figma seat', category: 'LICENSE', license_id: 'lic-9' }),
  task({ id: 'task-ret', title: 'Collect phone', category: 'RETURN', status: 'DONE', completed_at: '2026-08-02T00:00:00Z' }),
  task({ id: 'task-wipe', title: 'Wipe returned laptop', category: 'DATA_WIPE', due_date: isoOffset(-1) }),
];

function assetFixture(over: Partial<Asset> & Pick<Asset, 'id' | 'asset_tag' | 'name'>): Asset {
  return {
    category: 'LAPTOP', serial_number: null, status: 'IN_STOCK', assigned_to_user_id: null,
    assigned_user_name: null, specs: {}, purchase_date: null, warranty_expiry: null,
    unit_cost: null, expected_eol: null, created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-01T00:00:00Z',
    ...over,
  };
}

const ASSETS: Asset[] = [
  assetFixture({ id: 'a1', asset_tag: 'AST-0001', name: 'Dell Latitude 7440' }),
  assetFixture({ id: 'a2', asset_tag: 'AST-0002', name: 'ThinkPad X1 Carbon' }),
];

function licenseFixture(over: Partial<License> & Pick<License, 'id' | 'name'>): License {
  return {
    vendor: null, license_type: 'SUBSCRIPTION', seats_total: 10, seats_used: 0,
    cost_per_seat: null, cost_total: null, currency: 'INR', expiry_date: null,
    renewal_cost: null, notes: null, active: true,
    created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-01T00:00:00Z',
    ...over,
  };
}

const LICENSES: License[] = [
  licenseFixture({ id: 'lic-9', name: 'Figma', seats_used: 3, seats_total: 10 }),
  licenseFixture({ id: 'lic-2', name: 'Slack', seats_used: 1, seats_total: 5 }),
];

function renderOnboarding(entry = '/onboarding') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <OpusOnboarding />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u-admin', email: 'admin@itms.local', name: 'IT Admin', role: 'ADMIN', department: 'IT' }));
  h.getOnboardingEvents.mockImplementation(async (params?: { type?: string }) =>
    params?.type === 'OFFBOARDING' ? { items: [EV_OFF], total: 1 } : { items: [EV], total: 1 });
  h.getOnboardingDetail.mockResolvedValue({ event: EV, tasks: TASKS });
  h.createOnboardingEvent.mockResolvedValue(EV);
  h.updateOnboardingTask.mockResolvedValue({
    task: { ...TASKS[0], status: 'DONE' },
    effects: [{ type: 'ASSET_ASSIGNED', detail: 'asset AST-0001 assigned to Priya Sharma <priya@example.com>' }],
  });
  h.updateOnboardingEvent.mockResolvedValue({ ...EV, status: 'CLOSED' });
  h.deleteOnboardingEvent.mockResolvedValue(undefined);
  h.addOnboardingTask.mockResolvedValue(TASKS[0]);
  h.deleteOnboardingTask.mockResolvedValue(undefined);
  h.listAssets.mockResolvedValue({ items: ASSETS, total: ASSETS.length });
  h.getLicenses.mockResolvedValue({ items: LICENSES, total: LICENSES.length });
});

describe('OpusOnboarding', () => {
  it('renders event cards with meter, done text, overdue, and relative date line', async () => {
    renderOnboarding();
    expect(await screen.findByText('Priya Sharma')).toBeTruthy();
    // Audit #17: event type/status badges read as phrases; raw codes only
    // survive as Badge tooltips (pinned in OpusBadge.test).
    expect(screen.getByText('Onboarding')).toHaveAttribute('title', 'ONBOARDING');
    expect(screen.queryByText('ONBOARDING')).toBeNull();
    expect(screen.queryByText('OPEN')).toBeNull();
    expect(screen.getByText('1 of 3 done')).toBeTruthy();
    expect(screen.getByText('2 overdue')).toBeTruthy();
    expect(document.body.textContent).toMatch(/in \d+ days/);
    expect(screen.getByRole('button', { name: /Joiners/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('C11: progress meter is a GrowBar at the exact done/total ratio (all modes)', async () => {
    renderOnboarding();
    await screen.findByText('Priya Sharma');
    const meter = document.querySelector('[data-mo-progress]') as HTMLElement;
    expect(meter).toBeTruthy();
    expect(meter.getAttribute('aria-label')).toBe('1 of 3 steps done');
    expect(meter.getAttribute('data-mo-ratio')).toBe(String(1 / 3));
    const fill = meter.querySelector('[data-mo-grow]') as HTMLElement;
    expect(fill).toBeTruthy();
    expect(fill.style.transform.startsWith('scaleX(0.333333')).toBe(true);
  });

  it('C11: ticking the last step bursts in full mode (≤14 particles)', async () => {
    setMotionMode('full');
    const lastPending = task({ id: 'task-last', title: 'Final step', category: 'OTHER' });
    const alreadyDone = task({ id: 'task-done', title: 'First step', category: 'OTHER', status: 'DONE', completed_at: '2026-08-02T00:00:00Z' });
    h.getOnboardingDetail.mockResolvedValue({
      event: { ...EV, total_tasks: 2, done_tasks: 1 },
      tasks: [alreadyDone, lastPending],
    });
    h.updateOnboardingTask.mockResolvedValue({ task: { ...lastPending, status: 'DONE' }, effects: [] });
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const box = await screen.findByRole('checkbox', { name: 'Mark Final step done' });
    fireEvent.click(box);
    await waitFor(() => expect(h.updateOnboardingTask).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector('[data-mo-celebrate="burst"]')).toBeTruthy());
    expect(document.querySelectorAll('.mo-celebrate-particle')).toHaveLength(14);
  });

  it('C11: reduced mode degrades the 100% burst to a static tick', async () => {
    setMotionMode('reduced');
    const lastPending = task({ id: 'task-last', title: 'Final step', category: 'OTHER' });
    const alreadyDone = task({ id: 'task-done', title: 'First step', category: 'OTHER', status: 'DONE', completed_at: '2026-08-02T00:00:00Z' });
    h.getOnboardingDetail.mockResolvedValue({
      event: { ...EV, total_tasks: 2, done_tasks: 1 },
      tasks: [alreadyDone, lastPending],
    });
    h.updateOnboardingTask.mockResolvedValue({ task: { ...lastPending, status: 'DONE' }, effects: [] });
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mark Final step done' }));
    await waitFor(() => expect(h.updateOnboardingTask).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector('[data-mo-celebrate="check"]')).toBeTruthy());
    expect(document.querySelectorAll('.mo-celebrate-particle')).toHaveLength(0);
  });

  it('Leavers tab is server-filtered by type and shows closed-early copy', async () => {
    renderOnboarding();
    await screen.findByText('Priya Sharma');
    fireEvent.click(screen.getByRole('button', { name: /Leavers/ }));
    expect(await screen.findByText('Rahul Verma')).toBeTruthy();
    expect(document.body.textContent).toMatch(/\d+ days ago/);
    expect(screen.getByText('Offboarding')).toHaveAttribute('title', 'OFFBOARDING');
    expect(screen.queryByText('OFFBOARDING')).toBeNull();
    expect(screen.queryByText('CLOSED')).toBeNull();
    expect(screen.getByText('Closed early · 1/3 tasks done')).toBeTruthy();
    await waitFor(() =>
      expect(h.getOnboardingEvents).toHaveBeenCalledWith(expect.objectContaining({ type: 'OFFBOARDING' })),
    );
  });

  it('status filter and debounced search ride the server params + queryKeys', async () => {
    renderOnboarding();
    await screen.findByText('Priya Sharma');
    fireEvent.click(screen.getByRole('button', { name: /^Closed/ }));
    await waitFor(() =>
      expect(h.getOnboardingEvents).toHaveBeenCalledWith(expect.objectContaining({ status: 'CLOSED' })),
    );
    fireEvent.change(screen.getByLabelText('Find a person'), { target: { value: 'priya' } });
    await waitFor(
      () => expect(h.getOnboardingEvents).toHaveBeenCalledWith(expect.objectContaining({ search: 'priya' })),
      { timeout: 3000 },
    );
  });

  it('detail drawer groups the checklist Devices/Access/Records with linked chips', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    expect(within(drawer).getByText('Devices')).toBeTruthy();
    expect(within(drawer).getByText('Access')).toBeTruthy();
    expect(within(drawer).getByText('Records')).toBeTruthy();
    expect(within(drawer).getByText('AST-0001')).toBeTruthy();
    expect(within(drawer).getByText('License linked')).toBeTruthy();
    expect(within(drawer).getByText(/OVERDUE/)).toBeTruthy();
  });

  it('ticking a task PATCHes DONE and surfaces the B4 effect in a toast', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    fireEvent.click(within(drawer).getByLabelText('Mark Assign laptop done'));
    await waitFor(() => expect(h.updateOnboardingTask).toHaveBeenCalledWith('task-asset', { status: 'DONE' }));
    expect(await screen.findByText('asset AST-0001 assigned to Priya Sharma <priya@example.com>')).toBeTruthy();
  });

  it('shows SKIPPED effect reasons honestly instead of claiming success', async () => {
    h.updateOnboardingTask.mockResolvedValue({
      task: { ...TASKS[0], status: 'DONE' },
      effects: [{ type: 'SKIPPED', detail: 'no active ITMS user for priya@example.com; asset AST-0001 not assigned' }],
    });
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    fireEvent.click(within(drawer).getByLabelText('Mark Assign laptop done'));
    expect(await screen.findByText('no active ITMS user for priya@example.com; asset AST-0001 not assigned')).toBeTruthy();
  });

  it('a failed toggle renders the alert inside the drawer surface', async () => {
    h.updateOnboardingTask.mockRejectedValue(new Error('boom-toggle'));
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    fireEvent.click(within(drawer).getByLabelText('Mark Assign laptop done'));
    const alert = await within(drawer).findByRole('alert');
    expect(alert.textContent).toContain('boom-toggle');
  });

  it('Escape cannot dismiss the drawer while a toggle is pending', async () => {
    h.updateOnboardingTask.mockReturnValue(new Promise(() => {}));
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    const box = within(drawer).getByLabelText('Mark Assign laptop done') as HTMLInputElement;
    fireEvent.click(box);
    await waitFor(() => expect(box.disabled).toBe(true));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Priya Sharma' })).toBeTruthy();
  });

  it('Edit replaces the drawer (mutually exclusive, never stacked dialogs)', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('dialog', { name: 'Edit event' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Priya Sharma' })).toBeNull();
  });

  it('consumes ?open=<event id> deep links', async () => {
    renderOnboarding('/onboarding?open=ev-1');
    expect(await screen.findByRole('dialog', { name: 'Priya Sharma' })).toBeTruthy();
    expect(h.getOnboardingDetail).toHaveBeenCalledWith('ev-1');
  });

  it('empty and error states differ; error offers Retry', async () => {
    h.getOnboardingEvents.mockResolvedValue({ items: [], total: 0 });
    const first = renderOnboarding();
    expect(await screen.findByText(/No joiner events yet/)).toBeTruthy();
    first.unmount();

    h.getOnboardingEvents.mockRejectedValue(new Error('boom-list'));
    renderOnboarding();
    expect(await screen.findByText('Couldn’t load onboarding events.')).toBeTruthy();
    expect(screen.getByText('boom-list')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(h.getOnboardingEvents.mock.calls.length).toBeGreaterThan(2));
  });

  it('create dialog validates name/email before submitting', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /New joiner event/ }));
    const modal = await screen.findByRole('dialog', { name: 'New joiner event' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Create event' }));
    expect(await within(modal).findByText('Full name is required')).toBeTruthy();
    expect(h.createOnboardingEvent).not.toHaveBeenCalled();
  });

  it('non-admin sees no create/edit controls but can still open the checklist', async () => {
    localStorage.setItem('itms_user', JSON.stringify({ id: 'u-9', email: 'e@x.com', name: 'Emp', role: 'EMPLOYEE', department: 'IT' }));
    renderOnboarding();
    expect(await screen.findByText('Priya Sharma')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /New joiner event/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    expect(within(drawer).getByLabelText('Mark Assign laptop done')).toBeTruthy();
    expect(within(drawer).queryByRole('button', { name: /Edit/ })).toBeNull();
    expect(within(drawer).queryByLabelText('New checklist item title')).toBeNull();
  });

  it('chips carry the resolved asset tag / license name from the cached picker lists', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    await waitFor(() => expect(h.listAssets).toHaveBeenCalled());
    await waitFor(() =>
      expect(within(drawer).getByText('AST-0001').getAttribute('title')).toContain('Dell Latitude 7440'),
    );
    expect(within(drawer).getByText('License linked').getAttribute('title')).toContain('Figma · 3/10 seats');
  });

  it('add-task pickers list every asset/license (plus None) with no native select', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    expect(drawer.querySelectorAll('select').length).toBe(0);

    fireEvent.click(within(drawer).getByRole('button', { name: 'Asset for new task' }));
    expect(await screen.findByRole('option', { name: 'None' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'AST-0001 · Dell Latitude 7440' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'AST-0002 · ThinkPad X1 Carbon' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.click(within(drawer).getByRole('button', { name: 'License for new task' }));
    expect(await screen.findByRole('option', { name: 'Figma · 3/10 seats' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Slack · 1/5 seats' })).toBeTruthy();
  });

  it('creating a task with asset + license sends both ids in the POST body', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    fireEvent.change(within(drawer).getByLabelText('New checklist item title'), {
      target: { value: 'Issue laptop + Slack' },
    });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Asset for new task' }));
    fireEvent.click(await screen.findByRole('option', { name: 'AST-0002 · ThinkPad X1 Carbon' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'License for new task' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Slack · 1/5 seats' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(h.addOnboardingTask).toHaveBeenCalledWith('ev-1', {
        title: 'Issue laptop + Slack',
        category: 'OTHER',
        asset_id: 'a2',
        license_id: 'lic-2',
      }),
    );
  });

  it('creating a task with no links omits asset_id/license_id from the POST body', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    fireEvent.change(within(drawer).getByLabelText('New checklist item title'), {
      target: { value: 'Plain task' },
    });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(h.addOnboardingTask).toHaveBeenCalledWith('ev-1', { title: 'Plain task', category: 'OTHER' }),
    );
    const body = (h.addOnboardingTask.mock.calls[0][1] ?? {}) as Record<string, unknown>;
    expect(body).not.toHaveProperty('asset_id');
    expect(body).not.toHaveProperty('license_id');
  });

  it('a 422 on create renders the API message inline in the drawer', async () => {
    h.addOnboardingTask.mockRejectedValue(new Error('invalid license_id'));
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    fireEvent.change(within(drawer).getByLabelText('New checklist item title'), {
      target: { value: 'Bad link task' },
    });
    fireEvent.click(within(drawer).getByRole('button', { name: 'License for new task' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Figma · 3/10 seats' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add' }));
    const alert = await within(drawer).findByRole('alert');
    expect(alert.textContent).toContain('invalid license_id');
  });

  it('Edit links PATCHes the chosen asset (null license) and invalidates the detail query', async () => {
    h.updateOnboardingTask.mockResolvedValue({ task: TASKS[2], effects: [] });
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    const detailCalls = h.getOnboardingDetail.mock.calls.length;
    fireEvent.click(within(drawer).getByRole('button', { name: 'Edit links for Collect phone' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Asset for Collect phone' }));
    fireEvent.click(await screen.findByRole('option', { name: 'AST-0002 · ThinkPad X1 Carbon' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save links' }));
    await waitFor(() =>
      expect(h.updateOnboardingTask).toHaveBeenCalledWith('task-ret', { asset_id: 'a2', license_id: null }),
    );
    await waitFor(() => expect(h.getOnboardingDetail.mock.calls.length).toBeGreaterThan(detailCalls));
  });

  it('Edit links can clear an existing asset link with None (null in the PATCH)', async () => {
    h.updateOnboardingTask.mockResolvedValue({ task: TASKS[0], effects: [] });
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Edit links for Assign laptop' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Asset for Assign laptop' }));
    fireEvent.click(await screen.findByRole('option', { name: 'None' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save links' }));
    await waitFor(() =>
      expect(h.updateOnboardingTask).toHaveBeenCalledWith('task-asset', { asset_id: null, license_id: null }),
    );
  });

  it('Edit links surfaces the returned write-through effects as a toast', async () => {
    h.updateOnboardingTask.mockResolvedValue({
      task: { ...TASKS[2] },
      effects: [{ type: 'ASSET_ASSIGNED', detail: 'asset AST-0002 assigned to Priya Sharma <priya@example.com>' }],
    });
    renderOnboarding();
    fireEvent.click(await screen.findByRole('button', { name: /Open Priya Sharma onboarding event/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Priya Sharma' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Edit links for Collect phone' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Asset for Collect phone' }));
    fireEvent.click(await screen.findByRole('option', { name: 'AST-0002 · ThinkPad X1 Carbon' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save links' }));
    expect(
      await screen.findByText('asset AST-0002 assigned to Priya Sharma <priya@example.com>'),
    ).toBeTruthy();
  });
});
