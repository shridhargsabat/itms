/**
 * iOS standalone viewport-settle nudge.
 *
 * On first launch of the installed PWA (black-translucent status bar +
 * viewport-fit=cover), iOS WebKit can start with the layout viewport
 * shortened by the top safe-area inset (~59pt on Dynamic Island
 * devices): fixed bottom surfaces stop 59px above the physical screen
 * bottom, leaving a page-coloured band under the tab bar, until the
 * first touch/navigation re-settles the viewport. A guarded one-shot
 * scroll nudge (0 → 1 → 0 in a rAF) forces that re-settle at launch.
 *
 * Guards (all pinned in iosViewport.test.ts):
 * - standalone PWA only (matchMedia or iOS navigator.standalone);
 * - only while scrollY === 0 — never fights a user who already scrolled;
 * - only within ~2s of start;
 * - one-shot: the first successful nudge wins, later triggers no-op;
 * - silent in try/catch; cleanup removes listeners + cancels pending rAF.
 */

const SETTLE_WINDOW_MS = 2000;

type NavigatorWithStandalone = Navigator & { standalone?: boolean };

export function isStandalonePWA(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches
    ) {
      return true;
    }
    return (window.navigator as NavigatorWithStandalone)?.standalone === true;
  } catch {
    return false;
  }
}

/**
 * Start the settle watch: nudges on mount, re-tries on `pageshow` and on
 * the first `visualViewport` resize (whichever comes first to succeed),
 * subject to the guards above. Returns the cleanup (unmount).
 */
export function startIosViewportSettle(): () => void {
  if (!isStandalonePWA()) return () => {};
  const startedAt = Date.now();
  let cancelled = false;
  let nudged = false;
  let queued = false;
  let rafId: number | null = null;

  const tryNudge = (): void => {
    try {
      if (cancelled || nudged || queued) return;
      if (Date.now() - startedAt > SETTLE_WINDOW_MS) return;
      if (window.scrollY !== 0) return;
      queued = true;
      rafId = requestAnimationFrame(() => {
        queued = false;
        try {
          if (cancelled || nudged) return;
          if (Date.now() - startedAt > SETTLE_WINDOW_MS) return;
          if (window.scrollY !== 0) return;
          window.scrollTo(0, 1);
          window.scrollTo(0, 0);
          nudged = true;
        } catch {
          // Best-effort settle only; a failed scroll must never surface.
        }
      });
    } catch {
      queued = false;
    }
  };

  const onVisualViewportResize = (): void => {
    try {
      window.visualViewport?.removeEventListener('resize', onVisualViewportResize);
    } catch {
      // Listener bookkeeping only.
    }
    tryNudge();
  };

  try {
    window.addEventListener('pageshow', tryNudge);
  } catch {
    // No pageshow retry available; the mount nudge below still runs.
  }
  try {
    window.visualViewport?.addEventListener('resize', onVisualViewportResize);
  } catch {
    // Optional settle trigger only.
  }
  tryNudge();

  return () => {
    cancelled = true;
    try {
      window.removeEventListener('pageshow', tryNudge);
    } catch {
      // Cleanup is best-effort.
    }
    try {
      window.visualViewport?.removeEventListener('resize', onVisualViewportResize);
    } catch {
      // Cleanup is best-effort.
    }
    try {
      if (rafId !== null) cancelAnimationFrame(rafId);
    } catch {
      // Cleanup is best-effort.
    }
    rafId = null;
  };
}
