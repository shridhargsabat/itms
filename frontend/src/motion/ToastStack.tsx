import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { TOAST_DURATION_MS, TOAST_UNDO_DURATION_MS } from './tokens';

export interface ShowToastOptions {
  undo?: () => void;
  duration?: number;
}

export interface ToastApi {
  show: (msg: string, opts?: ShowToastOptions | (() => void)) => void;
  dismiss: (id: number) => void;
}

interface ToastItem {
  id: number;
  msg: string;
  undo?: () => void;
  duration: number;
}

const ToastContext = createContext<ToastApi | null>(null);
const MAX_TOASTS = 3;
let nextId = 1;

/**
 * Toast stack: up to 3 toasts portalled to <body>, auto-dismiss after
 * 5s (8s with Undo), paused on hover/focus. Wrap the app (or a subtree)
 * once and call useToast() below it.
 */
export function ToastStack({ children }: { children?: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timers = useRef(new Map<number, number>());

  const clearTimer = useCallback((id: number) => {
    const t = timers.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      timers.current.delete(id);
    }
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      clearTimer(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    },
    [clearTimer],
  );

  const armTimer = useCallback(
    (id: number, duration: number) => {
      clearTimer(id);
      const timer = window.setTimeout(() => dismiss(id), duration);
      timers.current.set(id, timer);
    },
    [clearTimer, dismiss],
  );

  const show = useCallback<ToastApi['show']>(
    (msg, opts) => {
      const undo = typeof opts === 'function' ? opts : opts?.undo;
      const duration =
        (typeof opts === 'object' ? opts?.duration : undefined) ??
        (undo ? TOAST_UNDO_DURATION_MS : TOAST_DURATION_MS);
      const id = nextId++;
      setToasts((prev) => [...prev.slice(-(MAX_TOASTS - 1)), { id, msg, undo, duration }]);
      armTimer(id, duration);
    },
    [armTimer],
  );

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {typeof document !== 'undefined' &&
        createPortal(
          <div data-mo-toast-stack="" style={{ position: 'fixed', bottom: 'calc(16px + env(safe-area-inset-bottom))', right: 16, zIndex: 9999, display: 'grid', gap: 8, maxWidth: 'calc(100dvw - 32px)' }}>
            {toasts.map((toast) => (
              <div
                key={toast.id}
                role="status"
                data-mo-toast=""
                className="mo-toast"
                onMouseEnter={() => clearTimer(toast.id)}
                onMouseLeave={() => armTimer(toast.id, toast.duration)}
                onFocus={() => clearTimer(toast.id)}
                onBlur={() => armTimer(toast.id, toast.duration)}
                style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 12 }}
              >
                <span>{toast.msg}</span>
                {toast.undo && (
                  <button
                    type="button"
                    onClick={() => {
                      toast.undo?.();
                      dismiss(toast.id);
                    }}
                  >
                    Undo
                  </button>
                )}
                <button type="button" aria-label="Dismiss notification" onClick={() => dismiss(toast.id)}>
                  ×
                </button>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToast must be used inside <ToastStack>');
  return api;
}
