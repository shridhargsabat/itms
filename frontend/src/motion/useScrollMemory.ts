import { useEffect } from 'react';

/**
 * Scroll memory for shells: saves scrollY under `key` on unmount and
 * restores it once on mount (after a frame, when content may be tall
 * enough). A fresh navigation to a key with no saved value goes to top.
 */
export function useScrollMemory(key: string): void {
  useEffect(() => {
    const storageKey = `mo-scroll:${key}`;
    let saved: number | null = null;
    try {
      const raw = sessionStorage.getItem(storageKey);
      saved = raw === null ? null : Number(raw);
    } catch {
      saved = null;
    }
    let raf = 0;
    if (saved !== null && Number.isFinite(saved) && saved > 0) {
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
  }, [key]);
}
