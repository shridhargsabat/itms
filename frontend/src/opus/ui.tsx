import { useCallback, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  Ban,
  Check,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleDot,
  Clock,
  Flame,
  Minus,
  Package,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';

/**
 * Opus primitives ported from the prototype's shared/ui.tsx (F1, #447).
 * Styling lives in opus.css under .op-* classes. Who takes a display name
 * directly — ITMS has no prototype app store to resolve ids against.
 */

export type OpusTone = 'good' | 'warn' | 'bad' | 'info' | 'mute';

const LOOK: Record<string, [OpusTone, LucideIcon]> = {
  New: ['info', CircleDashed],
  'In progress': ['info', CircleDot],
  Waiting: ['warn', Clock],
  Resolved: ['good', CheckCircle2],
  Overdue: ['bad', AlertTriangle],
  'Due today': ['warn', Clock],
  'On track': ['mute', Check],
  Closed: ['mute', CheckCircle2],
  Urgent: ['bad', Flame],
  High: ['warn', ArrowUp],
  Medium: ['warn', Minus],
  Normal: ['mute', Minus],
  Low: ['mute', ArrowDown],
  Covered: ['good', ShieldCheck],
  'Ending soon': ['warn', ShieldAlert],
  Expired: ['bad', ShieldX],
  'In use': ['good', Circle],
  'In stock': ['info', Package],
  'In repair': ['warn', Wrench],
  Retired: ['mute', Archive],
  'Cover ending': ['warn', ShieldAlert],
  Replace: ['bad', AlertTriangle],
  'In review': ['warn', Clock],
  Approved: ['good', CheckCircle2],
  Blocked: ['bad', Ban],
  'Over limit': ['bad', AlertTriangle],
  'Unused seats': ['warn', CircleDashed],
  'In balance': ['good', Check],
  // ITMS status codes reach Badge too (views pass raw codes in places).
  OPEN: ['info', CircleDashed],
  IN_PROGRESS: ['info', CircleDot],
  RESOLVED: ['good', CheckCircle2],
  CLOSED: ['mute', CheckCircle2],
  HIGH: ['warn', ArrowUp],
  MEDIUM: ['warn', Minus],
  LOW: ['mute', ArrowDown],
};

export function Badge({ v }: { v: string }) {
  const [tone, Icon] = LOOK[v] ?? ['mute', Circle];
  return (
    <span className={`op-badge ${tone}`}>
      <Icon aria-hidden="true" className="h-[1.15em] w-[1.15em]" />
      {v}
    </span>
  );
}

const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

export function Who({ name, bare }: { name?: string | null; bare?: boolean }) {
  return (
    <span className="op-who">
      <span className="op-face" aria-hidden="true">
        {name ? initialsOf(name) : '–'}
      </span>
      {!bare && <span>{name ?? 'Unassigned'}</span>}
    </span>
  );
}

export function Meter({
  value,
  max,
  idle = 0,
  label,
}: {
  value: number;
  max: number;
  idle?: number;
  label: string;
}) {
  const top = Math.max(value, max, 1);
  return (
    <span className={`op-meter ${value > max ? 'over' : ''}`} role="img" aria-label={label} title={label}>
      <i style={{ width: `${Math.max(0, ((value - idle) / top) * 100)}%` }} />
      {idle > 0 && <i className="idle" style={{ width: `${(idle / top) * 100}%` }} />}
    </span>
  );
}

export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
  counts,
  optionLabels,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  counts?: Partial<Record<T, number>>;
  optionLabels?: Partial<Record<T, string>>;
}) {
  return (
    <div className="op-choice" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={o === value} onClick={() => onChange(o)}>
          {optionLabels?.[o] ?? o}
          {counts?.[o] !== undefined && <small>{counts[o]}</small>}
        </button>
      ))}
    </div>
  );
}

export function Find({
  value,
  onChange,
  label,
  ariaLabel,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  /** Accessible name when it must differ from the placeholder (default: label). */
  ariaLabel?: string;
  id?: string;
}) {
  return (
    <label className="op-find">
      <Search aria-hidden="true" className="h-5 w-5 shrink-0" />
      <input
        id={id}
        type="search"
        value={value}
        placeholder={label}
        aria-label={ariaLabel ?? label}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

export function Empty({ children, onClear }: { children: ReactNode; onClear?: () => void }) {
  return (
    <div className="op-empty">
      <p>{children}</p>
      {onClear && (
        <button type="button" className="op-btn" onClick={onClear}>
          Clear filters
        </button>
      )}
    </div>
  );
}

export interface OpusToastState {
  id: number;
  message: string;
  undo?: () => void;
}

/** Undo-toast state hook (prototype ToastContext equivalent, local scope). */
export function useOpusToast() {
  const [toast, setToast] = useState<OpusToastState | null>(null);
  const show = useCallback((message: string, undo?: () => void) => {
    setToast({ id: Date.now(), message, undo });
  }, []);
  const dismiss = useCallback(() => setToast(null), []);
  return { toast, show, dismiss };
}

export function OpusToast({
  toast,
  onDismiss,
}: {
  toast: OpusToastState | null;
  onDismiss: () => void;
}) {
  return (
    <div className="op-toast-area" role="status">
      {toast && (
        <div className="op-toast" key={toast.id}>
          <span>{toast.message}</span>
          {toast.undo && (
            <button
              type="button"
              onClick={() => {
                toast.undo?.();
                onDismiss();
              }}
            >
              Undo
            </button>
          )}
          <button type="button" aria-label="Dismiss" onClick={onDismiss}>
            <X aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>
      )}
    </div>
  );
}
