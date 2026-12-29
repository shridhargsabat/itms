import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  filterWhatsNewByKind,
  formatWhatsNewDate,
  groupWhatsNewByDate,
  humaniseWhatsNewTitle,
  loadWhatsNewManifest,
  resetWhatsNewForTests,
  seenKeyFor,
  useWhatsNew,
  type WhatsNewManifest,
} from './whatsNew';

const MANIFEST: WhatsNewManifest = {
  build: 'itms-abcdef12',
  generatedAt: '2026-12-27T00:00:00.000Z',
  items: [
    { sha: 'abc1234', pr: 532, title: 'fix(opus): stop iOS dropdown self-close on keyboard pan', date: '2026-12-26' },
    { sha: 'def5678', pr: 530, title: 'feat: shared pagination component', date: '2026-12-26' },
  ],
};

function stubFetchOk(manifest: WhatsNewManifest) {
  const fn = vi.fn(async () => ({ ok: true, status: 200, json: async () => manifest }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => {
  resetWhatsNewForTests();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetWhatsNewForTests();
  localStorage.clear();
});

describe('humaniseWhatsNewTitle', () => {
  it('strips a conventional prefix, capitalises, and maps fix -> Fix chip', () => {
    expect(humaniseWhatsNewTitle('fix(opus): stop iOS dropdown self-close')).toEqual({
      label: 'Stop iOS dropdown self-close',
      kind: 'Fix',
    });
  });

  it('maps feat -> Feature and polish -> Polish', () => {
    expect(humaniseWhatsNewTitle('feat: shared pagination')).toEqual({ label: 'Shared pagination', kind: 'Feature' });
    expect(humaniseWhatsNewTitle('polish(nav): tidy spacing')).toEqual({ label: 'Tidy spacing', kind: 'Polish' });
  });

  it('keeps a plain title verbatim apart from the first letter, with no chip', () => {
    expect(humaniseWhatsNewTitle('stop iOS dropdown self-close')).toEqual({
      label: 'Stop iOS dropdown self-close',
      kind: undefined,
    });
    expect(humaniseWhatsNewTitle('refactor(core): split the client')).toEqual({
      label: 'Split the client',
      kind: undefined,
    });
  });

  it('does NOT strip a non-conventional colon prefix ("Security: …" keeps its first word)', () => {
    expect(humaniseWhatsNewTitle('Security: tighten session cookies')).toEqual({
      label: 'Security: tighten session cookies',
      kind: undefined,
    });
    expect(humaniseWhatsNewTitle('Note: deploy window moved')).toEqual({
      label: 'Note: deploy window moved',
      kind: undefined,
    });
  });

  it('strips the remaining conventional prefixes (docs/chore/test/build/ci/perf/style)', () => {
    expect(humaniseWhatsNewTitle('docs: update the runbook')).toEqual({ label: 'Update the runbook', kind: undefined });
    expect(humaniseWhatsNewTitle('chore(deps): bump vite')).toEqual({ label: 'Bump vite', kind: undefined });
    expect(humaniseWhatsNewTitle('perf: lazy-load the reports chart')).toEqual({
      label: 'Lazy-load the reports chart',
      kind: undefined,
    });
    expect(humaniseWhatsNewTitle('style: align ticket chips')).toEqual({ label: 'Align ticket chips', kind: 'Polish' });
    expect(humaniseWhatsNewTitle('fix!: correct the SLA maths')).toEqual({ label: 'Correct the SLA maths', kind: 'Fix' });
  });
});

describe('formatWhatsNewDate', () => {
  it('formats ISO dates with a stable Intl locale (no raw ISO in the UI)', () => {
    expect(formatWhatsNewDate('2026-12-26')).toBe('Dec 26, 2026');
    expect(formatWhatsNewDate('2026-01-05')).toBe('Jan 5, 2026');
  });

  it('same calendar day from a timestamp formats identically (grouping key)', () => {
    expect(formatWhatsNewDate('2026-12-26T23:30:00.000Z')).toBe(formatWhatsNewDate('2026-12-26'));
  });

  it('unparseable/empty dates fall back to the raw string', () => {
    expect(formatWhatsNewDate('not-a-date')).toBe('not-a-date');
    expect(formatWhatsNewDate('')).toBe('');
  });
});

describe('groupWhatsNewByDate + filterWhatsNewByKind (changelog page)', () => {
  const items = [
    { sha: 'b2', pr: 2, title: 'feat: older feature', date: '2026-12-26' },
    { sha: 'a1', pr: 1, title: 'fix: newer fix', date: '2026-12-28' },
    { sha: 'c3', pr: null, title: 'plain tidy', date: '2026-12-28' },
    { sha: 'd4', pr: 4, title: 'polish: shine', date: '' },
  ];

  it('groups by displayed date, newest first, undated last, preserving same-day order', () => {
    const groups = groupWhatsNewByDate(items);
    expect(groups.map((g) => g.label)).toEqual(['Dec 28, 2026', 'Dec 26, 2026', '']);
    expect(groups[0].items.map((i) => i.sha)).toEqual(['a1', 'c3']);
  });

  it('filters by humanised kind; unknown kinds appear only under All', () => {
    expect(filterWhatsNewByKind(items, 'All')).toHaveLength(4);
    expect(filterWhatsNewByKind(items, 'Fix').map((i) => i.sha)).toEqual(['a1']);
    expect(filterWhatsNewByKind(items, 'Feature').map((i) => i.sha)).toEqual(['b2']);
    expect(filterWhatsNewByKind(items, 'Polish').map((i) => i.sha)).toEqual(['d4']);
  });
});

describe('useWhatsNew', () => {
  it('first visit ever: stores the build silently and does not open', async () => {
    stubFetchOk(MANIFEST);
    const { result } = renderHook(() => useWhatsNew());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.unseen).toBe(false);
    expect(result.current.open).toBe(false);
    expect(localStorage.getItem(seenKeyFor(null))).toBe(MANIFEST.build);
  });

  it('seen + same build: nothing opens', async () => {
    stubFetchOk(MANIFEST);
    localStorage.setItem(seenKeyFor(null), MANIFEST.build);
    const { result } = renderHook(() => useWhatsNew());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.unseen).toBe(false);
    expect(result.current.open).toBe(false);
  });

  it('unseen build: opens once with unseen=true; Got it stores the build and closes', async () => {
    stubFetchOk(MANIFEST);
    localStorage.setItem(seenKeyFor(null), 'itms-old00000');
    const { result } = renderHook(() => useWhatsNew());
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(result.current.unseen).toBe(true);
    expect(result.current.build).toBe(MANIFEST.build);
    expect(result.current.items).toHaveLength(2);

    act(() => result.current.dismiss());
    expect(result.current.open).toBe(false);
    expect(result.current.unseen).toBe(false);
    expect(localStorage.getItem(seenKeyFor(null))).toBe(MANIFEST.build);
  });

  it('manual open shows items even when the build was already seen', async () => {
    stubFetchOk(MANIFEST);
    localStorage.setItem(seenKeyFor(null), MANIFEST.build);
    const { result } = renderHook(() => useWhatsNew());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.open).toBe(false);
    await act(async () => {
      await result.current.openManual();
    });
    expect(result.current.open).toBe(true);
    expect(result.current.items).toHaveLength(2);
  });

  it('per-user key: unseen is scoped to the signed-in user', async () => {
    stubFetchOk(MANIFEST);
    localStorage.setItem(seenKeyFor('u-admin'), 'itms-old00000');
    localStorage.setItem(seenKeyFor(null), MANIFEST.build);
    const { result } = renderHook(() => useWhatsNew({ userId: 'u-admin' }));
    await waitFor(() => expect(result.current.open).toBe(true));
    act(() => result.current.dismiss());
    expect(localStorage.getItem(seenKeyFor('u-admin'))).toBe(MANIFEST.build);
    // The generic fallback key is untouched by a per-user dismissal.
    expect(localStorage.getItem(seenKeyFor(null))).toBe(MANIFEST.build);
  });

  it('user switch A->B in one session: B still auto-opens for the same new build', async () => {
    stubFetchOk(MANIFEST);
    // Both users last saw an older build; neither has seen this one.
    localStorage.setItem(seenKeyFor('u-a'), 'itms-old00000');
    localStorage.setItem(seenKeyFor('u-b'), 'itms-old00000');
    const { result, rerender } = renderHook(
      ({ userId }: { userId: string }) => useWhatsNew({ userId }),
      { initialProps: { userId: 'u-a' } },
    );
    await waitFor(() => expect(result.current.open).toBe(true));
    // A dismisses ("Got it") — the build is now seen for A, sheet closed.
    act(() => result.current.dismiss());
    expect(result.current.open).toBe(false);
    expect(localStorage.getItem(seenKeyFor('u-a'))).toBe(MANIFEST.build);
    // Same browser session, sign in as B: B has not seen this build, so
    // the sheet must auto-open again (the global guard used to block it).
    rerender({ userId: 'u-b' });
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(result.current.unseen).toBe(true);
    act(() => result.current.dismiss());
    expect(localStorage.getItem(seenKeyFor('u-b'))).toBe(MANIFEST.build);
  });

  it('disabled (e.g. /login): does not evaluate or auto-open', async () => {
    stubFetchOk(MANIFEST);
    localStorage.setItem(seenKeyFor(null), 'itms-old00000');
    const { result } = renderHook(() => useWhatsNew({ enabled: false }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.open).toBe(false);
    expect(result.current.unseen).toBe(false);
  });

  it('manifest fetch failure (404/offline): shell-safe empty state, manual open still works', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
    const { result } = renderHook(() => useWhatsNew());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.manifest).toBeNull();
    expect(result.current.open).toBe(false);
    await act(async () => {
      await result.current.openManual();
    });
    expect(result.current.open).toBe(true);
    expect(result.current.items).toEqual([]);
  });

  it('manifest fetch throws: does not crash', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const { result } = renderHook(() => useWhatsNew());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.manifest).toBeNull();
    expect(result.current.open).toBe(false);
  });

  it('a failed manifest load is NOT cached: the next load retries the fetch', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        return calls === 1
          ? { ok: false, status: 503, json: async () => ({}) }
          : { ok: true, status: 200, json: async () => MANIFEST };
      }),
    );
    await expect(loadWhatsNewManifest()).resolves.toBeNull();
    // Failure cleared the cached promise, so this re-fetches and succeeds.
    await expect(loadWhatsNewManifest()).resolves.toEqual(MANIFEST);
    expect(calls).toBe(2);
    // A SUCCESS is cached: no third fetch.
    await expect(loadWhatsNewManifest()).resolves.toEqual(MANIFEST);
    expect(calls).toBe(2);
  });
});
