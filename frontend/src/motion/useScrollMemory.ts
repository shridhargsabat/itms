import { useEffect } from 'react';
import { useInRouterContext, useNavigationType } from 'react-router-dom';

/**
 * Scroll memory for shells: saves scrollY under `key` on unmount and
 * restores it once on mount (after a frame, when content may be tall
 * enough) — but ONLY for POP navigations (browser Back/Forward, whose
 * initial entry also counts as POP). A PUSH/REPLACE to a previously
 * visited key is a fresh navigation and always goes to top; restoring
 * there would strand the user mid-page on a page they just chose.
 * Outside a Router there is no navigation type, so the legacy
 * restore-on-mount behaviour is kept.
 */
export function useScrollMemory(key: string): void {
  const inRouter = useInRouterContext();
  // Stable per mount: a component is either always inside a Router or
  // never, so this conditional hook call never changes between renders.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const navType = inRouter ? useNavigationType() : 'POP';
  const restore = navType === 'POP';
  useEffect(() => {
    const storageKey = `mo-scroll:${key}`;
    let saved: number | null = null;
    if (restore) {
      try {
        const raw = sessionStorage.getItem(storageKey);
        saved = raw === null ? null : Number(raw);
      } catch {
        saved = null;
      }
    }
    let raf = 0;
    if (restore && saved !== null && Number.isFinite(saved) && saved > 0) {
      raf = window.requestAnimationFrame(() => {
        if (document.documentElement.scrollHeight >= saved) {
          window.scrollTo(0, saved);
        }
      });
    } else {
      window.scrollTo(0, 0);
    }
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      try {
        sessionStorage.setItem(storageKey, String(window.scrollY));
      } catch {
        // storage unavailable — memory is best-effort
      }
    };
  }, [key, restore]);
}
