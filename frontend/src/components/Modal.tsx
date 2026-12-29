import { useEffect, useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '@/components/Button';
import { LiquidGlassSurface } from '@/components/LiquidGlass';
import { useExitGhost } from '@/motion/useExitGhost';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Stacking order (FE-01) — defaults to the classic 60; confirms nested over the z-70 drawer pass 80. */
  zIndex?: number;
  /** R4-FE-05 (#313): while true every dismissal path (scrim, X, Escape/cancel,
   *  backdrop) is inert — a pending create/convert cannot be "cancelled" into
   *  a success navigation afterwards. */
  preventClose?: boolean;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Centered dialog on sm+; bottom sheet <sm (grab handle, 92dvh, scrollable body).
 * NATIVE <dialog> + showModal(): top-layer rendering, focus containment and
 * Escape→`cancel` come from the browser (MWG dialog, Baseline 2022).
 * PORTALED to document.body: the route wrapper's (filled) entrance animation
 * creates a stacking context that would cap this z-[60] below the z-50 bottom
 * nav (real bug: submit buttons behind the nav on mobile).
 *
 * Deliberate deviations from the MWG dialog guide (all behavior-preserving):
 * - `cancel` is preventDefaulted and routed to onClose: callers mount Modal
 *   conditionally (`{open && <Modal>}`), so React owns the unmount — a native
 *   close would desync the tree (mounted but closed). Focus is therefore also
 *   restored manually (the browser only auto-restores on native close).
 * - Initial focus targets the first focusable control (unchanged UX) instead
 *   of per-view `autofocus` attributes (primitive-level migration only).
 * - A capture-phase Escape listener remains, but it no longer closes: it only
 *   stopPropagation so lower div-based layers (Tickets/ServiceQueue drawers,
 *   AssetSpecModal) never see the key (FE-02 topmost-wins), and it arms the
 *   listbox suppression for the `cancel` that follows (an open Select/Canned
 *   menu owns Escape; the modal must stay open when the menu takes it).
 * - Light-dismiss stays on the owned scrim div (universal, incl. Safari)
 *   instead of `closedby="any"` (not in the Baseline 2024 target).
 */
export default function Modal({ title, onClose, children, zIndex = 60, preventClose = false }: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  // onClose identity changes per parent render — mirror in a ref so the
  // mount-once effects below always call the latest without resubscribing
  // (resubscribing would reorder the capture listener behind Select menus).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const preventCloseRef = useRef(preventClose);
  preventCloseRef.current = preventClose;
  // Armed by the capture keydown when a menu owns Escape; consumed by `cancel`.
  const suppressCancelRef = useRef(false);

  // Exit ghost (C3): the mount-once close effect below closes the native
  // dialog (`dialog.close()` drops `open`), which would leave the ghost
  // clone `display:none`. This layout cleanup — declared BEFORE
  // useExitGhost, so it runs first — re-asserts `open` on the real node
  // (already being unmounted) so the clone carries it and overlays. The
  // passive cleanup later closes it again; its listeners are removed
  // first there, so no stray `close` sync fires.
  useLayoutEffect(() => {
    return () => {
      dialogRef.current?.setAttribute('open', '');
    };
  }, []);
  useExitGhost(dialogRef, 'modal');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        // jsdom (tests) does not implement showModal — reflect the open state
        // so `open` assertions and Testing Library queries still hold.
        dialog.setAttribute('open', '');
      }
    }
    if (!document.querySelector('[role="listbox"]')) {
      const first = dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (first ?? dialog).focus();
    }
    const onCancel = (e: Event) => {
      // R4-FE-05 (#313): Escape is inert while a pending action owns the modal.
      if (preventCloseRef.current) {
        e.preventDefault();
        return;
      }
      if (suppressCancelRef.current || document.querySelector('[role="listbox"]') || document.querySelector('[data-ai-panel-open]')) {
        suppressCancelRef.current = false;
        e.preventDefault();
        return;
      }
      e.preventDefault();
      onCloseRef.current();
    };
    // Safety net: an external native close() still syncs React (unmount).
    // `close` events are task-queued, so a stale one from an earlier close()
    // (e.g. the StrictMode dev remount's cleanup) can land after a later
    // showModal() — only sync when the dialog is actually closed now.
    const onNativeClose = () => {
      if (dialog.open || preventCloseRef.current) return;
      onCloseRef.current();
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onNativeClose);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onNativeClose);
      if (dialog.open) {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
      }
      previouslyFocused?.focus();
    };
  }, []);

  // FE-02: capture-phase + stopPropagation — with a drawer underneath, this
  // topmost Escape wins and the lower layer never sees the key. Closing
  // itself is owned by native `cancel` now; this listener only routes.
  // The suppression verdict is recomputed on EVERY Escape keypress: a menu
  // that preventDefaults the keydown kills the `cancel` outright, which
  // would otherwise leave a stale `true` behind to swallow the next
  // legitimate close (real bug caught in wave-C integration smoke).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      suppressCancelRef.current =
        document.querySelector('[role="listbox"]') !== null || document.querySelector('[data-ai-panel-open]') !== null;
      if (suppressCancelRef.current) return;
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // Native-backdrop clicks (dialog padding-box outside the panel) close, same
  // as the scrim. Guarded on target so panel clicks never dismiss.
  const onBackdropClick = (e: ReactMouseEvent<HTMLDialogElement>) => {
    if (preventClose) return;
    if (e.target === dialogRef.current) onClose();
  };

  return createPortal(
    // data-modal lets lower layers (drawer trap/Escape) stand down while a
    // Modal is open (FE-02). Inline zIndex carries the prop (default 60, the
    // unchanged classic); the class stays as the no-prop fallback.
    // UA resets (m-0/p-0/border-0/bg-transparent/h-full/w-full/max-*) + the
    // `open:`-scoped display keep the box pixel-identical to the old div
    // without ever overriding the closed state (MWG dialog styling rule).
    <dialog
      ref={dialogRef}
      data-modal="true"
      style={{ zIndex }}
      aria-labelledby="modal-title"
      onClick={onBackdropClick}
      className="modal-dialog fixed inset-0 z-[60] m-0 h-full max-h-none w-full max-w-none items-end justify-center border-0 bg-transparent p-0 open:flex sm:items-center sm:p-4"
    >
      <div className="mo-scrim absolute inset-0 bg-black/70 backdrop-blur-md" onClick={preventClose ? undefined : onClose} />
      <LiquidGlassSurface
        variant="chrome"
        className="mo-sheet modal-panel relative flex max-h-[92dvh] w-full flex-col rounded-t-[26px] liquid-glass-panel sm:max-w-lg sm:rounded-[26px]"
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-elevated2 sm:hidden" />
        <div className="flex items-center justify-between border-b border-edge px-5 py-4">
          <h2 id="modal-title" className="text-sm font-semibold text-primary">{title}</h2>
          <Button
            type="button"
            onClick={onClose}
            disabled={preventClose}
            aria-label="Close"
            variant="ghost"
            size="icon"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="overflow-y-auto px-5 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))] [overscroll-behavior:contain]">
          {children}
        </div>
      </LiquidGlassSurface>
    </dialog>,
    document.body,
  );
}
