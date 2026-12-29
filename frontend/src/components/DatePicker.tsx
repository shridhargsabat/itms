import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn, inputCls } from '@/lib/utils';
import { clampMenuTop, dismissSoftKeyboard, dismissedBySameGesture, hidePopoverEl, layoutViewportBox, menuShouldClose, subscribeVisualViewport, useNativePopover, viewportBox } from '@/lib/popover';
import { useExitGhost } from '@/motion/useExitGhost';

/** Parse an ISO `YYYY-MM-DD` string into a LOCAL-midnight Date (never
 *  `new Date(iso)` — that parses as UTC midnight and shifts a day in
 *  positive-offset timezones like IST). Returns null for empty/invalid. */
export function parseIsoDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Reject overflow (e.g. 2026-13-40 silently rolling into another month).
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
    return null;
  }
  return d;
}

/** Format a Date as a local `YYYY-MM-DD` string. */
export function formatIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Add months, clamping the day to the target month (Jan 31 + 1mo → Feb 28). */
export function addMonths(d: Date, n: number): Date {
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const daysInTarget = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), daysInTarget));
}

const displayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const headingFmt = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });
const dayLabelFmt = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export interface DatePickerProps {
  /** ISO date string 'YYYY-MM-DD' ('' = empty). */
  value: string;
  onChange: (value: string) => void;
  /** Forwarded to the trigger <button> so a <label htmlFor> can target it. */
  id?: string;
  /** Renders a hidden input with this name carrying the ISO value, so form
   *  readers / form-scrape tests still see the field. */
  name?: string;
  placeholder?: string;
  disabled?: boolean;
  /** ISO 'YYYY-MM-DD' — earlier days are rendered disabled. */
  min?: string;
  /** ISO 'YYYY-MM-DD' — later days are rendered disabled. */
  max?: string;
  required?: boolean;
  /** Default true: shows a Clear button in the panel footer (→ onChange('')). */
  clearable?: boolean;
  /** Wrapper classes. */
  className?: string;
  /** Trigger <button> overrides (compact controls). */
  triggerClassName?: string;
  /** Accessible label forwarded to the trigger button. Alias of ariaLabel. */
  'aria-label'?: string;
  ariaLabel?: string;
}

/**
 * Calendar panel surface as its own component so useExitGhost's cleanup
 * runs on unmount (C3). Strip effect declared BEFORE the ghost hook:
 * removes `popover` first so the clone is not `display:none` outside the
 * top layer; setup re-asserts it for StrictMode remounts. Placement and
 * popover wiring stay in DatePicker untouched.
 */
function DatePickerPanelSurface({
  panelRef,
  children,
  ...rest
}: { panelRef: RefObject<HTMLDivElement | null>; children: ReactNode } & ComponentPropsWithoutRef<'div'>) {
  useLayoutEffect(() => {
    panelRef.current?.setAttribute('popover', 'auto');
    return () => {
      panelRef.current?.removeAttribute('popover');
    };
  }, [panelRef]);
  useExitGhost(panelRef, 'menu');
  return (
    <div ref={panelRef} popover="auto" {...rest}>
      {children}
    </div>
  );
}

/**
 * App-native date picker (no native <input type="date">). The calendar is a
 * native `popover="auto"` panel (exactly like Select): the browser owns
 * top-layer promotion, light-dismiss and Escape; React stays in sync via
 * the `toggle` event; placement is measured `position: fixed` under the
 * trigger (flipping above near the viewport bottom).
 * Closes on: outside light-dismiss, Escape, Tab, selection, Clear.
 *
 * Keyboard model (documented choice, mirrors Select): the panel is OUT of
 * the natural tab order — focus moves to the active day on open and the
 * calendar is operated with arrows (←/→ ±1 day, ↑/↓ ±7, Home/End =
 * week start/end, PageUp/PageDown ±1 month, Shift+PageUp/PageDown ±1
 * year), Enter/Space selects the focused day, Escape closes returning
 * focus to the trigger, and Tab closes returning focus to the trigger so
 * the natural tab order resumes from there. Month navigation is also
 * available via PageUp/PageDown, so the ‹ › header buttons are pointer
 * affordances that sit outside the tab order. Day buttons use a roving
 * tabindex (only the active day is tabbable).
 *
 * All date math is local-timezone safe: ISO strings are parsed into
 * y/m/d components and rebuilt with `new Date(y, m-1, d)` — never UTC.
 */
export default function DatePicker({
  value,
  onChange,
  id,
  name,
  placeholder = 'Select a date',
  disabled = false,
  min,
  max,
  required = false,
  clearable = true,
  className,
  triggerClassName,
  ariaLabel,
  'aria-label': ariaLabelAttr,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<{ top: number; left: number } | null>(null);
  const [viewMonth, setViewMonth] = useState<Date>(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [activeIso, setActiveIso] = useState<string>('');
  const menuHeight = useRef(0);
  /** ISO day to focus once it is rendered (set by keyboard nav / open). */
  const pendingFocus = useRef<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const selected = parseIsoDate(value);
  const todayIso = formatIsoDate(new Date());

  const inRange = (iso: string) => (!min || iso >= min) && (!max || iso <= max);
  const clampIso = (iso: string) =>
    min && iso < min ? min : max && iso > max ? max : iso;

  const close = () => {
    hidePopoverEl(menuRef.current);
    setOpen(false);
    setMenu(null);
  };

  const closeReturnFocus = () => {
    // Return focus to the trigger only when it was inside the panel (or
    // already on the trigger) — never yank focus from elsewhere (FE-03).
    const activeEl = document.activeElement;
    const reclaim =
      activeEl != null &&
      (activeEl === triggerRef.current || (menuRef.current?.contains(activeEl) ?? false));
    close();
    if (reclaim) triggerRef.current?.focus();
  };

  const focusDay = (iso: string) => {
    const panel = menuRef.current;
    if (!panel) return;
    const btn = panel.querySelector<HTMLElement>(`[data-date="${iso}"]`);
    if (btn) btn.focus({ preventScroll: true });
    else panel.focus({ preventScroll: true });
  };

  const openMenu = () => {
    if (disabled) return;
    // iOS: dismiss a focused input/textarea's soft keyboard before opening
    // (tapping the trigger doesn't blur it) — see Select.openMenu.
    dismissSoftKeyboard();
    const candidate = clampIso(selected ? formatIsoDate(selected) : todayIso);
    const d = parseIsoDate(candidate) as Date;
    setViewMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    setActiveIso(candidate);
    pendingFocus.current = candidate;
    const el = ref.current;
    if (!el) return;
    el.scrollIntoView({ block: 'nearest' });
    setOpen(true);
  };

  const select = (iso: string) => {
    if (!inRange(iso)) return;
    onChange(iso);
    closeReturnFocus();
  };

  const moveActive = (next: Date) => {
    const iso = formatIsoDate(next);
    if (!inRange(iso)) return;
    setActiveIso(iso);
    if (next.getFullYear() !== viewMonth.getFullYear() || next.getMonth() !== viewMonth.getMonth()) {
      setViewMonth(new Date(next.getFullYear(), next.getMonth(), 1));
    }
    pendingFocus.current = iso;
  };

  const moveMonth = (delta: number) => {
    const nextMonth = addMonths(viewMonth, delta);
    setViewMonth(new Date(nextMonth.getFullYear(), nextMonth.getMonth(), 1));
    // Keep the roving day inside the visible month (focus stays on the
    // header button — month buttons are pointer affordances).
    setActiveIso((prev) => {
      const p = parseIsoDate(prev);
      if (p && p.getFullYear() === nextMonth.getFullYear() && p.getMonth() === nextMonth.getMonth()) return prev;
      return clampIso(formatIsoDate(new Date(nextMonth.getFullYear(), nextMonth.getMonth(), 1)));
    });
  };

  const goToday = () => {
    const iso = clampIso(todayIso);
    const d = parseIsoDate(iso) as Date;
    setViewMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    setActiveIso(iso);
    pendingFocus.current = iso;
  };

  const onPanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const active = parseIsoDate(activeIso);
    const targetIso = (e.target as HTMLElement | null)?.dataset?.date;
    switch (e.key) {
      case 'ArrowRight':
        if (active) { e.preventDefault(); moveActive(addDays(active, 1)); }
        break;
      case 'ArrowLeft':
        if (active) { e.preventDefault(); moveActive(addDays(active, -1)); }
        break;
      case 'ArrowDown':
        if (active) { e.preventDefault(); moveActive(addDays(active, 7)); }
        break;
      case 'ArrowUp':
        if (active) { e.preventDefault(); moveActive(addDays(active, -7)); }
        break;
      case 'Home': {
        if (!active) break;
        e.preventDefault();
        moveActive(addDays(active, -((active.getDay() + 6) % 7)));
        break;
      }
      case 'End': {
        if (!active) break;
        e.preventDefault();
        moveActive(addDays(active, 6 - ((active.getDay() + 6) % 7)));
        break;
      }
      case 'PageDown':
        if (active) { e.preventDefault(); moveActive(addMonths(active, e.shiftKey ? 12 : 1)); }
        break;
      case 'PageUp':
        if (active) { e.preventDefault(); moveActive(addMonths(active, e.shiftKey ? -12 : -1)); }
        break;
      case 'Enter':
      case ' ': {
        // Only day buttons are "selected" here — header/footer buttons keep
        // their native (Enter/Space → click) activation.
        if (!targetIso) break;
        e.preventDefault();
        select(targetIso);
        break;
      }
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        closeReturnFocus();
        break;
      case 'Tab':
        // Resume natural tab order from the trigger (see keyboard model).
        closeReturnFocus();
        break;
    }
  };

  const onTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openMenu();
    }
  };

  const placeMenu = () => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // Visual-viewport aware placement (see Select.placeMenu): iOS pans the
    // visual viewport for the keyboard without window resize/scroll.
    const box = viewportBox();
    // Layout-keyed close (see Select.placeMenu / t_bd17106f): a keyboard
    // pan of the visual viewport re-places; only leaving layout closes.
    if (menuShouldClose(r, box, layoutViewportBox())) {
      close();
      return;
    }
    const mh = menuHeight.current || 340;
    const spaceBelow = box.bottom - r.bottom;
    const panelW = menuRef.current?.offsetWidth || 300;
    const clampedLeft = Math.max(box.left + 8, Math.min(r.left, box.right - panelW - 8));
    setMenu({
      top: clampMenuTop(spaceBelow >= mh + 12 ? r.bottom + 6 : r.top - mh - 6, box, mh),
      left: clampedLeft,
    });
  };

  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const reposition = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        placeMenu();
      });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeReturnFocus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    const unsubscribeVv = subscribeVisualViewport(reposition);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      unsubscribeVv();
      cancelAnimationFrame(raf);
    };
  }, [open]);

  useNativePopover(menuRef, { open, onNativeDismiss: close, insideRefs: [ref, menuRef] });

  // Measure + place synchronously after commit, then focus the active day.
  useLayoutEffect(() => {
    if (!open) return;
    if (menuRef.current) menuHeight.current = menuRef.current.offsetHeight;
    placeMenu();
    if (pendingFocus.current) {
      focusDay(pendingFocus.current);
      pendingFocus.current = null;
    }
  }, [open]);

  // Keyboard navigation changed the active day (possibly the month): focus
  // it once rendered. Header-button month moves deliberately set no
  // pending focus, so focus stays where the pointer is.
  useEffect(() => {
    if (!open || !pendingFocus.current) return;
    focusDay(pendingFocus.current);
    pendingFocus.current = null;
  }, [open, activeIso, viewMonth]);

  // R4-FE-02 (#310, mirrored from Select): becoming disabled closes.
  useEffect(() => {
    if (disabled && open) close();
  }, [disabled, open]);

  // 6×7 grid starting on the Monday on/before the 1st of the view month.
  const firstOfMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1);
  const gridStart = addDays(firstOfMonth, -((firstOfMonth.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const prevDisabled = !!min && formatIsoDate(addDays(firstOfMonth, -1)) < min;
  const nextDisabled = !!max && formatIsoDate(addMonths(firstOfMonth, 1)) > max;

  return (
    <div ref={ref} className={cn('relative', className)}>
      {name && <input type="hidden" name={name} value={value} readOnly />}
      <button
        ref={triggerRef}
        type="button"
        id={id}
        disabled={disabled}
        onClick={() => {
          if (open) close();
          // Same-gesture echo guard (lib/popover): the press that ends in
          // this click may already have light-dismissed the panel.
          else if (!dismissedBySameGesture(ref.current)) openMenu();
        }}
        onKeyDown={onTriggerKeyDown}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-required={required || undefined}
        aria-label={ariaLabelAttr ?? ariaLabel}
        className={cn(
          inputCls,
          'date-trigger flex items-center justify-between gap-2 py-2.5 text-left disabled:cursor-not-allowed disabled:opacity-60',
          triggerClassName,
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <CalendarDays className="h-4 w-4 shrink-0 text-muted" />
          <span className={cn('truncate', selected ? 'text-primary' : 'text-muted')}>
            {selected ? displayFmt.format(selected) : placeholder}
          </span>
        </span>
        <ChevronDown
          className={cn('h-4 w-4 shrink-0 text-muted transition-transform duration-[var(--mo-fast)]', open && 'rotate-180')}
        />
      </button>
      {open && (
        <DatePickerPanelSurface
          panelRef={menuRef}
          id={panelId}
          role="dialog"
          aria-label="Choose date"
          tabIndex={-1}
          onKeyDown={onPanelKeyDown}
          style={{
            position: 'fixed',
            margin: 0,
            bottom: 'auto',
            right: 'auto',
            top: menu?.top ?? 0,
            left: menu?.left ?? 0,
            width: 'max-content',
            maxWidth: 'calc(100vw - 16px)',
          }}
          className="mo-menu z-[70] rounded-lg border border-edge bg-surface p-3 shadow-xl outline-none"
        >
          <div className="mb-2 flex items-center justify-between gap-1">
            <button
              type="button"
              aria-label="Previous month"
              disabled={prevDisabled}
              onClick={() => moveMonth(-1)}
              className="flex h-8 w-8 items-center justify-center rounded-md text-secondary transition-colors hover:bg-elevated2/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="text-sm font-semibold text-primary">{headingFmt.format(viewMonth)}</span>
            <button
              type="button"
              aria-label="Next month"
              disabled={nextDisabled}
              onClick={() => moveMonth(1)}
              className="flex h-8 w-8 items-center justify-center rounded-md text-secondary transition-colors hover:bg-elevated2/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          <div aria-hidden="true" className="mb-1 grid grid-cols-7 gap-0.5">
            {WEEKDAYS.map((d) => (
              <span key={d} className="text-center text-[11px] font-medium text-muted">
                {d}
              </span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {days.map((d) => {
              const iso = formatIsoDate(d);
              const isSelected = iso === value;
              const isToday = iso === todayIso;
              const outside = d.getMonth() !== viewMonth.getMonth();
              const off = !inRange(iso);
              return (
                <button
                  key={iso}
                  type="button"
                  data-date={iso}
                  aria-label={dayLabelFmt.format(d)}
                  aria-pressed={isSelected}
                  aria-current={isToday ? 'date' : undefined}
                  disabled={off}
                  tabIndex={iso === activeIso ? 0 : -1}
                  onClick={() => select(iso)}
                  onMouseEnter={() => {
                    if (!off) setActiveIso(iso);
                  }}
                  className={cn(
                    'h-9 w-9 rounded-md text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40',
                    isSelected
                      ? 'bg-accent font-semibold text-on-accent'
                      : cn(
                          outside ? 'text-muted' : 'text-primary',
                          isToday && 'ring-1 ring-accent',
                          'hover:bg-elevated2/40',
                        ),
                  )}
                >
                  {d.getDate()}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex items-center justify-between gap-1 border-t border-edge pt-2">
            <button
              type="button"
              aria-label="Today"
              onClick={goToday}
              className="rounded-md px-2 py-1 text-sm text-secondary transition-colors hover:bg-elevated2/40 hover:text-primary"
            >
              Today
            </button>
            {clearable && (
              <button
                type="button"
                aria-label="Clear"
                onClick={() => {
                  onChange('');
                  closeReturnFocus();
                }}
                className="rounded-md px-2 py-1 text-sm text-muted transition-colors hover:bg-elevated2/40 hover:text-primary"
              >
                Clear
              </button>
            )}
          </div>
        </DatePickerPanelSurface>
      )}
    </div>
  );
}
