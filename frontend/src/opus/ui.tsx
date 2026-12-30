import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEventHandler, type CSSProperties, type MouseEventHandler, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { clearSession, getRoles, logout } from '@/api/client';
import { useMe } from '@/lib/useMe';
import { formatEnumSentence } from '@/lib/formatEnum';
import { isStaffUser, roleLabel } from '@/lib/roleLabel';
import ThemeToggle from '@/components/ThemeToggle';
import Select from '@/components/Select';
import { useSlidingIndicator } from '@/motion/Pressable';
import { useExitGhost } from '@/motion/useExitGhost';
import { TOAST_DURATION_MS, TOAST_UNDO_DURATION_MS, staggerDelayMs } from '@/motion/tokens';
import { Skeleton as MotionSkeleton, type SkeletonShape } from '@/motion/Skeleton';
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
  // Asset lifecycle — "In stock" is an inventory fact (info); "In use" is
  // the good/green tone (prototype ui.tsx) so the two no longer share one colour.
  'In use': { tone: 'success', Icon: Circle },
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
  ASSIGNED: { tone: 'success', Icon: Circle, label: 'In use' },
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

/**
 * Human label for a licence-type code ("Subscription", "Perpetual",
 * "Open source") — the single definition shared by the Licenses
 * workspace and the portal (fin3/N9: the portal used to render the raw
 * `SUBSCRIPTION` code the API sends). An unknown ALL-CAPS code with an
 * underscore is prettified ("PER_USER" → "Per user"); anything else
 * (free-text purposes such as "file sharing") passes through trimmed.
 */
export function licenseTypeLabel(t: string): string {
  const raw = t.trim();
  switch (raw.toUpperCase()) {
    case 'SUBSCRIPTION':
      return 'Subscription';
    case 'PERPETUAL':
      return 'Perpetual';
    case 'OPEN_SOURCE':
    case 'OPEN SOURCE':
    case 'OPENSOURCE':
      return 'Open source';
  }
  if (/^[A-Z][A-Z0-9_]*$/.test(raw) && raw.includes('_')) {
    const words = raw.toLowerCase().split('_').filter(Boolean);
    return words.map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
  }
  return raw;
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
  // Fill keeps its final width; the grow animation (motion.css .mo-grow-bar,
  // scaleX from 0) plays once on mount in full mode only.
  const growStyle = (pct: number, delay?: string): CSSProperties =>
    ({ width: `${pct}%`, '--mo-ratio': 1, animationDelay: delay } as CSSProperties);
  return (
    <span className={`op-meter ${value > max ? 'over' : ''}`} role="img" aria-label={label} title={label}>
      <i className="mo-grow-bar" data-axis="x" style={growStyle(Math.max(0, ((value - idle) / top) * 100))} />
      {idle > 0 && <i className="idle mo-grow-bar" data-axis="x" style={growStyle((idle / top) * 100, `${staggerDelayMs(1)}ms`)} />}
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
  const wrapRef = useRef<HTMLDivElement>(null);
  // One pill glides between segments by transform (full mode; the selected
  // button's own background is the no-JS/reduced fallback — see
  // motion/opus-motion.css).
  useSlidingIndicator(wrapRef, value);
  return (
    <div className="op-choice" role="group" aria-label={label} ref={wrapRef}>
      <span className="mo-indicator op-choice-pill" data-mo-indicator="" aria-hidden="true" />
      {options.map((o) => (
        <button key={o} type="button" data-mo-key={o} aria-pressed={o === value} onClick={() => onChange(o)}>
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
    <div className={`op-empty mo-empty-reveal${compact ? ' compact' : ''}`} data-mo-empty="">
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

/**
 * Drawn-tick success mark (motion.css .mo-draw-path binding): the tick
 * strokes in once on mount in full mode; reduced/off render the static
 * final tick. Decorative — success is always also carried by text.
 */
export function AnimatedCheck({ className }: { className?: string }) {
  return (
    <svg className={className} data-mo-check="" width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        className="mo-draw-path"
        d="M4 12.5l5 5L20 6.5"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        strokeDasharray={1}
        strokeDashoffset={0}
      />
    </svg>
  );
}

/** Opus loading placeholder: shared Skeleton shapes on opus tint tokens
 *  (sheen moves by transform in full mode; max 12 — see motion/Skeleton). */
export function OpusSkeleton({ shape = 'text', count = 1, className }: { shape?: SkeletonShape; count?: number; className?: string }) {
  // --mo-skel-bg is Skeleton's token hook (motion/Skeleton.tsx).
  return (
    <div style={{ '--mo-skel-bg': 'var(--op-tint)' } as CSSProperties}>
      <MotionSkeleton shape={shape} count={count} className={className} />
    </div>
  );
}

export interface OpusToastState {
  id: number;
  message: string;
  undo?: () => void;
}

const MAX_OPUS_TOASTS = 3;

/**
 * Undo-toast state hook (prototype ToastContext equivalent, local scope).
 * Existing call-site signature kept ({toast, show, dismiss}); internally it
 * now holds a stack of up to 3 (oldest dropped) — `toast` is the newest,
 * `toasts` the full stack OpusToast renders. dismiss(id?) removes one
 * toast; dismiss() with no id removes the newest (the legacy onDismiss
 * wiring for the single newest toast).
 */
export function useOpusToast() {
  const [toasts, setToasts] = useState<OpusToastState[]>([]);
  const idRef = useRef(0);
  const show = useCallback((message: string, undo?: () => void) => {
    idRef.current += 1;
    const id = idRef.current;
    setToasts((prev) => [...prev.slice(-(MAX_OPUS_TOASTS - 1)), { id, message, undo }]);
  }, []);
  const dismiss = useCallback((id?: number) => {
    setToasts((prev) => (id === undefined ? prev.slice(0, -1) : prev.filter((t) => t.id !== id)));
  }, []);
  return { toast: toasts[toasts.length - 1] ?? null, toasts, show, dismiss };
}

function OpusToastItem({ toast, onDismiss }: { toast: OpusToastState; onDismiss: (id?: number) => void }) {
  // Hover and focus pause independently: leaving with the pointer must not
  // resume the timer while keyboard focus is still inside the toast.
  const [hoverPaused, setHoverPaused] = useState(false);
  const [focusPaused, setFocusPaused] = useState(false);
  const paused = hoverPaused || focusPaused;
  const duration = toast.undo ? TOAST_UNDO_DURATION_MS : TOAST_DURATION_MS;
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => onDismiss(toast.id), duration);
    return () => window.clearTimeout(timer);
  }, [paused, toast.id, duration, onDismiss]);
  return (
    <div
      className="op-toast mo-toast"
      onMouseEnter={() => setHoverPaused(true)}
      onMouseLeave={() => setHoverPaused(false)}
      onFocus={() => setFocusPaused(true)}
      onBlur={(e) => {
        // Moving focus between the toast's own buttons keeps it paused.
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) {
          setFocusPaused(false);
        }
      }}
    >
      <span>{toast.message}</span>
      {toast.undo && (
        <button
          type="button"
          onClick={() => {
            toast.undo?.();
            onDismiss(toast.id);
          }}
        >
          Undo
        </button>
      )}
      <button type="button" aria-label="Dismiss" onClick={() => onDismiss(toast.id)}>
        <X aria-hidden="true" className="h-5 w-5" />
      </button>
    </div>
  );
}

/**
 * Portalled to <body> (a transformed ancestor would re-anchor the fixed
 * stack): up to 3 toasts, auto-dismiss 5s (8s with Undo), timer paused
 * while hovered or focused. Accepts the legacy single `toast` prop or the
 * full `toasts` stack from useOpusToast.
 *
 * Legacy callers pass only the newest toast (`toast={toast}`), never the
 * stack. When that newest toast dismisses, the hook's `toast` falls back to
 * an older entry that was never on screen — rendering it would resurrect a
 * hidden toast with a fresh timer. So in legacy mode only a toast whose id
 * is at/above the high-water mark of ids ever presented may show; an older
 * id resurfacing after a dismissal is suppressed (and pruned from the
 * caller's stack once). Hook ids are monotonic, so a genuinely new toast
 * always clears the mark.
 */
export function OpusToast({
  toast,
  toasts,
  onDismiss,
}: {
  toast?: OpusToastState | null;
  toasts?: OpusToastState[];
  onDismiss: (id?: number) => void;
}) {
  const legacy = toasts === undefined;
  const [legacyTrack, setLegacyTrack] = useState<{ lastId: number | null; maxId: number | null }>({ lastId: null, maxId: null });
  const legacyId = legacy ? (toast?.id ?? null) : null;
  if (legacy && legacyId !== legacyTrack.lastId) {
    setLegacyTrack({
      lastId: legacyId,
      maxId: legacyId === null ? legacyTrack.maxId : Math.max(legacyTrack.maxId ?? legacyId, legacyId),
    });
  }
  const suppressedId =
    legacy && toast && legacyTrack.maxId !== null && toast.id < legacyTrack.maxId ? toast.id : null;
  const prunedRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (suppressedId === null || prunedRef.current.has(suppressedId)) return;
    prunedRef.current.add(suppressedId);
    onDismiss(suppressedId);
  }, [suppressedId, onDismiss]);
  const items = toasts ?? (toast && suppressedId === null ? [toast] : []);
  return createPortal(
    <div className="op-toast-area" role="status">
      {items.map((t) => (
        <OpusToastItem key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>,
    document.body,
  );
}

/**
 * The portaled menu surface, as its own component so useExitGhost's
 * unmount cleanup fires when the menu closes (not when OpusMenu itself
 * unmounts): the real node (and focus return to the trigger) stays
 * immediate, the inert clone plays the exit. The ghost clone strips
 * role="menu" — no menu role remains while it plays.
 */
function OpusMenuSurface({
  label,
  menuRef,
  style,
  children,
}: {
  label: string;
  menuRef: RefObject<HTMLDivElement | null>;
  style: CSSProperties;
  children: ReactNode;
}) {
  useExitGhost(menuRef, 'menu');
  return (
    <div className="op-menu mo-menu" role="menu" aria-label={label} ref={menuRef} style={style}>
      {children}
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
          <OpusMenuSurface
            label={label}
            menuRef={menuRef}
            style={{
              top: pos?.top ?? 0,
              left: pos?.left ?? 0,
              visibility: pos ? undefined : 'hidden',
            }}
          >
            {children(close)}
          </OpusMenuSurface>,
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
