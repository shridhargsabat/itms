import { useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type RefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Bell, BellOff } from 'lucide-react';
import { getNotifications, getUnreadCount, markAllNotificationsRead, markNotificationRead } from '@/api/client';
import { cn, formatDate } from '@/lib/utils';
import { dismissedBySameGesture, hidePopoverEl, useNativePopover } from '@/lib/popover';
import { Button } from '@/components/Button';
import { useExitGhost } from '@/motion/useExitGhost';

const KIND_ICON: Record<string, string> = {
  TICKET_ASSIGNED: '🎫',
  TICKET_STATUS: '🔄',
  TICKET_COMMENT: '💬',
  REQUEST_ASSIGNED: '📨',
  REQUEST_APPROVED: '✅',
  REQUEST_REJECTED: '⛔',
};

/**
 * Panel surface as its own component so useExitGhost's cleanup runs on
 * unmount (C3). Strip effect declared BEFORE the ghost hook: removes
 * `popover` first so the clone is not `display:none` outside the top
 * layer; setup re-asserts it for StrictMode remounts. Placement and
 * popover wiring stay in NotificationsBell untouched.
 */
function NotificationsPanelSurface({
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

export default function NotificationsBell({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 320 });
  const navigate = useNavigate();
  const qc = useQueryClient();

  // poll unread count every 45s + on visibility regain
  const unread = useQuery({
    queryKey: ['unread-count'],
    queryFn: getUnreadCount,
    refetchInterval: 45_000,
    refetchIntervalInBackground: false,
  });
  const items = useQuery({
    queryKey: ['notifications'],
    queryFn: () => getNotifications({ limit: 15 }),
    enabled: open,
  });

  // Place the dropdown as a native popover (`popover="auto"`) with FIXED
  // viewport coordinates measured from the bell's live rect. Anchoring it
  // with `absolute right-0` inside the header clips it: on mobile the bell
  // sits mid-header (Download/Theme/Logout are to its right), so a
  // right-anchored 320px panel runs off the LEFT edge of the viewport
  // ("Notifications" → "s", titles truncated at the left). Same trap on
  // desktop with an expanded sidebar (bell at x≈180, panel needed −140).
  // The popover's top layer also escapes the header's backdrop-blur
  // containing block (previously done via a body portal) and owns
  // light-dismiss + Escape natively. Measured `position: fixed` placement is
  // kept because CSS anchor positioning is not baseline yet.
  const place = () => {
    const r = boxRef.current?.getBoundingClientRect();
    if (!r) return;
    const vw = window.innerWidth;
    const width = vw < 640 ? vw - 24 : Math.min(320, vw - 24); // mobile: full-bleed, desktop: 320
    const left =
      vw < 640
        ? 12 // mobile: full-width panel below the header
        : Math.max(12, Math.min(r.left, vw - width - 12));
    setPos({ top: r.bottom + 8, left, width });
  };

  // Measure + place synchronously after the panel is committed (before
  // paint) — same pattern as Select's useLayoutEffect placement.
  useLayoutEffect(() => {
    if (!open) return;
    place();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const reposition = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(place);
    };
    // Outside dismissal + Escape are native now (popover light-dismiss →
    // `toggle` sync in useNativePopover below) — no listeners needed.
    // Follow the header while the page scrolls (sticky header / fixed
    // sidebar — belt and braces, same as Select).
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      cancelAnimationFrame(raf);
    };
  }, [open]);

  // Native popover wiring: show on mount, sync state on light-dismiss /
  // Escape via `toggle`, manual fallback where the API is unsupported.
  const close = () => {
    hidePopoverEl(panelRef.current);
    setOpen(false);
  };
  useNativePopover(panelRef, { open, onNativeDismiss: () => setOpen(false), insideRefs: [boxRef, panelRef] });

  // Refresh on window focus (user returns to the tab/PWA).
  useEffect(() => {
    const onFocus = () => {
      qc.invalidateQueries({ queryKey: ['unread-count'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [qc]);

  const count = visible ? (unread.data?.unread ?? 0) : 0;

  // Badge pop (C3): play mo-pop only when the unread count RISES above the
  // previously rendered one — never on first load (prev starts null, so the
  // initial fetch landing does not pop) and never on decrease. The pop is
  // keyed to the specific count value it was armed for, so a later drop
  // cannot replay it; the badge is also keyed by count so the animation
  // replays on the next rise. animationend disarms it.
  const prevCountRef = useRef<number | null>(null);
  const [popForCount, setPopForCount] = useState<number | null>(null);
  useEffect(() => {
    // Skip until the first count fetch lands: arming prev at the initial
    // count=0 would make the first real count look like a rise and pop on
    // load. The first loaded value only seeds prev.
    if (unread.data === undefined) return;
    const prev = prevCountRef.current;
    prevCountRef.current = count;
    if (prev !== null && count > prev) setPopForCount(count);
  }, [count, unread.data]);

  const openItem = (n: { id: string; ref_type: string | null; ref_id: string | null }) => {
    markNotificationRead(n.id).then(() => {
      // R4-CT-05 (#325): also invalidate the notifications list, not just the badge.
      qc.invalidateQueries({ queryKey: ['notifications'] });
      qc.invalidateQueries({ queryKey: ['unread-count'] });
    });
    close();
    if (n.ref_type === 'ticket') navigate(`/tickets?open=${n.ref_id}`);
    else if (n.ref_type === 'service_request') navigate(`/requests?open=${n.ref_id}`);
  };

  return (
    <div ref={boxRef} className={cn('relative', className)}>
      <Button
        type="button"
        onClick={() => {
          if (open) close();
          else if (!dismissedBySameGesture(boxRef.current)) setOpen(true);
        }}
        aria-label={`Notifications${count ? ` (${count} unread)` : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        variant="ghost"
        className="relative h-11 w-11 shrink-0 hover:text-accent"
      >
        <Bell className="h-5 w-5" aria-hidden="true" />
        {count > 0 && (
          <span
            key={count}
            onAnimationEnd={() => setPopForCount(null)}
            className={cn(
              'absolute right-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white',
              popForCount === count && 'mo-pop',
            )}
          >
            {count > 99 ? '99+' : count}
          </span>
        )}
      </Button>

      {open && (
          // Measured-fixed popover (inline style carries the UA-stylesheet
          // resets: unused inset sides auto + margin 0).
          <NotificationsPanelSurface
            panelRef={panelRef}
            style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width, margin: 0, bottom: 'auto', right: 'auto' }}
            className="mo-menu z-[70] overflow-hidden rounded-xl border border-edge bg-surface shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-edge px-3 py-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Notifications</p>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  onClick={() => markAllNotificationsRead().then(() => {
                    qc.invalidateQueries({ queryKey: ['unread-count'] });
                    qc.invalidateQueries({ queryKey: ['notifications'] });
                  })}
                  variant="ghost"
                  className="px-2 py-0.5 text-[10px] text-accent"
                >
                  Mark all read
                </Button>
                <Button
                  type="button"
                  onClick={() => {
                    setVisible((v) => !v);
                    if (!visible) qc.invalidateQueries({ queryKey: ['unread-count'] });
                  }}
                  aria-label="Toggle badge"
                  variant="ghost"
                  className="px-1.5 py-0.5 text-muted"
                >
                  <BellOff className="h-3 w-3" />
                </Button>
              </div>
            </div>
            <div className="max-h-96 overflow-y-auto">
              {items.isError ? (
                <div className="px-4 py-8 text-center">
                  <p className="text-xs text-muted">Couldn't load notifications.</p>
                  <Button
                    type="button"
                    onClick={() => items.refetch()}
                    variant="ghost"
                    className="mt-2 px-2 py-0.5 text-[11px] text-accent"
                  >
                    Retry
                  </Button>
                </div>
              ) : (
                <>
                  {items.data?.items.length === 0 && (
                    <p className="px-4 py-8 text-center text-xs text-muted">No new notifications.</p>
                  )}
              {(items.data?.items ?? []).map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => openItem(n)}
                  className={cn(
                    'flex w-full items-start gap-2.5 border-b border-edge/50 px-3 py-2.5 text-left transition-colors hover:bg-elevated/40',
                    !n.read_at && 'bg-accent/5',
                  )}
                >
                  <span className="mt-0.5 shrink-0 text-sm">{KIND_ICON[n.kind] ?? '🔔'}</span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate text-xs font-medium', n.read_at ? 'text-secondary' : 'text-primary')}>
                      {n.title}
                    </span>
                    <span className="mt-0.5 line-clamp-2 block text-[11px] leading-snug text-muted">{n.body}</span>
                    <span className="mt-0.5 block font-mono text-[9px] text-muted">{formatDate(n.created_at)}</span>
                  </span>
                  {!n.read_at && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" />}
                </button>
              ))}
                </>
              )}
            </div>
            <Button
              type="button"
              onClick={() => { close(); navigate('/notifications'); }}
              variant="ghost"
              className="w-full border-t border-edge px-3 py-2 text-[11px] text-accent"
            >
              View all notifications
            </Button>
          </NotificationsPanelSurface>
        )}
    </div>
  );
}
