import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusAuditLog from './OpusAuditLog';
import { setMotionMode } from '@/motion/testing';
import * as api from '@/api/client';
import type { AuditLogEntry } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); setMotionMode('off'); });
if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const ENTRIES: AuditLogEntry[] = [
  {
    id: 'log-1', actor_id: 'u-admin', actor_name: 'admin', action: 'ASSET_CREATED',
    target_type: 'asset', target_id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    diff: { status: 'ASSIGNED' }, created_at: '2026-11-24T10:00:00Z',
  },
  {
    id: 'log-2', actor_id: null, actor_name: 'system scheduled', action: 'TICKET_DELETED',
    target_type: 'ticket', target_id: 'f1e2d3c4-b5a6-7890-abcd-ef0987654321',
    diff: { priority: 'HIGH' }, created_at: '2026-11-20T08:00:00Z',
  },
];

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getAuditLog: vi.fn() };
});

beforeEach(() => {
  vi.mocked(api.getAuditLog).mockResolvedValue({ items: ENTRIES, total: ENTRIES.length });
});

function renderAudit() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <OpusAuditLog />
    </QueryClientProvider>,
  );
}

describe('OpusAuditLog', () => {
  it('renders rows with scope=col headers and the destructive action treatment', async () => {
    renderAudit();
    expect(await screen.findByText('Asset created')).toBeTruthy();
    expect(screen.getByText('admin')).toBeTruthy();
    expect(screen.getByText('Ticket deleted')).toBeTruthy();
    const headers = screen.getAllByRole('columnheader');
    expect(headers.length).toBeGreaterThanOrEqual(5);
    headers.forEach((h) => expect(h.getAttribute('scope')).toBe('col'));
    expect(screen.getByText(/2 events — click a row to inspect the diff/)).toBeTruthy();
    // Audit #23: no pager (or Showing summary) on a single page.
    expect(screen.queryByText('Showing 1–2 of 2 events')).toBeNull();
    // Regression pin (390px probe): no abs-pos sr-only element inside the
    // scroll wrap — one at the far-right Diff column inflated the document
    // scrollWidth to 707px despite the table being properly contained.
    expect(document.querySelector('.op-tkt-tablewrap .op-sr-only')).toBeNull();
  });

  it('row Enter (real keydown on the row) expands the diff; collapse on second Enter', async () => {
    renderAudit();
    await screen.findByText('Asset created');
    const row = screen.getByText('Asset created').closest('tr') as HTMLElement;
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(await screen.findByText(/ASSIGNED/)).toBeTruthy();
    fireEvent.keyDown(row, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByText(/"status"/)).toBeNull());
  });

  it('keydown on the inner copy button does not expand the row (target guard)', async () => {
    renderAudit();
    await screen.findByText('Asset created');
    const copyBtn = screen.getAllByRole('button', { name: 'Copy target ID' })[0];
    fireEvent.keyDown(copyBtn, { key: 'Enter' });
    expect(screen.queryByText(/"status": "ASSIGNED"/)).toBeNull();
  });

  it('copy button writes the FULL target id while the cell shows the 8-char truncation', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderAudit();
    await screen.findByText('Asset created');
    const cell = screen.getAllByTestId('target-id')[0];
    expect(cell.textContent).toBe('a1b2c3d4…');
    expect(cell.getAttribute('title')).toBe('a1b2c3d4-e5f6-7890-abcd-ef1234567890');
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy target ID' })[0]);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('a1b2c3d4-e5f6-7890-abcd-ef1234567890'));
    // Stop-propagation: copying must not expand the row.
    expect(screen.queryByText(/"status": "ASSIGNED"/)).toBeNull();
  });

  it('actor search debounces ~300ms then narrows the rows; clear restores', async () => {
    renderAudit();
    await screen.findByText('Asset created');
    fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'system' } });
    // Before the debounce lands both rows are still there.
    expect(screen.getByText('Asset created')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Asset created')).toBeNull(), { timeout: 3000 });
    expect(screen.getByText('system scheduled')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(await screen.findByText('Asset created')).toBeTruthy();
  });

  it('filtered-to-zero shows the filters empty message', async () => {
    renderAudit();
    await screen.findByText('Asset created');
    fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'nobody-matches-this' } });
    expect(await screen.findByText('No matches among the 500 most recent events', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText('Try different filters to see other events in the recent window.')).toBeTruthy();
    // #278: the 500-event filter window is surfaced, not implied global.
    expect(screen.getByText(/filters search only the 500 most recent events/i)).toBeTruthy();
  });

  it('empty state with no entries at all', async () => {
    vi.mocked(api.getAuditLog).mockResolvedValue({ items: [], total: 0 });
    renderAudit();
    expect(await screen.findByText('No audit entries yet')).toBeTruthy();
  });

  it('error state offers Retry', async () => {
    vi.mocked(api.getAuditLog).mockRejectedValue(new Error('boom-audit'));
    renderAudit();
    expect(await screen.findByText('Couldn’t load the audit log.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(vi.mocked(api.getAuditLog).mock.calls.length).toBeGreaterThan(1));
  });

  it('sort header sends server sort params', async () => {
    renderAudit();
    await screen.findByText('Asset created');
    vi.mocked(api.getAuditLog).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Time' }));
    await waitFor(() => {
      const hit = vi.mocked(api.getAuditLog).mock.calls.some((c) => c[0]?.sort === 'created_at');
      expect(hit).toBe(true);
    });
  });

  it('keeps previous rows on screen while a refetch is in flight (placeholderData)', async () => {
    renderAudit();
    await screen.findByText('Asset created');
    // Next fetch (triggered by the sort toggle) never resolves during the assert.
    vi.mocked(api.getAuditLog).mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Time' }));
    await waitFor(() => expect(vi.mocked(api.getAuditLog).mock.calls.some((c) => c[0]?.sort === 'created_at')).toBe(true));
    expect(screen.getByText('Asset created')).toBeTruthy();
    expect(screen.queryByText('Loading audit entries…')).toBeNull();
  });

  it('filter options include off-page values from the 500-row distinct window', async () => {
    const OFF_PAGE: AuditLogEntry = {
      id: 'log-9', actor_id: 'u-admin', actor_name: 'admin', action: 'VENDOR_DELETED',
      target_type: 'vendor', target_id: 'v9e8d7c6-b5a4-3210-fedc-ba0987654321',
      diff: { name: 'Acme' }, created_at: '2026-11-24T09:00:00Z',
    };
    vi.mocked(api.getAuditLog).mockImplementation((params) =>
      Promise.resolve(
        params?.limit === 500
          ? { items: [ENTRIES[1], OFF_PAGE], total: 2 }
          : { items: ENTRIES, total: ENTRIES.length },
      ),
    );
    renderAudit();
    await screen.findByText('Asset created');
    fireEvent.click(screen.getByLabelText('Action'));
    expect(await screen.findByRole('option', { name: 'Vendor deleted' })).toBeTruthy();
  });

  it('audit #17: human phrases in rows, raw codes only in tooltip/detail', async () => {
    renderAudit();
    expect(await screen.findByText('Asset created')).toBeTruthy();
    // Raw enum / snake_case never render as visible row text.
    expect(screen.queryByText('ASSET_CREATED')).toBeNull();
    expect(screen.queryByText('TICKET_DELETED')).toBeNull();
    expect(screen.queryByText('asset')).toBeNull();
    // Raw values stay reachable: badge tooltip + target-type tooltip.
    expect(screen.getByText('Asset created')).toHaveAttribute('title', 'ASSET_CREATED');
    expect(screen.getByText('Asset')).toHaveAttribute('title', 'asset');
    expect(screen.getByText('Ticket')).toHaveAttribute('title', 'ticket');
    // Expanded detail view keeps the raw action + target type.
    const row = screen.getByText('Asset created').closest('tr') as HTMLElement;
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(await screen.findByText('ASSET_CREATED')).toBeTruthy();
    expect(screen.getByText('asset')).toBeTruthy();
  });

  it('date filters render as DatePickers with audit-from / audit-to ids', async () => {
    const { container } = renderAudit();
    await screen.findByText('Asset created');
    expect(container.querySelector('#audit-from')).toBeTruthy();
    expect(container.querySelector('#audit-to')).toBeTruthy();
    expect(container.querySelector('#audit-actor')).toBeTruthy();
  });

  it('C11: full mode rotates the single chevron by transform and fades the diff in', async () => {
    setMotionMode('full');
    renderAudit();
    await screen.findByText('Asset created');
    const row = screen.getByText('Asset created').closest('tr') as HTMLElement;
    // Rows cascade in full mode.
    expect(row.hasAttribute('data-mo-item')).toBe(true);
    const chevron = row.querySelector('[data-mo-chevron]') as HTMLElement;
    expect(chevron).toBeTruthy();
    expect(chevron.getAttribute('data-mo-chevron')).toBe('closed');
    expect(chevron.style.transform).toBe('');
    // The shared transform transition must be bound in full mode, or the
    // rotate below snaps instead of rotating (the .mo-pressable binding
    // in motion.css transitions transform on the --mo-instant token).
    expect(chevron.getAttribute('class')).toContain('mo-pressable');
    fireEvent.keyDown(row, { key: 'Enter' });
    const diff = await screen.findByText(/ASSET_CREATED/);
    expect(chevron.getAttribute('data-mo-chevron')).toBe('open');
    expect(chevron.style.transform).toBe('rotate(90deg)');
    expect(chevron.getAttribute('class')).toContain('mo-pressable');
    const diffCell = diff.closest('td') as HTMLElement;
    // The action line's cell is the meta <p> cell sibling — assert via the marked cell.
    expect(document.querySelector('[data-mo-diff]')).toBeTruthy();
    expect(document.querySelector('[data-mo-diff]')?.className).toContain('mo-reveal-sm');
    expect(diffCell).toBeTruthy();
  });

  it('C11: reduced motion keeps content, no cascade, chevron unrotated, diff plain', async () => {
    setMotionMode('reduced');
    renderAudit();
    await screen.findByText('Asset created');
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    const row = screen.getByText('Asset created').closest('tr') as HTMLElement;
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(await screen.findByText(/ASSET_CREATED/)).toBeTruthy();
    const chevron = row.querySelector('[data-mo-chevron]') as HTMLElement;
    expect(chevron.getAttribute('data-mo-chevron')).toBe('open');
    expect(chevron.style.transform).toBe('');
    // No transition binding in reduced mode (chevron stays unrotated).
    expect(chevron.getAttribute('class')).not.toContain('mo-pressable');
    expect(document.querySelector('[data-mo-diff]')).toBeNull();
  });
});

// #277: a 403 renders a permission state — never the empty log, no Retry.
describe('OpusAuditLog 403 permission state (#277)', () => {
  it('403 shows permission copy with no empty text, no 0-events count, no Retry', async () => {
    vi.mocked(api.getAuditLog).mockRejectedValue(new api.ApiError(403, 'staff only'));
    renderAudit();
    expect(await screen.findByText(/isn’t available to your role/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/permission to view the audit log/i);
    expect(screen.queryByText(/no audit entries yet/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/0 events/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });
});
