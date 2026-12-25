import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleOnboarding from './ConsoleOnboarding';
import type { OnboardingEvent, OnboardingTask } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});
if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const h = vi.hoisted(() => ({
  getOnboardingEvents: vi.fn(), getOnboardingDetail: vi.fn(), createOnboardingEvent: vi.fn(),
  updateOnboardingEvent: vi.fn(), deleteOnboardingEvent: vi.fn(), addOnboardingTask: vi.fn(),
  updateOnboardingTask: vi.fn(), deleteOnboardingTask: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

const EV: OnboardingEvent = {
  id: 'ev-1', event_type: 'ONBOARDING', person_name: 'Priya Sharma',
  person_email: 'priya@example.com', start_date: '2026-08-21', notes: null,
  status: 'OPEN', created_by: null, created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-01T00:00:00Z',
  total_tasks: 2, done_tasks: 1, overdue_tasks: 1,
};

const TASK: OnboardingTask = {
  id: 'task-1', event_id: 'ev-1', title: 'Assign laptop', category: 'ASSET',
  due_date: null, status: 'PENDING', asset_id: null, asset_tag: 'AST-0001', note: null,
  completed_by: null, completed_at: null, created_at: '2026-08-01T00:00:00Z',
};

function renderOnboarding(entry = '/onboarding') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <ConsoleOnboarding />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u-admin', email: 'admin@itms.local', name: 'IT Admin', role: 'ADMIN', department: 'IT' }));
  h.getOnboardingEvents.mockImplementation(async (params?: { type?: string }) =>
    params?.type === 'OFFBOARDING' ? { items: [], total: 0 } : { items: [EV], total: 1 });
  h.getOnboardingDetail.mockResolvedValue({ event: EV, tasks: [TASK] });
  h.createOnboardingEvent.mockResolvedValue(EV);
  h.updateOnboardingTask.mockResolvedValue({ task: { ...TASK, status: 'DONE' } });
  h.updateOnboardingEvent.mockResolvedValue({ ...EV, status: 'CLOSED' });
  h.deleteOnboardingEvent.mockResolvedValue(undefined);
  h.addOnboardingTask.mockResolvedValue(TASK);
  h.deleteOnboardingTask.mockResolvedValue(undefined);
});

describe('ConsoleOnboarding', () => {
  it('renders event cards with progress, overdue badge, and per-tab badge counts', async () => {
    renderOnboarding();
    expect(await screen.findByText('Priya Sharma')).toBeTruthy();
    expect(screen.getByText('1 overdue')).toBeTruthy();
    expect(screen.getByText('1/2')).toBeTruthy();
    expect(screen.getAllByTestId('tab-badge')[0].textContent).toBe('1');
    expect(screen.getAllByTestId('tab-badge')[1].textContent).toBe('0');
  });

  it('tab pills are a single row: arrow icon + label + tab-badge inside each tab button', async () => {
    renderOnboarding();
    await screen.findByText('Priya Sharma');
    const onTab = screen.getByRole('tab', { name: /^Onboarding/ });
    const offTab = screen.getByRole('tab', { name: /^Offboarding/ });
    // Icon lives inside the pill (the .con-chip inline-flex row), not stacked above the label.
    expect(onTab.querySelector('svg')).toBeTruthy();
    expect(offTab.querySelector('svg')).toBeTruthy();
    expect(onTab.textContent).toContain('Onboarding');
    expect(offTab.textContent).toContain('Offboarding');
    const badges = screen.getAllByTestId('tab-badge');
    expect(badges).toHaveLength(2);
    expect(onTab.contains(badges[0])).toBe(true);
    expect(offTab.contains(badges[1])).toBe(true);
    expect(badges[0].textContent).toBe('1');
    expect(badges[1].textContent).toBe('0');
  });

  it('shows the skeleton while loading, never the empty state', () => {
    h.getOnboardingEvents.mockReturnValue(new Promise(() => {}));
    renderOnboarding();
    expect(screen.getByTestId('onboarding-skeleton')).toBeTruthy();
    expect(screen.queryByText(/no joiner events yet/i)).toBeNull();
  });

  it('empty state after loading with zero rows (admin gets the create CTA)', async () => {
    h.getOnboardingEvents.mockResolvedValue({ items: [], total: 0 });
    renderOnboarding();
    expect(await screen.findByText('No joiner events yet')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /New Joiner Event/ }).length).toBeGreaterThan(0);
  });

  it('error state offers Retry', async () => {
    h.getOnboardingEvents.mockRejectedValue(new Error('boom-onboard'));
    renderOnboarding();
    expect(await screen.findByText('Couldn’t load onboarding events.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(h.getOnboardingEvents.mock.calls.length).toBeGreaterThan(2));
  });

  it('non-admin sees no New Event button', async () => {
    localStorage.setItem('itms_user', JSON.stringify({ id: 'u-9', email: 'e@x.com', name: 'Emp', role: 'EMPLOYEE', department: 'IT' }));
    renderOnboarding();
    await screen.findByText('Priya Sharma');
    expect(screen.queryByRole('button', { name: /New Joiner Event/ })).toBeNull();
  });

  it('create flow: validation first, then the glass payload with default tasks', async () => {
    renderOnboarding();
    await screen.findByText('Priya Sharma');
    fireEvent.click(screen.getByRole('button', { name: /New Joiner Event/ }));
    await screen.findByLabelText(/Full name/);
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }));
    expect(await screen.findByText('Full name is required')).toBeTruthy();
    expect(h.createOnboardingEvent).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Full name/), { target: { value: 'Rahul Verma' } });
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'rahul@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }));
    await waitFor(() => expect(h.createOnboardingEvent).toHaveBeenCalledTimes(1));
    const payload = h.createOnboardingEvent.mock.calls[0][0];
    expect(payload.event_type).toBe('ONBOARDING');
    expect(payload.person_name).toBe('Rahul Verma');
    expect(payload.tasks[0]).toMatchObject({ title: 'Assign laptop/desktop from stock', category: 'ASSET' });
  });

  it('detail modal: toggling a task sends DONE via updateOnboardingTask', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByTestId('onboarding-card'));
    const toggle = await screen.findByRole('button', { name: 'Mark Assign laptop done' });
    fireEvent.click(toggle);
    await waitFor(() => expect(h.updateOnboardingTask).toHaveBeenCalledTimes(1));
    expect(h.updateOnboardingTask.mock.calls[0][0]).toBe('task-1');
    expect(h.updateOnboardingTask.mock.calls[0][1]).toEqual({ status: 'DONE' });
  });

  it('a failed task toggle renders an inline alert inside the modal', async () => {
    h.updateOnboardingTask.mockRejectedValue(new Error('toggle failed hard'));
    renderOnboarding();
    fireEvent.click(await screen.findByTestId('onboarding-card'));
    fireEvent.click(await screen.findByRole('button', { name: 'Mark Assign laptop done' }));
    const alert = await screen.findByText(/toggle failed hard/);
    expect(alert.getAttribute('role')).toBe('alert');
  });

  it('close event sends the toggled status', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByTestId('onboarding-card'));
    fireEvent.click(await screen.findByRole('button', { name: 'Close event' }));
    await waitFor(() => expect(h.updateOnboardingEvent).toHaveBeenCalledTimes(1));
    expect(h.updateOnboardingEvent.mock.calls[0][0]).toBe('ev-1');
    expect(h.updateOnboardingEvent.mock.calls[0][1]).toEqual({ status: 'CLOSED' });
  });

  it('offboarding tab shows the leaver empty state', async () => {
    renderOnboarding('/onboarding?tab=OFFBOARDING');
    expect(await screen.findByText('No leaver events yet')).toBeTruthy();
    expect(screen.getByText('Leaver checklist — recover assets, revoke access, flag data wipe.')).toBeTruthy();
  });

  // P2-C gate regression (stacked Detail+Edit CalmModals, red on a7657ed):
  // mutex — only one dialog mounts, so Tab cannot escape into the Detail
  // dialog's Close button and Escape cannot dismiss the underlying detail.
  it('opening Edit unmounts Detail: Tab from the last Edit field cycles within Edit only', async () => {
    renderOnboarding();
    fireEvent.click(await screen.findByTestId('onboarding-card'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit event' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();

    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ));
    expect(focusables.length).toBeGreaterThan(1);
    const last = focusables[focusables.length - 1];
    last.focus();
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(focusables[0]);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('Escape during an in-flight Edit save keeps Edit open and returns to Detail after save', async () => {
    let resolveSave: (v: OnboardingEvent) => void = () => {};
    h.updateOnboardingEvent.mockImplementation(
      () => new Promise<OnboardingEvent>((res) => { resolveSave = res; }),
    );
    renderOnboarding();
    fireEvent.click(await screen.findByTestId('onboarding-card'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await screen.findByRole('dialog', { name: 'Edit event' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: /Saving/ })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    // Pending blocks dismissal: Edit stays open, Detail was not dismissed.
    expect(screen.getByRole('button', { name: /Saving/ })).toBeTruthy();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);

    await act(async () => { resolveSave({ ...EV }); });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
    expect(await screen.findByRole('button', { name: 'Done' })).toBeTruthy();
  });
});
