import { lazy, Suspense, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, LoaderCircle, Plus, Search } from 'lucide-react';
import {
  createTicketComment, exportTicketsCsv, getCachedUser, getTicket, getTicketComments, listTickets, patchTicketStatus, updateTicket,
} from '@/api/client';
import { ALLOWED_TICKET_TRANSITIONS, PRIORITIES } from '@/api/types';
import type { Ticket, TicketStatus } from '@/api/types';
import Select from '@/components/Select';
import NewTicketForm from '@/components/NewTicketForm';
import { CalmModal } from './CalmDialog';
import { KANBAN_LIMIT, TicketKanbanBoard, TicketListToolbar, useTicketListParams } from '@/components/TicketListControls';
import { formatDate } from '@/lib/utils';

const GlassTickets = lazy(() => import('@/views/Tickets'));

function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 640px)').matches
      : false,
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const on = () => setMobile(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return mobile;
}

function prioPill(p: string): string {
  if (p === 'URGENT' || p === 'HIGH') return 'bad';
  if (p === 'MEDIUM') return 'risk';
  return 'neutral';
}
function slaText(t: Ticket): { text: string; cls: string } {
  if (!t.sla_due_at || t.status === 'RESOLVED' || t.status === 'CLOSED') return t.sla_due_at ? { text: formatDate(t.sla_due_at), cls: 'neutral' } : { text: 'No SLA', cls: 'neutral' };
  const ms = new Date(t.sla_due_at).getTime() - Date.now();
  const abs = Math.abs(ms);
  const span = abs >= 86_400_000 ? `${Math.floor(abs / 86_400_000)}d` : abs >= 3_600_000 ? `${Math.floor(abs / 3_600_000)}h` : `${Math.max(1, Math.floor(abs / 60_000))}m`;
  if (ms < 0) return { text: `Overdue ${span}`, cls: 'bad' };
  if (ms < 24 * 3_600_000) return { text: `${span} left`, cls: 'risk' };
  return { text: `${span} left`, cls: 'ok' };
}

const CHIPS: Array<{ label: string; status?: string }> = [
  { label: 'All' },
  { label: 'Open', status: 'OPEN' },
  { label: 'In Progress', status: 'IN_PROGRESS' },
  { label: 'Resolved', status: 'RESOLVED' },
  { label: 'Closed', status: 'CLOSED' },
];

function CalmTicketDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient();
  const ticketQ = useQuery({ queryKey: ['ticket', id], queryFn: () => getTicket(id) });
  const commentsQ = useQuery({ queryKey: ['ticket-comments', id], queryFn: () => getTicketComments(id), enabled: !!ticketQ.data });
  const [body, setBody] = useState('');
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');

  useEffect(() => {
    if (ticketQ.data) {
      setTitle(ticketQ.data.title);
      setDesc(ticketQ.data.description);
      setStatus(ticketQ.data.status);
      setPriority(ticketQ.data.priority);
    }
  }, [ticketQ.data]);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['tickets'] });
    qc.invalidateQueries({ queryKey: ['ticket', id] });
    qc.invalidateQueries({ queryKey: ['metrics'] });
  };
  const statusM = useMutation({
    mutationFn: (st: TicketStatus) => patchTicketStatus(id, st),
    onSuccess: invalidate,
  });
  const saveM = useMutation({
    mutationFn: () => updateTicket(id, { title, description: desc, priority: priority as Ticket['priority'] }),
    onSuccess: invalidate,
  });
  const commentM = useMutation({
    mutationFn: () => createTicketComment(id, { body: body.trim() }),
    onSuccess: () => { setBody(''); qc.invalidateQueries({ queryKey: ['ticket-comments', id] }); },
  });

  const t = ticketQ.data;
  const err = statusM.error ?? saveM.error ?? commentM.error;
  // #319: a CLOSED ticket is read-only for edits/comments, but the status
  // control stays live so it can be reopened (CLOSED→OPEN).
  const isClosed = t?.status === 'CLOSED';
  const editDisabled = isClosed || saveM.isPending;

  return (
    <div>
      <button type="button" className="calm-btn" onClick={onBack} style={{ marginBottom: 14 }}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All tickets
      </button>
      {ticketQ.isLoading && <div className="calm-skel" style={{ width: '60%' }} aria-label="Loading" />}
      {!!ticketQ.isError && (
        <div role="alert" className="calm-alert">
          Couldn&apos;t load this ticket.{ticketQ.error instanceof Error ? ` — ${ticketQ.error.message}` : ''}{' '}
          <button type="button" className="calm-btn" onClick={() => void ticketQ.refetch()}>Retry</button>
        </div>
      )}
      {t && (
        <>
          <span className="calm-tag">{t.ticket_number}</span>
          <h1 style={{ fontSize: 21, fontWeight: 700, letterSpacing: '-0.02em', margin: '4px 0 10px' }}>{t.title}</h1>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
            <span className={`calm-pill ${prioPill(t.priority)}`}>{t.priority}</span>
            <span className="calm-pill neutral">{t.status.replace(/_/g, ' ')}</span>
            <span className={`calm-pill ${slaText(t).cls}`}>{slaText(t).text}</span>
          </div>
          {t.description && <p style={{ fontSize: 14, lineHeight: 1.55, color: 'var(--calm-body)', whiteSpace: 'pre-wrap' }}>{t.description}</p>}

          <div style={{ marginTop: 16 }}>
            <div className="calm-fact"><span className="fk">Requester</span><span className="fv">{t.requester_name}</span></div>
            <div className="calm-fact"><span className="fk">Assignee</span><span className="fv">{t.assignee_name ?? 'Unassigned'}</span></div>
            <div className="calm-fact"><span className="fk">Asset</span><span className="fv">{t.asset_tag ?? '—'}</span></div>
            <div className="calm-fact"><span className="fk">Type</span><span className="fv">{t.ticket_type.replace(/_/g, ' ')}</span></div>
            <div className="calm-fact"><span className="fk">Created</span><span className="fv">{formatDate(t.created_at)}</span></div>
          </div>

          {err && <div role="alert" className="calm-alert" style={{ marginTop: 14 }}>{err instanceof Error ? err.message : 'Something went wrong.'}</div>}

          <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 22, marginBottom: 8 }}>Change status</h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Select
                ariaLabel="Ticket status" value={status} disabled={statusM.isPending} onChange={setStatus}
                options={[t.status, ...(ALLOWED_TICKET_TRANSITIONS[t.status] ?? [])].map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))}
              />
            </div>
            <button
              type="button" className="calm-btn primary" disabled={statusM.isPending || status === t.status}
              onClick={() => statusM.mutate(status as TicketStatus)}
            >
              {statusM.isPending ? 'Saving…' : 'Update status'}
            </button>
          </div>

          {isClosed && (
            <p role="note" className="calm-mut" style={{ fontSize: 13, marginTop: 14 }}>
              This ticket is closed. Reopen it above to make changes or add comments.
            </p>
          )}

          <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 22, marginBottom: 8 }}>Edit ticket</h2>
          <form
            onSubmit={(e) => { e.preventDefault(); if (!editDisabled) saveM.mutate(); }}
            style={{ display: 'grid', gap: 8 }}
          >
            <label style={{ fontSize: 12, color: 'var(--calm-muted)' }}>Title
              <input className="calm-input" style={{ marginTop: 4 }} value={title} disabled={editDisabled} onChange={(e) => setTitle(e.target.value)} required />
            </label>
            <label style={{ fontSize: 12, color: 'var(--calm-muted)' }}>Description
              <textarea className="calm-input" style={{ marginTop: 4, minHeight: 90 }} value={desc} disabled={editDisabled} onChange={(e) => setDesc(e.target.value)} />
            </label>
            <span><span style={{ fontSize: 12, color: 'var(--calm-muted)', display: 'block', marginBottom: 4 }}>Priority</span>
              <Select ariaLabel="Priority" value={priority} disabled={editDisabled} onChange={setPriority} options={PRIORITIES.map((p) => ({ value: p, label: p }))} />
            </span>
            <button type="submit" className="calm-btn primary" disabled={editDisabled}>{saveM.isPending ? 'Saving…' : 'Save changes'}</button>
          </form>

          <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Comments</h2>
          {commentsQ.isLoading && <p className="calm-mut" style={{ fontSize: 13 }}>Loading comments…</p>}
          {commentsQ.isError && <p role="alert" className="calm-mut" style={{ fontSize: 13 }}>Couldn&apos;t load comments.</p>}
          {!commentsQ.isLoading && !commentsQ.isError && (commentsQ.data ?? []).length === 0 && (
            <p className="calm-mut" style={{ fontSize: 13 }}>No comments yet.</p>
          )}
          {(commentsQ.data ?? []).map((c) => (
            <div key={c.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--calm-line-soft)' }}>
              <div style={{ fontSize: 12, color: 'var(--calm-muted)' }}>{c.author_name ?? 'Unknown'} · {formatDate(c.created_at)}</div>
              <p style={{ fontSize: 13.5, marginTop: 3, color: 'var(--calm-body)', whiteSpace: 'pre-wrap' }}>{c.body}</p>
            </div>
          ))}
          <form
            onSubmit={(e) => { e.preventDefault(); if (body.trim() && !isClosed && !commentM.isPending) commentM.mutate(); }}
            style={{ display: 'grid', gap: 8, marginTop: 14 }}
          >
            <label style={{ fontSize: 12, color: 'var(--calm-muted)' }}>Add a comment
              <textarea className="calm-input" style={{ marginTop: 4, minHeight: 72 }} value={body} disabled={isClosed || commentM.isPending} onChange={(e) => setBody(e.target.value)} placeholder="Write a comment…" />
            </label>
            <button type="submit" className="calm-btn primary" disabled={commentM.isPending || isClosed || !body.trim()}>
              {commentM.isPending ? 'Posting…' : 'Post comment'}
            </button>
          </form>
        </>
      )}
    </div>
  );
}

function CalmTicketsMobile() {
  const list = useTicketListParams();
  const chip = list.status || undefined;
  const [openId, setOpenId] = useState<string | null>(() => list.openParam);
  useEffect(() => { setOpenId(list.openParam); }, [list.openParam]);
  const select = (id: string | null) => { setOpenId(id); list.setOpenParam(id); };
  const [newOpen, setNewOpen] = useState(false);
  const [newPending, setNewPending] = useState(false);
  // Glass rule (views/Tickets.tsx): EMPLOYEE is read-only for staff actions;
  // New Ticket itself is shown to every role.
  const isStaff = getCachedUser()?.role !== 'EMPLOYEE';
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const handleExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await exportTicketsCsv({ ...list.filters });
    } catch (e) {
      setExportError(e instanceof Error ? e.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };
  // Explicit paging: the header shows the full total, so grow the page
  // size with a Load more control instead of silently capping at 50.
  // Kanban fetches the capped 200-row board (glass KANBAN_LIMIT).
  const PAGE = 50;
  const [pageSize, setPageSize] = useState(PAGE);
  useEffect(() => { setPageSize(PAGE); }, [list.status, list.priority, list.type, list.search, list.view, list.sort, list.order, list.overdueOnly]);
  const limit = list.view === 'kanban' ? KANBAN_LIMIT : pageSize;

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['tickets', { ...list.filters, view: list.view, limit }],
    queryFn: () => listTickets({ ...list.filters, limit }),
    enabled: !openId,
  });

  if (openId) return <CalmTicketDetail id={openId} onBack={() => select(null)} />;

  const items = data?.items ?? [];
  const p = 'calm';
  return (
    <div>
      <div className={`${p}-top`}>
        <div>
          <h1>Tickets</h1>
          <p>{data ? `${data.total} ticket${data.total === 1 ? '' : 's'}` : 'Service desk'}</p>
        </div>
      </div>

      <form role="search" onSubmit={(e) => { e.preventDefault(); list.commitSearch(list.searchInput); }} className={`${p}-fsearch`} style={{ marginBottom: 12 }}>
        <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
        <input type="search" aria-label="Search tickets" placeholder="Search tickets…" value={list.searchInput} onChange={(e) => list.setSearchInput(e.target.value)} />
      </form>

      <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 6, marginBottom: 10 }} role="group" aria-label="Filter by status">
        {CHIPS.map((c) => (
          <button
            key={c.label} type="button"
            className={`${p}-chip${chip === c.status ? ' on' : ''}`}
            aria-pressed={chip === c.status}
            onClick={() => list.update('status', c.status ?? '')}
          >
            {c.label}
          </button>
        ))}
      </div>

      <TicketListToolbar
        prefix={p}
        list={list}
        isStaff={isStaff}
        exporting={exporting}
        exportError={exportError}
        onExport={() => void handleExport()}
        onNewTicket={() => setNewOpen(true)}
      />

      {isLoading && (
        <div aria-label="Loading">
          {[0, 1, 2].map((i) => <div key={i} className={`${p}-skel`} style={{ margin: '10px 0' }} />)}
        </div>
      )}
      {!!isError && (
        <div role="alert" className={`${p}-alert`}>
          Couldn&apos;t load tickets.{error instanceof Error ? ` — ${error.message}` : ''}{' '}
          <button type="button" className={`${p}-btn`} onClick={() => void refetch()}>Retry</button>
        </div>
      )}
      {!isLoading && !isError && items.length === 0 && (
        <div className={`${p}-panel ${p}-empty`}>
          <p style={{ fontWeight: 600, color: `var(--calm-ink)` }}>No tickets found</p>
          <p style={{ marginTop: 6 }}>Try a different filter or search.</p>
          <button type="button" className={`${p}-btn primary`} style={{ marginTop: 12 }} onClick={() => setNewOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" /> New Ticket
          </button>
          {list.activeFilterCount > 0 && (
            <button type="button" className={`${p}-btn`} style={{ marginTop: 12, marginLeft: 8 }} onClick={list.clearFilters}>
              Clear search &amp; filters
            </button>
          )}
        </div>
      )}

      {list.view === 'kanban' ? (
        items.length > 0 && (
          <TicketKanbanBoard
            prefix={p}
            rows={items}
            total={data?.total ?? items.length}
            onOpen={(t) => select(t.id)}
            onViewTable={() => list.setView('table')}
            prioPill={prioPill}
            slaText={slaText}
          />
        )
      ) : (
        <div style={{ display: 'grid', gap: 10 }}>
          {items.map((t) => {
            const sla = slaText(t);
            return (
              <button key={t.id} type="button" className={`${p}-card`} onClick={() => select(t.id)}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className={`${p}-tag`}>{t.ticket_number}</span>
                  <span className={`${p}-pill ${prioPill(t.priority)}`}>{t.priority}</span>
                  <span className={`${p}-pill neutral`}>{t.status.replace(/_/g, ' ')}</span>
                  <span className={`${p}-pill ${sla.cls}`} style={{ marginLeft: 'auto' }}>{sla.text}</span>
                </div>
                <div style={{ fontWeight: 600, fontSize: 15, marginTop: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</div>
                <div className={`${p}-mut`} style={{ fontSize: 12.5, marginTop: 4 }}>
                  {t.requester_name} · {formatDate(t.created_at)}{t.assignee_name ? ` · ${t.assignee_name}` : ''}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {list.view === 'table' && data && data.total > items.length && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14 }}>
          <span className={`${p}-mut`} style={{ fontSize: 12.5 }}>
            Showing {items.length} of {data.total} tickets
          </span>
          <button
            type="button" className={`${p}-btn`} style={{ marginLeft: 'auto' }}
            disabled={isLoading} onClick={() => setPageSize((n) => n + PAGE)}
          >
            Load more
          </button>
        </div>
      )}

      {newOpen && (
        <CalmModal label="New Ticket" pending={newPending} onClose={() => setNewOpen(false)}>
          <NewTicketForm
            onDone={() => setNewOpen(false)}
            onPendingChange={setNewPending}
            onNewTicket={(id) => { setNewOpen(false); select(id); }}
          />
        </CalmModal>
      )}
    </div>
  );
}

/** Calm tickets: mobile cards ≤640px (P1 scope); desktop keeps the glass view until P2. */
export default function CalmTickets() {
  const mobile = useIsMobile();
  if (!mobile) {
    return (
      <Suspense fallback={<div className="flex items-center justify-center py-16" role="status" aria-label="Loading page"><LoaderCircle className="h-6 w-6 animate-spin" aria-hidden="true" /></div>}>
        <GlassTickets />
      </Suspense>
    );
  }
  return <CalmTicketsMobile />;
}
