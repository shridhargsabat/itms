import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Scan, { isOfflineError, loadOutbox } from './Scan';
import type { QrScanResult } from '@/api/types';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const HIT = {
  id: 'asset-1',
  asset_tag: 'AST-0001',
  name: 'Test laptop',
  serial_number: 'SN1',
};
const SCAN_OK: QrScanResult = {
  asset_tag: 'AST-0001',
  name: 'Test laptop',
  status: 'IN_STOCK',
  serial_number: 'SN1',
};

let scanImpl: (id: string) => Promise<QrScanResult> = () => Promise.resolve(SCAN_OK);
// R3-FE-35 (#285): configurable lookup mock — default mirrors the old
// always-hit stub so the R3-FE-02 outbox tests below are untouched.
let listImpl: () => Promise<{ items: typeof HIT[]; total: number }> = () =>
  Promise.resolve({ items: [HIT], total: 1 });
let listCalls = 0;
beforeEach(() => {
  scanImpl = () => Promise.resolve(SCAN_OK);
  listImpl = () => Promise.resolve({ items: [HIT], total: 1 });
  listCalls = 0;
});

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listAssets: () => { listCalls += 1; return listImpl(); },
    scanAudit: (id: string) => scanImpl(id),
  };
});

function renderScan() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}
    >
      <Scan />
    </QueryClientProvider>,
  );
}

async function submitManual(tag: string) {
  fireEvent.change(screen.getByPlaceholderText(/AST-0012/), { target: { value: tag } });
  fireEvent.click(screen.getByRole('button', { name: 'Enter' }));
}

describe('Scan offline outbox (R3-FE-02)', () => {
  it('queues failed scans to the outbox with a pending count', async () => {
    scanImpl = () => Promise.reject(new TypeError('Failed to fetch'));
    renderScan();
    await submitManual('AST-0001');
    expect(await screen.findByText(/recorded locally, will sync \(1 pending\)/)).toBeInTheDocument();
    const box = loadOutbox();
    expect(box).toHaveLength(1);
    expect(box[0].id).toBe('asset-1');
    expect(box[0].tag).toBe('AST-0001');
    expect(screen.getByText(/1 scan waiting to sync/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sync now/i })).toBeInTheDocument();
  });

  it('dedupes repeat offline scans of the same asset', async () => {
    scanImpl = () => Promise.reject(new TypeError('Failed to fetch'));
    renderScan();
    await submitManual('AST-0001');
    await screen.findByText(/1 pending/);
    await submitManual('AST-0001');
    await waitFor(() => expect(loadOutbox()).toHaveLength(1));
  });

  it('flushes the outbox on mount and records the tally', async () => {
    localStorage.setItem(
      'itms-audit-outbox',
      JSON.stringify([{ id: 'asset-1', tag: 'AST-0001', at: new Date().toISOString() }]),
    );
    renderScan();
    await waitFor(() => expect(loadOutbox()).toHaveLength(0));
    const run = JSON.parse(localStorage.getItem('itms-audit-run') ?? 'null');
    expect(run.found.map((f: { tag: string }) => f.tag)).toContain('AST-0001');
  });

  it('Sync now flushes queued scans after reconnect', async () => {
    scanImpl = () => Promise.reject(new TypeError('Failed to fetch'));
    renderScan();
    await submitManual('AST-0001');
    await screen.findByText(/1 pending/);
    scanImpl = () => Promise.resolve(SCAN_OK);
    fireEvent.click(screen.getByRole('button', { name: /sync now/i }));
    await waitFor(() => expect(loadOutbox()).toHaveLength(0));
    expect(await screen.findByText(/audit logged — AST-0001/i)).toBeInTheDocument();
    expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument();
  });

  it('shows non-offline errors without queueing', async () => {
    scanImpl = () => Promise.reject(new Error('HTTP 500'));
    renderScan();
    await submitManual('AST-0001');
    expect(await screen.findByText('HTTP 500')).toBeInTheDocument();
    expect(loadOutbox()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /sync now/i })).not.toBeInTheDocument();
  });

  it('loadOutbox tolerates corrupt storage', () => {
    localStorage.setItem('itms-audit-outbox', 'not-json{{{');
    expect(loadOutbox()).toEqual([]);
    localStorage.setItem('itms-audit-outbox', '{"not":"an array"}');
    expect(loadOutbox()).toEqual([]);
  });

  it('isOfflineError classifies fetch failures and offline state', () => {
    expect(isOfflineError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isOfflineError(new Error('HTTP 500'))).toBe(false);
    const orig = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      expect(isOfflineError(new Error('anything'))).toBe(true);
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: orig, configurable: true });
    }
  });
});

describe('Scan manual lookup errors (R3-FE-35 / #285)', () => {
  it('surfaces lookup failures in the result flash without queueing', async () => {
    listImpl = () => Promise.reject(new Error('HTTP 500'));
    renderScan();
    await submitManual('AST-0001');
    expect(await screen.findByText('Lookup failed — HTTP 500')).toBeInTheDocument();
    expect(loadOutbox()).toHaveLength(0);
    expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument();
  });

  it('shows a loading state on Enter while the lookup is in flight', async () => {
    let release!: (v: { items: typeof HIT[]; total: number }) => void;
    listImpl = () => new Promise((res) => { release = res; });
    renderScan();
    fireEvent.change(screen.getByPlaceholderText(/AST-0012/), { target: { value: 'AST-0001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enter' }));
    const pending = await screen.findByRole('button', { name: 'Enter' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');
    release({ items: [HIT], total: 1 });
    expect(await screen.findByText(/audit logged — AST-0001/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enter' })).not.toBeDisabled();
  });

  it('shows a no-match flash when the tag resolves to nothing', async () => {
    listImpl = () => Promise.resolve({ items: [], total: 0 });
    renderScan();
    await submitManual('AST-9999');
    expect(await screen.findByText('No asset found for "AST-9999"')).toBeInTheDocument();
    expect(loadOutbox()).toHaveLength(0);
  });

  it('ignores a second submit while a lookup is pending', async () => {
    let release!: (v: { items: typeof HIT[]; total: number }) => void;
    listImpl = () => new Promise((res) => { release = res; });
    renderScan();
    fireEvent.change(screen.getByPlaceholderText(/AST-0012/), { target: { value: 'AST-0001' } });
    const btn = screen.getByRole('button', { name: 'Enter' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(listCalls).toBe(1);
    release({ items: [HIT], total: 1 });
    expect(await screen.findByText(/audit logged — AST-0001/i)).toBeInTheDocument();
  });
});
