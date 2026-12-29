import { useEffect, useRef, useState } from 'react';
import { NAV_PROGRESS_DELAY_MS } from './tokens';

export const NAV_PROGRESS_START_EVENT = 'itms:nav-start';
export const NAV_PROGRESS_END_EVENT = 'itms:nav-end';

/**
 * Thin top progress bar, shown only if a route load takes over 150ms.
 * Adoption (shell card) fires NAV_PROGRESS_START_EVENT when a lazy chunk
 * load begins and NAV_PROGRESS_END_EVENT when it settles; popstate counts
 * as a start+end pair. Until then this renders nothing (no visual change).
 */
export function NavProgress() {
  const [visible, setVisible] = useState(false);
  const showTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);

  useEffect(() => {
    const clearShow = () => {
      if (showTimer.current !== null) window.clearTimeout(showTimer.current);
      showTimer.current = null;
    };
    const onStart = () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
      clearShow();
      showTimer.current = window.setTimeout(() => setVisible(true), NAV_PROGRESS_DELAY_MS);
    };
    const onEnd = () => {
      clearShow();
      hideTimer.current = window.setTimeout(() => setVisible(false), 120);
    };
    window.addEventListener(NAV_PROGRESS_START_EVENT, onStart);
    window.addEventListener(NAV_PROGRESS_END_EVENT, onEnd);
    window.addEventListener('popstate', onEnd);
    return () => {
      window.removeEventListener(NAV_PROGRESS_START_EVENT, onStart);
      window.removeEventListener(NAV_PROGRESS_END_EVENT, onEnd);
      window.removeEventListener('popstate', onEnd);
      clearShow();
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, []);

  if (!visible) return null;
  return (
    <div
      role="progressbar"
      aria-label="Loading page"
      data-mo-essential=""
      data-mo-nav-progress=""
      className="mo-nav-progress"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        height: 3,
        zIndex: 10001,
        background: 'var(--t-accent, #888)',
      }}
    />
  );
}
