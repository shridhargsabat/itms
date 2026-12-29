// Shared motion foundation (plan Part B). AnimatedList is deliberately
// NOT exported here — import it from '@/motion/AnimatedList' so motion/react
// stays out of the entry chunk.
export {
  DUR,
  EASE,
  SPRING,
  STAGGER,
  FADE_FLOOR,
  TOAST_DURATION_MS,
  TOAST_UNDO_DURATION_MS,
  NAV_PROGRESS_DELAY_MS,
  GHOST_NODE_CAP,
  ANIMATED_LIST_FALLBACK_LIMIT,
  staggerDelayMs,
  staggerIndex,
  type MotionMode,
} from './tokens';
export { MotionProvider, type MotionProviderProps } from './MotionProvider';
export { useMotionMode } from './useMotionMode';
export { installFreezeGuard, finishFiniteMoAnimations } from './freezeGuard';
export { PageTransition } from './PageTransition';
export { useScrollMemory } from './useScrollMemory';
export { Reveal, PageReveal, type RevealProps } from './Reveal';
export { Stagger, StaggerItem, staggerProps } from './Stagger';
export { Pressable, useSlidingIndicator, type PressableProps } from './Pressable';
export { Collapsible } from './Collapsible';
export { AnimatedNumber, GrowBar, DrawPath, Ring, type RingPart } from './Data';
export { useExitGhost, flushExitGhosts, type GhostKind } from './useExitGhost';
export { ToastStack, useToast, type ToastApi, type ShowToastOptions } from './ToastStack';
export { Skeleton, EmptyReveal, type SkeletonShape } from './Skeleton';
export { celebrate, type CelebrateOptions } from './celebrate';
export { NavProgress, NAV_PROGRESS_START_EVENT, NAV_PROGRESS_END_EVENT } from './NavProgress';
