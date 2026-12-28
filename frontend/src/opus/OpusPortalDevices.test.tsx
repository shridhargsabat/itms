import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusPortalDevices from './OpusPortalDevices';
import OpusPortalCover from './OpusPortalCover';
import type { Asset } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

const h = vi.hoisted(() => ({ getPortalAssets: vi.fn(), createPortalTicket: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function asset(over: Partial<Asset> & Pick<Asset, 'id'>): Asset {
  return {
    asset_tag: over.id.toUpperCase(), name: `Device ${over.id}`, category: 'LAPTOP', serial_number: 'SN',
    status: 'ASSIGNED', assigned_to_user_id: 'u1', assigned_user_name: 'Ada', specs: {},
    purchase_date: null, warranty_expiry: '2030-01-01', unit_cost: null, expected_eol: '2031-01-01',
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...over,
  };
}

const past = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
const future = new Date(Date.now() + 400 * 86_400_000).toISOString().slice(0, 10);
const soonEol = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

function renderEl(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'ada@x.com', name: 'Ada', role: 'EMPLOYEE', department: 'IT' }));
  h.createPortalTicket.mockResolvedValue({ id: 't-new' });
});

describe('OpusPortalDevices', () => {
  it('shows tag/serial, omits replacement line when eol null, report preset carries asset_id', async () => {
    h.getPortalAssets.mockResolvedValue([
      asset({ id: 'a1', asset_tag: 'LAP-9', serial_number: null, expected_eol: null, category: 'LAPTOP' }),
    ]);
    renderEl(<OpusPortalDevices />);
    expect(await screen.findByText('Device a1')).toBeTruthy();
    expect(screen.getByText(/Asset tag LAP-9/)).toBeTruthy();
    expect(screen.getByText(/Serial —/)).toBeTruthy();
    expect(screen.queryByText(/Due for replacement/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
    const subject = await screen.findByDisplayValue('Problem with my laptop');
    expect(subject).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send to IT' }));
    await waitFor(() => expect(h.createPortalTicket).toHaveBeenCalled());
    expect(h.createPortalTicket.mock.calls[0][0]).toEqual(
      expect.objectContaining({ asset_id: 'a1', title: 'Problem with my laptop', ticket_type: 'INCIDENT' }),
    );
  });

  it('empty state', async () => {
    h.getPortalAssets.mockResolvedValue([]);
    renderEl(<OpusPortalDevices />);
    expect(await screen.findByText('No devices yet')).toBeTruthy();
    expect(screen.getByText('Devices IT has assigned to you will appear here.')).toBeTruthy();
  });
});

describe('OpusPortalCover', () => {
  it('expired line + replacement CTA when eol within 180d; covered line + repair CTA otherwise; null cover honest', async () => {
    h.getPortalAssets.mockResolvedValue([
      asset({ id: 'a1', name: 'Old laptop', warranty_expiry: past, expected_eol: soonEol }),
      asset({ id: 'a2', name: 'New laptop', warranty_expiry: future, expected_eol: future }),
      asset({ id: 'a3', name: 'Mystery box', warranty_expiry: null, expected_eol: null }),
    ]);
    renderEl(<OpusPortalCover />);
    expect(await screen.findByText(/Cover ended on/)).toBeTruthy();
    expect(screen.getByText(/Still tell us if it breaks/)).toBeTruthy();
    expect(screen.getByText(/The supplier repairs it until/)).toBeTruthy();
    expect(screen.getByText('We do not have a cover date for this device yet.')).toBeTruthy();
    expect(screen.getByText('No cover date')).toBeTruthy();
    const buttons = screen.getAllByRole('button');
    expect(buttons.find((b) => b.textContent === 'Ask for a replacement')).toBeTruthy();
    expect(buttons.filter((b) => b.textContent === 'Book a repair')).toHaveLength(2);
    fireEvent.click(buttons.find((b) => b.textContent === 'Ask for a replacement') as HTMLElement);
    expect(await screen.findByDisplayValue('Replace my laptop')).toBeTruthy();
  });
});
