import { useLayoutEffect, useRef } from 'react';

/**
 * Native Popover API helpers (MWG wave C).
 *
 * All app dropdowns/menus/popovers render with `popover="auto"` and are
 * shown imperatively; the browser then owns top-layer promotion,
 * light-dismiss (outside pointer/focus) and Escape. React state stays in
 * sync via the popover's `toggle` event (see `useNativePopover`).
 *
 * The menus are conditionally rendered (`{open && ...}`), so declarative
 * `popoverTarget`/`popoverTargetAction` invokers are unsuitable — the target
 * does not exist while closed. Imperative show/hide + `toggle` sync gives
 * the same native behavior while keeping React as the mount owner.
 */

/** True when the runtime implements the native Popover API. */
export function popoverSupported(): boolean {
  return (
    typeof HTMLElement !== 'undefined' &&
    typeof (HTMLElement.prototype as unknown as { showPopover?: unknown }).showPopover === 'function'
  );
}

/**
 * Show a `popover` element. No-op where the API is missing (legacy
 * browsers — the element simply renders as a normal fixed-position div and
 * `useNativePopover`'s manual fallback owns dismissal) and tolerant of
 * double-show (React StrictMode remounts effects).
 */
export function showPopoverEl(el: HTMLElement | null): void {
  if (!el || typeof el.showPopover !== 'function') return;
  try {
    el.showPopover();
  } catch {
    /* already showing — harmless */
  }
}

/**
 * Hide a shown `popover` element. Fires the element's `toggle` event, so
 * React close paths that call this stay in sync through the same
 * `onNativeDismiss` handler as browser-initiated dismissal. Tolerant of
 * double-hide (e.g. called again from the `toggle` handler itself).
 */
export function hidePopoverEl(el: HTMLElement | null): void {
  if (!el || typeof el.hidePopover !== 'function') return;
  try {
    el.hidePopover();
  } catch {
    /* already hidden — harmless */
  }
}

/**
 * iOS visual-viewport awareness.
 *
 * On iOS Safari the soft keyboard shrinks/pans the *visual* viewport
 * (`window.visualViewport`) without firing window `resize`/`scroll`
 * (the pan can happen with no scroll event at all) and `100dvh` ignores
 * the keyboard. Placement measured against `window.innerHeight` therefore
 * goes stale while the trigger (inside a scrolled dialog) moves — the
 * menu landed on top of its own trigger. All measured-fixed popovers
 * place against `viewportBox()` (visualViewport when present, layout
 * viewport otherwise) and reposition on visualViewport resize/scroll.
 */
export interface ViewportBox {
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

/** The currently visible box: `window.visualViewport` when present. */
export function viewportBox(): ViewportBox {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (vv) {
    const top = vv.offsetTop || 0;
    const left = vv.offsetLeft || 0;
    return {
      top,
      left,
      width: vv.width,
      height: vv.height,
      right: left + vv.width,
      bottom: top + vv.height,
    };
  }
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  const height = typeof window !== 'undefined' ? window.innerHeight : 0;
  return { top: 0, left: 0, width, height, right: width, bottom: height };
}

/**
 * Subscribe to visualViewport `resize` AND `scroll` (both fire as the iOS
 * keyboard opens/pans). No-op where visualViewport is unsupported.
 * Returns the unsubscribe function.
 */
export function subscribeVisualViewport(handler: () => void): () => void {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (!vv) return () => {};
  vv.addEventListener('resize', handler, { passive: true });
  vv.addEventListener('scroll', handler, { passive: true });
  return () => {
    vv.removeEventListener('resize', handler);
    vv.removeEventListener('scroll', handler);
  };
}

/**
 * Dismiss the soft keyboard before a menu opens. Tapping a button does
 * not move focus on iOS Safari, so a focused textarea would keep its
 * keyboard up under the menu. Scoped: only INPUT/TEXTAREA blur, never
 * buttons/links, and never `except` (the menu's own search filter).
 */
export function dismissSoftKeyboard(except?: HTMLElement | null): void {
  const el = document.activeElement;
  if (!el || el === except) return;
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
    (el as HTMLInputElement | HTMLTextAreaElement).blur();
  }
}

/** Minimum combined space (above+below trigger, inside the box) to show a menu. */
export const MIN_MENU_SPACE = 120;

/**
 * True when a menu should close instead of lying about its placement:
 * the trigger is entirely outside the visible box, or the keyboard has
 * covered so much that above+below space is under MIN_MENU_SPACE.
 * Strict inequalities keep zero-size jsdom rects (top==bottom==box.top)
 * "visible", matching pre-existing test behaviour.
 */
export function menuShouldClose(
  r: { top: number; bottom: number; left: number; right: number },
  box: ViewportBox,
): boolean {
  if (r.bottom < box.top || r.top > box.bottom || r.right < box.left || r.left > box.right) {
    return true;
  }
  const spaceAbove = r.top - box.top;
  const spaceBelow = box.bottom - r.bottom;
  return spaceAbove + spaceBelow < MIN_MENU_SPACE;
}

/** Clamp a menu `top` inside `[box.top + 8, box.bottom - menuHeight - 8]`. */
export function clampMenuTop(preferred: number, box: ViewportBox, menuHeight: number): number {
  const min = box.top + 8;
  const max = box.bottom - menuHeight - 8;
  if (max < min) return min;
  return Math.max(min, Math.min(preferred, max));
}

/** Minimal structural ref type (covariant — accepts any element ref). */
export interface PopoverRef {
  readonly current: HTMLElement | null;
}

interface NativePopoverOpts {
  /** Whether the popover element is currently mounted. */
  open: boolean;
  /**
   * Called when the browser natively dismisses the popover
   * (light-dismiss or Escape surface as `toggle` with `newState: closed`).
   * Must be idempotent — it also fires after React-initiated `hidePopoverEl`.
   */
  onNativeDismiss: () => void;
  /**
   * Refs considered "inside" for the legacy fallback's outside-click check.
   * Only used in browsers without the Popover API.
   */
  insideRefs?: readonly PopoverRef[];
}

/**
 * Wire a conditionally-rendered `popover="auto"` element to the native API:
 * show on mount, sync React state on native dismiss, and fall back to manual
 * outside-mousedown + Escape dismissal where the API is unsupported.
 *
 * React-initiated closes must call `hidePopoverEl(ref.current)` before
 * unmounting so the `toggle` ordering stays deterministic.
 */
export function useNativePopover(
  popRef: PopoverRef,
  { open, onNativeDismiss, insideRefs }: NativePopoverOpts,
): void {
  const dismissRef = useRef(onNativeDismiss);
  dismissRef.current = onNativeDismiss;
  const insideRef = useRef(insideRefs);
  insideRef.current = insideRefs;

  useLayoutEffect(() => {
    if (!open) return;
    const el = popRef.current;
    if (!el) return;
    if (popoverSupported()) {
      showPopoverEl(el);
      // `toggle` does not bubble — listen on the element itself.
      const onToggle = (e: Event) => {
        if ((e as ToggleEvent).newState === 'closed') dismissRef.current();
      };
      el.addEventListener('toggle', onToggle);
      return () => {
        el.removeEventListener('toggle', onToggle);
      };
    }
    // Legacy fallback (no Popover API): manual light-dismiss + Escape.
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      const inside = (insideRef.current ?? []).some((r) => r.current?.contains(t));
      if (!inside) dismissRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismissRef.current();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
    // popRef is a stable ref object; callbacks flow through refs so the
    // wiring only (re)attaches on open transitions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}
