import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { subscribeVisualViewport, viewportBox } from '@/lib/popover';
import { useExitGhost } from '@/motion/useExitGhost';

/**
 * Keep a dialog/drawer inside the *visual* viewport. On iOS the soft
 * keyboard shrinks/pans the visual viewport while `100dvh` stays full
 * height, so the dialog was covered by the keyboard and (scrolled) slid
 * under the notch. Writes `--op-vv-height`/`--op-vv-top` on the surface
 * element; opus.css sizes `.op-modal-wrap`/`.op-modal`/`.op-drawer`
 * against them. No-op values on desktop (vv == layout viewport).
 */
function useVisualViewportVars(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const apply = () => {
      const el = ref.current;
      if (!el) return;
      const box = viewportBox();
      el.style.setProperty('--op-vv-height', `${box.height}px`);
      el.style.setProperty('--op-vv-top', `${box.top}px`);
    };
    apply();
    const unsubscribe = subscribeVisualViewport(apply);
    window.addEventListener('resize', apply);
    return () => {
      unsubscribe();
      window.removeEventListener('resize', apply);
    };
  }, [ref]);
}

/**
 * Opus dialog/drawer (F1, #447) — mirrors the NeuDialog/CalmDialog a11y
 * contract: initial focus inside, Tab cycles within (unless a Select
 * listbox owns the keys), Escape/scrim/X blocked while a mutation is
 * pending, focus restored to the opener on close. Portalled to body.
 */
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function useOpusDialogTrap(
  containerRef: RefObject<HTMLDivElement | null>,
  onClose: () => void,
  pending: boolean,
): { tryClose: () => void } {
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = containerRef.current;
    if (container && !document.querySelector('[role="listbox"]')) {
      (container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? container).focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // An open AiWriteAssist panel owns Escape (closes only itself).
        if (document.querySelector('[data-ai-panel-open]')) return;
        if (!pendingRef.current) onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      if (document.querySelector('[role="listbox"]')) return;
      const scope = containerRef.current;
      if (!scope) return;
      const items = Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !scope.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !scope.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previouslyFocused?.focus();
    };
    // Mount-once: refs carry the latest pending/onClose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    tryClose: () => {
      if (!pendingRef.current) onCloseRef.current();
    },
  };
}

interface OpusDialogProps {
  /** Accessible name for the dialog (drawer aria-label / modal heading). */
  label: string;
  onClose: () => void;
  /** While true, Escape/scrim/X dismissal is inert (mutation in flight). */
  pending?: boolean;
  /** Alias for `pending` (Modal-style preventClose API). */
  preventClose?: boolean;
  closeLabel?: string;
  /** Inline error surfaced INSIDE the dialog, above the body. */
  error?: string | null;
  /** Extra class on the dialog/drawer surface. Portal callers pass
   *  `op-portal` so portalled dialogs resolve the portal token scope. */
  className?: string;
  children: ReactNode;
}

/** Right slide-over drawer, portalled to body. */
export function OpusDrawer({ label, onClose, pending = false, preventClose = false, closeLabel, error, className, children }: OpusDialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  useExitGhost(ref, 'drawer');
  useExitGhost(scrimRef, 'scrim');
  const locked = pending || preventClose;
  const { tryClose } = useOpusDialogTrap(ref, onClose, locked);
  useVisualViewportVars(ref);
  return createPortal(
    <>
      <div ref={scrimRef} className="op-drawer-scrim mo-scrim" onClick={tryClose} aria-hidden="true" />
      <div ref={ref} role="dialog" aria-modal="true" aria-label={label} className={`op-drawer mo-drawer${className ? ` ${className}` : ''}`} tabIndex={-1}>
        <div className="op-dialog-head">
          <h2 style={{ fontSize: 20, fontWeight: 600, margin: 0, minWidth: 0 }}>{label}</h2>
          <button
            type="button"
            className="op-iconbtn"
            disabled={locked}
            onClick={tryClose}
            aria-label={closeLabel ?? `Close ${label}`}
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        {error && (
          <p role="alert" className="op-dialog-error">
            {error}
          </p>
        )}
        {children}
      </div>
    </>,
    document.body,
  );
}

/** Centered modal (forms/confirms), portalled to body. */
export function OpusModal({ label, onClose, pending = false, preventClose = false, closeLabel, error, className, children }: OpusDialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  // Ghost the positioned wrap, not the static inner .op-modal: a clone of
  // the inner card appended to <body> lands in normal flow below the fold
  // (the fixed wrap is what puts it in the viewport), so the exit played off-screen.
  useExitGhost(wrapRef, 'modal');
  useExitGhost(scrimRef, 'scrim');
  const locked = pending || preventClose;
  const { tryClose } = useOpusDialogTrap(ref, onClose, locked);
  useVisualViewportVars(wrapRef);
  const titleId = useId();
  return createPortal(
    <>
      <div ref={scrimRef} className="op-modal-scrim mo-scrim" onClick={tryClose} aria-hidden="true" />
      <div className="op-modal-wrap" ref={wrapRef}>
        <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} className={`op-modal mo-modal${className ? ` ${className}` : ''}`}>
          <div className="op-modal-body">
            <div className="op-dialog-head">
              <h2 id={titleId}>{label}</h2>
              <button
                type="button"
                className="op-iconbtn"
                disabled={locked}
                onClick={tryClose}
                aria-label={closeLabel ?? 'Close'}
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            {error && (
              <p role="alert" className="op-dialog-error">
                {error}
              </p>
            )}
            {children}
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
}

/**
 * Centred sheet modal, portalled to body — the prototype's `.sheet.modal`
 * (ticket detail): no built-in head (the body renders its own rec-head),
 * a sticky top-right close button, body scroll lock while open, and
 * `aria-busy` on the surface while a mutation is pending. Width/padding
 * live in opus.css under the caller's class (`.op-tkt-sheet`).
 */
export function OpusSheet({ label, onClose, pending = false, preventClose = false, closeLabel, error, className, children }: OpusDialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  // Ghost the positioned wrap, not the static inner .op-modal (see OpusModal).
  useExitGhost(wrapRef, 'sheet');
  useExitGhost(scrimRef, 'scrim');
  const locked = pending || preventClose;
  const { tryClose } = useOpusDialogTrap(ref, onClose, locked);
  useVisualViewportVars(wrapRef);
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);
  return createPortal(
    <>
      <div ref={scrimRef} className="op-modal-scrim mo-scrim" onClick={tryClose} aria-hidden="true" />
      <div className="op-modal-wrap" ref={wrapRef}>
        <div
          ref={ref}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          aria-busy={locked || undefined}
          className={`op-modal mo-sheet${className ? ` ${className}` : ''}`}
        >
          <div className="op-sheet-body">
            <div className="op-sheet-closewrap">
              <button
                type="button"
                className="op-iconbtn op-sheet-close"
                disabled={locked}
                onClick={tryClose}
                aria-label={closeLabel ?? 'Close'}
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            {error && (
              <p role="alert" className="op-dialog-error">
                {error}
              </p>
            )}
            {children}
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
}

export default OpusModal;
