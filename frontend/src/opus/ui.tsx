import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEventHandler, type MouseEventHandler, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { clearSession, getRoles, logout } from '@/api/client';
import { useMe } from '@/lib/useMe';
import { formatEnumSentence } from '@/lib/formatEnum';
import { isStaffUser, roleLabel } from '@/lib/roleLabel';
import ThemeToggle from '@/components/ThemeToggle';
import Select from '@/components/Select';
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

/**
 * ONE semantic badge for the whole opus family (audit #9/#10): every status
 * label — tickets, assets, cover, SLA, roles, audit actions, reports —
 * renders through this pill. Tones are semantic only (neutral/info/success/
 * warning/danger); a role is never a "success", and the worse of two states
 * never gets the calmer colour. Labels are sentence case: raw ALL-CAPS codes
 * are humanised here ("IN_PROGRESS" → "In progress") so callers may pass
 * either a friendly label or the raw code. Tone backgrounds/foregrounds are
 * paired in opus.css (--op-badge-*-bg/-fg) at ≥4.5:1 in both themes —
 * success light #17663a on #def5e6 measures 6.11:1.
 * Pass `tone` to force a tone (roles are always neutral) and `children` to
 * override the label text while keeping the tone/icon lookup by `v`.
 */
export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const LOOK: Record<string, { tone: BadgeTone; Icon: LucideIcon; label?: string }> = {
  // Ticket lifecycle
  New: { tone: 'info', Icon: CircleDashed },
  'In progress': { tone: 'info', Icon: CircleDot },
  Waiting: { tone: 'warning', Icon: Clock },
  Resolved: { tone: 'success', Icon: CheckCircle2 },
  Overdue: { tone: 'danger', Icon: AlertTriangle },
  'Due today': { tone: 'warning', Icon: Clock },
  'On track': { tone: 'success', Icon: Check },
  Closed: { tone: 'neutral', Icon: CheckCircle2 },
  // Priorities (URGENT is the only danger; a plain priority is not an alarm)
  Urgent: { tone: 'danger', Icon: Flame },
  High: { tone: 'warning', Icon: ArrowUp },
  Medium: { tone: 'warning', Icon: Minus },
  Normal: { tone: 'neutral', Icon: Minus },
  Low: { tone: 'neutral', Icon: ArrowDown },
  // Cover / warranty — out of cover is the WORSE state, so it is danger,
  // never calmer than "ends soon".
  Covered: { tone: 'success', Icon: ShieldCheck },
  'Ending soon': { tone: 'warning', Icon: ShieldAlert },
  'Ends within 90 days': { tone: 'warning', Icon: ShieldAlert },
  Expired: { tone: 'danger', Icon: ShieldX },
  'Out of cover': { tone: 'danger', Icon: ShieldX },
  'No cover date': { tone: 'neutral', Icon: ShieldAlert },
  'Cover ending': { tone: 'warning', Icon: ShieldAlert },
  // Asset lifecycle — "In stock" and "In use" are inventory facts (info),
  // identical on every page; neither is a success state.
  'In use': { tone: 'info', Icon: Circle },
  'In stock': { tone: 'info', Icon: Package },
  'In repair': { tone: 'warning', Icon: Wrench },
  Retired: { tone: 'neutral', Icon: Archive },
  // Apps / requests / licences
  'In review': { tone: 'warning', Icon: Clock },
  Approved: { tone: 'success', Icon: CheckCircle2 },
  Rejected: { tone: 'danger', Icon: Ban },
  Blocked: { tone: 'danger', Icon: Ban },
  Completed: { tone: 'success', Icon: CheckCircle2 },
  Cancelled: { tone: 'neutral', Icon: Circle },
  'Waiting approval': { tone: 'warning', Icon: Clock },
  Replace: { tone: 'danger', Icon: AlertTriangle },
  'Over limit': { tone: 'danger', Icon: AlertTriangle },
  'Unused seats': { tone: 'warning', Icon: CircleDashed },
  'In balance': { tone: 'success', Icon: Check },
  // People / onboarding
  Active: { tone: 'success', Icon: CheckCircle2 },
  Disabled: { tone: 'neutral', Icon: Circle },
  // Raw ITMS codes reach Badge too (views pass raw enums in places) —
  // same tone as the friendly label, label sentence-cased.
  OPEN: { tone: 'info', Icon: CircleDashed, label: 'Open' },
  IN_PROGRESS: { tone: 'info', Icon: CircleDot, label: 'In progress' },
  RESOLVED: { tone: 'success', Icon: CheckCircle2, label: 'Resolved' },
  CLOSED: { tone: 'neutral', Icon: CheckCircle2, label: 'Closed' },
  WAITING: { tone: 'warning', Icon: Clock, label: 'Waiting' },
  OVERDUE: { tone: 'danger', Icon: AlertTriangle, label: 'Overdue' },
  URGENT: { tone: 'danger', Icon: Flame, label: 'Urgent' },
  HIGH: { tone: 'warning', Icon: ArrowUp, label: 'High' },
  MEDIUM: { tone: 'warning', Icon: Minus, label: 'Medium' },
  LOW: { tone: 'neutral', Icon: ArrowDown, label: 'Low' },
  IN_STOCK: { tone: 'info', Icon: Package, label: 'In stock' },
  ASSIGNED: { tone: 'info', Icon: Circle, label: 'In use' },
  MAINTENANCE: { tone: 'warning', Icon: Wrench, label: 'In repair' },
  RETIRED: { tone: 'neutral', Icon: Archive, label: 'Retired' },
  SUBMITTED: { tone: 'warning', Icon: Clock, label: 'Waiting approval' },
  APPROVED: { tone: 'success', Icon: CheckCircle2, label: 'Approved' },
  REJECTED: { tone: 'danger', Icon: Ban, label: 'Rejected' },
  COMPLETED: { tone: 'success', Icon: CheckCircle2, label: 'Completed' },
  CANCELLED: { tone: 'neutral', Icon: Circle, label: 'Cancelled' },
};

/** Sentence-case a raw ALL-CAPS code ("IN_PROGRESS" → "In progress");
 *  friendly labels (mixed case) pass through untouched. Shared with the
 *  audit/ticket surfaces via lib/formatEnum (audit #17). */
function badgeLabel(v: string): string {
  return formatEnumSentence(v);
}

export function Badge({
  v,
  tone,
  children,
  title,
}: {
  v?: string;
  tone?: BadgeTone;
  children?: ReactNode;
  title?: string;
}) {
  const entry = v !== undefined ? LOOK[v] : undefined;
  const resolved: BadgeTone = tone ?? entry?.tone ?? 'neutral';
  const Icon = entry?.Icon;
  const label = children ?? entry?.label ?? (v !== undefined ? badgeLabel(v) : null);
  // Audit #17: the friendly label is what users read; keep the raw code
  // reachable as the tooltip when a raw enum was passed in.
  const rawTitle =
    v !== undefined && /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/.test(v) && label !== v ? v : undefined;
  return (
    <span className={`op-badge ${resolved}`} title={title ?? rawTitle}>
      {Icon && <Icon aria-hidden="true" className="h-[1.15em] w-[1.15em] shrink-0" />}
      {label}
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

/**
 * Count + noun with the singular/plural handled in one place ("1 event",
 * "2 events"). Audit #30: summaries used to hard-code the plural, so a
 * single row read "1 events". `n.toLocaleString()` keeps the grouping the
 * call sites already rendered. NOTE: OpusLicenses already has a local
 * noun-only `plural(n, one, many)` (used as `${n} ${plural(n, 'seat')}`) —
 * do not import this helper there; the bindings collide.
 */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

const dateOnlyFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

// Date-only values (YYYY-MM-DD) are calendar dates, not instants: parsed as
// UTC midnight they must also be *formatted* in UTC, otherwise a negative-
// offset timezone (e.g. America/New_York) shifts them back a day ("25 Dec").
const dateOnlyFmtUTC = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/**
 * Day-first long date for India ("26 Dec 2026"), pinned to en-GB so a
 * en-US browser never renders "Dec 26, 2026" (audit #30). Null/invalid
 * mirrors lib/utils formatDateOnly semantics ('—' / raw value) so opus
 * call sites can swap one-for-one without changing empty states.
 * Date-only strings are UTC-pinned (mirrors OpusReports formatReportDate);
 * datetime strings keep the existing local-time formatting.
 */
export function fmtDateGB(value: string | null | undefined): string {
  if (!value) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return value;
    return dateOnlyFmtUTC.format(d);
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return dateOnlyFmt.format(d);
}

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
 * The one opus pagination bar (audit #23): summary line left, optional
 * rows-per-page Select + Previous / "Page X of Y" / Next right. Replaces
 * the five hand-rolled layouts (Prev vs Previous wording, page-size on
 * some pages only, pagers buried inside cards). Renders nothing for a
 * single page. Callers keep their own page/pageSize state and URL sync —
 * pass the existing handlers straight through (`onPageChange` receives
 * the clamped target page).
 */
export interface OpusPaginationProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  /** Left-hand status line (page-owned copy, e.g. "Showing 1–20 of 45 tickets"). */
  summary?: ReactNode;
  pageSize?: number;
  pageSizeOptions?: readonly number[];
  onPageSizeChange?: (size: number) => void;
  /** Accessible name for the pagination landmark. */
  label?: string;
}

const DEFAULT_PAGE_SIZE_OPTIONS: readonly number[] = [10, 20, 50, 100];

export function OpusPagination({
  page,
  totalPages,
  onPageChange,
  summary,
  pageSize,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  onPageSizeChange,
  label = 'Pagination',
}: OpusPaginationProps) {
  if (totalPages <= 1) return null;
  return (
    <nav aria-label={label} className="op-pager">
      {summary !== undefined && (
        <span role="status" className="op-pager-summary">{summary}</span>
      )}
      <div className="op-pager-tools">
        {pageSize !== undefined && onPageSizeChange && (
          <Select
            ariaLabel="Rows per page"
            value={String(pageSize)}
            onChange={(v) => onPageSizeChange(Number(v))}
            options={pageSizeOptions.map((n) => ({ value: String(n), label: `${n} per page` }))}
          />
        )}
        <button
          type="button"
          className="op-btn"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          Previous
        </button>
        <span>Page {page} of {totalPages}</span>
        <button
          type="button"
          className="op-btn"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        >
          Next
        </button>
      </div>
    </nav>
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
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const close = () => {
    setOpen(false);
    setPos(null);
    onClose?.();
  };

  // Anchor the portaled (position:fixed) menu to the trigger: below it,
  // right-aligned to the trigger's right edge, clamped inside the viewport
  // (flipping above when there is no room below). Measured in a layout
  // effect after the portal mounts — before paint — so the first frame is
  // already in place; the provisional 0,0/hidden style never shows.
  // Clamp margins include the device safe-area insets (measured via a
  // throwaway probe — env() insets are not directly readable in JS), so a
  // landscape-notch viewport never parks the menu under the notch.
  const place = useCallback(() => {
    const wrap = wrapRef.current;
    const menu = menuRef.current;
    if (!wrap || !menu) return;
    const r = wrap.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const probe = document.createElement('div');
    probe.style.cssText =
      'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
    document.body.appendChild(probe);
    const pcs = getComputedStyle(probe);
    const inset = {
      top: parseFloat(pcs.paddingTop) || 0,
      right: parseFloat(pcs.paddingRight) || 0,
      bottom: parseFloat(pcs.paddingBottom) || 0,
      left: parseFloat(pcs.paddingLeft) || 0,
    };
    probe.remove();
    const minLeft = 8 + inset.left;
    const minTop = 8 + inset.top;
    const maxLeft = vw - inset.right - 8;
    const maxTop = vh - inset.bottom - 8;
    const w = menu.offsetWidth || Math.min(300, Math.max(0, vw - 32 - inset.left - inset.right));
    const h = menu.offsetHeight;
    // Clamp the menu's RIGHT edge inside the viewport (F2): maxLeft is a
    // right-edge bound, so the left bound is maxLeft - w — using maxLeft
    // itself as a left bound parked the menu past the edge whenever the
    // trigger's right edge was itself off-viewport. Never below minLeft
    // when w exceeds the available width.
    const maxMenuLeft = Math.max(minLeft, maxLeft - w);
    const left = Math.min(Math.max(minLeft, r.right - w), maxMenuLeft);
    let top = r.bottom + 8;
    if (h > 0 && top + h > maxTop) {
      const above = r.top - h - 8;
      top = above >= minTop ? above : Math.max(minTop, maxTop - h);
    }
    setPos((prev) =>
      prev && Math.abs(prev.top - top) < 0.5 && Math.abs(prev.left - left) < 0.5 ? prev : { top, left },
    );
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        triggerRef.current?.querySelector<HTMLElement>('button')?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      // The menu is portaled to <body>, OUTSIDE the trigger wrapper — a
      // wrap-only check would close (unmount) the menu on mousedown inside
      // it, swallowing the row's click (Sign out, theme). Ignore targets
      // inside either subtree.
      const t = e.target as Node;
      if (wrapRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      close();
    };
    // Follow the trigger when the nav strip scrolls horizontally (capture
    // phase catches inner scrollers too) or the window resizes, instead of
    // detaching from it.
    const onReposition = () => place();
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onReposition);
    document.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onReposition);
      document.removeEventListener('scroll', onReposition, true);
    };
    // close is stable enough for this mount-once-per-open wiring
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, place]);

  return (
    <div className="op-menu-wrap" ref={wrapRef}>
      <div ref={triggerRef}>
        {trigger({
          onClick: () => setOpen((v) => !v),
          'aria-expanded': open,
          'aria-haspopup': 'menu',
        })}
      </div>
      {/* Portaled to <body>: a trigger rendered inside a horizontal
          scroller (.op-nav's overflow-x:auto computes overflow-y to
          auto, a 44px clip box) would clip an in-place absolute menu
          and make it un-hit-testable. position:fixed + the measured
          anchoring above puts it over the page, clear of every scroll
          container / containing block. */}
      {open &&
        createPortal(
          <div
            className="op-menu"
            role="menu"
            aria-label={label}
            ref={menuRef}
            style={{
              top: pos?.top ?? 0,
              left: pos?.left ?? 0,
              visibility: pos ? undefined : 'hidden',
            }}
          >
            {children(close)}
          </div>,
          document.body,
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
