// TS mirror of the --mo-* tokens in motion.css. A parity test
// (tokens.test.ts) fails if the two drift apart.
export const DUR = {
  instant: 80,
  fast: 140,
  base: 220,
  slow: 340,
  data: 700,
  celebrate: 900,
} as const;

export const EASE = {
  standard: [0.2, 0, 0, 1],
  enter: [0.22, 0.68, 0.32, 1],
  exit: [0.4, 0, 1, 1],
  emphasized: [0.34, 1.4, 0.64, 1],
} as const;

export const SPRING = {
  snappy: { type: 'spring', stiffness: 520, damping: 38 },
  gentle: { type: 'spring', stiffness: 300, damping: 32 },
} as const;

export const STAGGER = { step: 35, max: 8, animatedItems: 12 } as const;

export const FADE_FLOOR = 0.4;
export const TOAST_DURATION_MS = 5_000;
export const TOAST_UNDO_DURATION_MS = 8_000;
export const NAV_PROGRESS_DELAY_MS = 150;
export const GHOST_NODE_CAP = 1_500;
export const ANIMATED_LIST_FALLBACK_LIMIT = 40;

export type MotionMode = 'full' | 'reduced' | 'off';

/** Delay for the i-th staggered item: step * min(i, max), capped by the
 *  animated-items limit (items past it never animate). */
export function staggerDelayMs(index: number): number {
  if (index < 0 || index >= STAGGER.animatedItems) return 0;
  return Math.min(index, STAGGER.max) * STAGGER.step;
}

/** CSS custom property carrying the (capped) stagger index. */
export function staggerIndex(index: number): number {
  return Math.min(Math.max(index, 0), STAGGER.max);
}
