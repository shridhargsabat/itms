import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusDashboard from './OpusDashboard';
import { mockIntersectionObserver, setMotionMode } from '@/motion/testing';
import type { DashboardMetrics, InsightsOverviewResponse } from '@/api/types';

let restoreIO: (() => void) | null = null;
let restoreRaf: (() => void) | null = null;

/**
 * Deterministic rAF for AnimatedNumber tests: jsdom frame timestamps lag
 * performance.now() under load, which makes count-up frames transiently
 * overshoot negative and the wait for final text load-sensitive. Capture
 * callbacks instead and flush one frame past the duration on demand.
 */
function stubRaf(): { flush: () => void } {
  const origR = window.requestAnimationFrame;
  const origC = window.cancelAnimationFrame;
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0;
  window.requestAnimationFrame = (cb) => {
    const i = ++id;
    pending.set(i, cb);
    return i;
  };
  window.cancelAnimationFrame = (i) => {
    pending.delete(i);
  };
  restoreRaf = () => {
    window.requestAnimationFrame = origR;
    window.cancelAnimationFrame = origC;
  };
  return {
    flush() {
      const cbs = [...pending.values()];
      pending.clear();
      const ts = performance.now() + 5000;
      for (const cb of cbs) cb(ts);
    },
  };
}

// jsdom lacks ResizeObserver; the Lines chart measures its plot with one.
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe() {
      this.cb([{ contentRect: { width: 600 } }] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

afterEach(() => {
  cleanup();
  setMotionMode('off');
  restoreIO?.();
  restoreIO = null;
  restoreRaf?.();
  restoreRaf = null;
  vi.restoreAllMocks();
});

const { mockOverview, mockMetrics } = vi.hoisted(() => ({
  mockOverview: vi.fn(),
  mockMetrics: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getInsightsOverview: (...a: unknown[]) => mockOverview(...a),
    getDashboardMetrics: (...a: unknown[]) => mockMetrics(...a),
  };
});

function commitments(totals: Array<[number, number]>): InsightsOverviewResponse['commitments'] {
  const months: string[] = [];
  let y = 2026;
  let mo = 12;
  for (let i = 0; i < 12; i++) {
    months.push(`${y}-${String(mo).padStart(2, '0')}`);
    mo++;
    if (mo > 12) {
      mo = 1;
      y++;
    }
  }
  return months.map((month, i) => {
    const [devices, software] = totals[i] ?? [0, 0];
    return { month, devices, software, total: devices + software };
  });
}

const OVERVIEW_28: InsightsOverviewResponse = {
  tickets_daily: [
    { date: '2026-12-21', opened: 3, solved: 1 },
    { date: '2026-12-22', opened: 5, solved: 4 },
    { date: '2026-12-23', opened: 2, solved: 2 },
    // Saturday 2026-12-26: weekend rows count toward the KPI totals
    // (the audit case — Reports counted this ticket, Dashboard didn't).
    { date: '2026-12-26', opened: 1, solved: 1 },
  ],
  warranty_cover: { covered: 6, ending_soon: 2, expired: 2 },
  tickets_by_type: [
    { key: 'INCIDENT', count: 6 },
    { key: 'SERVICE_REQUEST', count: 4 },
  ],
  open_by_agent: [
    { agent_id: 'a1', name: 'Ada Agent', count: 5 },
    { agent_id: 'a2', name: 'Ben Agent', count: 3 },
  ],
  software_by_department: [
    { department: 'IT', yearly_cost: 12400 },
    { department: 'Finance', yearly_cost: 3600 },
  ],
  commitments: commitments([
    [2000, 1000],
    [0, 6000],
  ]),
  generated_at: '2026-12-25T00:00:00Z',
};

const OVERVIEW_7: InsightsOverviewResponse = {
  ...OVERVIEW_28,
  tickets_daily: [{ date: '2026-12-23', opened: 4, solved: 2 }],
};

const METRICS: DashboardMetrics = {
  overdue_tickets: 2,
  asset_count: 12,
  open_tickets: 7,
  high_priority_count: 3,
  in_stock_count: 4,
  // Backend definition: ASSIGNED only (5). The old client derivation
  // (all except RETIRED) would render 10 from the buckets below.
  devices_in_service: 5,
  warranty_alerts_count: 2,
  onboarding_overdue: 0,
  open_requests: 0,
  license_alerts: 0,
  tickets_by_priority: [{ key: 'OPEN', count: 7 }],
  assets_by_status: [
    { key: 'IN_STOCK', count: 4 },
    { key: 'ASSIGNED', count: 5 },
    { key: 'MAINTENANCE', count: 1 },
    { key: 'RETIRED', count: 2 },
  ],
};

const EMPTY_OVERVIEW: InsightsOverviewResponse = {
  tickets_daily: [],
  warranty_cover: { covered: 0, ending_soon: 0, expired: 0 },
  tickets_by_type: [],
  open_by_agent: [],
  software_by_department: [],
  commitments: commitments([]),
  generated_at: '2026-12-25T00:00:00Z',
};

function renderDash(withTicketsRoute = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/analytics']}>
        {withTicketsRoute ? (
          <Routes>
            <Route path="/analytics" element={<OpusDashboard />} />
            <Route path="/tickets" element={<div>tickets landing</div>} />
          </Routes>
        ) : (
          <OpusDashboard />
        )}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockOverview.mockImplementation(async (days: number) => (days === 7 ? OVERVIEW_7 : OVERVIEW_28));
  mockMetrics.mockResolvedValue(METRICS);
});

describe('OpusDashboard', () => {
  it('renders the five real figures and every chart card from the overview + metrics', async () => {
    renderDash();
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy();
    // Figures mapped onto real fields.
    expect(await screen.findByText('Open tickets')).toBeTruthy();
    expect(screen.getByText('2 overdue now')).toBeTruthy();
    expect(screen.getByText('Tickets solved')).toBeTruthy();
    expect(screen.getByText('11 opened')).toBeTruthy();
    expect(screen.getByText('High-priority tickets')).toBeTruthy();
    expect(screen.getByText('across all statuses')).toBeTruthy();
    expect(screen.getByText('Devices in service')).toBeTruthy();
    // Value is the backend devices_in_service (5), not 10 (all-but-RETIRED).
    expect(
      screen.getByRole('button', { name: /Devices in service/ }).textContent,
    ).toContain('5');
    expect(screen.getByText('2 out of cover')).toBeTruthy();
    expect(screen.getByText('Software cost')).toBeTruthy();
    expect(screen.getByText('₹16,000')).toBeTruthy();
    expect(screen.getByText('2 departments spending')).toBeTruthy();
    // Cards + chart labels.
    expect(screen.getByRole('heading', { name: 'Tickets opened and solved' })).toBeTruthy();
    expect(screen.getByRole('img', { name: /tickets opened and solved per day/i })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Warranty cover' })).toBeTruthy();
    expect(screen.getByRole('img', { name: /Covered: 6, Ends within 90 days: 2, Out of cover: 2/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'What people ask about' })).toBeTruthy();
    expect(screen.getByText('Incident')).toBeTruthy();
    expect(screen.getByText('Service Request')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Open tickets by agent' })).toBeTruthy();
    expect(screen.getByText('Ada Agent')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Software cost by department' })).toBeTruthy();
    expect(screen.getByText('₹12,400')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '₹9,000 to plan for over 12 months' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Dec: ₹3\.0K\. Devices ₹2,000, renewals ₹1,000/ })).toBeTruthy();
    // Default period is Last 28 days → days=28 query.
    expect(mockOverview).toHaveBeenCalledWith(28);
  });

  it('warranty donut: out of cover paints the danger tone, never the calmer teal/ember (audit #25)', async () => {
    renderDash();
    const donut = await screen.findByRole('img', { name: /Covered: 6, Ends within 90 days: 2, Out of cover: 2/ });
    const strokeByPart = new Map(
      [...donut.querySelectorAll('circle')].map((c) => [
        c.querySelector('title')?.textContent ?? '',
        c.getAttribute('stroke') ?? '',
      ]),
    );
    expect(strokeByPart.get('Covered: 6')).toBe('var(--op-s1)');
    expect(strokeByPart.get('Ends within 90 days: 2')).toBe('var(--op-s2)');
    // The worse state must look the worst: danger red, not teal --op-s3.
    expect(strokeByPart.get('Out of cover: 2')).toBe('var(--op-bad)');
  });

  it('period switch refetches the overview with days=7', async () => {
    renderDash();
    expect(await screen.findByText('11 opened')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Last 7 days' }));
    expect(await screen.findByText('4 opened')).toBeTruthy();
    expect(mockOverview).toHaveBeenCalledWith(7);
    expect(screen.getByRole('button', { name: 'Last 7 days' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('agent bars navigate to /tickets', async () => {
    renderDash(true);
    const row = await screen.findByRole('button', { name: /Ada Agent/ });
    fireEvent.click(row);
    expect(await screen.findByText('tickets landing')).toBeTruthy();
  });

  it('error state: inline role=alert with retry inside the page', async () => {
    mockOverview.mockRejectedValueOnce(new Error('boom'));
    renderDash();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/couldn’t load/i);
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('11 opened')).toBeTruthy();
  });

  it('empty state when the overview carries no activity', async () => {
    mockOverview.mockResolvedValue(EMPTY_OVERVIEW);
    mockMetrics.mockResolvedValue({ ...METRICS, open_tickets: 0, overdue_tickets: 0, high_priority_count: 0, assets_by_status: [] });
    renderDash();
    expect(await screen.findByText(/No dashboard data yet/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Tickets opened and solved')).toBeNull());
  });

  it('partial zero state: warranty ring keeps its track with a no-data centre, 12-month plan collapses to a compact message', async () => {
    mockOverview.mockResolvedValue({
      ...OVERVIEW_28,
      warranty_cover: { covered: 0, ending_soon: 0, expired: 0 },
      commitments: commitments([]),
    });
    const { container } = renderDash();
    // KPI tiles stay clean and other charts keep their data.
    expect(await screen.findByText('Open tickets')).toBeTruthy();
    expect(screen.getByText('₹16,000')).toBeTruthy();
    // Warranty: neutral track ring + explicit no-data centre, no floating 0%.
    expect(container.querySelector('.op-donut-track')).toBeTruthy();
    expect(screen.getByText('no data')).toBeTruthy();
    expect(screen.queryByText('0%')).toBeNull();
    // 12-month plan: compact message instead of a tall blank plot.
    expect(screen.getByText('Nothing to plan for in the next 12 months yet.')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Costs by month' })).toBeNull();
    expect(screen.getByRole('heading', { name: '₹0 to plan for over 12 months' })).toBeTruthy();
  });

  it('full motion: KPI count-up ends on exact API text, tiles lift via Pressable, cards reveal on scroll', async () => {
    setMotionMode('full');
    restoreIO = mockIntersectionObserver();
    const raf = stubRaf();
    renderDash();
    expect(await screen.findByText('Open tickets')).toBeTruthy();
    raf.flush();
    const numberTexts = () => [...document.querySelectorAll('[data-mo-number]')].map((el) => el.textContent);
    expect(numberTexts()).toEqual(['7', '8', '3', '5', '₹16,000']);
    // AnimatedNumber covers solved=8 (1+4+2+1) and money formatted ₹16,000.
    const tiles = [...document.querySelectorAll('[data-mo-press]')];
    expect(tiles).toHaveLength(5);
    expect(tiles.every((t) => t.hasAttribute('data-mo-lift'))).toBe(true);
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(5);
    // Six chart cards reveal via the shared observer (mocked intersecting).
    const cards = [...document.querySelectorAll('[data-mo-reveal]')];
    expect(cards).toHaveLength(6);
    await waitFor(() =>
      expect(cards.every((c) => c.getAttribute('data-mo-state') === 'revealed')).toBe(true),
    );
    // Drawn paths stay within the 6-path cap: Lines 2 series + Donut 3 segments.
    const drawn =
      document.querySelectorAll('.mo-draw-path').length + document.querySelectorAll('.mo-ring-seg').length;
    expect(drawn).toBe(5);
    expect(drawn).toBeLessThanOrEqual(6);
    // Period Choice carries the sliding pill (wired in Choice via useSlidingIndicator).
    const group = screen.getByRole('group', { name: 'Ticket period' });
    expect(group.querySelector('[data-mo-indicator]')).not.toBeNull();
  });

  it('full motion: fractional software-cost total settles on the exact API text (₹16,000.5, never ₹16,001)', async () => {
    setMotionMode('full');
    restoreIO = mockIntersectionObserver();
    const raf = stubRaf();
    mockOverview.mockResolvedValue({
      ...OVERVIEW_28,
      software_by_department: [
        { department: 'IT', yearly_cost: 12400.5 },
        { department: 'Finance', yearly_cost: 3600 },
      ],
    });
    renderDash();
    expect(await screen.findByText('Open tickets')).toBeTruthy();
    raf.flush();
    const numberTexts = [...document.querySelectorAll('[data-mo-number]')].map((el) => el.textContent);
    expect(numberTexts).toEqual(['7', '8', '3', '5', '₹16,000.5']);
    expect(screen.queryByText('₹16,001')).toBeNull();
  });

  it('full motion: hero mounts once — pending→success keeps the same PageReveal node (no entrance replay on first data paint)', async () => {
    setMotionMode('full');
    restoreIO = mockIntersectionObserver();
    const raf = stubRaf();
    let resolveOverview!: (v: InsightsOverviewResponse) => void;
    mockOverview.mockImplementationOnce(
      () =>
        new Promise<InsightsOverviewResponse>((resolve) => {
          resolveOverview = resolve;
        }),
    );
    renderDash();
    // Cold pending paint: the hero is already mounted under the skeleton text.
    const headPending = document.querySelector('[data-mo-page-reveal]');
    expect(headPending).not.toBeNull();
    expect(screen.getByText(/Loading the dashboard/)).toBeTruthy();
    resolveOverview(OVERVIEW_28);
    expect(await screen.findByText('Open tickets')).toBeTruthy();
    // Same DOM node across the pending→success transition: React did not
    // remount PageReveal, so its CSS entrance cannot replay on data arrival.
    expect(document.querySelector('[data-mo-page-reveal]')).toBe(headPending);
    // …and the See-reports tool joins the same (non-remounted) header.
    expect(screen.getByRole('button', { name: /See reports/ })).toBeTruthy();
    // Period change likewise keeps the node (no replay); count still updates.
    fireEvent.click(screen.getByRole('button', { name: 'Last 7 days' }));
    expect(await screen.findByText('4 opened')).toBeTruthy();
    expect(document.querySelector('[data-mo-page-reveal]')).toBe(headPending);
    raf.flush();
    expect([...document.querySelectorAll('[data-mo-number]')].map((el) => el.textContent)).toEqual([
      '7',
      '2',
      '3',
      '5',
      '₹16,000',
    ]);
  });

  it('full motion: changing period does not replay the page entrance (same nodes, still revealed)', async () => {
    setMotionMode('full');
    restoreIO = mockIntersectionObserver();
    const raf = stubRaf();
    renderDash();
    expect(await screen.findByText('11 opened')).toBeTruthy();
    const headBefore = document.querySelector('[data-mo-page-reveal]');
    const figuresBefore = document.querySelector('.op-figures');
    const cardBefore = document.querySelector('[data-mo-reveal]');
    const numberBefore = document.querySelector('[data-mo-number]');
    await waitFor(() => expect(cardBefore?.getAttribute('data-mo-state')).toBe('revealed'));
    fireEvent.click(screen.getByRole('button', { name: 'Last 7 days' }));
    expect(await screen.findByText('4 opened')).toBeTruthy();
    // Same DOM nodes: no remount, so no entrance replay on refetch.
    expect(document.querySelector('[data-mo-page-reveal]')).toBe(headBefore);
    expect(document.querySelector('.op-figures')).toBe(figuresBefore);
    expect(document.querySelector('[data-mo-reveal]')).toBe(cardBefore);
    expect(cardBefore?.getAttribute('data-mo-state')).toBe('revealed');
    expect(document.querySelector('[data-mo-number]')).toBe(numberBefore);
    // …while the count itself updates to the new period's exact value.
    raf.flush();
    expect([...document.querySelectorAll('[data-mo-number]')].map((el) => el.textContent)).toEqual([
      '7',
      '2',
      '3',
      '5',
      '₹16,000',
    ]);
  });

  it('reduced motion: no stagger/reveal entrances, KPI text exact, content present', async () => {
    setMotionMode('reduced');
    restoreIO = mockIntersectionObserver();
    renderDash();
    expect(await screen.findByText('Open tickets')).toBeTruthy();
    expect([...document.querySelectorAll('[data-mo-number]')].map((el) => el.textContent)).toEqual([
      '7',
      '8',
      '3',
      '5',
      '₹16,000',
    ]);
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    const cards = [...document.querySelectorAll('[data-mo-reveal]')];
    expect(cards).toHaveLength(6);
    expect(cards.every((c) => c.getAttribute('data-mo-state') === 'static')).toBe(true);
    expect(screen.getByRole('heading', { name: 'Tickets opened and solved' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeTruthy();
  });

  it('source pin: no motion/react import, bespoke keyframes, transitions or raw ms in the view', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/opus/OpusDashboard.tsx'), 'utf8');
    expect(src).not.toMatch(/motion\/react/);
    expect(src).not.toMatch(/@keyframes/);
    expect(src).not.toMatch(/animate-\[/);
    expect(src).not.toMatch(/transition:/);
    expect(src).not.toMatch(/\b\d+ms\b/);
    expect(src).toContain("from '@/motion'");
    expect(src).not.toContain('key={period}');
    expect(src).not.toContain('key={days}');
  });
});
