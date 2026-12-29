import { useSyncExternalStore } from 'react';
import { currentMotionMode, subscribeMotionMode } from './mode';
import type { MotionMode } from './tokens';

export type { MotionMode };

/**
 * Reactive motion mode: 'full' | 'reduced' | 'off'.
 * Listens for OS prefers-reduced-motion changes (the OS setting always
 * wins) — deliberately NOT the motion library's cached useReducedMotion().
 */
export function useMotionMode(): MotionMode {
  return useSyncExternalStore(subscribeMotionMode, currentMotionMode, () => 'full' as MotionMode);
}
