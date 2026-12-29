import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Changelog from './Changelog';
import { resetWhatsNewForTests, type WhatsNewManifest } from '@/lib/whatsNew';

// Deliberately UNSORTED (older first): the page must still group newest-first.
const MANIFEST: WhatsNewManifest = {
  build: 'itms-abcdef12',
  generatedAt: '2026-12-28T00:00:00.000Z',
  items: [
    { sha: 'def5678', pr: 530, title: 'feat: shared pagination component', date: '2026-12-26' },
    { sha: 'abc1234', pr: 532, title: 'fix(opus): stop iOS dropdown self-close on keyboard pan', date: '2026-12-28' },
    { sha: '9999999', pr: null, title: 'tidy the settings copy', date: '2026-12-28' },
    { sha: '7777777', pr: 528, title: 'polish(nav): a sufficiently long changelog title that must wrap instead of overflowing the viewport on a narrow phone screen at all costs', date: '2026-12-26' },
  ],
};

function stubFetchOk(manifest: WhatsNewManifest) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => manifest })));
}

beforeEach(() => {
  resetWhatsNewForTests();
  localStorage.clear();
  // Force the glass family: the app default theme is opus now, and the
  // shared page branches on the resolved family.
  localStorage.setItem('itms_theme', 'light');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetWhatsNewForTests();
  localStorage.clear();
});

describe('Changelog (glass fallback view)', () => {
  it('groups by display date newest-first with humanised labels, kind chips, #pr refs, count and build', async () => {
    stubFetchOk(MANIFEST);
    render(<Changelog />);

    expect(await screen.findByText('Stop iOS dropdown self-close on keyboard pan')).toBeTruthy();
    // Humanised only — never the raw conventional prefix.
    expect(screen.queryByText(/fix\(opus\):/)).toBeNull();
    expect(screen.getByText('Shared pagination component')).toBeTruthy();
    expect(screen.getByText('Tidy the settings copy')).toBeTruthy();

    // Newest-first date groups as h2s (Dec 28 before Dec 26 despite the
    // unsorted manifest), formatted, never raw ISO.
    const dateHeadings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(dateHeadings).toEqual(['Dec 28, 2026', 'Dec 26, 2026']);
    expect(screen.queryByText('2026-12-28')).toBeNull();

    // Kind chips + PR refs; the no-kind item carries no chip.
    expect(screen.getByText('#532')).toBeTruthy();
    expect(screen.getByText('#530')).toBeTruthy();
    expect(screen.queryByText('#999')).toBeNull();
    const chips = screen.getAllByText(/^(Feature|Fix|Polish)$/).filter((el) => el.tagName === 'SPAN');
    expect(chips.map((c) => c.textContent).sort()).toEqual(['Feature', 'Fix', 'Polish']);

    // Header + meta.
    expect(screen.getByRole('heading', { level: 1, name: 'Changelog' })).toBeTruthy();
    expect(screen.getByText(/Every change shipped to ITMS/)).toBeTruthy();
    expect(screen.getByText(/4 changes · build itms-abcdef12/)).toBeTruthy();
  });

  it('kind filter chips toggle with aria-pressed and filter client-side', async () => {
    stubFetchOk(MANIFEST);
    render(<Changelog />);
    await screen.findByText('Stop iOS dropdown self-close on keyboard pan');

    const fixChip = screen.getByRole('button', { name: 'Fix' });
    const allChip = screen.getByRole('button', { name: 'All' });
    expect(allChip.getAttribute('aria-pressed')).toBe('true');
    expect(fixChip.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(fixChip);
    expect(fixChip.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Stop iOS dropdown self-close on keyboard pan')).toBeTruthy();
    expect(screen.queryByText('Shared pagination component')).toBeNull();
    expect(screen.queryByText('Tidy the settings copy')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Polish' }));
    expect(screen.queryByText('Stop iOS dropdown self-close on keyboard pan')).toBeNull();
    expect(screen.getByText(/sufficiently long changelog title/)).toBeTruthy();

    fireEvent.click(allChip);
    expect(screen.getByText('Shared pagination component')).toBeTruthy();
  });

  it('shows the honest empty state when the manifest has no items', async () => {
    stubFetchOk({ build: 'itms-00000000', generatedAt: '', items: [] });
    render(<Changelog />);
    expect(await screen.findByText('No change notes yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Fix' })).toBeNull();
  });

  it('shows the honest empty state when the manifest fetch 404s (never crashes)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
    render(<Changelog />);
    expect(await screen.findByText('No change notes yet.')).toBeTruthy();
  });

  it('shows a loading status while the manifest is in flight', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    render(<Changelog />);
    expect(screen.getByRole('status').textContent).toContain('Loading changes');
  });

  it('long titles render in a wrapping span (no horizontal overflow at 390px)', async () => {
    stubFetchOk(MANIFEST);
    render(<Changelog />);
    const long = await screen.findByText(/sufficiently long changelog title/);
    expect(long.className).toContain('[overflow-wrap:anywhere]');
  });
});
