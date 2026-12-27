import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  humaniseWhatsNewTitle,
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
});
