import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Requests from './Requests';
import type { ServiceRequest } from '@/api/types';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly:
// with several tests per file one render would otherwise leak into the next.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const { mockGetRequests, mockGetRequest, mockApproveRequest, mockRejectRequest } = vi.hoisted(() => ({
  mockGetRequests: vi.fn(),
  mockGetRequest: vi.fn(),
  mockApproveRequest: vi.fn(),
  mockRejectRequest: vi.fn(),
}));

// Live queries stubbed; getCachedUser stays real (localStorage-backed).
// Default mock emulates the backend pending filter: the SUBMITTED queue is
// returned only when the view asks with `pending: true`.
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getRequests: (...args: unknown[]) => mockGetRequests(...args),
    getRequest: (...args: unknown[]) => mockGetRequest(...args),
    approveRequest: (...args: unknown[]) => mockApproveRequest(...args),
    rejectRequest: (...args: unknown[]) => mockRejectRequest(...args),
    getCatalog: () => Promise.resolve([]),
  };
});

function req(overrides: Partial<ServiceRequest> = {}): ServiceRequest {
  return {
    id: 'req-1',
    request_number: 'REQ-00003',
    catalog_item_id: 'cat-1',
    requester_id: 'u2',
    subject: 'Need a mouse',
    details: {},
    priority: 'MEDIUM',
    status: 'SUBMITTED',
    assignee_id: null,
    approved_by: null,
    approved_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    requester_name: 'Requester',
    assignee_name: null,
    catalog_name: 'Hardware',
    catalog_code: 'HW',
    ...overrides,
  };
}

const PENDING_ITEM = req();

beforeEach(() => {
  mockGetRequests.mockImplementation((params?: { pending?: boolean }) =>
    Promise.resolve(
      params?.pending ? { items: [PENDING_ITEM], total: 1 } : { items: [], total: 0 },
    ),
  );
});

function setUser(role: string) {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role, department: 'IT' }),
  );
}

function renderRequests(tab: string, open?: string) {
  setUser('ADMIN');
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[`/requests?tab=${tab}${open ? `&open=${open}` : ''}`]}>
        <Requests />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Requests ?open= deep link (#287)', () => {
  it('pins the linked request above the list', async () => {
    mockGetRequest.mockResolvedValue(req({ id: 'linked-1', subject: 'Linked subject', request_number: 'REQ-LINK' }));
    renderRequests('mine', 'linked-1');
    expect(await screen.findByText('Linked subject')).toBeInTheDocument();
    expect(screen.getByText(/linked request/i)).toBeInTheDocument();
  });

  it('unknown id renders a calm notice, not a crash', async () => {
    mockGetRequest.mockRejectedValue(new Error('request not found'));
    renderRequests('mine', 'missing-1');
    expect(await screen.findByText(/request not found/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /dismiss/i })).toBeInTheDocument();
  });
});

describe('Requests view (task 3)', () => {
  it('renders nested details without [object Object]', async () => {
    mockGetRequests.mockResolvedValue({
      items: [req({ details: { items: [{ name: 'Mouse' }], cfg: { ram: '16GB' } } })],
      total: 1,
    });
    renderRequests('all');
    expect(await screen.findByText(/Mouse/)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toMatch(/object Object/);
  });

  it('Approvals tab lists SUBMITTED requests with action buttons', async () => {
    renderRequests('pending');
    expect(await screen.findByText('REQ-00003')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /approve/i })).toBeInTheDocument();
    expect(mockGetRequests).toHaveBeenCalledWith(expect.objectContaining({ pending: true }));
  });

  it('view tabs expose tablist semantics', async () => {
    renderRequests('all');
    expect(await screen.findByRole('tablist')).toBeInTheDocument();
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('All Requests');
  });
});

// #262: a failed fetch must not fake a clear approvals queue — error +
// Retry instead of "No pending approvals"; Retry recovers to the real list.
describe('Requests failure state (#262)', () => {
  it('pending tab failure shows error + Retry, never the all-clear empty state', async () => {
    mockGetRequests.mockRejectedValue(new Error('requests unavailable'));
    renderRequests('pending');
    expect(await screen.findByText(/couldn't load requests/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('requests unavailable');
    expect(screen.queryByText(/no pending approvals/i)).not.toBeInTheDocument();
    mockGetRequests.mockResolvedValue({ items: [], total: 0 });
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText(/no pending approvals/i)).toBeInTheDocument();
    expect(screen.queryByText(/couldn't load requests/i)).not.toBeInTheDocument();
  });
});

// R3-FE-13 (#263): card actions are pending-guarded — double-clicks fire
// once and every action button disables while the mutation is in flight.
// R3-FE-14 (#264): a failed action surfaces an alert with Retry/Dismiss.
describe('Requests card action pending guard + failure feedback (#263 #264)', () => {
  it('double-clicking Approve fires the mutation only once', async () => {
    let resolveApprove!: (v: unknown) => void;
    mockApproveRequest.mockReturnValue(new Promise((r) => { resolveApprove = r; }));
    renderRequests('pending');
    const approve = await screen.findByRole('button', { name: /approve/i });
    fireEvent.click(approve);
    await waitFor(() => expect(mockApproveRequest).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: /working/i })).toBeDisabled();
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(mockApproveRequest).toHaveBeenCalledTimes(1);
    resolveApprove({});
  });

  it('failed approve renders an alert and Retry re-fires the action', async () => {
    mockApproveRequest
      .mockRejectedValueOnce(new Error('already approved by someone else'))
      .mockResolvedValue({});
    renderRequests('pending');
    fireEvent.click(await screen.findByRole('button', { name: /approve/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't update that request/i);
    expect(alert).toHaveTextContent('already approved by someone else');
    fireEvent.click(within(alert).getByRole('button', { name: /retry/i }));
    await waitFor(() => expect(mockApproveRequest).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/couldn't update that request/i)).not.toBeInTheDocument());
  });
});
