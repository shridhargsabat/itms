import { useEffect, type ReactNode } from 'react';
import { useMotionMode } from './useMotionMode';
import { installFreezeGuard } from './freezeGuard';
import type { MotionMode } from './tokens';

export interface MotionProviderProps {
  children: ReactNode;
  /** Optional forced mode (tests / a future in-app switch). The OS
   *  reduced-motion setting still wins over 'full' — see useMotionMode. */
  mode?: MotionMode;
}

/**
 * Sets html[data-motion], installs the freeze guard, and one passive
 * press listener for [data-mo-press] targets (marks .mo-pressing between
 * pointerdown and pointerup so press feedback does not depend on :active
 * support inside scroll containers). No per-component listeners.
 */
export function MotionProvider({ children, mode }: MotionProviderProps) {
  const liveMode = useMotionMode();
  const effective: MotionMode =
    mode === 'off' || mode === 'reduced' ? mode : liveMode;

  useEffect(() => {
    document.documentElement.dataset.motion = effective;
  }, [effective]);

  useEffect(() => installFreezeGuard(), []);

  useEffect(() => {
    let pressing: HTMLElement | null = null;
    const onDown = (e: PointerEvent) => {
      const t = (e.target as HTMLElement | null)?.closest?.('[data-mo-press]') as HTMLElement | null;
      if (!t) return;
      pressing = t;
      t.classList.add('mo-pressing');
    };
    const onUp = () => {
      pressing?.classList.remove('mo-pressing');
      pressing = null;
    };
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    window.addEventListener('pointercancel', onUp, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  return <>{children}</>;
}
