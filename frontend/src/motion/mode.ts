import type { MotionMode } from './tokens';

export const MOTION_MODE_EVENT = 'itms-motion-mode-change';
const STORAGE_KEY = '__ITMS_MOTION_MODE__';

type GlobalWithMode = Window & { [STORAGE_KEY]?: MotionMode };

/** Forced mode override (tests + stubborn devices). The OS reduced-motion
 *  setting always wins over 'full'; a forced 'reduced'/'off' wins over OS. */
export function getForcedMotionMode(): MotionMode | null {
  if (typeof window === 'undefined') return null;
  const v = (window as GlobalWithMode)[STORAGE_KEY];
  return v === 'full' || v === 'reduced' || v === 'off' ? v : null;
}

export function setForcedMotionMode(mode: MotionMode | null): void {
  if (typeof window === 'undefined') return;
  if (mode === null) delete (window as Partial<GlobalWithMode>)[STORAGE_KEY];
  else (window as GlobalWithMode)[STORAGE_KEY] = mode;
  window.dispatchEvent(new CustomEvent(MOTION_MODE_EVENT));
}

function osReduced(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Current effective mode. OS 'reduce' always wins over a forced 'full'. */
export function currentMotionMode(): MotionMode {
  const forced = getForcedMotionMode();
  if (forced === 'off' || forced === 'reduced') return forced;
  if (osReduced()) return 'reduced';
  return forced ?? 'full';
}

/** Subscribe to OS-setting changes + forced-mode changes. Returns unsub. */
export function subscribeMotionMode(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const mq =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  mq?.addEventListener?.('change', onChange);
  window.addEventListener(MOTION_MODE_EVENT, onChange);
  return () => {
    mq?.removeEventListener?.('change', onChange);
    window.removeEventListener(MOTION_MODE_EVENT, onChange);
  };
}
