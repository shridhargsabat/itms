import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/** Mirror of the P1 drawer focus-trap selector (CalmAssets). */
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Shared Neu dialog/drawer a11y contract (mirrors CalmDialog): initial
 * focus inside, Tab cycles within (unless a Select listbox owns the keys),
 * Escape/scrim/X blocked while a mutation is pending, focus restored to
 * the opener on close. `pendingRef` mirrors the latest pending flag so
 * the keydown handler never needs resubscribing.
 */
function useNeuDialogTrap(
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

  return { tryClose: () => { if (!pendingRef.current) onCloseRef.current(); } };
}

interface NeuDialogProps {
  /** Accessible name for the dialog (drawer aria-label / modal heading). */
  label: string;
  onClose: () => void;
  /** While true, Escape/scrim/X dismissal is inert (mutation in flight). */
  pending?: boolean;
  /** Alias for `pending` (Modal-style preventClose API). */
  preventClose?: boolean;
  closeLabel?: string;
  children: ReactNode;
}

/** Right slide-over drawer (asset drawer pattern), portalled to body. */
export function NeuDrawer({ label, onClose, pending = false, preventClose = false, closeLabel, children }: NeuDialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const locked = pending || preventClose;
  const { tryClose } = useNeuDialogTrap(ref, onClose, locked);
  return createPortal(
    <>
      <div className="neu-drawer-scrim" onClick={tryClose} aria-hidden="true" />
      <div ref={ref} role="dialog" aria-modal="true" aria-label={label} className="neu-drawer">
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="neu-iconbtn"
            disabled={locked}
            onClick={tryClose}
            aria-label={closeLabel ?? `Close ${label}`}
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </>,
    document.body,
  );
}

/** Centered modal (forms/confirms), portalled to body. */
export function NeuModal({ label, onClose, pending = false, preventClose = false, closeLabel, children }: NeuDialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const locked = pending || preventClose;
  const { tryClose } = useNeuDialogTrap(ref, onClose, locked);
  const titleId = useId();
  return createPortal(
    <>
      <div className="neu-modal-scrim" onClick={tryClose} aria-hidden="true" />
      <div className="neu-modal-wrap">
        <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} className="neu-modal">
          <div className="neu-modal-head">
            <h2 id={titleId} style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.01em', margin: 0, minWidth: 0 }}>{label}</h2>
            <button
              type="button"
              className="neu-iconbtn"
              disabled={locked}
              onClick={tryClose}
              aria-label={closeLabel ?? 'Close'}
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <div className="neu-modal-body">{children}</div>
        </div>
      </div>
    </>,
    document.body,
  );
}

export default NeuModal;
