import { setForcedMotionMode } from './mode';
import { flushExitGhosts } from './useExitGhost';
import type { MotionMode } from './tokens';

/** Force the motion mode for a test (also sets html[data-motion]). */
export function setMotionMode(mode: MotionMode | 'auto'): void {
  if (mode === 'auto') {
    setForcedMotionMode(null);
    delete document.documentElement.dataset.motion;
    // Re-apply the live mode exactly like MotionProvider would.
    document.documentElement.dataset.motion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'reduced'
        : 'full';
    return;
  }
  setForcedMotionMode(mode);
  document.documentElement.dataset.motion = mode;
}

/** Stub IntersectionObserver that immediately reports every element as
 *  intersecting (restored by vi.restoreAllMocks / the returned restore fn). */
export function mockIntersectionObserver(): () => void {
  const original = window.IntersectionObserver;
  class MockIO {
    private readonly cb: IntersectionObserverCallback;
    constructor(cb: IntersectionObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      this.cb(
        [{ isIntersecting: true, target: el } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  window.IntersectionObserver = MockIO as unknown as typeof IntersectionObserver;
  return () => {
    window.IntersectionObserver = original;
  };
}

/** Remove any exit ghosts left in the DOM. */
export function flushGhosts(): void {
  flushExitGhosts();
}
