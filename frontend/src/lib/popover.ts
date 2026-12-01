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
