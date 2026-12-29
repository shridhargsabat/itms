import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WhatsNewSheet from './WhatsNewSheet';
import type { WhatsNewItem } from '@/lib/whatsNew';

const ITEMS: WhatsNewItem[] = [
  { sha: 'abc1234', pr: 532, title: 'fix(opus): stop iOS dropdown self-close on keyboard pan', date: '2026-12-26' },
  { sha: 'def5678', pr: 530, title: 'feat: shared pagination component', date: '2026-12-26' },
  { sha: '9999999', pr: null, title: 'tidy the settings copy', date: '2026-12-25' },
];

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute('data-family');
});

describe('WhatsNewSheet', () => {
  it('renders humanised items with PR numbers, type chips, the build line and Got it', () => {
    const onClose = vi.fn();
    render(<WhatsNewSheet open build="itms-abcdef12" items={ITEMS} onClose={onClose} />);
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
    render(<WhatsNewSheet open build="itms-x" items={mixed} onClose={vi.fn()} />);
    expect(screen.getAllByText('Dec 26, 2026')).toHaveLength(1);
    expect(screen.getByText('Dec 24, 2026')).toBeTruthy();
    expect(screen.getByText('First change')).toBeTruthy();
    expect(screen.getByText('Second change')).toBeTruthy();
  });

  it('empty manifest shows the graceful fallback copy', () => {
    render(<WhatsNewSheet open build="itms-abcdef12" items={[]} onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: /what's new/i })).toBeTruthy();
    expect(screen.getByText('No change notes for this build.')).toBeTruthy();
  });

  it('Escape (native dialog cancel) closes and focus returns to the opener', () => {
    const onClose = vi.fn();
    const opener = document.createElement('button');
    opener.textContent = 'opener';
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(<WhatsNewSheet open build="itms-x" items={ITEMS} onClose={onClose} />);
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
    render(<WhatsNewSheet open={false} build="itms-x" items={ITEMS} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
