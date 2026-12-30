import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusPortalSoftware from './OpusPortalSoftware';
import { ApiError } from '@/api/client';
import type { PortalLicenses } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

const h = vi.hoisted(() => ({
  getPortalLicenses: vi.fn(),
  releasePortalSeat: vi.fn(),
  createPortalTicket: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

// Anchor to UTC midnight: daysUntil() measures from UTC-midnight-today,
// so a plain `Date.now() - 3d` renders "2 days ago" after 12:00 UTC.
const NOW = new Date();
const THREE_DAYS_AGO_UTC = new Date(
  Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate()) - 3 * 86_400_000,
).toISOString();

const DATA: PortalLicenses = {
  mine: [
    { license_id: 'lic-used', name: 'Figma', vendor: 'Figma Inc', license_type: 'SUBSCRIPTION', cost_per_seat: 180, currency: 'USD', assigned_at: '2026-01-05T00:00:00Z', last_used_at: THREE_DAYS_AGO_UTC },
    { license_id: 'lic-unused', name: 'Miro', vendor: 'Miro', license_type: 'SUBSCRIPTION', cost_per_seat: 96, currency: 'EUR', assigned_at: '2026-02-10T00:00:00Z', last_used_at: null },
  ],
  catalogue: [
    { id: 'lic-unused', name: 'Miro', vendor: 'Miro', license_type: 'SUBSCRIPTION', seats_total: 10, seats_used: 9, free_seats: 1, cost_per_seat: 96, currency: 'EUR', pending_request_ticket_id: null },
    { id: 'lic-free', name: 'Notion', vendor: 'Notion', license_type: 'SUBSCRIPTION', seats_total: 20, seats_used: 12, free_seats: 8, cost_per_seat: 120, currency: 'USD', pending_request_ticket_id: null },
    { id: 'lic-full', name: 'CRM Pro', vendor: 'Salesforce', license_type: 'PER_USER', seats_total: 5, seats_used: 5, free_seats: 0, cost_per_seat: null, currency: 'USD', pending_request_ticket_id: 't-pending-1' },
  ],
};

function renderSoftware() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/portal/licenses']}>
        <Routes>
          <Route path="/portal/licenses" element={<OpusPortalSoftware />} />
          <Route path="/portal/tickets" element={<div>requests page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'ada@x.com', name: 'Ada', role: 'EMPLOYEE', department: 'IT' }));
  h.getPortalLicenses.mockResolvedValue(DATA);
  h.releasePortalSeat.mockResolvedValue({ id: 'alloc-1' });
  h.createPortalTicket.mockResolvedValue({ id: 't-new' });
});

describe('OpusPortalSoftware', () => {
  it('last_used honesty: null shows assigned date, never "Last used"; currency prefix', async () => {
    renderSoftware();
    expect(await screen.findByText(/Last used in 3 days|Last used 3 days ago/)).toBeTruthy();
    const unusedRow = screen.getByText('Miro').closest('li') as HTMLElement;
    expect(within(unusedRow).getByText(/Given to you/)).toBeTruthy();
    expect(within(unusedRow).queryByText(/Last used/)).toBeNull();
    expect(within(unusedRow).getByText(/Costs EUR 96 a year/)).toBeTruthy();
    const figmaRow = screen.getByText('Figma').closest('li') as HTMLElement;
    expect(within(figmaRow).getByText(/Costs \$180 a year/)).toBeTruthy();
  });

  it('release goes through confirm modal then POSTs the license id', async () => {
    renderSoftware();
    fireEvent.click(await screen.findByRole('button', { name: 'Give back Miro' }));
    const modal = await screen.findByRole('dialog', { name: 'Give back Miro?' });
    expect(within(modal).getByRole('button', { name: 'Keep it' })).toBeTruthy();
    fireEvent.click(within(modal).getByRole('button', { name: 'Give back' }));
    await waitFor(() => expect(h.releasePortalSeat).toHaveBeenCalledWith('lic-unused'));
  });

  it('release 404 renders the honest inline message inside the modal', async () => {
    h.releasePortalSeat.mockRejectedValue(new ApiError(404, 'no active seat on this license'));
    renderSoftware();
    fireEvent.click(await screen.findByRole('button', { name: 'Give back Figma' }));
    const modal = await screen.findByRole('dialog', { name: 'Give back Figma?' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Give back' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('You no longer have this seat.');
    expect(modal.contains(alert)).toBe(true);
  });

  it('catalogue: free seats line, pending deep-links, ask preset carries license_id + ACCESS', async () => {
    renderSoftware();
    expect(await screen.findByText(/8 seats free now/)).toBeTruthy();
    // fin3/N9: catalogue rows show the human type label, never the raw code.
    expect(screen.getByText(/Subscription, 8 seats free now/)).toBeTruthy();
    expect(screen.getByText(/Per user, no free seats, so it needs approval/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('SUBSCRIPTION');
    expect(screen.getByText(/no free seats, so it needs approval/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Asked for CRM Pro, see progress' }));
    expect(await screen.findByText('requests page')).toBeTruthy();
    cleanup();
    renderSoftware();
    fireEvent.click(await screen.findByRole('button', { name: 'Ask for access to Notion' }));
    expect(await screen.findByDisplayValue('Access to Notion')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send to IT' }));
    await waitFor(() => expect(h.createPortalTicket).toHaveBeenCalled());
    expect(h.createPortalTicket.mock.calls[0][0]).toEqual(
      expect.objectContaining({ license_id: 'lic-free', ticket_type: 'ACCESS', title: 'Access to Notion' }),
    );
  });
});
