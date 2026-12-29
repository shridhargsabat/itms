import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusRequests from './OpusRequests';
import { setMotionMode } from '@/motion/testing';
import type { CatalogItem, ServiceRequest } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); setMotionMode('off'); });

if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const REQ: ServiceRequest = {
  id: 'r1', request_number: 'SR-0001', catalog_item_id: 'c-laptop', requester_id: 'u1',
  subject: 'Need a laptop', details: { employee_name: 'Ada' }, priority: 'HIGH', status: 'SUBMITTED',
  assignee_id: null, approved_by: null, approved_at: null,
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  requester_name: 'Ravi', assignee_name: null, catalog_name: 'New Laptop Request', catalog_code: 'NEW_LAPTOP',
};

const LAPTOP: CatalogItem = {
  id: 'c-laptop', code: 'NEW_LAPTOP', name: 'New Laptop Request',
  description: 'Request a new laptop for onboarding or replacement.', category: 'Hardware',
  approval_required: true,
  form_fields: [
    { key: 'employee_name', label: 'Employee name', type: 'text', required: true },
    { key: 'department', label: 'Department', type: 'text', required: true },
  ],
  active: true, sort_order: 10, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};

const h = vi.hoisted(() => ({
  getRequests: vi.fn(), getCatalog: vi.fn(), getMasters: vi.fn(), getRequest: vi.fn(), getRoles: vi.fn(),
  createRequest: vi.fn(), updateRequest: vi.fn(), approveRequest: vi.fn(), rejectRequest: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function setRole(role: string) {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role, department: 'IT' }));
}

function renderRequests(open?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[`/requests${open ? `?open=${open}` : ''}`]}><OpusRequests /></MemoryRouter></QueryClientProvider>);
}

describe('OpusRequests ?open= deep link', () => {
  it('pins the linked request above the list', async () => {
    h.getRequest.mockResolvedValue({ ...REQ, id: 'linked-1', subject: 'Linked subject' });
    renderRequests('linked-1');
    expect(await screen.findByText('Linked subject')).toBeTruthy();
    expect(screen.getByText(/linked request/i)).toBeTruthy();
  });

  it('unknown id renders a notice, not a crash', async () => {
    h.getRequest.mockRejectedValue(new Error('request not found'));
    renderRequests('missing-1');
    expect(await screen.findByText(/request not found/i)).toBeTruthy();
    expect(screen.getByText(/may have been deleted, or the link is wrong/i)).toBeTruthy();
  });
});

beforeEach(() => {
  setRole('EMPLOYEE');
  h.getRoles.mockResolvedValue([
    { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
    { code: 'AGENT', name: 'IT Support Engineer', description: '', tier: 'staff', is_system: true, active: true, user_count: 1 },
    { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', is_system: true, active: true, user_count: 1 },
    { code: 'OPS_LEAD', name: 'Ops Lead', description: '', tier: 'staff', is_system: false, active: true, user_count: 1 },
  ]);
  h.getRequests.mockResolvedValue({ items: [REQ], total: 1 });
  h.getCatalog.mockResolvedValue([LAPTOP]);
  h.getMasters.mockResolvedValue({
    department: [{ id: 'd1', family: 'department', code: 'ENG', label: 'Engineering', sort_order: 1, active: true, created_at: '' }],
    asset_category: [], location: [], status: [],
  });
  h.createRequest.mockResolvedValue(REQ);
  h.updateRequest.mockResolvedValue({ ...REQ, status: 'CANCELLED' });
  h.approveRequest.mockResolvedValue({ ...REQ, status: 'APPROVED' });
  h.rejectRequest.mockResolvedValue({ ...REQ, status: 'REJECTED' });
});

describe('OpusRequests (employee)', () => {
  it('renders my requests with catalog + detail chips and no agent tabs/actions', async () => {
    renderRequests();
    expect(await screen.findByText('Need a laptop')).toBeTruthy();
    expect(screen.getByText('SR-0001')).toBeTruthy();
    expect(screen.getByText('New Laptop Request')).toBeTruthy();
    expect(screen.getByRole('article').textContent).toContain('employee name: Ada');
    expect(screen.queryByRole('button', { name: /Approvals/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Cancel/ })).toBeTruthy();
  });

  it('long free-text detail chips carry the wrapping class; badges do not', async () => {
    const long = 'x'.repeat(200);
    h.getRequests.mockResolvedValue({ items: [{ ...REQ, details: { justification: long } }], total: 1 });
    const { container } = renderRequests();
    expect(await screen.findByText('Need a laptop')).toBeTruthy();
    const chips = Array.from(container.querySelectorAll('.op-req-detail-chip'));
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent).toContain(long);
    expect(container.querySelectorAll('.op-badge').length).toBeGreaterThan(0);
    for (const el of Array.from(container.querySelectorAll('.op-badge'))) {
      expect(el.classList.contains('op-req-detail-chip')).toBe(false);
    }
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), './opus.css'), 'utf8');
    expect(css).toMatch(/\.op-req-detail-chip \{[^}]*max-width: 100%;[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\.op-badge \{[^}]*white-space: nowrap;/);
  });

  it('cancelling a submitted request calls updateRequest with CANCELLED', async () => {
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /Cancel/ }));
    await waitFor(() => expect(h.updateRequest).toHaveBeenCalled());
    expect(h.updateRequest.mock.calls[0][0]).toBe('r1');
    expect(h.updateRequest.mock.calls[0][1]).toEqual({ status: 'CANCELLED' });
  });

  it('shows the empty state when there are no requests', async () => {
    h.getRequests.mockResolvedValue({ items: [], total: 0 });
    const { container } = renderRequests();
    expect(await screen.findByText(/No requests here yet/)).toBeTruthy();
    // Audit #7: My Requests keeps the create CTA, inside the shared empty
    // state's centred action row (never a left-pinned sibling).
    const actionRow = container.querySelector('.op-empty-action');
    expect(actionRow).not.toBeNull();
    expect(actionRow!.textContent).toContain('New request');
    expect(screen.getAllByRole('button', { name: /New request/ })).toHaveLength(2);
  });

  it('shows error + Retry when the list fails', async () => {
    h.getRequests.mockRejectedValue(new Error('boom-requests'));
    renderRequests();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-requests');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('shows a loading status while the list is in flight', async () => {
    h.getRequests.mockReturnValue(new Promise(() => {}));
    const { container } = renderRequests();
    await waitFor(() => {
      expect(container.querySelector('[role="status"][aria-label="Loading requests"]')).not.toBeNull();
    });
  });
});

describe('OpusRequests (agent)', () => {
  beforeEach(() => setRole('AGENT'));

  it('defaults to Approvals and approves a submitted request', async () => {
    renderRequests();
    expect(await screen.findByText('Need a laptop')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Approvals/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Approve/ }));
    await waitFor(() => expect(h.approveRequest).toHaveBeenCalled());
    expect(h.approveRequest.mock.calls[0][0]).toBe('r1');
  });

  it('C11: full mode cascades cards and the approved card exits without stealing focus', async () => {
    setMotionMode('full');
    let approved = false;
    h.approveRequest.mockImplementation(async () => {
      approved = true;
      return { ...REQ, status: 'APPROVED' };
    });
    h.getRequests.mockImplementation(async () =>
      approved ? { items: [], total: 0 } : { items: [REQ], total: 1 },
    );
    renderRequests();
    const approve = await screen.findByRole('button', { name: /Approve/ });
    // Cascade marker on the card root in full mode.
    const card = approve.closest('article');
    expect(card?.hasAttribute('data-mo-item')).toBe(true);
    expect(document.querySelector('[data-mo-list="animated"]')).toBeTruthy();
    approve.focus();
    expect(document.activeElement).toBe(approve);
    fireEvent.click(approve);
    await waitFor(
      () => {
        expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
      },
      { timeout: 4000 },
    );
    // The exit moved focus nowhere: the unmounted button drops focus to
    // <body> rather than the list grabbing it for another control.
    expect(document.activeElement).toBe(document.body);
  });

  it('C11: reduced motion renders cards plainly (no cascade, plain list)', async () => {
    setMotionMode('reduced');
    renderRequests();
    expect(await screen.findByText('Need a laptop')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(document.querySelector('[data-mo-list="plain"]')).toBeTruthy();
  });

  it('reject needs the inline confirm before calling the API', async () => {
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /Reject/ }));
    expect(h.rejectRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reject' }));
    await waitFor(() => expect(h.rejectRequest).toHaveBeenCalled());
    expect(h.rejectRequest.mock.calls[0][0]).toBe('r1');
  });

  it('a failed action shows an in-surface alert and Retry re-fires it', async () => {
    h.approveRequest.mockRejectedValueOnce(new Error('approve blew up'));
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /Approve/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Couldn't update that request");
    expect(alert.textContent).toContain('approve blew up');
    expect(alert.textContent).toContain('The request is unchanged.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(h.approveRequest.mock.calls.length).toBe(2));
  });

  it('Approvals empty state: nothing waiting, no New request CTA, copy said once (audit #7)', async () => {
    h.getRequests.mockResolvedValue({ items: [], total: 0 });
    const { container } = renderRequests();
    expect(await screen.findByText(/Nothing waiting for your approval/)).toBeTruthy();
    expect(screen.getByText('New submissions will appear here.')).toBeTruthy();
    // Old duplicated sentences are gone.
    expect(screen.queryByText(/No pending approvals/)).toBeNull();
    expect(screen.queryByText(/No requests are waiting for approval/)).toBeNull();
    // No empty-state action row; the only "New request" button is the header's.
    expect(container.querySelector('.op-empty-action')).toBeNull();
    expect(screen.getAllByRole('button', { name: /New request/ })).toHaveLength(1);
    // All Requests likewise carries no empty-state CTA.
    fireEvent.click(screen.getByRole('button', { name: /All Requests/ }));
    expect(await screen.findByText('No requests yet')).toBeTruthy();
    expect(screen.getByText('Requests from the team will appear here.')).toBeTruthy();
    expect(container.querySelector('.op-empty-action')).toBeNull();
    expect(screen.getAllByRole('button', { name: /New request/ })).toHaveLength(1);
  });
});

describe('OpusRequests (custom staff-tier role)', () => {
  it('OPS_LEAD (tier staff, not a literal code) gets agent tabs/actions', async () => {
    setRole('OPS_LEAD');
    renderRequests();
    expect(await screen.findByText('Need a laptop')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: /Approvals/ })).toBeTruthy());
    expect(screen.getByRole('button', { name: /Approve/ })).toBeTruthy();
  });
});

async function openCreateAndPickType() {
  renderRequests();
  fireEvent.click(await screen.findByRole('button', { name: /New request/ }));
  await screen.findByRole('dialog', { name: 'New request' });
  const typeTrigger = screen.getByRole('button', { name: 'Request type' });
  await waitFor(() => expect((typeTrigger as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(typeTrigger);
  fireEvent.click(await screen.findByRole('option', { name: /New Laptop Request/ }));
}

describe('OpusRequests create flow', () => {
  it('creates a request from the real catalog with the department Select', async () => {
    await openCreateAndPickType();
    expect((document.getElementById('opus-req-subject') as HTMLInputElement).value).toBe('New Laptop Request');
    fireEvent.change(screen.getByLabelText(/Employee name/), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('button', { name: /Department/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Engineering' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    await waitFor(() => expect(h.createRequest).toHaveBeenCalled());
    const payload = h.createRequest.mock.calls[0][0] as { catalog_item_id: string; subject: string; details: Record<string, string> };
    expect(payload.catalog_item_id).toBe('c-laptop');
    expect(payload.subject).toBe('New Laptop Request');
    expect(payload.details.department).toBe('ENG');
    expect(payload.details.employee_name).toBe('Ada');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New request' })).toBeNull());
  });

  it('empty submit shows inline validation instead of a silent disabled button', async () => {
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /New request/ }));
    await screen.findByRole('dialog', { name: 'New request' });
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    expect(await screen.findByText('Request type is required')).toBeTruthy();
    expect(h.createRequest).not.toHaveBeenCalled();
  });

  it('subject over 255 chars shows the cap error and never submits', async () => {
    await openCreateAndPickType();
    const subject = document.getElementById('opus-req-subject') as HTMLInputElement;
    expect(subject.maxLength).toBe(255);
    fireEvent.change(subject, { target: { value: 'x'.repeat(300) } });
    fireEvent.change(screen.getByLabelText(/Employee name/), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('button', { name: /Department/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Engineering' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    expect(await screen.findByText('Subject must be 255 characters or fewer')).toBeTruthy();
    expect(h.createRequest).not.toHaveBeenCalled();
  });

  it('empty catalog shows a helpful empty state in the create modal', async () => {
    h.getCatalog.mockResolvedValue([]);
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /New request/ }));
    await screen.findByRole('dialog', { name: 'New request' });
    expect(await screen.findByText('No request types available')).toBeTruthy();
    expect(screen.getByText(/service catalog is empty/i)).toBeTruthy();
  });

  it('Escape cannot dismiss the create modal while the create is pending', async () => {
    h.createRequest.mockReturnValue(new Promise(() => {}));
    await openCreateAndPickType();
    fireEvent.change(screen.getByLabelText(/Employee name/), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('button', { name: /Department/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Engineering' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Submitting…' })).toBeTruthy());
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(document.querySelector('.op-modal-scrim') as HTMLElement);
    expect(screen.getByRole('dialog', { name: 'New request' })).toBeTruthy();
  });
});
