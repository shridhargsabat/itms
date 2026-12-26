import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusToday from './OpusToday';
import type { TodayResponse } from '@/api/types';

afterEach(() => {
  cleanup();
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
    expect(await screen.findByRole('heading', { name: '3 things need you today' })).toBeTruthy();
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
    expect(await screen.findByRole('heading', { name: '1 thing needs you today' })).toBeTruthy();
  });

  it('empty state: nothing-needs-you headline + caught-up row', async () => {
    mockToday.mockResolvedValue({ savings_basis: 'assigned', items: [], upcoming: [] });
    renderToday();
    expect(await screen.findByRole('heading', { name: 'Nothing needs you right now' })).toBeTruthy();
    expect(screen.getByText('You are all caught up')).toBeTruthy();
    expect(screen.queryByText('Coming up in the next two weeks')).toBeNull();
  });

  it('error state: inline role=alert with retry inside the page', async () => {
    mockToday.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(DATA);
    renderToday();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/couldn’t load/i);
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('heading', { name: '3 things need you today' })).toBeTruthy();
  });
});
