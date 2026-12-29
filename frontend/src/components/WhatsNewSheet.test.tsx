import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WhatsNewSheet from './WhatsNewSheet';
import { setMotionMode } from '@/motion/testing';
import type { WhatsNewItem } from '@/lib/whatsNew';

// The sheet's "See all changes" is a router <Link> — always render inside
// a router so navigation is client-side (no full reload).
function renderSheet(ui: ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

const ITEMS: WhatsNewItem[] = [
  { sha: 'abc1234', pr: 532, title: 'fix(opus): stop iOS dropdown self-close on keyboard pan', date: '2026-12-26' },
  { sha: 'def5678', pr: 530, title: 'feat: shared pagination component', date: '2026-12-26' },
  { sha: '9999999', pr: null, title: 'tidy the settings copy', date: '2026-12-25' },
];

afterEach(() => {
  cleanup();
  setMotionMode('off');
  localStorage.clear();
  document.documentElement.removeAttribute('data-family');
});

describe('WhatsNewSheet', () => {
  it('renders humanised items with PR numbers, type chips, the build line and Got it', () => {
    const onClose = vi.fn();
    renderSheet(<WhatsNewSheet open build="itms-abcdef12" items={ITEMS} onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: /what's new/i });
    expect(dialog.getAttribute('aria-modal')).toBe('true');

    expect(screen.getByText('build itms-abcdef12')).toBeTruthy();
    // Humanised: prefix stripped, first letter capitalised, rest verbatim.
    expect(screen.getByText('Stop iOS dropdown self-close on keyboard pan')).toBeTruthy();
    expect(screen.getByText('Shared pagination component')).toBeTruthy();
    expect(screen.getByText('Tidy the settings copy')).toBeTruthy();
    // Quiet PR refs + type chips.
    expect(screen.getByText('#532')).toBeTruthy();
    expect(screen.getByText('#530')).toBeTruthy();
    expect(screen.getByText('Fix')).toBeTruthy();
    expect(screen.getByText('Feature')).toBeTruthy();
    // Grouped by Intl-formatted date (never raw ISO).
    expect(screen.getByText('Dec 26, 2026')).toBeTruthy();
    expect(screen.getByText('Dec 25, 2026')).toBeTruthy();
    expect(screen.queryByText('2026-12-26')).toBeNull();
    expect(screen.queryByText('2026-12-25')).toBeNull();
    // Escape hatch to the full-history page.
    const all = screen.getByRole('link', { name: 'See all changes' });
    expect(all.getAttribute('href')).toBe('/changelog');

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('groups items by their displayed date (same formatted day = one heading)', () => {
    const mixed: WhatsNewItem[] = [
      { sha: 'aa1', pr: 1, title: 'first change', date: '2026-12-26' },
      { sha: 'bb2', pr: 2, title: 'second change', date: '2026-12-26T09:15:00.000Z' },
      { sha: 'cc3', pr: 3, title: 'older change', date: '2026-12-24' },
    ];
    renderSheet(<WhatsNewSheet open build="itms-x" items={mixed} onClose={vi.fn()} />);
    expect(screen.getAllByText('Dec 26, 2026')).toHaveLength(1);
    expect(screen.getByText('Dec 24, 2026')).toBeTruthy();
    expect(screen.getByText('First change')).toBeTruthy();
    expect(screen.getByText('Second change')).toBeTruthy();
  });

  it('empty manifest shows the graceful fallback copy', () => {
    renderSheet(<WhatsNewSheet open build="itms-abcdef12" items={[]} onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: /what's new/i })).toBeTruthy();
    expect(screen.getByText('No change notes for this build.')).toBeTruthy();
  });

  it('Escape (native dialog cancel) closes and focus returns to the opener', () => {
    const onClose = vi.fn();
    const opener = document.createElement('button');
    opener.textContent = 'opener';
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = renderSheet(<WhatsNewSheet open build="itms-x" items={ITEMS} onClose={onClose} />);
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    // OpusModal owns Escape via window keydown; the glass Modal via the
    // native dialog `cancel`. Fire both — exactly one routes to onClose.
    fireEvent.keyDown(window, { key: 'Escape' });
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('not rendered when closed', () => {
    renderSheet(<WhatsNewSheet open={false} build="itms-x" items={ITEMS} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('caps the popup at the 30 most recent items (full history lives on /changelog)', () => {
    const many: WhatsNewItem[] = Array.from({ length: 45 }, (_, i) => ({
      sha: `sha${i}`,
      pr: 1000 - i,
      title: `change number ${i + 1}`,
      date: '2026-12-26',
    }));
    renderSheet(<WhatsNewSheet open build="itms-x" items={many} onClose={vi.fn()} />);
    // First 30 render (humanised: capitalised)...
    expect(screen.getByText('Change number 1')).toBeTruthy();
    expect(screen.getByText('Change number 30')).toBeTruthy();
    // ...the 31st onward do not — the popup never renders the full history.
    expect(screen.queryByText('Change number 31')).toBeNull();
    expect(screen.queryByText('Change number 45')).toBeNull();
    // The escape hatch to the full list stays.
    expect(screen.getByRole('link', { name: 'See all changes' }).getAttribute('href')).toBe('/changelog');
  });

  it('glass path: items take stagger props in full motion mode, capped at the animated-items limit (C3)', () => {
    // Force the glass family (stored theme 'light') so the shared Modal
    // renders and the glass list takes staggerProps; the opus path is
    // untouched by C3.
    localStorage.setItem('itms_theme', 'light');
    setMotionMode('full');
    const many: WhatsNewItem[] = Array.from({ length: 15 }, (_, i) => ({
      sha: `st${i}`,
      pr: 2000 - i,
      title: `staggered change ${i + 1}`,
      date: '2026-12-26',
    }));
    renderSheet(<WhatsNewSheet open build="itms-x" items={many} onClose={vi.fn()} />);
    const firstItem = screen.getByText('Staggered change 1').closest('li');
    expect(firstItem?.hasAttribute('data-mo-item')).toBe(true);
    // Past the 12-item animated cap items render plain (no stagger attrs).
    const thirteenth = screen.getByText('Staggered change 13').closest('li');
    expect(thirteenth?.hasAttribute('data-mo-item')).toBe(false);
    // The 30-cap + /changelog behaviour is unchanged.
    expect(screen.getByRole('link', { name: 'See all changes' }).getAttribute('href')).toBe('/changelog');
  });
});
