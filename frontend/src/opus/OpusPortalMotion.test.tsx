import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusPortalHome from './OpusPortalHome';
import OpusPortalRequests from './OpusPortalRequests';
import OpusPortalDevices from './OpusPortalDevices';
import OpusPortalCover from './OpusPortalCover';
import OpusPortalSoftware from './OpusPortalSoftware';
import OpusPortalTeam from './OpusPortalTeam';
import OpusPortalApps from './OpusPortalApps';
import { setMotionMode } from '@/motion/testing';
import type { AppCheckResult, Asset, PortalLicenses, PortalSummary, Ticket } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  setMotionMode('off');
});

const h = vi.hoisted(() => ({
  getPortalSummary: vi.fn(),
  listKbArticles: vi.fn(),
  suggestArticles: vi.fn(),
  createPortalTicket: vi.fn(),
  listTickets: vi.fn(),
  getTicket: vi.fn(),
  getTicketTimeline: vi.fn(),
  createTicketComment: vi.fn(),
  patchPortalTicketStatus: vi.fn(),
  getPortalAssets: vi.fn(),
  getPortalLicenses: vi.fn(),
  releasePortalSeat: vi.fn(),
  getPortalTeam: vi.fn(),
  getPortalApps: vi.fn(),
}));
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

function ticket(over: Partial<Ticket> & Pick<Ticket, 'id' | 'status'>): Ticket {
  return {
    ticket_number: `INC-${over.id}`, title: `Ticket ${over.id}`, description: 'It broke.',
    ticket_type: 'INCIDENT', priority: 'MEDIUM', source: undefined, sla_due_at: null, sla_escalated_at: null,
    requester_id: 'u1', requester_name: 'Ada Lovelace', assignee_id: 'u2', assignee_name: 'Ivy IT',
    asset_id: null, asset_tag: null, asset_name: null,
    created_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T00:00:00Z', ...over,
  };
}

const SUMMARY: PortalSummary = {
  user: { id: 'u1', name: 'Ada Lovelace', email: 'ada@x.com', department: 'IT' },
  devices: [asset({ id: 'a1', name: 'ThinkPad X1' })],
  seats: [],
  open_requests: 1,
  recent_tickets: [
    { id: 't1', ticket_number: 'INC-1', title: 'VPN drops', status: 'OPEN', priority: 'MEDIUM', updated_at: '2026-12-20T00:00:00Z' },
  ],
  onboarding: null,
};

const ARTICLES = {
  items: [
    { id: 'k1', ticket_type: 'INCIDENT', title: 'Fix VPN drops', body: 'Step one text.', source_ticket_id: null, created_by: null, updated_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ],
  total: 1,
};

const LICENSES: PortalLicenses = {
  mine: [
    { license_id: 'lic-used', name: 'Figma', vendor: 'Figma Inc', license_type: 'SUBSCRIPTION', cost_per_seat: 180, currency: 'USD', assigned_at: '2026-01-05T00:00:00Z', last_used_at: null },
    { license_id: 'lic-unused', name: 'Miro', vendor: 'Miro', license_type: 'SUBSCRIPTION', cost_per_seat: 96, currency: 'EUR', assigned_at: '2026-02-10T00:00:00Z', last_used_at: null },
  ],
  catalogue: [
    { id: 'lic-free', name: 'Notion', vendor: 'Notion', license_type: 'PER_USER', seats_total: 20, seats_used: 12, free_seats: 8, cost_per_seat: 120, currency: 'USD', pending_request_ticket_id: null },
  ],
};

const APPS: AppCheckResult[] = [
  { name: 'Slack', what: 'chat', verdict: 'YES', reason: 'Approved for work.' },
  { name: 'TorrentClient', what: 'files', verdict: 'NO', reason: 'Please stop.' },
];

function renderEl(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/portal']}>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'ada@x.com', name: 'Ada Lovelace', role: 'EMPLOYEE', department: 'IT' }));
  h.getPortalSummary.mockResolvedValue(SUMMARY);
  h.listKbArticles.mockResolvedValue(ARTICLES);
  h.suggestArticles.mockResolvedValue(ARTICLES.items);
  h.createPortalTicket.mockResolvedValue({ id: 't-new' });
  h.listTickets.mockResolvedValue({
    items: [ticket({ id: 't-prog', status: 'IN_PROGRESS', title: 'VPN drops' })],
    total: 1,
  });
  h.getTicketTimeline.mockResolvedValue({ comments: [], changes: [], attachments: [] });
  h.getPortalAssets.mockResolvedValue([asset({ id: 'a1', name: 'ThinkPad X1' })]);
  h.getPortalLicenses.mockResolvedValue(LICENSES);
  h.releasePortalSeat.mockResolvedValue({ id: 'alloc-1' });
  h.getPortalTeam.mockResolvedValue({
    department: 'Engineering',
    colleagues: [
      { id: 'u2', name: 'Bob Builder', email: 'bob@x.com', department: 'Engineering', role_code: 'EMPLOYEE', role: 'Engineer', site: 'HQ', next_move: null },
    ],
    it_contacts: [],
  });
  h.getPortalApps.mockResolvedValue(APPS);
});

describe('Opus portal motion — reduced mode (no entrances, content present, final states)', () => {
  beforeEach(() => setMotionMode('reduced'));

  it('Home: hero revealed statically, shelf + requests present, no stagger items', async () => {
    renderEl(<OpusPortalHome />);
    expect(await screen.findByText(/Hi Ada, what do you need\?/)).toBeTruthy();
    expect(await screen.findByText('ThinkPad X1')).toBeTruthy();
    expect(screen.getByText('VPN drops')).toBeTruthy();
    expect(document.querySelector('[data-mo-page-reveal]')).not.toBeNull();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
  });

  it('Requests: tracker shows its final done state with no entrance items', async () => {
    renderEl(<OpusPortalRequests />);
    expect(await screen.findByText('VPN drops')).toBeTruthy();
    const steps = [...document.querySelectorAll('.op-p-tracker li')];
    expect(steps.map((li) => li.className)).toEqual(['done', 'done', '']);
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(document.querySelector('.op-p-head[data-mo-page-reveal]')).not.toBeNull();
  });

  it('Devices and Cover: rows present, no stagger items', async () => {
    renderEl(<OpusPortalDevices />);
    expect(await screen.findByText('ThinkPad X1')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    cleanup();
    renderEl(<OpusPortalCover />);
    expect(await screen.findByText(/The supplier repairs it until/)).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
  });

  it('Software: mine + catalogue present, list renders plain (no animated wrapper)', async () => {
    renderEl(<OpusPortalSoftware />);
    expect(await screen.findByText('Figma')).toBeTruthy();
    expect(screen.getByText('Notion')).toBeTruthy();
    expect(document.querySelector('[data-mo-list="plain"]')).not.toBeNull();
    expect(document.querySelector('[data-mo-list="animated"]')).toBeNull();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
  });

  it('Team: colleagues present, no stagger items', async () => {
    renderEl(<OpusPortalTeam />);
    expect(await screen.findByText('Bob Builder')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
  });

  it('Apps: verdict words present as static text, no stagger items', async () => {
    renderEl(<OpusPortalApps />);
    expect(await screen.findByText('Slack')).toBeTruthy();
    expect(screen.getByText('Yes')).toBeTruthy();
    expect(screen.getByText('No')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
  });
});

describe('Opus portal motion — full mode entrances', () => {
  beforeEach(() => setMotionMode('full'));

  it('tracker fills in sequence: all three steps carry stagger items 0/1/2', async () => {
    renderEl(<OpusPortalRequests />);
    expect(await screen.findByText('VPN drops')).toBeTruthy();
    const steps = [...document.querySelectorAll('.op-p-tracker li[data-mo-item]')] as HTMLElement[];
    expect(steps).toHaveLength(3);
    expect(steps.map((li) => li.style.getPropertyValue('--mo-i'))).toEqual(['0', '1', '2']);
  });

  it('Home: suggested answer slides in as a stagger item after a topic chip', async () => {
    renderEl(<OpusPortalHome />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fix VPN drops' }));
    const answer = await screen.findByText('Step one text.');
    const card = answer.closest('.op-p-answer') as HTMLElement;
    expect(card.hasAttribute('data-mo-item')).toBe(true);
    const shelf = document.querySelector('.op-p-shelf li[data-mo-item]');
    expect(shelf).not.toBeNull();
  });

  it('Apps: verdict pops via the shared Reveal scale', async () => {
    renderEl(<OpusPortalApps />);
    expect(await screen.findByText('Slack')).toBeTruthy();
    const yes = screen.getByText('Yes');
    expect(yes.tagName).toBe('STRONG');
    expect(yes.hasAttribute('data-mo-reveal')).toBe(true);
    expect(yes.className).toContain('mo-pop');
    expect(yes.className).toContain('yes');
  });

  it('Software: mine list uses the animated list primitive in full mode', async () => {
    renderEl(<OpusPortalSoftware />);
    expect(await screen.findByText('Figma')).toBeTruthy();
    expect(document.querySelector('[data-mo-list="animated"]')).not.toBeNull();
  });
});

describe('Opus portal give-back exit + green tokens', () => {
  it('give-back exits the list without stealing focus', async () => {
    setMotionMode('off');
    const afterRelease: PortalLicenses = {
      mine: LICENSES.mine.filter((s) => s.license_id !== 'lic-unused'),
      catalogue: LICENSES.catalogue,
    };
    h.getPortalLicenses
      .mockResolvedValueOnce(LICENSES)
      .mockResolvedValue(afterRelease);
    renderEl(<OpusPortalSoftware />);
    fireEvent.click(await screen.findByRole('button', { name: 'Give back Miro' }));
    const modal = await screen.findByRole('dialog', { name: 'Give back Miro?' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Give back' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Give back Miro' })).toBeNull());
    expect(h.releasePortalSeat).toHaveBeenCalledWith('lic-unused');
    // Focus is NOT moved into the remaining rows: it falls back to <body>
    // when the focused row's button exits with the row.
    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole('button', { name: 'Give back Figma' })).toBeTruthy();
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Give back Figma' }));
  });

  it('portalled give-back dialog carries the portal scope class outside the shell root (green tokens intact)', async () => {
    setMotionMode('off');
    renderEl(<OpusPortalSoftware />);
    fireEvent.click(await screen.findByRole('button', { name: 'Give back Figma' }));
    const modal = await screen.findByRole('dialog', { name: 'Give back Figma?' });
    expect(modal.className).toContain('op-portal');
    // The dialog is portalled to <body>: no .op-root ancestor, so the
    // forest-green tokens must (and do) travel with the class, not the
    // DOM ancestry.
    expect(modal.closest('.op-root')).toBeNull();
  });
});
