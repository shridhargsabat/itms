import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Modal from './Modal';
import Select from './Select';
import DatePicker from './DatePicker';
import UserPicker from './UserPicker';
import NotificationsBell from './NotificationsBell';
import ThemeToggle from './ThemeToggle';
import LoginThemeMenu from './LoginThemeMenu';
import UpdateToast from './UpdateToast';
import OfflineBanner from './OfflineBanner';
import AssetSpecModal from './AssetSpecModal';
import { setMotionMode, flushGhosts } from '@/motion/testing';
import type { Asset } from '@/api/types';

/**
 * C3 shared-overlay motion: every owned surface takes its shared enter
 * class, closes through an inert exit ghost (removed by the guarantee
 * timeout well within 1s; jsdom has no WAAPI finish here), and never
 * leaves a dialog/menu role or focus inside the ghost. Modal also pins
 * focus restore to the opener in the same tick as the close.
 */

const { mockUnread, mockList, mockUsers, promptState } = vi.hoisted(() => ({
  mockUnread: vi.fn(),
  mockList: vi.fn(),
  mockUsers: vi.fn(),
  promptState: { updateAvailable: true, reload: vi.fn() },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getUnreadCount: (...args: unknown[]) => mockUnread(...args),
    getNotifications: (...args: unknown[]) => mockList(...args),
    markNotificationRead: () => Promise.resolve(),
    markAllNotificationsRead: () => Promise.resolve(),
    listUsers: (...args: unknown[]) => mockUsers(...args),
    setThemePref: () => Promise.resolve(),
    getAssetLifecycle: () => Promise.resolve([]),
    listVendors: () => Promise.resolve([]),
    listLocations: () => Promise.resolve([]),
    listAssetMoves: () => Promise.resolve([]),
    listClaims: () => Promise.resolve([]),
    listAssetDocuments: () => Promise.resolve([]),
  };
});

vi.mock('@/lib/pwa', () => ({
  useUpdatePrompt: () => promptState,
}));

const SAMPLE_ASSET: Asset = {
  id: 'a1',
  asset_tag: 'AST-10014',
  name: 'Lenovo IdeaPad Slim 3 Laptop',
  category: 'LAPTOP',
  status: 'ASSIGNED',
  serial_number: '83K100CGIN',
  assigned_to_user_id: null,
  assigned_user_name: 'Aarav Gupta',
  purchase_date: '2026-01-15',
  warranty_expiry: '2029-01-15',
  unit_cost: null,
  expected_eol: null,
  specs: {},
  created_at: '2026-01-15T00:00:00Z',
  updated_at: '2026-01-15T00:00:00Z',
};

function qc() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

const flushMicro = () => act(async () => {});

/** Advance fake timers past every ghost guarantee (220ms + 200ms worst case) and assert none remain. */
function expectGhostsGone() {
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(document.querySelector('.mo-ghost')).toBeNull();
}

beforeEach(() => {
  vi.useRealTimers();
  // jsdom has no scrollIntoView (Select/DatePicker call it on open).
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  setMotionMode('off');
  promptState.updateAvailable = true;
  mockUnread.mockResolvedValue({ unread: 1 });
  mockList.mockResolvedValue({ items: [], total: 0 });
  mockUsers.mockResolvedValue({
    items: [{ id: 'u2', name: 'Second User', email: 'second@saplind.com', role: 'EMPLOYEE', active: true }],
    total: 1,
  });
});

afterEach(() => {
  cleanup();
  flushGhosts();
  setMotionMode('off');
  vi.useRealTimers();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('C3 shared overlay motion', () => {
  it('Modal: mo-sheet/mo-scrim enter, focus restored same tick on close, ghost without dialog role, removed within 1s', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open dialog
          </button>
          {open && (
            <Modal title="Motion modal" onClose={() => setOpen(false)}>
              <button type="button" onClick={() => setOpen(false)}>
                Done
              </button>
            </Modal>
          )}
        </>
      );
    }
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Open dialog' });
    opener.focus();
    fireEvent.click(opener);
    await flushMicro();
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('.mo-sheet')).not.toBeNull();
    expect(dialog.querySelector('.mo-scrim')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    // Focus is back on the opener immediately — the ghost never holds it.
    expect(document.activeElement).toBe(opener);
    await flushMicro();
    const ghost = document.querySelector('.mo-ghost-modal');
    expect(ghost).not.toBeNull();
    expect(ghost?.querySelector('[role]')).toBeNull();
    expect(ghost?.contains(document.activeElement)).toBe(false);
    // Regression (PR #558 review): the ghost clone must not replay the
    // sheet/scrim entrances — mo-sheet-in starts at the 0.4 fade floor and
    // translateY(28px), so a kept class visibly jumps the panel on close.
    // C1's strip (ENTRANCE_CLASSES) removes them from every clone node.
    expect(ghost?.querySelector('.mo-sheet')).toBeNull();
    expect(ghost?.querySelector('.mo-scrim')).toBeNull();
    // Layer preserved (inline zIndex 60), above the BottomNav sheet (55).
    expect((ghost as HTMLElement | null)?.style.zIndex).toBe('60');
    expectGhostsGone();
  });

  it('Select: mo-menu enter, exit ghost on close, popover stripped from the clone, removed within 1s', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<Select value="a" onChange={() => {}} options={[{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]} aria-label="Choice" />);
    fireEvent.click(screen.getByRole('button', { name: /choice|alpha/i }));
    await flushMicro();
    const listbox = screen.getByRole('listbox');
    expect(listbox.classList.contains('mo-menu')).toBe(true);
    expect(listbox.getAttribute('popover')).toBe('auto');

    fireEvent.click(screen.getByRole('option', { name: /alpha/i }));
    await flushMicro();
    expect(screen.queryByRole('listbox')).toBeNull();
    const ghost = document.querySelector('.mo-ghost-menu');
    expect(ghost).not.toBeNull();
    expect(ghost?.hasAttribute('popover')).toBe(false);
    expect(ghost?.querySelector('[role]')).toBeNull();
    expectGhostsGone();
  });

  it('DatePicker: mo-menu enter, exit ghost without the dialog role, removed within 1s', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<DatePicker value="" onChange={() => {}} aria-label="Date" />);
    fireEvent.click(screen.getByRole('button', { name: /date|select a date/i }));
    await flushMicro();
    const panel = screen.getByRole('dialog', { name: /choose date/i });
    expect(panel.classList.contains('mo-menu')).toBe(true);

    fireEvent.keyDown(panel, { key: 'Escape' });
    await flushMicro();
    expect(screen.queryByRole('dialog', { name: /choose date/i })).toBeNull();
    const ghost = document.querySelector('.mo-ghost-menu');
    expect(ghost).not.toBeNull();
    expect(ghost?.querySelector('[role]')).toBeNull();
    expectGhostsGone();
  });

  it('UserPicker: mo-menu enter, exit ghost on Escape, removed within 1s', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(
      <QueryClientProvider client={qc()}>
        <UserPicker value={null} onChange={() => {}} ariaLabel="Assignee" idPrefix="c3-user" />
      </QueryClientProvider>,
    );
    fireEvent.focus(screen.getByRole('combobox', { name: 'Assignee' }));
    await flushMicro();
    await flushMicro();
    const list = screen.getByRole('listbox');
    expect(list.classList.contains('mo-menu')).toBe(true);

    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Assignee' }), { key: 'Escape' });
    await flushMicro();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.querySelector('.mo-ghost-menu')).not.toBeNull();
    expectGhostsGone();
  });

  it('NotificationsBell: badge does not pop on first load, pops when the count rises, panel ghosts on close', async () => {
    setMotionMode('full');
    const client = qc();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <NotificationsBell />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const first = await screen.findByText('1');
    expect(first.classList.contains('mo-pop')).toBe(false);

    mockUnread.mockResolvedValue({ unread: 3 });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['unread-count'] });
    });
    const risen = await screen.findByText('3');
    await waitFor(() => expect(risen.classList.contains('mo-pop')).toBe(true));

    // Decrease (3 → 1, e.g. after reading some): no pop — the pop is armed
    // only for a rise past the previously rendered count.
    mockUnread.mockResolvedValue({ unread: 1 });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['unread-count'] });
    });
    const lowered = await screen.findByText('1');
    expect(lowered.classList.contains('mo-pop')).toBe(false);

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: /notifications \(1 unread\)/i }));
    await flushMicro();
    expect(screen.getByText('Notifications').closest('.mo-menu')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /notifications \(1 unread\)/i }));
    await flushMicro();
    expect(document.querySelector('.mo-ghost-menu')).not.toBeNull();
    expectGhostsGone();
  });

  it('ThemeToggle: mo-menu enter, ghost on choose-close, removed within 1s', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<ThemeToggle />);
    fireEvent.click(screen.getByRole('button', { name: /theme/i }));
    await flushMicro();
    expect(screen.getByRole('menu').classList.contains('mo-menu')).toBe(true);

    fireEvent.click(screen.getByRole('menuitemradio', { name: /terminal/i }));
    await flushMicro();
    expect(screen.queryByRole('menu')).toBeNull();
    const themeGhost = document.querySelector('.mo-ghost-menu') as HTMLElement | null;
    expect(themeGhost).not.toBeNull();
    // Menu sits at z-50 (tied with the BottomNav) — the ghost floor lifts it.
    expect(themeGhost?.style.zIndex).toBe('56');
    expectGhostsGone();
  });

  it('LoginThemeMenu: mo-menu enter, ghost on choose-close, removed within 1s', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<LoginThemeMenu />);
    fireEvent.click(screen.getByRole('button', { name: /login theme/i }));
    await flushMicro();
    expect(screen.getByRole('menu').classList.contains('mo-menu')).toBe(true);

    fireEvent.click(screen.getByRole('menuitemradio', { name: /terminal/i }));
    await flushMicro();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.querySelector('.mo-ghost-menu')).not.toBeNull();
    expectGhostsGone();
  });

  it('UpdateToast: mo-toast enter, toast ghost when the prompt clears', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    const { rerender } = render(<UpdateToast />);
    expect(screen.getByText(/new version is available/i).closest('.mo-toast')).not.toBeNull();

    promptState.updateAvailable = false;
    rerender(<UpdateToast />);
    await flushMicro();
    // The real surface is gone; only the inert ghost clone (same copy) remains until it times out.
    const ghost = document.querySelector('.mo-ghost-toast');
    expect(ghost).not.toBeNull();
    expect(ghost?.textContent).toContain('new version is available');
    expectGhostsGone();
    expect(screen.queryByText(/new version is available/i)).toBeNull();
  });

  it('OfflineBanner: mo-toast enter, toast ghost when connectivity returns', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    const realOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      render(<OfflineBanner />);
      const banner = screen.getByRole('status');
      expect(banner.classList.contains('mo-toast')).toBe(true);

      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      await flushMicro();
      expect(screen.queryByRole('status')).toBeNull();
      expect(document.querySelector('.mo-ghost-toast')).not.toBeNull();
      expectGhostsGone();
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: realOnLine, configurable: true });
    }
  });

  it('AssetSpecModal: mo-drawer panel + mo-scrim scrim enter, drawer+scrim ghosts on close, no dialog role in ghosts', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    function Harness() {
      const [asset, setAsset] = useState<Asset | null>(SAMPLE_ASSET);
      return (
        <QueryClientProvider client={qc()}>
          <button type="button" onClick={() => setAsset(SAMPLE_ASSET)}>
            Reopen
          </button>
          <AssetSpecModal asset={asset} onClose={() => setAsset(null)} />
        </QueryClientProvider>
      );
    }
    render(<Harness />);
    await flushMicro();
    await flushMicro();
    const panel = screen.getByRole('dialog', { name: /asset details/i });
    expect(panel.classList.contains('mo-drawer')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await flushMicro();
    expect(screen.queryByRole('dialog', { name: /asset details/i })).toBeNull();
    expect(document.querySelector('.mo-ghost-drawer')).not.toBeNull();
    expect(document.querySelector('.mo-ghost-scrim')).not.toBeNull();
    // Neither surface carries a z-index of its own — the shared ghost floor
    // (56) lifts both above the BottomNav sheet (55) / nav (50) during exit.
    document.querySelectorAll<HTMLElement>('.mo-ghost').forEach((g) => {
      expect(g.querySelector('[role]')).toBeNull();
      expect(g.style.zIndex).toBe('56');
    });
    expectGhostsGone();
  });
});
