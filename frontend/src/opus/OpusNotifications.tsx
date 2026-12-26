import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  Bell, BellRing, CheckCheck, CheckCircle2, Inbox, KeyRound, Mail, MessageSquare,
  Paperclip, RefreshCw, Ticket, TriangleAlert, XCircle,
  type LucideIcon,
} from 'lucide-react';
import { getNotifications, getUnreadCount, markAllNotificationsRead, markNotificationRead } from '@/api/client';
import { formatDate } from '@/lib/utils';
import { useServerPagination } from '@/lib/usePagination';
import PaginationFooter from '@/components/PaginationFooter';
import { Choice } from '@/opus/ui';
import type { Notification as NotificationItem } from '@/api/types';

type NotifTone = 'info' | 'good' | 'bad' | 'warn' | 'mute';

/** Audit #12: outline icons in tinted circles replace the colour emoji.
 *  Ordered prefix/substring checks cover every kind the backend emits
 *  (notify() callers in tickets/requests/comments/sla/password/intake);
 *  unknown kinds fall back to the bell. */
function kindIcon(kind: string): { Icon: LucideIcon; tone: NotifTone } {
  if (kind.includes('REJECT')) return { Icon: XCircle, tone: 'bad' };
  if (kind.includes('APPROV')) return { Icon: CheckCircle2, tone: 'good' };
  if (kind.startsWith('SLA_')) return { Icon: TriangleAlert, tone: 'warn' };
  if (kind.includes('PASSWORD')) return { Icon: KeyRound, tone: 'info' };
  if (kind.includes('COMMENT')) return { Icon: MessageSquare, tone: 'info' };
  if (kind.includes('ATTACH')) return { Icon: Paperclip, tone: 'info' };
  if (kind.includes('EMAIL')) return { Icon: Mail, tone: 'info' };
  if (kind.includes('STATUS')) return { Icon: RefreshCw, tone: 'info' };
  if (kind.startsWith('REQUEST_')) return { Icon: Inbox, tone: 'info' };
  if (kind.startsWith('TICKET_')) return { Icon: Ticket, tone: 'info' };
  return { Icon: Bell, tone: 'mute' };
}

/** Opus Notifications (F10, #456) — port of the fixed Console/Neu view:
 *  server-side All/Unread-only filter (`unread` in the queryKey + page
 *  reset on toggle; never client-filtered), mark-one on open, mark-all,
 *  unread count from its own query, and ticket/service_request/user deep
 *  links. Rows are keyboard-operable with an inner-target keydown guard. */
export default function OpusNotifications() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { page, pageSize, setPage, setPageSize, offset, reset } = useServerPagination(20);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['notifications', page, pageSize, unreadOnly],
    queryFn: () => getNotifications({ limit: pageSize, offset, unread: unreadOnly || undefined }),
  });
  const unread = useQuery({ queryKey: ['unread-count'], queryFn: getUnreadCount });
  const items = data?.items ?? [];
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['notifications'] });
    qc.invalidateQueries({ queryKey: ['unread-count'] });
  };
  const markAll = useMutation({ mutationFn: markAllNotificationsRead, onSuccess: invalidate });
  const markOne = useMutation({ mutationFn: markNotificationRead, onSuccess: invalidate });

  const open = (n: NotificationItem) => {
    if (!n.ref_id) return;
    markOne.mutate(n.id);
    if (n.ref_type === 'ticket') navigate(`/tickets?open=${n.ref_id}`);
    else if (n.ref_type === 'service_request') navigate(`/requests?open=${n.ref_id}`);
    // R3-CT-06 (#294): password-reset/change notifications carry
    // ref_type 'user' (ref_id = the user) — land on Account, not nowhere.
    else if (n.ref_type === 'user') navigate('/account');
  };

  const unreadCount = unread.data?.unread ?? 0;
  const mutationError = markAll.isError ? markAll.error : markOne.isError ? markOne.error : null;

  const onFilterChange = (v: 'all' | 'unread') => {
    setUnreadOnly(v === 'unread');
    reset();
  };

  return (
    <div className="op-notif">
      <div className="op-page-head">
        <div style={{ minWidth: 0 }}>
          <h1>Notifications</h1>
          <p>{unreadCount} unread · in-app + email mirror</p>
        </div>
        <div className="op-head-tools">
          <Choice
            label="Notification filter"
            options={['all', 'unread'] as const}
            optionLabels={{ all: 'All', unread: 'Unread only' }}
            counts={{ unread: unreadCount }}
            value={unreadOnly ? 'unread' : 'all'}
            onChange={onFilterChange}
          />
          {!!unreadCount && (
            <button
              type="button"
              className="op-btn"
              onClick={() => markAll.mutate()}
              disabled={markAll.isPending}
            >
              <CheckCheck className="h-4 w-4" aria-hidden="true" />
              {markAll.isPending ? 'Marking…' : 'Mark all read'}
            </button>
          )}
        </div>
      </div>

      {mutationError && (
        <p role="alert" className="op-notif-alert">
          {mutationError instanceof Error ? mutationError.message : 'Couldn’t update notifications. Please try again.'}
        </p>
      )}

      {isLoading && <p className="op-notif-panel" role="status">Loading…</p>}
      {!isLoading && isError && (
        <div role="alert" className="op-notif-panel">
          <p className="op-notif-panel-title">Couldn’t load notifications.</p>
          <p className="op-notif-panel-sub">{error instanceof Error ? error.message : 'Something went wrong while fetching notifications.'}</p>
          <button type="button" className="op-btn" onClick={() => void refetch()}>Retry</button>
        </div>
      )}
      {!isLoading && !isError && items.length === 0 && (
        <div className="op-notif-panel">
          <BellRing className="h-8 w-8" aria-hidden="true" />
          <p className="op-notif-panel-title">{unreadOnly ? 'No unread notifications' : 'No notifications yet'}</p>
          <p className="op-notif-panel-sub">{unreadOnly ? 'All caught up here — turn off Unread only to see everything.' : 'Ticket assignments, status changes, and comments will appear here.'}</p>
        </div>
      )}

      <div className="op-notif-list">
        {items.map((n) => {
          const { Icon, tone } = kindIcon(n.kind);
          return (
          <div
            key={n.id}
            role="button"
            tabIndex={0}
            aria-label={`Open notification: ${n.title}`}
            className={`op-notif-row${n.read_at ? ' is-read' : ' is-unread'}`}
            onClick={() => open(n)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(n); }
            }}
          >
            <span className={`op-notif-icon is-${tone}`} aria-hidden="true"><Icon /></span>
            <span className="op-notif-main">
              <span className="op-notif-title">{n.title}</span>
              <span className="op-notif-body">{n.body}</span>
              <span className="op-notif-date">{formatDate(n.created_at)}</span>
            </span>
            {!n.read_at && <span className="op-notif-dot" role="img" aria-label="Unread" />}
          </div>
          );
        })}
      </div>

      {/* Audit #11 follow-through: a single page needs no paginator at all
          (the shared footer rendered all-disabled First/Prev/Go/Next/Last
          for six items). Multi-page keeps the shared footer; unifying all
          lists behind one control (incl. "Load more") is P2 #23. */}
      {!isLoading && (data?.total ?? 0) > pageSize && (
        <PaginationFooter
          variant="static"
          page={page}
          pageSize={pageSize}
          total={data?.total}
          rowsLength={items.length}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      )}
    </div>
  );
}
