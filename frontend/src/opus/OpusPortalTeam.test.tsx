import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusPortalTeam from './OpusPortalTeam';
import type { OnboardingTaskCategory, PortalSummary, PortalTeam } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

const h = vi.hoisted(() => ({ getPortalTeam: vi.fn(), getPortalSummary: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

const past = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const future = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);

function summary(onboarding: PortalSummary['onboarding']): PortalSummary {
  return {
    user: { id: 'u1', name: 'Ada', email: 'ada@x.com', department: 'Engineering' },
    devices: [], seats: [], open_requests: 0, recent_tickets: [], onboarding,
  };
}

function renderTeam() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <OpusPortalTeam />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'ada@x.com', name: 'Ada', role: 'EMPLOYEE', department: 'Engineering' }));
  h.getPortalSummary.mockResolvedValue(summary(null));
  h.getPortalTeam.mockResolvedValue({
    department: 'Engineering',
    colleagues: [
      { id: 'u2', name: 'Bob Builder', email: 'bob@x.com', department: 'Engineering', role_code: 'EMPLOYEE', role: 'Engineer', site: 'HQ / Floor 2', next_move: { kind: 'OFFBOARDING', date: future } },
      { id: 'u3', name: 'Cara Coder', email: 'cara@x.com', department: 'Engineering', role_code: 'EMPLOYEE', role: 'Engineer', site: null, next_move: { kind: 'ONBOARDING', date: future } },
      { id: 'u4', name: 'Dan Dev', email: 'dan@x.com', department: 'Engineering', role_code: 'EMPLOYEE', role: 'Engineer', site: null, next_move: { kind: 'OFFBOARDING', date: past } },
    ] satisfies PortalTeam['colleagues'],
    it_contacts: [
      { id: 'u9', name: 'Ivy IT', email: 'ivy@x.com', role_code: 'AGENT', role: 'IT Support Engineer', site: 'HQ', next_move: { kind: 'ONBOARDING', date: future } },
    ],
  } satisfies PortalTeam);
});

describe('OpusPortalTeam', () => {
  it('head uses department; role+site render, null site omitted; move chips Joins/Leaves/Left', async () => {
    renderTeam();
    expect(await screen.findByRole('heading', { name: 'Engineering team' })).toBeTruthy();
    expect(screen.getByText(/Engineer, HQ \/ Floor 2/)).toBeTruthy();
    const caraRow = screen.getByText('Cara Coder').closest('li') as HTMLElement;
    expect(caraRow.textContent).not.toContain('null');
    expect(screen.getByText(/^Leaves /)).toBeTruthy();
    expect(screen.getByText(/^Joins /)).toBeTruthy();
    expect(screen.getByText(/^Left /)).toBeTruthy();
  });

  it('IT contacts render without a move chip (parity)', async () => {
    renderTeam();
    expect(await screen.findByText('Your IT team')).toBeTruthy();
    const ivyRow = screen.getByText('Ivy IT').closest('li') as HTMLElement;
    expect(ivyRow.textContent).toContain('IT Support Engineer, HQ');
    expect(ivyRow.textContent).not.toContain('Joins');
  });

  it('my-move tasks: Records filtered, label rewrites applied, DONE marked', async () => {
    h.getPortalSummary.mockResolvedValue(
      summary({
        event_type: 'OFFBOARDING',
        start_date: future,
        tasks: [
          { id: 't1', event_id: 'e1', title: 'Collect laptop', category: 'RETURN', due_date: null, status: 'DONE', asset_id: null, asset_tag: null, note: null, completed_by: null, completed_at: null, created_at: '2026-01-01T00:00:00Z' },
          { id: 't2', event_id: 'e1', title: 'File records copy', category: 'Records' as unknown as OnboardingTaskCategory, due_date: null, status: 'PENDING', asset_id: null, asset_tag: null, note: null, completed_by: null, completed_at: null, created_at: '2026-01-01T00:00:00Z' },
          { id: 't3', event_id: 'e1', title: 'Hand over desk', category: 'OTHER', due_date: null, status: 'PENDING', asset_id: null, asset_tag: null, note: null, completed_by: null, completed_at: null, created_at: '2026-01-01T00:00:00Z' },
        ],
      }),
    );
    renderTeam();
    expect(await screen.findByText(/Return your laptop \(done\)/)).toBeTruthy();
    expect(screen.queryByText(/File records copy/)).toBeNull();
    expect(screen.getByText(/You will get a desk/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Before you leave on/ })).toBeTruthy();
  });

  it('blank department falls back to My team and empty colleagues copy shows', async () => {
    h.getPortalTeam.mockResolvedValue({ department: '  ', colleagues: [], it_contacts: [] });
    renderTeam();
    expect(await screen.findByRole('heading', { name: 'My team' })).toBeTruthy();
    expect(await screen.findByText('No one else in your department yet.')).toBeTruthy();
  });
});
