import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusLicenses from './OpusLicenses';
import { setMotionMode } from '@/motion/testing';
import type { License, LicenseAllocation } from '@/api/types';

let restoreRaf: (() => void) | null = null;

/**
 * Deterministic rAF for AnimatedNumber tests: jsdom frame timestamps lag
 * performance.now() under load, so capture callbacks and flush one frame
 * past the duration on demand (same helper as the C5 dashboard tests).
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
  localStorage.clear();
  setMotionMode('off');
  restoreRaf?.();
  restoreRaf = null;
  vi.resetAllMocks();
});

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const {
  mockLicenses,
  mockAlerts,
  mockDetail,
  mockUsers,
  mockUpdate,
  mockCreate,
  mockDelete,
  mockAssign,
  mockRevoke,
} = vi.hoisted(() => ({
  mockLicenses: vi.fn(),
  mockAlerts: vi.fn(),
  mockDetail: vi.fn(),
  mockUsers: vi.fn(),
  mockUpdate: vi.fn(),
  mockCreate: vi.fn(),
  mockDelete: vi.fn(),
  mockAssign: vi.fn(),
  mockRevoke: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getLicenses: (...a: unknown[]) => mockLicenses(...a),
    getLicenseAlerts: (...a: unknown[]) => mockAlerts(...a),
    getLicenseDetail: (...a: unknown[]) => mockDetail(...a),
    listUsers: (...a: unknown[]) => mockUsers(...a),
    updateLicense: (...a: unknown[]) => mockUpdate(...a),
    createLicense: (...a: unknown[]) => mockCreate(...a),
    deleteLicense: (...a: unknown[]) => mockDelete(...a),
    assignSeat: (...a: unknown[]) => mockAssign(...a),
    revokeSeat: (...a: unknown[]) => mockRevoke(...a),
  };
});

function isoIn(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

function lic(over: Partial<License> & Pick<License, 'id' | 'name'>): License {
  return {
    vendor: over.name,
    license_type: 'SUBSCRIPTION',
    seats_total: 10,
    seats_used: 0,
    cost_per_seat: 1000,
    cost_total: null,
    currency: 'INR',
    expiry_date: isoIn(400).slice(0, 10),
    renewal_cost: null,
    notes: null,
    active: true,
    created_at: isoIn(-400),
    updated_at: isoIn(-10),
    ...over,
  };
}

function alloc(
  licenseId: string,
  userId: string,
  name: string,
  daysAgo: number,
  extra: Partial<LicenseAllocation> = {},
): LicenseAllocation {
  return {
    id: `alloc-${licenseId}-${userId}`,
    license_id: licenseId,
    user_id: userId,
    assigned_at: isoIn(-daysAgo),
    revoked_at: null,
    user_name: name,
    user_email: `${userId}@example.com`,
    ...extra,
  };
}

function recentAllocs(licenseId: string, n: number): LicenseAllocation[] {
  return Array.from({ length: n }, (_, i) => alloc(licenseId, `u-${licenseId}-${i}`, `User ${i + 1}`, 5 + i));
}

// Slack: 12 people on 10 paid seats (over limit, saving 0 by the prototype rule).
const SLACK = lic({ id: 'lic-slack', name: 'Slack', vendor: 'Slack Technologies', seats_total: 10, seats_used: 12, cost_per_seat: 1000 });
// Figma: 5 of 20 assigned; 2 assigned 60+ days ago; 15 empty → saving (15+2)×2000.
const FIGMA = lic({
  id: 'lic-figma', name: 'Figma', vendor: 'Figma Inc', seats_total: 20, seats_used: 5,
  cost_per_seat: 2000, expiry_date: isoIn(10).slice(0, 10),
});
// Notion: 4 of 10 assigned, all recent; 6 empty → saving 6×500.
const NOTION = lic({ id: 'lic-notion', name: 'Notion', vendor: 'Notion Labs', seats_total: 10, seats_used: 4, cost_per_seat: 500 });
// Zoom: exactly in use.
const ZOOM = lic({ id: 'lic-zoom', name: 'Zoom', vendor: 'Zoom Video', seats_total: 5, seats_used: 5, cost_per_seat: 800 });

const ALL: License[] = [NOTION, ZOOM, FIGMA, SLACK];

const FIGMA_ALLOCS: LicenseAllocation[] = [
  alloc('lic-figma', 'u-age1', 'Aging One', 90),
  alloc('lic-figma', 'u-age2', 'Aging Two', 75),
  alloc('lic-figma', 'u-fresh1', 'Fresh One', 3),
  alloc('lic-figma', 'u-fresh2', 'Fresh Two', 10),
  alloc('lic-figma', 'u-fresh3', 'Fresh Three', 20),
];

const ALLOCATIONS: Record<string, LicenseAllocation[]> = {
  'lic-slack': recentAllocs('lic-slack', 12),
  'lic-figma': FIGMA_ALLOCS,
  'lic-notion': recentAllocs('lic-notion', 4),
  'lic-zoom': recentAllocs('lic-zoom', 5),
};

function setUser(role = 'ADMIN') {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-self', email: 't@itms.local', name: 'T User', role, department: 'IT' }),
  );
}

function renderLicenses(initialEntry = '/licenses') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <OpusLicenses />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setUser('ADMIN');
  mockAlerts.mockResolvedValue({ expired: [], expiring_30: [], expiring_60: [], expiring_90: [FIGMA] });
  mockDetail.mockImplementation(async (id: string) => ({
    license: ALL.find((l) => l.id === id) ?? FIGMA,
    allocations: ALLOCATIONS[id] ?? [],
  }));
  mockUsers.mockResolvedValue({
    items: [{ id: 'u-new', name: 'New Person', email: 'new@example.com', active: true }],
    total: 1,
  });
  mockLicenses.mockImplementation(async (params?: { search?: string; scope?: string; limit?: number; offset?: number }) => {
    let items = ALL;
    if (params?.search) {
      const q = params.search.toLowerCase();
      items = items.filter((l) => l.name.toLowerCase().includes(q) || (l.vendor ?? '').toLowerCase().includes(q));
    }
    if (params?.scope === 'expiring') items = items.filter((l) => l.id === 'lic-figma');
    if (params?.scope === 'expired') items = [];
    const total = items.length;
    if (params?.limit && params.limit < 500) {
      const off = params.offset ?? 0;
      items = items.slice(off, off + params.limit);
    }
    return { items, total };
  });
  mockUpdate.mockImplementation(async (id: string, input: Record<string, unknown>) => ({
    ...ALL.find((l) => l.id === id),
    ...input,
  }));
  mockCreate.mockResolvedValue(NOTION);
  mockDelete.mockResolvedValue(undefined);
  mockAssign.mockResolvedValue({});
  mockRevoke.mockResolvedValue({});
});

describe('OpusLicenses', () => {
  it('hero sums (free + aging) × cost per active license, grouped by currency, and sorts over-limit first then saving desc', async () => {
    renderLicenses();
    // Figma (15 free + 2 aging) × 2000 = 34,000; Notion 6 × 500 = 3,000;
    // Slack over-limit contributes 0; Zoom balanced contributes 0.
    // Audit #16: the page <h1> is "Licenses" (shared page-head); the savings
    // figure below it is plain text, never a heading. C8: the figure is an
    // AnimatedNumber — its span carries the exact API text, the <p> wraps it.
    expect(screen.getByRole('heading', { level: 1, name: 'Licenses' })).toBeTruthy();
    const heroFig = await waitFor(() => {
      const el = document.querySelector('.op-lic-hero-fig') as HTMLElement | null;
      expect(el?.textContent).toContain('₹37,000');
      return el!;
    });
    expect(heroFig.tagName).toBe('P');
    expect(heroFig.textContent).toContain('₹37,000');
    expect(heroFig.textContent).toContain('a year');
    expect(screen.getByText('₹37,000')).toBeTruthy();
    expect(screen.getAllByText(/assigned 60\+ days ago/).length).toBeGreaterThan(0);
    // Honesty: no "unused" claim anywhere (last_used_at is never populated).
    expect(document.body.textContent?.toLowerCase()).not.toContain('unused');

    await screen.findByRole('button', { name: /Slack,/ });
    const ordered = screen
      .getAllByRole('button', { name: /^(Slack|Figma|Notion|Zoom),/ })
      .map((b) => b.getAttribute('aria-label'));
    expect(ordered).toEqual(['Slack, Slack Technologies', 'Figma, Figma Inc', 'Notion, Notion Labs', 'Zoom, Zoom Video']);

    // Per-row primary actions follow the priority chain.
    expect(screen.getByRole('button', { name: 'Add 2 seats to Slack' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reclaim 2 seats/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Drop 6 empty seats from Notion' })).toBeTruthy();
    expect(screen.getAllByText('In balance').length).toBeGreaterThan(0);
    // Meter carries the aging segment in its label.
    expect(screen.getByRole('img', { name: /Figma|5 of 20 seats assigned, 2 assigned 60\+ days ago/ })).toBeTruthy();
  });

  it('over-limit Add PATCHes seats_total += over', async () => {
    renderLicenses();
    fireEvent.click(await screen.findByRole('button', { name: 'Add 2 seats to Slack' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(mockUpdate.mock.calls[0][0]).toBe('lic-slack');
    expect(mockUpdate.mock.calls[0][1]).toEqual({ seats_total: 12 });
  });

  it('reclaim dialog lists only aging allocations, previews savings, and revokes the picked seats', async () => {
    renderLicenses();
    fireEvent.click(await screen.findByRole('button', { name: /Reclaim 2 seats/ }));
    const dialog = await screen.findByRole('dialog', { name: /Reclaim Figma seats/ });
    const boxes = within(dialog).getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    expect(within(dialog).getByLabelText(/Aging One/)).toBeTruthy();
    expect(within(dialog).queryByLabelText(/Fresh One/)).toBeNull();
    expect(within(dialog).getByText(/will lose access/)).toBeTruthy();

    // Untick one: preview + button follow the picked count.
    fireEvent.click(within(dialog).getByLabelText(/Aging Two/));
    expect(within(dialog).getByRole('button', { name: 'Reclaim 1 seat' })).toBeTruthy();
    expect(within(dialog).getByText(/saves ₹2,000 a year/)).toBeTruthy();
    fireEvent.click(within(dialog).getByLabelText(/Aging Two/));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Reclaim 2 seats' }));
    await waitFor(() => expect(mockRevoke).toHaveBeenCalledTimes(2));
    const revokedUsers = mockRevoke.mock.calls.map((c) => `${c[0]}:${c[1]}`).sort();
    expect(revokedUsers).toEqual(['lic-figma:u-age1', 'lic-figma:u-age2']);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Reclaim Figma seats/ })).toBeNull());
  });

  it('partial reclaim failure stays in the dialog with a role=alert summary', async () => {
    mockRevoke
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('seat already revoked'));
    renderLicenses();
    fireEvent.click(await screen.findByRole('button', { name: /Reclaim 2 seats/ }));
    const dialog = await screen.findByRole('dialog', { name: /Reclaim Figma seats/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reclaim 2 seats' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('Reclaimed 1 of 2 seats');
    expect(alert.textContent).toContain('seat already revoked');
    expect(screen.getByRole('dialog', { name: /Reclaim Figma seats/ })).toBeTruthy();
  });

  it('detail drawer shows facts and allocations; revoke failure alerts inside the drawer', async () => {
    mockRevoke.mockRejectedValue(new Error('backend said no'));
    renderLicenses();
    fireEvent.click(await screen.findByRole('button', { name: /Figma,/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Figma' });
    expect(within(dialog).getAllByText('Figma Inc').length).toBeGreaterThan(0);
    expect(await within(dialog).findByText('People (5)')).toBeTruthy();
    expect(within(dialog).getAllByText(/Assigned 60\+ days ago/).length).toBe(2);
    expect(within(dialog).getByText(/expires within 90 days/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke seat for Aging One' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t revoke seat');
    expect(alert.textContent).toContain('backend said no');
  });

  it('assigns a seat from the drawer via the app-native Select', async () => {
    renderLicenses();
    fireEvent.click(await screen.findByRole('button', { name: /Notion,/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Notion' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Assign seat' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Choose a user' }));
    fireEvent.click(await screen.findByRole('option', { name: /New Person/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(mockAssign).toHaveBeenCalled());
    expect(mockAssign.mock.calls[0][0]).toBe('lic-notion');
    expect(mockAssign.mock.calls[0][1]).toBe('u-new');
  });

  it('Drop PATCHes seats_total -= free and does not open the drawer', async () => {
    renderLicenses();
    fireEvent.click(await screen.findByRole('button', { name: 'Drop 6 empty seats from Notion' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(mockUpdate.mock.calls[0][0]).toBe('lic-notion');
    expect(mockUpdate.mock.calls[0][1]).toEqual({ seats_total: 4 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a failed detail fetch does not strand the row on “Checking seats…” — Drop falls back to summary seats, with an in-row alert + Retry and an honest hero note', async () => {
    const base = mockDetail.getMockImplementation();
    mockDetail.mockImplementation(async (id: string) => {
      if (id === 'lic-figma') throw new Error('detail boom');
      return base!(id);
    });
    renderLicenses();
    // Figma falls back to its summary free seats (15 empty) instead of
    // stranding on Checking seats… / Reclaim.
    expect(await screen.findByRole('button', { name: 'Drop 15 empty seats from Figma' })).toBeTruthy();
    expect(screen.queryByText(/Checking seats…/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Reclaim .* seats/ })).toBeNull();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t check aging seats for Figma');
    const retry = within(alert).getByRole('button', { name: 'Retry' });
    const before = mockDetail.mock.calls.filter((c) => c[0] === 'lic-figma').length;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(mockDetail.mock.calls.filter((c) => c[0] === 'lic-figma').length).toBeGreaterThan(before),
    );
    // Hero loses only Figma's aging term (15 free × 2000 + Notion 6 × 500)
    // and says aging couldn't be checked — no silent omission.
    expect(await screen.findByText(/₹33,000/)).toBeTruthy();
    expect(screen.getByText(/aging seats couldn’t be checked for some licenses/)).toBeTruthy();
  });

  it('a failed seats PATCH surfaces a role=alert in the row', async () => {
    mockUpdate.mockRejectedValue(new Error('seats locked'));
    renderLicenses();
    fireEvent.click(await screen.findByRole('button', { name: 'Drop 6 empty seats from Notion' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t update seats for Notion');
    expect(alert.textContent).toContain('seats locked');
  });

  it('search is debounced into the server search param and tabs use the server scope param', async () => {
    renderLicenses();
    await screen.findByRole('button', { name: /Figma,/ });
    fireEvent.change(screen.getByLabelText('Search licenses'), { target: { value: 'Notion' } });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Figma,/ })).toBeNull();
    });
    expect(await screen.findByRole('button', { name: /Notion,/ })).toBeTruthy();
    expect(mockLicenses.mock.calls.some((c) => (c[0] as { search?: string })?.search === 'Notion')).toBe(true);

    // Clear the search before the tab leg (search + scope compose server-side).
    fireEvent.change(screen.getByLabelText('Search licenses'), { target: { value: '' } });
    await screen.findByRole('button', { name: /Figma,/ });

    fireEvent.click(screen.getByRole('button', { name: /Expiring within 90 days \(1\)/ }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Notion,/ })).toBeNull();
    });
    expect(await screen.findByRole('button', { name: /Figma,/ })).toBeTruthy();
    expect(mockLicenses.mock.calls.some((c) => (c[0] as { scope?: string })?.scope === 'expiring')).toBe(true);
  });

  it('deep-links ?open=<uuid> to the detail drawer', async () => {
    renderLicenses('/licenses?open=lic-zoom');
    const dialog = await screen.findByRole('dialog', { name: 'Zoom' });
    expect(within(dialog).getAllByText('Zoom Video').length).toBeGreaterThan(0);
  });

  it('validates the register form (name required) without calling the API', async () => {
    renderLicenses();
    await screen.findByRole('button', { name: /Figma,/ });
    fireEvent.click(screen.getByRole('button', { name: /Add license/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Add license' });
    const nameInput = within(dialog).getByLabelText(/Software name/);
    fireEvent.change(nameInput, { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add license' }));
    expect(await within(dialog).findByText('Software name is required')).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('hides admin actions (register, add/drop/reclaim) for non-admins', async () => {
    setUser('EMPLOYEE');
    renderLicenses();
    await screen.findByRole('button', { name: /Slack,/ });
    expect(screen.queryByRole('button', { name: /Add license/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Add 2 seats to Slack/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Reclaim 2 seats/ })).toBeNull();
    expect(screen.getByText('Over limit')).toBeTruthy();
  });

  it('shows the empty state when the register is empty', async () => {
    mockLicenses.mockResolvedValue({ items: [], total: 0 });
    renderLicenses();
    expect(await screen.findByText(/No licenses registered yet/)).toBeTruthy();
    // Audit #16: shared page title, collapsed savings band (no ₹0 hero), and
    // exactly ONE Add license CTA (the page-head one).
    expect(screen.getByRole('heading', { level: 1, name: 'Licenses' })).toBeTruthy();
    expect(screen.getByText(/No savings found yet/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('₹0');
    expect(document.body.textContent).not.toContain('You could save');
    expect(screen.getAllByRole('button', { name: /Add license/ })).toHaveLength(1);
  });

  it('collapses the savings band to one line when licenses exist but nothing is saveable', async () => {
    // Zoom only: fully in use, so the saving is ₹0 with a non-empty register.
    mockLicenses.mockImplementation(async () => ({ items: [ZOOM], total: 1 }));
    renderLicenses();
    expect(await screen.findByText(/No savings found yet/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('₹0');
    expect(screen.queryByText(/You could save/)).toBeNull();
  });

  it('renders exactly one Add license CTA on a populated register (audit #16)', async () => {
    renderLicenses();
    await screen.findByRole('button', { name: /Figma,/ });
    expect(screen.getAllByRole('button', { name: /Add license/ })).toHaveLength(1);
  });

  it('shows an error panel with retry when the list fails', async () => {
    mockLicenses.mockRejectedValue(new Error('boom'));
    renderLicenses();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t load licenses');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('shows a loading state', async () => {
    mockLicenses.mockImplementation(() => new Promise(() => {}));
    renderLicenses();
    expect(await screen.findByText('Loading licenses…')).toBeTruthy();
  });

  it('full motion: savings counts to the exact API text, rows cascade (≤12), seat meters grow by transform', async () => {
    setMotionMode('full');
    const raf = stubRaf();
    renderLicenses();
    await screen.findByRole('button', { name: /Figma,/ });
    raf.flush();
    // AnimatedNumber final frame == the API-derived saving, formatted once.
    expect(
      [...document.querySelectorAll('[data-mo-number]')].map((el) => el.textContent),
    ).toEqual(['₹37,000']);
    // Row cascade via the shared stagger: all 4 rows animate (cap is 12).
    const items = document.querySelectorAll('ul.op-lic-rows [data-mo-item]');
    expect(items.length).toBe(4);
    expect(items[0].getAttribute('style') ?? '').toContain('--mo-i');
    // Seat meters: the shared Meter fills are transform-grown (mo-grow-bar
    // scaleX keyframes in shared motion CSS) at their FINAL widths — no
    // inline width/height animation, no transition in the view.
    const figmaRow = screen.getByRole('button', { name: /Figma,/ }).closest('li');
    expect(figmaRow).not.toBeNull();
    const fills = [...figmaRow!.querySelectorAll('.op-meter .mo-grow-bar')] as HTMLElement[];
    expect(fills).toHaveLength(2);
    expect(fills.map((f) => f.style.width)).toEqual(['15%', '10%']);
    for (const fill of fills) {
      expect(fill.getAttribute('data-axis')).toBe('x');
      expect(fill.style.getPropertyValue('--mo-ratio')).toBe('1');
      expect(fill.style.transition).toBe('');
      expect(fill.style.animationName).toBe('');
    }
    // Tab pill: one indicator glides between tabs (shared Choice binding).
    const tabs = screen.getByRole('group', { name: 'License views' });
    expect(tabs.querySelectorAll('[data-mo-indicator]')).toHaveLength(1);
    expect(tabs.querySelectorAll('[data-mo-key]')).toHaveLength(3);
  });

  it('reduced motion: no entrances, content and exact savings text present', async () => {
    setMotionMode('reduced');
    renderLicenses();
    await screen.findByRole('button', { name: /Figma,/ });
    // No cascade items in reduced mode; rows still render.
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /Slack,/ })).toBeTruthy();
    // AnimatedNumber settles synchronously on the exact text.
    expect(
      [...document.querySelectorAll('[data-mo-number]')].map((el) => el.textContent),
    ).toEqual(['₹37,000']);
    // Selected tab is carried by aria-pressed (the pill is CSS-hidden when
    // not full motion — same fallback as the shared Choice).
    expect(screen.getByRole('button', { name: /All Licenses/ }).getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-mo-indicator]')).not.toBeNull();
  });

  it('tab change holds previous rows and never flashes "Loading licenses…"', async () => {
    const base = mockLicenses.getMockImplementation() as (
      p?: { search?: string; scope?: string; limit?: number; offset?: number },
    ) => Promise<{ items: License[]; total: number }>;
    let resolveExpired!: (v: { items: License[]; total: number }) => void;
    mockLicenses.mockImplementation(
      (params?: { search?: string; scope?: string; limit?: number; offset?: number }) =>
        params?.scope === 'expired'
          ? new Promise<{ items: License[]; total: number }>((res) => {
              resolveExpired = res;
            })
          : base(params),
    );
    renderLicenses();
    await screen.findByRole('button', { name: /Slack,/ });
    fireEvent.click(screen.getByRole('button', { name: /Expired \(0\)/ }));
    // While the expired refetch is in flight the All rows stay put and the
    // cold-load text never appears (placeholderData: keepPreviousData).
    expect(screen.queryByText('Loading licenses…')).toBeNull();
    expect(screen.getByRole('button', { name: /Slack,/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Expired \(0\)/ }).getAttribute('aria-pressed')).toBe('true');
    resolveExpired({ items: [], total: 0 });
    expect(await screen.findByText('No expired licenses')).toBeTruthy();
    expect(screen.queryByText('Loading licenses…')).toBeNull();
  });
});
