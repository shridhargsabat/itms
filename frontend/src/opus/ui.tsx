import { useCallback, useEffect, useRef, useState, type ChangeEventHandler, type MouseEventHandler, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { clearSession, getRoles, logout } from '@/api/client';
import { useMe } from '@/lib/useMe';
import { isStaffUser, roleLabel } from '@/lib/roleLabel';
import ThemeToggle from '@/components/ThemeToggle';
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
  Inbox,
  LogOut,
  Minus,
  Package,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  UserRound,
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

export interface OpusEmptyStateProps {
  /** Icon shown in the tinted circle (decorative). Defaults to Inbox. */
  icon?: LucideIcon;
  title?: ReactNode;
  /** The one supporting line. `children` is accepted as a deprecated alias. */
  description?: ReactNode;
  children?: ReactNode;
  /** Primary next step, rendered centred under the line. */
  action?: ReactNode;
  /** Renders a "Clear filters" button next to `action`. */
  onClear?: () => void;
  /** Smaller padding/icon for panels, table cells and inline sections. */
  compact?: boolean;
}

/**
 * The one opus empty state (audit #14): icon in a tinted circle, a title,
 * one supporting line, and an optional centred action. Replaces the five
 * divergent layouts (centred sentence, sentence+button, left card,
 * icon+title ad-hoc blocks). Copy stays page-owned — pass the page's
 * existing sentences as `title`/`description`.
 */
export function OpusEmptyState({ icon: Icon = Inbox, title, description, children, action, onClear, compact = false }: OpusEmptyStateProps) {
  const line = description ?? children;
  return (
    <div className={`op-empty${compact ? ' compact' : ''}`}>
      <span className="op-empty-icon" aria-hidden="true">
        <Icon aria-hidden="true" className={compact ? 'h-5 w-5' : 'h-6 w-6'} />
      </span>
      {title && <p className="op-empty-title">{title}</p>}
      {line && <p className="op-empty-line">{line}</p>}
      {(action || onClear) && (
        <div className="op-empty-action">
          {action}
          {onClear && (
            <button type="button" className="op-btn" onClick={onClear}>
              Clear filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Shared custom 20px checkbox (audit #13): a real input (native semantics,
 * keyboard, form behaviour) with `appearance: none` — plum checked in light,
 * peach in dark via --op-accent/--op-on-accent, focus ring on --op-focus.
 * Never use accent-color/native checkboxes in the opus family.
 */
export function OpusCheckbox(props: {
  checked?: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  name?: string;
  id?: string;
  'aria-label'?: string;
  className?: string;
  onChange?: ChangeEventHandler<HTMLInputElement>;
  onClick?: MouseEventHandler<HTMLInputElement>;
}) {
  const { indeterminate, className, ...rest } = props;
  return (
    <input
      type="checkbox"
      ref={(el) => {
        if (el) el.indeterminate = !!indeterminate;
      }}
      className={['op-checkbox', className].filter(Boolean).join(' ')}
      {...rest}
    />
  );
}

/** @deprecated Use OpusEmptyState with title/description/action. Kept as a
 *  thin alias so unmigrated callers keep the shared layout. */
export function Empty(props: OpusEmptyStateProps) {
  return <OpusEmptyState {...props} />;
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

/** Popover menu: Escape/outside-click close, focus returns to the trigger.
 *  Moved verbatim from OpusShell (F12, #458) so the portal shell reuses the
 *  single implementation. */
export function OpusMenu({
  label,
  trigger,
  children,
  onClose,
}: {
  label: string;
  trigger: (props: {
    onClick: () => void;
    'aria-expanded': boolean;
    'aria-haspopup': 'menu';
  }) => ReactNode;
  children: (close: () => void) => ReactNode;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);

  const close = () => {
    setOpen(false);
    onClose?.();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        triggerRef.current?.querySelector<HTMLElement>('button')?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
    // close is stable enough for this mount-once-per-open wiring
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <div className="op-menu-wrap" ref={wrapRef}>
      <div ref={triggerRef}>
        {trigger({
          onClick: () => setOpen((v) => !v),
          'aria-expanded': open,
          'aria-haspopup': 'menu',
        })}
      </div>
      {open && (
        <div className="op-menu" role="menu" aria-label={label}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

/**
 * Shared opus account menu (F12, #458): name/email/role+build, theme toggle,
 * Account settings, Sign out. `mode="workspace"` adds the staff-only
 * "Go to my portal" link; `mode="portal"` adds the staff-only primary
 * "Go to my workspace" link instead. Extracted from OpusShell verbatim.
 */
export function OpusAccountMenu({ mode }: { mode: 'workspace' | 'portal' }) {
  const navigate = useNavigate();
  const user = useMe();
  const roles = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const staff = isStaffUser(user, roles.data);
  // Identity unknown (me() pending, no cache): render the user glyph,
  // never a literal "?" — that read as a broken/help avatar on device.
  const initials = (user?.name ?? user?.email ?? '').slice(0, 2).toUpperCase();
  const signOut = async () => {
    await logout().catch(() => {});
    await clearSession();
    navigate('/login', { replace: true });
  };
  return (
    <OpusMenu
      label="Account"
      trigger={(props) => (
        <button type="button" className="op-account" aria-label={`Account: ${user?.name ?? user?.email ?? 'account'}`} {...props}>
          <span className="op-face" aria-hidden="true">
            {initials || <UserRound className="h-4 w-4" aria-hidden="true" />}
          </span>
          <span className="op-account-name" style={{ fontWeight: 600, fontSize: 14 }}>
            {user?.name ?? user?.email ?? 'Account'}
          </span>
        </button>
      )}
    >
      {(close) => (
        <>
          <div>
            <b>{user?.name ?? user?.email ?? 'Account'}</b>
            <small>{user?.email}</small>
            <small>
              {roleLabel(user?.role, roles.data)} · build {__BUILD_SHA__}
            </small>
          </div>
          {mode === 'workspace' && staff && (
            <NavLink to="/portal" className="op-btn primary" role="menuitem" onClick={close}>
              Go to my portal
            </NavLink>
          )}
          {mode === 'portal' && staff && (
            <NavLink to="/" className="op-btn primary" role="menuitem" onClick={close}>
              Go to my workspace
            </NavLink>
          )}
          <NavLink to="/account" className="op-menu-row" role="menuitem" onClick={close}>
            Account settings
          </NavLink>
          <div className="op-menu-row" role="menuitem">
            <ThemeToggle showLabel variant="ghost" direction="up" />
            <span>Theme</span>
          </div>
          <button type="button" className="op-menu-row" role="menuitem" onClick={() => void signOut()}>
            <LogOut className="h-5 w-5 shrink-0" aria-hidden="true" />
            Sign out
          </button>
        </>
      )}
    </OpusMenu>
  );
}
