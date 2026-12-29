import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isStandalonePWA, startIosViewportSettle } from './iosViewport';

// iOS standalone viewport-settle nudge: on first launch the layout
// viewport can sit ~59pt short of the physical bottom (top safe-area
// inset) until the first touch/navigation, leaving a page-coloured band
// under the fixed tab bar. The guarded one-shot scroll nudge (0→1→0)
// forces WebKit to re-settle it. These tests pin the guards: standalone
// only, only while scrollY === 0, only within ~2s of start, one-shot,
// silent on failure, fully cleaned up.

const origMatchMedia = window.matchMedia;
const origScrollTo = window.scrollTo;

let now = 1000;
let scrollToMock: ReturnType<typeof vi.fn>;
let rafQueue: Array<() => void> = [];
const vvHandlers = new Map<string, Set<() => void>>();

function setScrollY(v: number) {
  Object.defineProperty(window, 'scrollY', { value: v, configurable: true });
}

function mockMatchMedia(matches: boolean) {
  window.matchMedia = vi.fn(() => ({
    matches,
    media: '(display-mode: standalone)',
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function mockVisualViewport() {
  const vv = {
    addEventListener: (ev: string, cb: () => void) => {
      if (!vvHandlers.has(ev)) vvHandlers.set(ev, new Set());
      vvHandlers.get(ev)!.add(cb);
    },
    removeEventListener: (ev: string, cb: () => void) => {
      vvHandlers.get(ev)?.delete(cb);
    },
  };
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  return vv;
}

function fireVisualViewportResize() {
  vvHandlers.get('resize')?.forEach((cb) => cb());
}

beforeEach(() => {
  now = 1000;
  rafQueue = [];
  vvHandlers.clear();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  scrollToMock = vi.fn();
  window.scrollTo = scrollToMock as typeof window.scrollTo;
  setScrollY(0);
  // Synchronous rAF by default; tests that queue callbacks override.
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    cb();
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  mockMatchMedia(false);
  // Default: not standalone on either signal.
  Object.defineProperty(window.navigator, 'standalone', { value: undefined, configurable: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.matchMedia = origMatchMedia;
  window.scrollTo = origScrollTo;
  delete (window.navigator as unknown as Record<string, unknown>).standalone;
  delete (window as unknown as Record<string, unknown>).visualViewport;
  delete (window as unknown as Record<string, unknown>).scrollY;
});

describe('isStandalonePWA', () => {
  it('is false when neither signal matches', () => {
    expect(isStandalonePWA()).toBe(false);
  });

  it('is true via matchMedia(display-mode: standalone)', () => {
    mockMatchMedia(true);
    expect(isStandalonePWA()).toBe(true);
  });

  it('is true via navigator.standalone (iOS signal)', () => {
    Object.defineProperty(window.navigator, 'standalone', { value: true, configurable: true });
    expect(isStandalonePWA()).toBe(true);
  });

  it('never throws when matchMedia throws', () => {
    window.matchMedia = vi.fn(() => {
      throw new Error('boom');
    }) as unknown as typeof window.matchMedia;
    expect(() => isStandalonePWA()).not.toThrow();
    expect(isStandalonePWA()).toBe(false);
  });
});

describe('startIosViewportSettle', () => {
  it('never nudges outside standalone', () => {
    const cleanup = startIosViewportSettle();
    window.dispatchEvent(new Event('pageshow'));
    expect(scrollToMock).not.toHaveBeenCalled();
    expect(() => cleanup()).not.toThrow();
  });

  it('nudges once on mount in standalone: scrollTo(0,1) then (0,0)', () => {
    mockMatchMedia(true);
    const cleanup = startIosViewportSettle();
    expect(scrollToMock).toHaveBeenCalledTimes(2);
    expect(scrollToMock.mock.calls[0]).toEqual([0, 1]);
    expect(scrollToMock.mock.calls[1]).toEqual([0, 0]);
    cleanup();
  });

  it('nudges via the navigator.standalone signal alone', () => {
    Object.defineProperty(window.navigator, 'standalone', { value: true, configurable: true });
    const cleanup = startIosViewportSettle();
    expect(scrollToMock).toHaveBeenCalledTimes(2);
    cleanup();
  });

  it('is one-shot: a later pageshow does not nudge again', () => {
    mockMatchMedia(true);
    const cleanup = startIosViewportSettle();
    expect(scrollToMock).toHaveBeenCalledTimes(2);
    scrollToMock.mockClear();
    window.dispatchEvent(new Event('pageshow'));
    expect(scrollToMock).not.toHaveBeenCalled();
    cleanup();
  });

  it('does not fight user scrolling: blocked while scrollY !== 0, retries on pageshow', () => {
    mockMatchMedia(true);
    setScrollY(120);
    const cleanup = startIosViewportSettle();
    expect(scrollToMock).not.toHaveBeenCalled();
    // User back at the top within the window: pageshow may nudge.
    setScrollY(0);
    window.dispatchEvent(new Event('pageshow'));
    expect(scrollToMock).toHaveBeenCalledTimes(2);
    cleanup();
  });

  it('never nudges after the ~2s settle window even if back at scrollY 0', () => {
    mockMatchMedia(true);
    setScrollY(120);
    const cleanup = startIosViewportSettle();
    setScrollY(0);
    now += 3000;
    window.dispatchEvent(new Event('pageshow'));
    expect(scrollToMock).not.toHaveBeenCalled();
    cleanup();
  });

  it('first visualViewport resize nudges (and removes its own listener)', () => {
    mockMatchMedia(true);
    mockVisualViewport();
    setScrollY(50);
    const cleanup = startIosViewportSettle();
    expect(scrollToMock).not.toHaveBeenCalled();
    setScrollY(0);
    fireVisualViewportResize();
    expect(scrollToMock).toHaveBeenCalledTimes(2);
    expect(vvHandlers.get('resize')?.size ?? 0).toBe(0);
    cleanup();
  });

  it('cleanup removes the pageshow path: no nudge after unmount', () => {
    mockMatchMedia(true);
    mockVisualViewport();
    setScrollY(80);
    const cleanup = startIosViewportSettle();
    cleanup();
    setScrollY(0);
    window.dispatchEvent(new Event('pageshow'));
    fireVisualViewportResize();
    expect(scrollToMock).not.toHaveBeenCalled();
  });

  it('cleanup cancels a queued rAF nudge', () => {
    mockMatchMedia(true);
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
      rafQueue.push(cb);
      return 7;
    });
    const cancelMock = vi.fn();
    vi.stubGlobal('cancelAnimationFrame', cancelMock);
    const cleanup = startIosViewportSettle();
    expect(rafQueue).toHaveLength(1);
    cleanup();
    expect(cancelMock).toHaveBeenCalledWith(7);
    rafQueue.forEach((cb) => cb());
    expect(scrollToMock).not.toHaveBeenCalled();
  });

  it('silent when scrollTo throws', () => {
    mockMatchMedia(true);
    scrollToMock.mockImplementation(() => {
      throw new Error('no scroll');
    });
    const cleanup = startIosViewportSettle();
    expect(() => cleanup()).not.toThrow();
  });
});
