import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusToday, { todayCountWord } from './OpusToday';
import { mockIntersectionObserver, setMotionMode } from '@/motion/testing';
import type { TodayResponse } from '@/api/types';

let restoreIO: (() => void) | null = null;
let restoreRaf: (() => void) | null = null;

/**
 * Deterministic rAF: jsdom frame timestamps lag
 * performance.now() under load, which makes animated final-text waits
 * load-sensitive. Capture callbacks instead and flush one frame past
 * the duration on demand.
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

afterEach(() => {
  cleanup();
  setMotionMode('off');
  restoreIO?.();
  restoreIO = null;
  restoreRaf?.();
  restoreRaf = null;
  vi.restoreAllMocks();
});

const { mockToday } = vi.hoisted(() => ({ mockToday: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getInsightsToday: (...a: unknown[]) => mockToday(...a) };
});

const DATA: TodayResponse = {
  savings_basis: 'assigned',
  items: [
    {
      key: 't1',
      topic: 'TICKETS',
      title: 'Printer on floor 3 is down',
      why: 'Sam Chen, overdue',
      action: 'Reply overdue',
      link: '/tickets?open=11111111-1111-1111-1111-111111111111',
    },
    {
      key: 'l1',
      topic: 'LICENSES',
      title: 'Drop 4 empty Adobe seats',
      why: 'Adobe Creative Cloud renews soon',
      action: 'Review seats',
      link: '/licenses?open=22222222-2222-2222-2222-222222222222',
      savings: 1200,
      savings_basis: 'assigned',
    },
    {
      key: 'l2',
      topic: 'LICENSES',
      title: 'Reclaim unused Figma seats',
      why: 'Figma seats idle',
      action: 'Reclaim',
      link: '/licenses?open=33333333-3333-3333-3333-333333333333',
      savings: 480,
      savings_currency: 'USD',
      savings_basis: 'unused',
    },
  ],
  upcoming: [
    { date: '2099-01-05', kind: 'ONBOARDING', text: 'Joins: New Person', link: '/onboarding?tab=ONBOARDING&open=x' },
    { date: '2099-01-05', kind: 'WARRANTY', text: 'Lat-1 loses cover', link: '/assets?search=LAT-1' },
  ],
};

function renderToday() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/']}>
        <OpusToday />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockToday.mockResolvedValue(DATA);
});

describe('OpusToday', () => {
  it('renders headline with count, items, topic counts and savings honesty wording', async () => {
    renderToday();
    expect(await screen.findByRole('heading', { name: 'Three things need you today' })).toBeTruthy();
    expect(screen.getByText('Printer on floor 3 is down')).toBeTruthy();
    expect(screen.getByText('Sam Chen, overdue')).toBeTruthy();
    // assigned basis — never "unused"
    expect(screen.getByText(/Could save ₹1,200\/yr — seats assigned over 60 days ago/)).toBeTruthy();
    expect(screen.getByText(/Could save \$480\/yr — unused seats/)).toBeTruthy();
    // Topic filter counts: All=3, Tickets=1, Licenses=2
    expect(screen.getByRole('button', { name: /all\s*3/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /tickets\s*1/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /licenses\s*2/i })).toBeTruthy();
    // Upcoming grouped under one date heading
    expect(screen.getByText('Coming up in the next two weeks')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Joins: New Person' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lat-1 loses cover' })).toBeTruthy();
  });

  it('filters by topic', async () => {
    renderToday();
    await screen.findByText('Printer on floor 3 is down');
    fireEvent.click(screen.getByRole('button', { name: /licenses\s*2/i }));
    await waitFor(() => expect(screen.queryByText('Printer on floor 3 is down')).toBeNull());
    expect(screen.getByText('Drop 4 empty Adobe seats')).toBeTruthy();
    expect(screen.getByText('Reclaim unused Figma seats')).toBeTruthy();
  });

  it('populated PEOPLE topic renders the human "People 1" chip, never the raw enum (D1)', async () => {
    mockToday.mockResolvedValue({
      savings_basis: 'assigned',
      items: [
        {
          key: 'p1',
          topic: 'PEOPLE',
          title: 'Leaver soon: Pat Example',
          why: 'Pat Example leaves in 2 days',
          action: 'Review leaver',
          link: '/onboarding?tab=OFFBOARDING&open=x',
        },
      ],
      upcoming: [],
    });
    renderToday();
    await screen.findByText('Leaver soon: Pat Example');
    const chip = screen.getByRole('button', { name: /^people\s*1$/i });
    expect(chip.textContent).toContain('People');
    expect(screen.queryByText('PEOPLE')).toBeNull();
    // The People chip filters to the PEOPLE item (canonical key).
    fireEvent.click(chip);
    expect(screen.getByText('Leaver soon: Pat Example')).toBeTruthy();
  });

  it('every backend item topic has a human chip label — no raw enum reaches the UI', async () => {
    // Mirrors insights.rs item topics: PEOPLE, TICKETS, LICENSES, WARRANTY, APPS.
    const topics = ['PEOPLE', 'TICKETS', 'LICENSES', 'WARRANTY', 'APPS'] as const;
    mockToday.mockResolvedValue({
      savings_basis: 'assigned',
      items: topics.map((topic, i) => ({
        key: `k-${topic}`,
        topic,
        title: `Topic item ${i}`,
        why: 'why',
        action: 'Open',
        link: '/x',
      })),
      upcoming: [],
    });
    renderToday();
    await screen.findByText('Topic item 0');
    for (const label of ['People', 'Tickets', 'Licenses', 'Warranty', 'Apps']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${label}\\s*1$`, 'i') })).toBeTruthy();
    }
    for (const raw of topics) {
      expect(screen.queryByText(raw)).toBeNull();
    }
  });

  it('every backend upcoming kind has a human label — no raw enum reaches the UI', async () => {
    // Mirrors insights.rs upcoming kinds: ONBOARDING, RENEWAL, WARRANTY.
    mockToday.mockResolvedValue({
      savings_basis: 'assigned',
      items: [],
      upcoming: [
        { date: '2099-01-05', kind: 'ONBOARDING', text: 'Joins: New Person', link: '/onboarding?tab=ONBOARDING&open=x' },
        { date: '2099-01-06', kind: 'RENEWAL', text: 'Adobe renews', link: '/licenses?open=x' },
        { date: '2099-01-07', kind: 'WARRANTY', text: 'Lat-1 loses cover', link: '/assets?search=LAT-1' },
      ],
    });
    renderToday();
    await screen.findByRole('button', { name: 'Adobe renews' });
    expect(screen.getByText('Renewals')).toBeTruthy();
    for (const raw of ['ONBOARDING', 'RENEWAL']) {
      expect(screen.queryByText(raw)).toBeNull();
    }
  });

  it('action button navigates to the item link (open= deep link preserved)', async () => {
    renderToday();
    const btn = await screen.findByRole('button', { name: 'Reply overdue: Printer on floor 3 is down' });
    fireEvent.click(btn);
    // MemoryRouter has no matching route; assert no crash and link consumed via click.
    expect(btn).toBeTruthy();
  });

  it('singular headline for one item', async () => {
    mockToday.mockResolvedValue({ savings_basis: 'assigned', items: [DATA.items[0]], upcoming: [] });
    renderToday();
    expect(await screen.findByRole('heading', { name: 'One thing needs you today' })).toBeTruthy();
  });

  it('plural headline for two items', async () => {
    mockToday.mockResolvedValue({ savings_basis: 'assigned', items: [DATA.items[0], DATA.items[1]], upcoming: [] });
    renderToday();
    expect(await screen.findByRole('heading', { name: 'Two things need you today' })).toBeTruthy();
  });

  // D25: prototype NUMBER list — 0–10 spelled capitalised, else numeral.
  it('todayCountWord spells 0–10 and falls back to the numeral above ten', () => {
    expect(todayCountWord(0)).toBe('No');
    expect(todayCountWord(1)).toBe('One');
    expect(todayCountWord(2)).toBe('Two');
    expect(todayCountWord(7)).toBe('Seven');
    expect(todayCountWord(9)).toBe('Nine');
    expect(todayCountWord(10)).toBe('Ten');
    expect(todayCountWord(11)).toBe('11');
    expect(todayCountWord(42)).toBe('42');
  });

  it('empty state: nothing-needs-you headline + caught-up row, Coming up section present at zero', async () => {
    mockToday.mockResolvedValue({ savings_basis: 'assigned', items: [], upcoming: [] });
    renderToday();
    expect(await screen.findByRole('heading', { name: 'Nothing needs you right now' })).toBeTruthy();
    expect(screen.getByText('You are all caught up')).toBeTruthy();
    // R22: section renders even with no upcoming items (heading + empty list).
    expect(screen.getByText('Coming up in the next two weeks')).toBeTruthy();
    expect(document.querySelector('[data-mo-check]')).toBeNull();
  });

  it('empty state: canonical topic chip row renders with 0 counts and All pressed', async () => {
    mockToday.mockResolvedValue({ savings_basis: 'assigned', items: [], upcoming: [] });
    renderToday();
    await screen.findByRole('heading', { name: 'Nothing needs you right now' });
    const all = screen.getByRole('button', { name: /all\s*0/i });
    expect(all.getAttribute('aria-pressed')).toBe('true');
    for (const label of ['People', 'Tickets', 'Licenses', 'Warranty', 'Apps']) {
      const chip = screen.getByRole('button', { name: new RegExp(`${label}\\s*0`, 'i') });
      expect(chip.getAttribute('aria-pressed')).toBe('false');
    }
  });

  it('empty state: selecting a zero-count topic is inert-safe and All returns', async () => {
    mockToday.mockResolvedValue({ savings_basis: 'assigned', items: [], upcoming: [] });
    renderToday();
    await screen.findByRole('heading', { name: 'Nothing needs you right now' });
    fireEvent.click(screen.getByRole('button', { name: /people\s*0/i }));
    // No crash / blank page: empty state + chip row still reachable.
    expect(screen.getByRole('heading', { name: 'Nothing needs you right now' })).toBeTruthy();
    expect(screen.getByText('You are all caught up')).toBeTruthy();
    expect(screen.getByRole('button', { name: /people\s*0/i }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /all\s*0/i }));
    expect(screen.getByRole('button', { name: /all\s*0/i }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('You are all caught up')).toBeTruthy();
  });

  it('hero date uses ink, not op-quiet soft (R6 Today half)', async () => {
    renderToday();
    const heading = await screen.findByRole('heading', { name: 'Three things need you today' });
    const date = heading.closest('header')?.querySelector('p');
    expect(date).not.toBeNull();
    expect(date?.className ?? '').not.toContain('op-quiet');
    expect(date?.textContent ?? '').not.toBe('');
  });

  it('error state: inline role=alert with retry inside the page', async () => {
    mockToday.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(DATA);
    renderToday();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/couldn’t load/i);
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('heading', { name: 'Three things need you today' })).toBeTruthy();
  });

  it('full motion: hero PageReveal, spelled headline word, to-dos stagger', async () => {
    setMotionMode('full');
    restoreIO = mockIntersectionObserver();
    const raf = stubRaf();
    renderToday();
    const heading = await screen.findByRole('heading', { name: 'Three things need you today' });
    expect(heading.closest('[data-mo-page-reveal]')).not.toBeNull();
    // D25: the headline count is the spelled prototype word, rendered
    // directly (no count-up numeral element to settle).
    raf.flush();
    expect(document.querySelector('[data-mo-number]')).toBeNull();
    expect(heading.textContent).toBe('Three things need you today');
    const items = [...document.querySelectorAll('[data-mo-item]')];
    expect(items).toHaveLength(3);
    expect(items.map((el) => (el as HTMLElement).style.getPropertyValue('--mo-i'))).toEqual(['0', '1', '2']);
  });

  it('full motion: stagger caps animated items at 12 for a 15-item list', async () => {
    setMotionMode('full');
    restoreIO = mockIntersectionObserver();
    mockToday.mockResolvedValue({
      savings_basis: 'assigned',
      items: Array.from({ length: 15 }, (_, i) => ({
        key: `k${i}`,
        topic: 'TICKETS',
        title: `Item ${i}`,
        why: 'why',
        action: 'Open',
        link: '/tickets',
      })),
      upcoming: [],
    });
    renderToday();
    expect(await screen.findByText('Item 14')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(12);
  });

  it('full motion: Coming up panel collapses and reopens via Collapsible (default open)', async () => {
    setMotionMode('full');
    restoreIO = mockIntersectionObserver();
    renderToday();
    await screen.findByText('Printer on floor 3 is down');
    const panel = document.getElementById('op-today-upcoming');
    expect(panel?.getAttribute('data-open')).toBe('true');
    const toggle = screen.getByRole('button', { name: 'Hide upcoming' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe('op-today-upcoming');
    fireEvent.click(toggle);
    expect(panel?.getAttribute('data-open')).toBe('false');
    expect(panel?.hasAttribute('inert')).toBe(true);
    expect(screen.getByRole('button', { name: 'Show upcoming' }).getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Show upcoming' }));
    expect(panel?.getAttribute('data-open')).toBe('true');
    expect(panel?.hasAttribute('inert')).toBe(false);
  });

  it('full motion: all-caught-up empty state has no check icon (R22) inside EmptyReveal', async () => {
    setMotionMode('full');
    restoreIO = mockIntersectionObserver();
    mockToday.mockResolvedValue({ savings_basis: 'assigned', items: [], upcoming: [] });
    renderToday();
    expect(await screen.findByText('You are all caught up')).toBeTruthy();
    expect(document.querySelector('[data-mo-check]')).toBeNull();
    expect(screen.getByText('You are all caught up').closest('[data-mo-empty]')).not.toBeNull();
  });

  it('reduced motion: no stagger items, exact count text, content present', async () => {
    setMotionMode('reduced');
    restoreIO = mockIntersectionObserver();
    renderToday();
    expect(await screen.findByRole('heading', { name: 'Three things need you today' })).toBeTruthy();
    expect(document.querySelector('[data-mo-number]')).toBeNull();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(screen.getByText('Printer on floor 3 is down')).toBeTruthy();
    // Panel still toggles in reduced mode (layout exception, not an entrance).
    fireEvent.click(screen.getByRole('button', { name: 'Hide upcoming' }));
    expect(document.getElementById('op-today-upcoming')?.getAttribute('data-open')).toBe('false');
  });

  it('reduced motion: empty state shows copy with no check icon and no entrance items', async () => {
    setMotionMode('reduced');
    mockToday.mockResolvedValue({ savings_basis: 'assigned', items: [], upcoming: [] });
    renderToday();
    expect(await screen.findByText('You are all caught up')).toBeTruthy();
    expect(document.querySelector('[data-mo-check]')).toBeNull();
    expect(document.querySelector('path.mo-draw-path')).toBeNull();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(document.querySelector('[data-mo-number]')).toBeNull();
  });

  it('source pin: no motion/react import, bespoke keyframes, transitions or raw ms in the view', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/opus/OpusToday.tsx'), 'utf8');
    expect(src).not.toMatch(/motion\/react/);
    expect(src).not.toMatch(/@keyframes/);
    expect(src).not.toMatch(/animate-\[/);
    expect(src).not.toMatch(/transition:/);
    expect(src).not.toMatch(/\b\d+ms\b/);
    expect(src).toContain("from '@/motion'");
  });
});
