import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CalmRequests from './CalmRequests';
import type { CatalogItem, ServiceRequest } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
  getRequests: vi.fn(), getCatalog: vi.fn(), getMasters: vi.fn(), getRequest: vi.fn(),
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
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[`/requests${open ? `?open=${open}` : ''}`]}><CalmRequests /></MemoryRouter></QueryClientProvider>);
}

describe('CalmRequests ?open= deep link (#287)', () => {
  it('pins the linked request above the list', async () => {
    h.getRequest.mockResolvedValue({ ...REQ, id: 'linked-1', subject: 'Linked subject' });
    renderRequests('linked-1');
    expect(await screen.findByText('Linked subject')).toBeInTheDocument();
    expect(screen.getByText(/linked request/i)).toBeInTheDocument();
  });

  it('unknown id renders a calm notice, not a crash', async () => {
    h.getRequest.mockRejectedValue(new Error('request not found'));
    renderRequests('missing-1');
    expect(await screen.findByText(/request not found/i)).toBeInTheDocument();
  });
});

beforeEach(() => {
  setRole('EMPLOYEE');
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

describe('CalmRequests (employee)', () => {
  it('renders my requests with catalog + detail chips and no agent tabs/actions', async () => {
    renderRequests();
    expect(await screen.findByText('Need a laptop')).toBeTruthy();
    expect(screen.getByText('SR-0001')).toBeTruthy();
    expect(screen.getByText('New Laptop Request')).toBeTruthy();
    expect(screen.getByRole('article').textContent).toContain('employee name: Ada');
    expect(screen.queryByRole('button', { name: 'Approvals' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Cancel/ })).toBeTruthy();
  });

  it('long free-text detail chips carry the wrapping class; status/priority pills do not', async () => {
    const long = 'x'.repeat(200);
    h.getRequests.mockResolvedValue({ items: [{ ...REQ, details: { justification: long } }], total: 1 });
    const { container } = renderRequests();
    expect(await screen.findByText('Need a laptop')).toBeTruthy();
    const pills = Array.from(container.querySelectorAll('.calm-pill'));
    const detailChip = pills.find((el) => el.textContent?.startsWith('justification:'));
    expect(detailChip).toBeTruthy();
    expect(detailChip!.classList.contains('calm-detail-chip')).toBe(true);
    expect(detailChip!.textContent).toContain(long);
    // Status and priority pills keep the base nowrap pill (no wrap class).
    for (const label of ['SUBMITTED', 'HIGH']) {
      const pill = pills.find((el) => el.textContent === label);
      expect(pill, label).toBeTruthy();
      expect(pill!.classList.contains('calm-detail-chip')).toBe(false);
    }
    // calm.css: base pill stays nowrap; only the detail-chip override wraps.
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), './calm.css'), 'utf8');
    expect(css).toMatch(/\.calm-pill \{[^}]*white-space: nowrap;/);
    expect(css).toMatch(/\[data-family="calm"\] \.calm-detail-chip \{[^}]*white-space: normal;[^}]*max-width: 100%;[^}]*overflow-wrap: anywhere;/);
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
    renderRequests();
    expect(await screen.findByText('No requests here yet')).toBeTruthy();
  });

  it('shows error + Retry when the list fails', async () => {
    h.getRequests.mockRejectedValue(new Error('boom-requests'));
    renderRequests();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-requests');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

describe('CalmRequests (agent)', () => {
  beforeEach(() => setRole('AGENT'));

  it('defaults to Approvals and approves a submitted request', async () => {
    renderRequests();
    expect(await screen.findByText('Need a laptop')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Approvals/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Approve/ }));
    await waitFor(() => expect(h.approveRequest).toHaveBeenCalled());
    expect(h.approveRequest.mock.calls[0][0]).toBe('r1');
  });

  it('reject needs the inline confirm before calling the API', async () => {
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /Reject/ }));
    expect(h.rejectRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reject' }));
    await waitFor(() => expect(h.rejectRequest).toHaveBeenCalled());
    expect(h.rejectRequest.mock.calls[0][0]).toBe('r1');
  });
});

describe('CalmRequests create flow', () => {
  it('creates a request from the real catalog with the department Select', async () => {
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /New Request/ }));
    await screen.findByRole('dialog', { name: 'New Service Request' });
    const typeTrigger = screen.getByRole('button', { name: 'Request type' });
    await waitFor(() => expect((typeTrigger as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(typeTrigger);
    fireEvent.click(await screen.findByRole('option', { name: /New Laptop Request/ }));
    expect((document.getElementById('calm-req-subject') as HTMLInputElement).value).toBe('New Laptop Request');
    fireEvent.change(screen.getByLabelText(/Employee name/), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('button', { name: /Department/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Engineering' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));
    await waitFor(() => expect(h.createRequest).toHaveBeenCalled());
    const payload = h.createRequest.mock.calls[0][0] as { catalog_item_id: string; subject: string; details: Record<string, string> };
    expect(payload.catalog_item_id).toBe('c-laptop');
    expect(payload.subject).toBe('New Laptop Request');
    expect(payload.details.department).toBe('ENG');
    expect(payload.details.employee_name).toBe('Ada');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New Service Request' })).toBeNull());
  });

  it('empty submit shows inline validation instead of a silent disabled button', async () => {
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /New Request/ }));
    await screen.findByRole('dialog', { name: 'New Service Request' });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));
    expect(await screen.findByText('Request type is required')).toBeTruthy();
    expect(h.createRequest).not.toHaveBeenCalled();
  });

  it('subject over 255 chars shows the cap error and never submits (R3-FE-38)', async () => {
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /New Request/ }));
    await screen.findByRole('dialog', { name: 'New Service Request' });
    const typeTrigger = screen.getByRole('button', { name: 'Request type' });
    await waitFor(() => expect((typeTrigger as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(typeTrigger);
    fireEvent.click(await screen.findByRole('option', { name: /New Laptop Request/ }));
    const subject = document.getElementById('calm-req-subject') as HTMLInputElement;
    expect(subject.maxLength).toBe(255);
    // maxLength only caps typing; a devtools/paste-set value still hits the
    // submit-time guard (this is what turns the old generic 500 into a
    // FieldError).
    fireEvent.change(subject, { target: { value: 'x'.repeat(300) } });
    fireEvent.change(screen.getByLabelText(/Employee name/), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('button', { name: /Department/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Engineering' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));
    expect(await screen.findByText('Subject must be 255 characters or fewer')).toBeTruthy();
    expect(h.createRequest).not.toHaveBeenCalled();
  });

  it('empty catalog shows a helpful empty state in the create modal', async () => {
    h.getCatalog.mockResolvedValue([]);
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /New Request/ }));
    await screen.findByRole('dialog', { name: 'New Service Request' });
    expect(await screen.findByText('No request types available')).toBeTruthy();
    expect(screen.getByText(/service catalog is empty/i)).toBeTruthy();
  });

  it('Escape cannot dismiss the create modal while the create is pending', async () => {
    h.createRequest.mockReturnValue(new Promise(() => {}));
    renderRequests();
    fireEvent.click(await screen.findByRole('button', { name: /New Request/ }));
    await screen.findByRole('dialog', { name: 'New Service Request' });
    const typeTrigger = screen.getByRole('button', { name: 'Request type' });
    await waitFor(() => expect((typeTrigger as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(typeTrigger);
    fireEvent.click(await screen.findByRole('option', { name: /New Laptop Request/ }));
    fireEvent.change(screen.getByLabelText(/Employee name/), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('button', { name: /Department/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Engineering' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Submitting…' })).toBeTruthy());
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(document.querySelector('.calm-modal-scrim') as HTMLElement);
    expect(screen.getByRole('dialog', { name: 'New Service Request' })).toBeTruthy();
  });
});
