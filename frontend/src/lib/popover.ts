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
 * The *layout* viewport box (`window.innerWidth/innerHeight`, origin 0,0).
 * `getBoundingClientRect()` coordinates live in this space, unlike the
 * visual viewport, which the iOS soft keyboard shrinks/pans without moving
 * layout. Used to tell a keyboard pan (trigger still in layout → re-place)
 * from a genuine scroll-away (trigger left layout → close).
 */
export function layoutViewportBox(): ViewportBox {
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  const height = typeof window !== 'undefined' ? window.innerHeight : 0;
  return { top: 0, left: 0, width, height, right: width, bottom: height };
}

/**
 * True when the primary pointer is coarse (touch). Focusing an `<input>`
 * on such a device raises the soft keyboard, which pans the visual
 * viewport — searchable menus must not autofocus their filter there
 * (t_bd17106f). Evaluated at call time; false where `matchMedia` is
 * unavailable (jsdom, legacy browsers), preserving desktop behaviour.
 */
export function hasCoarsePointer(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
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
 * the trigger is entirely outside the *layout* viewport (a genuine
 * scroll-away — `getBoundingClientRect` coordinates live in layout space),
 * or the visible above+below space inside the *visual* box is under
 * MIN_MENU_SPACE.
 *
 * Being outside the visual box alone does NOT close (t_bd17106f): the iOS
 * soft keyboard shrinks/pans the visual viewport while layout — and the
 * trigger's rect — stay put, so a trigger near the bottom of a sheet falls
 * "outside" the visual box the moment the keyboard rises, even though the
 * menu can simply flip/clamp into the space above the keyboard. Callers
 * pass `layoutViewportBox()` as `layoutBox`; the default (layout = visual)
 * preserves the legacy two-argument behaviour. Strict inequalities keep
 * zero-size jsdom rects (top==bottom==box.top) "visible".
 */
export function menuShouldClose(
  r: { top: number; bottom: number; left: number; right: number },
  box: ViewportBox,
  layoutBox: ViewportBox = box,
): boolean {
  if (
    r.bottom < layoutBox.top ||
    r.top > layoutBox.bottom ||
    r.right < layoutBox.left ||
    r.left > layoutBox.right
  ) {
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

/**
 * Same-gesture light-dismiss echo guard.
 *
 * On a real pointer press the browser light-dismisses an open
 * `popover="auto"` on `pointerdown` (the press is outside the popover),
 * queues `toggle` (newState closed) and React commits `open=false` —
 * then the `click` that ends the same press runs the trigger's toggle
 * handler, which now reads closed and RE-OPENS the menu. Automation
 * (pointerdown+click in one tick) never sees it; a finger press does.
 *
 * The echo is detectable instead of timed — and a dismiss is BOUND to
 * the press that caused it: a module-level capture `pointerdown`
 * listener records the press (time + target, still-active until
 * `pointerup`) and clears any earlier armed guard. `useNativePopover`
 * records each native dismiss with the popover element and its wrapper
 * (`insideRefs[0]`), but the guard arms ONLY when that dismiss follows
 * the recorded press in the same gesture — the press is still down (or
 * ended <400 ms ago, covering a queued `toggle` that lands after
 * `pointerup`) and not yet consumed by a bind or by an intervening
 * trigger click. An Escape / programmatic hide therefore never arms:
 * the opening press was already consumed by the click that opened the
 * menu, and no fresh press is active. While the press is still down
 * the armed guard never expires — a press held any length still
 * closes on release — and it is consumed by the first click it
 * blocks, so it can justify one echo. Once the press ends, the guard
 * expires shortly after (the echo `click` follows `pointerup` within
 * a frame or two): a `pointercancel`, or a `pointerup` that cannot
 * produce a trigger click (released off the press target), disarms
 * it immediately, and any armed guard still lapses
 * `ARMED_DISMISS_ECHO_MS` after press-end. Without that, a drag-off
 * or cancelled press would leave the guard armed indefinitely and
 * swallow the next pointer-less (keyboard) click. Cross-popover taps
 * (press dismisses A, opens B) and pointer-less clicks (keyboard/test)
 * are never blocked. Closes are never guarded — only open paths call
 * this.
 */
const PRESS_BIND_WINDOW_MS = 400;
/** After press-end, an armed guard lives only this long (echo-click window). */
const ARMED_DISMISS_ECHO_MS = 400;
let lastPointerDownAt = 0;
let lastPointerDownTarget: Node | null = null;
let pointerDownActive = false;
let pressEndedAt = 0;
let pressConsumed = true;
let armedDismissEls = new Set<HTMLElement>();
let armedPressTarget: Node | null = null;
let pointerDownTrackingInstalled = false;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** Install the once-for-the-app capture `pointerdown` recorder. */
export function ensurePointerDownTracking(): void {
  if (pointerDownTrackingInstalled || typeof document === 'undefined') return;
  pointerDownTrackingInstalled = true;
  document.addEventListener(
    'pointerdown',
    (e) => {
      lastPointerDownAt = nowMs();
      lastPointerDownTarget = e.target instanceof Node ? e.target : null;
      pointerDownActive = true;
      pressEndedAt = 0;
      pressConsumed = false;
      // A fresh press starts a new gesture: an earlier armed guard is
      // no longer this gesture's echo.
      armedDismissEls = new Set();
      armedPressTarget = null;
    },
    { capture: true, passive: true },
  );
  const endPress = (e: PointerEvent) => {
    pointerDownActive = false;
    pressEndedAt = nowMs();
    if (armedDismissEls.size === 0) return;
    // A cancelled press produces no click at all, and a release off
    // the press target produces a click on their common ancestor —
    // never on the trigger — so neither can be this gesture's echo.
    // Disarm now instead of leaving the guard to swallow the next
    // pointer-less click. A release on/inside the press target keeps
    // the guard for the imminent echo click; `dismissedBySameGesture`
    // lapses it `ARMED_DISMISS_ECHO_MS` after press-end regardless.
    if (e.type === 'pointercancel') {
      armedDismissEls = new Set();
      armedPressTarget = null;
      return;
    }
    const upTarget = e.target instanceof Node ? e.target : null;
    const canEchoOnTrigger =
      upTarget != null &&
      armedPressTarget != null &&
      (armedPressTarget.contains(upTarget) || upTarget.contains(armedPressTarget));
    if (!canEchoOnTrigger) {
      armedDismissEls = new Set();
      armedPressTarget = null;
    }
  };
  document.addEventListener('pointerup', endPress, { capture: true, passive: true });
  document.addEventListener('pointercancel', endPress, { capture: true, passive: true });
}

/**
 * Record a dismiss, binding it to the press that caused it when one is
 * in flight. `els` identifies the popover: its own element plus its
 * stable wrapper — the trigger guard passes the wrapper, which stays
 * mounted while the popover unmounts. A dismiss with no active,
 * unconsumed press (Escape, programmatic hide) arms nothing.
 */
export function recordPopoverDismiss(...els: (HTMLElement | null | undefined)[]): void {
  ensurePointerDownTracking();
  const at = nowMs();
  const bindable =
    !pressConsumed &&
    lastPointerDownAt > 0 &&
    (pointerDownActive || at - lastPointerDownAt <= PRESS_BIND_WINDOW_MS);
  armedDismissEls = bindable
    ? new Set(els.filter((el): el is HTMLElement => el != null))
    : new Set();
  armedPressTarget = bindable ? lastPointerDownTarget : null;
  if (bindable) pressConsumed = true;
}

/**
 * True exactly once when the last recorded dismiss was caused by the
 * current press, clearing the armed guard. With `el` (the calling
 * component's stable wrapper), the press target must be inside `el`
 * and the dismiss must belong to `el`'s popover. A consult with
 * nothing armed consumes the press for binding purposes — that click
 * already ended the gesture, so a later Escape cannot bind to it.
 */
export function dismissedBySameGesture(el?: HTMLElement | null): boolean {
  if (armedDismissEls.size === 0) {
    pressConsumed = true;
    return false;
  }
  // The press ended with no trigger click consuming the guard. The
  // echo click follows `pointerup` immediately, so an armed guard
  // consulted long after press-end is stale — drop it rather than
  // swallow a pointer-less click. A still-active (held) press has
  // `pressEndedAt === 0` and never lapses here.
  if (
    !pointerDownActive &&
    pressEndedAt > 0 &&
    nowMs() - pressEndedAt > ARMED_DISMISS_ECHO_MS
  ) {
    armedDismissEls = new Set();
    armedPressTarget = null;
    return false;
  }
  if (el && !armedDismissEls.has(el)) return false;
  if (el && (!armedPressTarget || !el.contains(armedPressTarget))) return false;
  armedDismissEls = new Set();
  armedPressTarget = null;
  return true;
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
    ensurePointerDownTracking();
    if (!open) return;
    const el = popRef.current;
    if (!el) return;
    if (popoverSupported()) {
      showPopoverEl(el);
      // `toggle` does not bubble — listen on the element itself.
      const onToggle = (e: Event) => {
        if ((e as ToggleEvent).newState === 'closed') {
          recordPopoverDismiss(el, insideRef.current?.[0]?.current);
          dismissRef.current();
        }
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
      if (!inside) {
        recordPopoverDismiss(el, insideRef.current?.[0]?.current);
        dismissRef.current();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        recordPopoverDismiss(el, insideRef.current?.[0]?.current);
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
