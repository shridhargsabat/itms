import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleReports from './ConsoleReports';
import type { RepeatIncident } from '@/api/types';

if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const h = vi.hoisted(() => ({ getRepeatIncidents: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

const FINDINGS: RepeatIncident[] = [
  {
    title: 'Printer jam',
    ticketType: 'INCIDENT',
    count: 3,
    lastAt: '2026-11-20T10:00:00Z',
    assetTag: 'PRN-01',
    assetId: 'asset-1',
    ticketNumbers: ['T-1', 'T-2', 'T-3'],
  },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  h.getRepeatIncidents.mockResolvedValue(FINDINGS);
});

function renderReports() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ConsoleReports />
    </QueryClientProvider>,
  );
}

describe('ConsoleReports', () => {
  it('renders repeat-incident findings with counts, asset tag and ticket numbers', async () => {
    renderReports();
    expect(await screen.findByText('Printer jam')).toBeTruthy();
    expect(screen.getByText('PRN-01')).toBeTruthy();
    expect(screen.getByText('T-1')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    // Planned roadmap stubs preserved from glass (#56).
    expect(screen.getByText('Ticket volume trends')).toBeTruthy();
    expect(screen.getByText('SLA compliance')).toBeTruthy();
  });

  it('look-back filter refetches with the chosen window', async () => {
    renderReports();
    await screen.findByText('Printer jam');
    fireEvent.click(screen.getByRole('button', { name: 'Look back' }));
    fireEvent.click(await screen.findByRole('option', { name: '30 days' }));
    await waitFor(() =>
      expect(h.getRepeatIncidents.mock.calls.some((c) => c[0]?.days === 30 && c[0]?.min_count === 2)).toBe(true));
  });

  it('attaches the CSV download anchor to the document before clicking it', async () => {
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:fake-url'),
      revokeObjectURL: vi.fn(),
    });
    let clickedAnchor: HTMLAnchorElement | null = null;
    let attachedAtClick = false;
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedAnchor = this;
        attachedAtClick = document.body.contains(this);
      });

    renderReports();
    await screen.findByText('Printer jam');
    const exportBtn = await screen.findByRole('button', { name: /export csv/i });
    expect(exportBtn).not.toBeDisabled();
    fireEvent.click(exportBtn);

    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(attachedAtClick).toBe(true);
    expect(clickedAnchor!.getAttribute('href')).toBe('blob:fake-url');
    expect(clickedAnchor!.getAttribute('download')).toBe('repeat-incidents-90d.csv');
    expect(document.body.contains(clickedAnchor!)).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fake-url');
  });

  it('empty state disables export and attempts no download', async () => {
    h.getRepeatIncidents.mockResolvedValue([]);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    renderReports();
    expect(await screen.findByText('No repeat patterns')).toBeTruthy();
    const exportBtn = await screen.findByRole('button', { name: /export csv/i });
    expect(exportBtn).toBeDisabled();
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('error state shows the message with Retry and recovers', async () => {
    h.getRepeatIncidents.mockRejectedValueOnce(new Error('boom-reports'));
    renderReports();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-reports');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Printer jam')).toBeTruthy();
  });
});
