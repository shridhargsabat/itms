import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ClipboardList, Plus } from 'lucide-react';
import { getCachedUser, getTicket, listTickets } from '@/api/client';
import { OpusDrawer } from './OpusDialog';
import {
  AskItDialog,
  type AskPreset,
  ConversationSheet,
  PortalError,
  PortalHead,
  PortalLoading,
  PortalTracker,
} from './OpusPortalShared';
import { OpusEmptyState } from './ui';
import { staggerProps } from '@/motion';

const resolvedLast = (a: { status: string }, b: { status: string }) =>
  Number(a.status === 'RESOLVED' || a.status === 'CLOSED') - Number(b.status === 'RESOLVED' || b.status === 'CLOSED');

export default function OpusPortalRequests() {
  const me = getCachedUser();
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get('open');
  const [ask, setAsk] = useState<AskPreset | null>(null);

  const tickets = useQuery({
    queryKey: ['tickets', 'portal-list'],
    queryFn: () => listTickets({ limit: 200 }),
  });
  // Staff portal is first-class, but the server returns everything for staff:
  // the portal always shows only tickets I requested.
  const mine = (tickets.data?.items ?? [])
    .filter((t) => t.requester_id === me?.id)
    .sort((a, b) => resolvedLast(a, b) || b.created_at.localeCompare(a.created_at));

  const inList = openId ? mine.find((t) => t.id === openId) : undefined;
  const deepLink = useQuery({
    queryKey: ['ticket', openId],
    queryFn: () => getTicket(openId as string),
    enabled: Boolean(openId && !inList),
    retry: false,
  });
  const openTicket = inList ?? deepLink.data;

  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('open', id);
    else next.delete('open');
    setSearchParams(next, { replace: true });
  };

  return (
    <div>
      <PortalHead
        title="My requests"
        end={
          <button type="button" className="op-btn primary" onClick={() => setAsk({})}>
            <Plus aria-hidden="true" className="h-4 w-4" />
            Ask IT for help
          </button>
        }
      />
      {tickets.isPending ? (
        <PortalLoading label="Loading your requests…" />
      ) : tickets.isError ? (
        <PortalError error={tickets.error} fallback="Could not load your requests." onRetry={() => void tickets.refetch()} />
      ) : mine.length ? (
        <ul className="op-p-requests">
          {mine.map((t, i) => (
            <li key={t.id} {...staggerProps(i)}>
              <button type="button" onClick={() => setOpen(t.id)}>
                <span>
                  <b>{t.title}</b>
                  <small>
                    {t.ticket_number} · {t.status.replace(/_/g, ' ').toLowerCase()}
                  </small>
                </span>
                <PortalTracker status={t.status} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <OpusEmptyState icon={ClipboardList} title="You have not asked for anything yet" description="Anything you ask IT for will show its progress here." />
      )}

      {openId && !openTicket && deepLink.isPending && (
        <OpusDrawer label="Request" onClose={() => setOpen(null)} className="op-portal">
          <p role="status" className="op-p-quiet">
            Loading request…
          </p>
        </OpusDrawer>
      )}
      {openId && !openTicket && deepLink.isError && (
        <OpusDrawer label="Request" onClose={() => setOpen(null)} className="op-portal">
          <p role="alert" className="op-dialog-error">
            Couldn’t load that request. It may have been removed, or you may not have access to it.
          </p>
        </OpusDrawer>
      )}
      {openTicket && <ConversationSheet ticket={openTicket} onClose={() => setOpen(null)} />}
      {ask && <AskItDialog preset={ask} onClose={() => setAsk(null)} />}
    </div>
  );
}
