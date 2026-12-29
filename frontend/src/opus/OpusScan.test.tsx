import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusScan, { isOfflineError, loadOutbox } from './OpusScan';
import type { QrScanResult } from '@/api/types';
import { setMotionMode } from '@/motion/testing';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  setMotionMode('off');
  // Remove any getUserMedia stub installed by a test.
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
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
      <OpusScan />
    </QueryClientProvider>,
  );
}

async function submitManual(tag: string) {
  fireEvent.change(screen.getByPlaceholderText(/AST-0012/), { target: { value: tag } });
  fireEvent.click(screen.getByRole('button', { name: 'Enter' }));
}

describe('OpusScan camera states', () => {
  it('shows the camera-off state with Enable Camera when getUserMedia is unavailable, manual lookup still usable', async () => {
    renderScan();
    expect(await screen.findByText('Camera is off')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Enable Camera' })).toBeTruthy();
    const err = await screen.findByText(/Camera unavailable — use Manual tag lookup/);
    expect(err.textContent).not.toContain('below');
    await submitManual('AST-0001');
    expect(await screen.findByText(/Audit logged — AST-0001/)).toBeTruthy();
  });

  it('unmount cancels the rAF loop and stops camera tracks', async () => {
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });
    // jsdom has no HTMLMediaElement.play implementation — stub it.
    window.HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame');
    const { unmount } = renderScan();
    await waitFor(() => expect(screen.queryByText('Camera is off')).toBeNull());
    unmount();
    expect(cancelSpy).toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
  });
});

describe('OpusScan manual lookup', () => {
  it('records a successful manual scan and persists the run tally', async () => {
    renderScan();
    await submitManual('AST-0001');
    expect(await screen.findByText(/Audit logged — AST-0001/)).toBeTruthy();
    const run = JSON.parse(localStorage.getItem('itms-audit-run') ?? 'null');
    expect(run.found.map((f: { tag: string }) => f.tag)).toContain('AST-0001');
    expect(screen.getByText('Recently scanned')).toBeTruthy();
    expect(screen.getByText('Test laptop')).toBeTruthy();
  });

  it('shows a no-match flash when the tag resolves to nothing', async () => {
    listImpl = () => Promise.resolve({ items: [], total: 0 });
    renderScan();
    await submitManual('AST-9999');
    expect(await screen.findByText('No asset found for "AST-9999"')).toBeTruthy();
    expect(loadOutbox()).toHaveLength(0);
  });

  it('surfaces lookup failures in the result flash without queueing', async () => {
    listImpl = () => Promise.reject(new Error('HTTP 500'));
    renderScan();
    await submitManual('AST-0001');
    expect(await screen.findByText('Lookup failed — HTTP 500')).toBeTruthy();
    expect(loadOutbox()).toHaveLength(0);
    expect(screen.queryByText(/waiting to sync/)).toBeNull();
  });

  it('shows a pending state on Enter while the lookup is in flight and ignores a second submit', async () => {
    let release!: (v: { items: typeof HIT[]; total: number }) => void;
    listImpl = () => new Promise((res) => { release = res; });
    renderScan();
    fireEvent.change(screen.getByPlaceholderText(/AST-0012/), { target: { value: 'AST-0001' } });
    const btn = screen.getByRole('button', { name: 'Enter' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    const pending = await screen.findByRole('button', { name: 'Enter' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByLabelText('Manual tag lookup')).toBeDisabled();
    expect(listCalls).toBe(1);
    release({ items: [HIT], total: 1 });
    expect(await screen.findByText(/Audit logged — AST-0001/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Enter' })).not.toBeDisabled();
  });
});

describe('OpusScan offline outbox (R3-FE-02)', () => {
  it('queues failed scans to the outbox with a pending count', async () => {
    scanImpl = () => Promise.reject(new TypeError('Failed to fetch'));
    renderScan();
    await submitManual('AST-0001');
    expect(await screen.findByText(/recorded locally, will sync \(1 pending\)/)).toBeTruthy();
    const box = loadOutbox();
    expect(box).toHaveLength(1);
    expect(box[0].id).toBe('asset-1');
    expect(box[0].tag).toBe('AST-0001');
    expect(screen.getByText(/1 scan waiting to sync/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /sync now/i })).toBeTruthy();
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

  it('the online event flushes queued scans after reconnect', async () => {
    scanImpl = () => Promise.reject(new TypeError('Failed to fetch'));
    renderScan();
    await submitManual('AST-0001');
    await screen.findByText(/1 pending/);
    scanImpl = () => Promise.resolve(SCAN_OK);
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(loadOutbox()).toHaveLength(0));
  });

  it('Sync now flushes queued scans after reconnect', async () => {
    scanImpl = () => Promise.reject(new TypeError('Failed to fetch'));
    renderScan();
    await submitManual('AST-0001');
    await screen.findByText(/1 pending/);
    scanImpl = () => Promise.resolve(SCAN_OK);
    fireEvent.click(screen.getByRole('button', { name: /sync now/i }));
    await waitFor(() => expect(loadOutbox()).toHaveLength(0));
    expect(await screen.findByText(/Audit logged — AST-0001/i)).toBeTruthy();
    expect(screen.queryByText(/waiting to sync/)).toBeNull();
  });

  it('shows non-offline errors without queueing', async () => {
    scanImpl = () => Promise.reject(new Error('HTTP 500'));
    renderScan();
    await submitManual('AST-0001');
    expect(await screen.findByText('HTTP 500')).toBeTruthy();
    expect(loadOutbox()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /sync now/i })).toBeNull();
  });

  it('loadOutbox tolerates corrupt storage and isOfflineError classifies failures', () => {
    localStorage.setItem('itms-audit-outbox', 'not-json{{{');
    expect(loadOutbox()).toEqual([]);
    localStorage.setItem('itms-audit-outbox', '{"not":"an array"}');
    expect(loadOutbox()).toEqual([]);
    expect(isOfflineError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isOfflineError(new Error('HTTP 500'))).toBe(false);
  });
});

describe('OpusScan audit run reconciliation', () => {
  it('ends a run with found/expected/missing stats and lists non-target recent scans', async () => {
    localStorage.setItem('itms-audit-targets', JSON.stringify([
      { id: 'asset-1', tag: 'AST-0001', name: 'Test laptop' },
      { id: 'asset-2', tag: 'AST-0002', name: 'Dock' },
      { id: 'asset-3', tag: 'AST-0003', name: 'Monitor' },
    ]));
    localStorage.setItem('itms-audit-run', JSON.stringify({
      startedAt: new Date().toISOString(),
      found: [
        { tag: 'AST-0001', name: 'Test laptop', at: new Date().toISOString() },
        { tag: 'AST-9999', name: 'Other device', at: new Date().toISOString() },
      ],
    }));
    renderScan();
    expect(await screen.findByText('Other device')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /End run & see result/ }));
    expect(screen.getByText('67%')).toBeTruthy();
    expect(screen.getByText(/of 3 expected/)).toBeTruthy();
    expect(screen.getByText(/missing \(investigate ghosts\)/)).toBeTruthy();
  });

  it('shows the no-targets empty state when no run was picked on Labels', async () => {
    renderScan();
    expect(await screen.findByText('No targets picked')).toBeTruthy();
  });
});

describe('OpusScan motion adoption (C10)', () => {
  it('C10: full mode pops the result flash and draws the found tick', async () => {
    setMotionMode('full');
    renderScan();
    await submitManual('AST-0001');
    expect(await screen.findByText(/Audit logged — AST-0001/)).toBeTruthy();
    const flash = document.querySelector('.op-scan-flash.ok')!;
    expect(flash).toHaveClass('mo-pop');
    const tickPolyline = flash.querySelector('[data-mo-draw] polyline');
    expect(tickPolyline).not.toBeNull();
    expect(tickPolyline).toHaveClass('mo-draw-path');
    expect(tickPolyline).toHaveAttribute('points', '18,54 42,76 84,28');
  });

  it('C10: reduced mode shows the flash + static tick with no pop/draw, tally text final', async () => {
    setMotionMode('reduced');
    localStorage.setItem('itms-audit-targets', JSON.stringify([
      { id: 'asset-1', tag: 'AST-0001', name: 'Test laptop' },
      { id: 'asset-2', tag: 'AST-0002', name: 'Dock' },
      { id: 'asset-3', tag: 'AST-0003', name: 'Monitor' },
    ]));
    localStorage.setItem('itms-audit-run', JSON.stringify({
      startedAt: new Date().toISOString(),
      found: [
        { tag: 'AST-0001', name: 'Test laptop', at: new Date().toISOString() },
        { tag: 'AST-9999', name: 'Other device', at: new Date().toISOString() },
      ],
    }));
    renderScan();
    await submitManual('AST-0001');
    expect(await screen.findByText(/Audit logged — AST-0001/)).toBeTruthy();
    const flash = document.querySelector('.op-scan-flash.ok')!;
    expect(flash).not.toHaveClass('mo-pop');
    const tickPolyline = flash.querySelector('[data-mo-draw] polyline');
    expect(tickPolyline).not.toBeNull();
    expect(tickPolyline).not.toHaveClass('mo-draw-path');
    // Found target row carries the same static tick in reduced mode.
    const targetRow = document.querySelector('.op-scan-target')!;
    expect(targetRow.querySelector('[data-mo-draw] polyline')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /End run & see result/ }));
    const numbers = [...document.querySelectorAll('[data-mo-number]')].map((el) => el.textContent);
    expect(numbers).toEqual(['67%', '2', '1']);
    expect(screen.getByText('67%')).toBeTruthy();
  });

  it('C10: full mode wires tally AnimatedNumbers (presence; final text pinned in reduced/off)', async () => {
    setMotionMode('full');
    localStorage.setItem('itms-audit-targets', JSON.stringify([
      { id: 'asset-1', tag: 'AST-0001', name: 'Test laptop' },
    ]));
    localStorage.setItem('itms-audit-run', JSON.stringify({
      startedAt: new Date().toISOString(),
      found: [{ tag: 'AST-0001', name: 'Test laptop', at: new Date().toISOString() }],
    }));
    renderScan();
    expect(await screen.findAllByText('Test laptop')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /End run & see result/ }));
    expect(document.querySelectorAll('[data-mo-number]')).toHaveLength(3);
  });
});
