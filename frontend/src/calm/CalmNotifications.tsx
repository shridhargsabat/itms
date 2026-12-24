import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { BellRing, CheckCheck } from 'lucide-react';
import { getNotifications, getUnreadCount, markAllNotificationsRead, markNotificationRead } from '@/api/client';
import { formatDate } from '@/lib/utils';
import { useServerPagination } from '@/lib/usePagination';
import PaginationFooter from '@/components/PaginationFooter';
import type { Notification as NotificationItem } from '@/api/types';

const KIND_ICON: Record<string, string> = {
  TICKET_ASSIGNED: '🎫',
  TICKET_STATUS: '🔄',
  TICKET_COMMENT: '💬',
  REQUEST_ASSIGNED: '📨',
  REQUEST_APPROVED: '✅',
  REQUEST_REJECTED: '⛔',
};

/** Calm Notifications — parity with glass views/Notifications.tsx:
 *  server-paginated list, mark-one via the clicked row's POST
 *  /notifications/{id}/read, mark-all via POST /notifications/read-all,
 *  ticket/service_request deep links, unread count from its own query.
 *  Rows are keyboard-operable with an inner-target keydown guard. */
export default function CalmNotifications() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { page, pageSize, setPage, setPageSize, offset } = useServerPagination(20);
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['notifications', page, pageSize],
    queryFn: () => getNotifications({ limit: pageSize, offset }),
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

  return (
    <div style={{ maxWidth: 672, margin: '0 auto', width: '100%', minWidth: 0 }}>
      <div className="calm-top">
        <div style={{ minWidth: 0 }}>
          <h1>Notifications</h1>
          <p>{unreadCount} unread · in-app + email mirror</p>
        </div>
        {!!unreadCount && (
          <button
            type="button"
            className="calm-btn"
            onClick={() => markAll.mutate()}
            disabled={markAll.isPending}
            style={{ marginLeft: 'auto' }}
          >
            <CheckCheck className="h-4 w-4" aria-hidden="true" />
            {markAll.isPending ? 'Marking…' : 'Mark all read'}
          </button>
        )}
      </div>

      {mutationError && (
        <p role="alert" className="calm-alert" style={{ marginBottom: 12 }}>
          {mutationError instanceof Error ? mutationError.message : 'Couldn’t update notifications. Please try again.'}
        </p>
      )}

      {isLoading && <p className="calm-panel calm-empty" role="status">Loading…</p>}
      {!isLoading && isError && (
        <div role="alert" className="calm-panel calm-empty">
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn’t load notifications.</p>
          <p style={{ margin: '6px 0 12px' }}>{error instanceof Error ? error.message : 'Something went wrong while fetching notifications.'}</p>
          <button type="button" className="calm-btn" onClick={() => void refetch()}>Retry</button>
        </div>
      )}
      {!isLoading && !isError && items.length === 0 && (
        <div className="calm-panel calm-empty">
          <BellRing className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No notifications yet</p>
          <p style={{ marginTop: 6 }}>Ticket assignments, status changes, and comments will appear here.</p>
        </div>
      )}

      <div style={{ display: 'grid', gap: 8 }}>
        {items.map((n) => (
          <div
            key={n.id}
            role="button"
            tabIndex={0}
            aria-label={`Open notification: ${n.title}`}
            className={`calm-notif-row${n.read_at ? ' is-read' : ' is-unread'}`}
            onClick={() => open(n)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(n); }
            }}
          >
            <span className="calm-notif-icon" aria-hidden="true">{KIND_ICON[n.kind] ?? '🔔'}</span>
            <span style={{ minWidth: 0, flex: 1 }}>
              <span className="calm-notif-title">{n.title}</span>
              <span className="calm-notif-body">{n.body}</span>
              <span className="calm-notif-date">{formatDate(n.created_at)}</span>
            </span>
            {!n.read_at && <span className="calm-notif-dot" role="img" aria-label="Unread" />}
          </div>
        ))}
      </div>

      {!isLoading && (data?.total ?? 0) > 0 && (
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
