import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusChangelog from './OpusChangelog';
import { resetWhatsNewForTests, type WhatsNewManifest } from '@/lib/whatsNew';

const MANIFEST: WhatsNewManifest = {
  build: 'itms-abcdef12',
  generatedAt: '2026-12-28T00:00:00.000Z',
  items: [
    { sha: 'abc1234', pr: 532, title: 'fix(opus): stop iOS dropdown self-close on keyboard pan', date: '2026-12-28' },
    { sha: 'def5678', pr: 530, title: 'feat: shared pagination component', date: '2026-12-26' },
    { sha: '9999999', pr: null, title: 'tidy the settings copy', date: '2026-12-26' },
  ],
};

function stubFetchOk(manifest: WhatsNewManifest) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => manifest })));
}

beforeEach(() => {
  resetWhatsNewForTests();
  localStorage.clear();
  localStorage.setItem('itms_theme', 'opus-light');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetWhatsNewForTests();
  localStorage.clear();
  document.documentElement.removeAttribute('data-family');
});

describe('OpusChangelog', () => {
  it('renders the opus page with date groups, kind chips and #pr refs', async () => {
    stubFetchOk(MANIFEST);
    const { container } = render(<OpusChangelog />);

    expect(await screen.findByText('Stop iOS dropdown self-close on keyboard pan')).toBeTruthy();
    expect(container.querySelector('.op-changelog')).toBeTruthy();
    expect(container.querySelectorAll('.op-changelog-item')).toHaveLength(3);
    expect(container.querySelectorAll('.op-changelog-kindchip')).toHaveLength(2);
    expect(screen.getByRole('heading', { level: 1, name: 'Changelog' })).toBeTruthy();
    expect(screen.getByText(/3 of 3 changes · build itms-abcdef12/)).toBeTruthy();
    const dates = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(dates).toEqual(['Dec 28, 2026', 'Dec 26, 2026']);
    // Raw conventional prefix never renders.
    expect(screen.queryByText(/fix\(opus\):/)).toBeNull();
  });

  it('kind filter chips carry aria-pressed and filter the list', async () => {
    stubFetchOk(MANIFEST);
    render(<OpusChangelog />);
    await screen.findByText('Stop iOS dropdown self-close on keyboard pan');

    const featureChip = screen.getByRole('button', { name: 'Feature' });
    expect(featureChip.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(featureChip);
    expect(featureChip.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Shared pagination component')).toBeTruthy();
    expect(screen.queryByText('Stop iOS dropdown self-close on keyboard pan')).toBeNull();
    expect(screen.queryByText('Tidy the settings copy')).toBeNull();
  });

  it('empty manifest shows the opus empty state', async () => {
    stubFetchOk({ build: 'itms-00000000', generatedAt: '', items: [] });
    render(<OpusChangelog />);
    expect(await screen.findByText('No change notes yet.')).toBeTruthy();
  });
});
