import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ArrowLeft, ChevronsUpDown, Plus, Search } from 'lucide-react';
import {
  createTicketComment, exportTicketsCsv, getCachedUser, getTicket, getTicketComments, listTickets, patchTicketStatus, updateTicket,
} from '@/api/client';
import { ALLOWED_TICKET_TRANSITIONS, PRIORITIES } from '@/api/types';
import type { Ticket, TicketStatus } from '@/api/types';
import Select from '@/components/Select';
import NewTicketForm from '@/components/NewTicketForm';
import { NeuModal } from './NeuDialog';
import { KANBAN_LIMIT, TicketKanbanBoard, TicketListToolbar, useTicketListParams } from '@/components/TicketListControls';
import { formatDate } from '@/lib/utils';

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

function NeuTicketDetail({ id, onBack }: { id: string; onBack: () => void }) {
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
  // Freeze sibling controls while any mutation flies (status/comment
  // buttons stay live only for their own mutation's pending state).
  const anyPending = statusM.isPending || saveM.isPending || commentM.isPending;

  return (
    <div>
      <button type="button" className="neu-btn" onClick={onBack} style={{ marginBottom: 14 }}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All tickets
      </button>
      {ticketQ.isLoading && <div className="neu-skel" style={{ width: '60%' }} aria-label="Loading" />}
      {!!ticketQ.isError && (
        <div role="alert" className="neu-alert">
          Couldn't load this ticket.{ticketQ.error instanceof Error ? ` — ${ticketQ.error.message}` : ''}{' '}
          <button type="button" className="neu-btn" onClick={() => void ticketQ.refetch()}>Retry</button>
        </div>
      )}
      {t && (
        <>
          <span className="neu-tag">{t.ticket_number}</span>
          <h1 style={{ fontSize: 21, fontWeight: 700, letterSpacing: '-0.02em', margin: '4px 0 10px', overflowWrap: 'anywhere' }}>{t.title}</h1>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
            <span className={`neu-pill ${prioPill(t.priority)}`}>{t.priority}</span>
            <span className="neu-pill neutral">{t.status.replace(/_/g, ' ')}</span>
            <span className={`neu-pill ${slaText(t).cls}`}>{slaText(t).text}</span>
          </div>
          {t.description && <p style={{ fontSize: 14, lineHeight: 1.55, color: 'var(--neu-body)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{t.description}</p>}

          <div style={{ marginTop: 16 }}>
            <div className="neu-fact"><span className="fk">Requester</span><span className="fv">{t.requester_name}</span></div>
            <div className="neu-fact"><span className="fk">Assignee</span><span className="fv">{t.assignee_name ?? 'Unassigned'}</span></div>
            <div className="neu-fact"><span className="fk">Asset</span><span className="fv">{t.asset_tag ?? '—'}</span></div>
            <div className="neu-fact"><span className="fk">Type</span><span className="fv">{t.ticket_type.replace(/_/g, ' ')}</span></div>
            <div className="neu-fact"><span className="fk">Created</span><span className="fv">{formatDate(t.created_at)}</span></div>
          </div>

          {err && <div role="alert" className="neu-alert" style={{ marginTop: 14 }}>{err instanceof Error ? err.message : 'Something went wrong.'}</div>}

          <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 22, marginBottom: 8 }}>Change status</h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 180px', minWidth: 0 }}>
              <Select
                ariaLabel="Ticket status" value={status} disabled={anyPending} onChange={setStatus}
                options={[t.status, ...(ALLOWED_TICKET_TRANSITIONS[t.status] ?? [])].map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))}
              />
            </div>
            <button
              type="button" className="neu-btn primary" disabled={anyPending || status === t.status}
              onClick={() => statusM.mutate(status as TicketStatus)}
            >
              {statusM.isPending ? 'Saving…' : 'Update status'}
            </button>
          </div>

          {isClosed && (
            <p role="note" className="neu-mut" style={{ fontSize: 13, marginTop: 14 }}>
              This ticket is closed. Reopen it above to make changes or add comments.
            </p>
          )}

          <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 22, marginBottom: 8 }}>Edit ticket</h2>
          <form
            onSubmit={(e) => { e.preventDefault(); if (!editDisabled && !anyPending) saveM.mutate(); }}
            style={{ display: 'grid', gap: 8 }}
          >
            <label style={{ fontSize: 12, color: 'var(--neu-muted)' }}>Title
              <input className="neu-input" style={{ marginTop: 4 }} value={title} disabled={editDisabled || anyPending} onChange={(e) => setTitle(e.target.value)} required />
            </label>
            <label style={{ fontSize: 12, color: 'var(--neu-muted)' }}>Description
              <textarea className="neu-input" style={{ marginTop: 4, minHeight: 90 }} value={desc} disabled={editDisabled || anyPending} onChange={(e) => setDesc(e.target.value)} />
            </label>
            <span><span style={{ fontSize: 12, color: 'var(--neu-muted)', display: 'block', marginBottom: 4 }}>Priority</span>
              <Select ariaLabel="Priority" value={priority} disabled={editDisabled || anyPending} onChange={setPriority} options={PRIORITIES.map((p) => ({ value: p, label: p }))} />
            </span>
            <button type="submit" className="neu-btn primary" disabled={editDisabled || anyPending}>{saveM.isPending ? 'Saving…' : 'Save changes'}</button>
          </form>

          <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Comments</h2>
          {commentsQ.isLoading && <p className="neu-mut" style={{ fontSize: 13 }}>Loading comments…</p>}
          {commentsQ.isError && <p role="alert" className="neu-mut" style={{ fontSize: 13 }}>Couldn't load comments.</p>}
          {!commentsQ.isLoading && !commentsQ.isError && (commentsQ.data ?? []).length === 0 && (
            <p className="neu-mut" style={{ fontSize: 13 }}>No comments yet.</p>
          )}
          {(commentsQ.data ?? []).map((c) => (
            <div key={c.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--neu-edge)' }}>
              <div style={{ fontSize: 12, color: 'var(--neu-muted)' }}>{c.author_name ?? 'Unknown'} · {formatDate(c.created_at)}</div>
              <p style={{ fontSize: 13.5, marginTop: 3, color: 'var(--neu-body)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.body}</p>
            </div>
          ))}
          <form
            onSubmit={(e) => { e.preventDefault(); if (body.trim() && !isClosed && !commentM.isPending) commentM.mutate(); }}
            style={{ display: 'grid', gap: 8, marginTop: 14 }}
          >
            <label style={{ fontSize: 12, color: 'var(--neu-muted)' }}>Add a comment
              <textarea className="neu-input" style={{ marginTop: 4, minHeight: 72 }} value={body} disabled={isClosed || anyPending} onChange={(e) => setBody(e.target.value)} placeholder="Write a comment…" />
            </label>
            <button type="submit" className="neu-btn primary" disabled={anyPending || isClosed || !body.trim()}>
              {commentM.isPending ? 'Posting…' : 'Post comment'}
            </button>
          </form>
        </>
      )}
    </div>
  );
}

export default function NeuTickets() {
  const mobile = useIsMobile();
  const list = useTicketListParams();
  const chip = list.status || undefined;
  const priority = list.priority || undefined;
  const [openId, setOpenId] = useState<string | null>(() => list.openParam);
  useEffect(() => { setOpenId(list.openParam); }, [list.openParam]);
  const select = (id: string | null) => { setOpenId(id); list.setOpenParam(id); };
  const [newOpen, setNewOpen] = useState(false);
  const [newPending, setNewPending] = useState(false);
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
  const PAGE = 50;
  const [pageSize, setPageSize] = useState(PAGE);
  useEffect(() => { setPageSize(PAGE); }, [list.status, list.priority, list.type, list.search, list.view, list.sort, list.order, list.overdueOnly]);
  const limit = list.view === 'kanban' ? KANBAN_LIMIT : pageSize;

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['tickets', { ...list.filters, view: list.view, limit }],
    queryFn: () => listTickets({ ...list.filters, limit }),
    enabled: !openId,
  });

  if (openId) return <NeuTicketDetail id={openId} onBack={() => select(null)} />;

  const items = data?.items ?? [];

  const sortTh = (label: string, key: string) => {
    const active = list.sort === key;
    const dir = active && list.order === 'desc' ? 'desc' : 'asc';
    return (
      <th scope="col" aria-sort={active ? (dir === 'desc' ? 'descending' : 'ascending') : undefined}>
        <button
          type="button"
          className="neu-pgb"
          aria-label={`Sort by ${label}`}
          onClick={() => list.onSortChange({ key, dir: active ? (dir === 'desc' ? 'asc' : 'desc') : 'asc' })}
        >
          {label}{' '}
          {active ? (
            dir === 'desc' ? <ArrowDown className="neu-tbl-sorticon" aria-hidden="true" /> : <ArrowUp className="neu-tbl-sorticon" aria-hidden="true" />
          ) : (
            <ChevronsUpDown className="neu-tbl-sorticon" aria-hidden="true" />
          )}
        </button>
      </th>
    );
  };

  return (
    <div>
      <div className="neu-top">
        <div style={{ minWidth: 0 }}>
          <h1>Tickets</h1>
          <p>{data ? `${data.total} ticket${data.total === 1 ? '' : 's'}` : 'Service desk'}{priority ? ` · ${priority} priority` : ''}</p>
        </div>
      </div>

      <form role="search" onSubmit={(e) => { e.preventDefault(); list.commitSearch(list.searchInput); }} className="neu-fsearch" style={{ marginBottom: 12 }}>
        <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
        <input type="search" aria-label="Search tickets" placeholder="Search tickets…" value={list.searchInput} onChange={(e) => list.setSearchInput(e.target.value)} />
      </form>

      <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 6, marginBottom: 10, maxWidth: '100%' }} role="group" aria-label="Filter by status">
        {CHIPS.map((c) => (
          <button
            key={c.label} type="button"
            className={`neu-chip${chip === c.status ? ' on' : ''}`}
            aria-pressed={chip === c.status}
            onClick={() => list.update('status', c.status ?? '')}
          >
            {c.label}
          </button>
        ))}
      </div>

      <TicketListToolbar
        prefix="neu"
        list={list}
        isStaff={isStaff}
        exporting={exporting}
        exportError={exportError}
        onExport={() => void handleExport()}
        onNewTicket={() => setNewOpen(true)}
      />

      {isLoading && (
        <div aria-label="Loading">
          {[0, 1, 2].map((i) => <div key={i} className="neu-skel" style={{ margin: '10px 0' }} />)}
        </div>
      )}
      {!!isError && (
        <div role="alert" className="neu-alert">
          Couldn't load tickets.{error instanceof Error ? ` — ${error.message}` : ''}{' '}
          <button type="button" className="neu-btn" onClick={() => void refetch()}>Retry</button>
        </div>
      )}
      {!isLoading && !isError && items.length === 0 && (
        <div className="neu-panel neu-empty">
          <p style={{ fontWeight: 600, color: 'var(--neu-ink)' }}>No tickets found</p>
          <p style={{ marginTop: 6 }}>Try a different filter or search.</p>
          <button type="button" className="neu-btn primary" style={{ marginTop: 12 }} onClick={() => setNewOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" /> New Ticket
          </button>
          {list.activeFilterCount > 0 && (
            <button type="button" className="neu-btn" style={{ marginTop: 12, marginLeft: 8 }} onClick={list.clearFilters}>
              Clear search &amp; filters
            </button>
          )}
        </div>
      )}

      {list.view === 'kanban' ? (
        items.length > 0 && (
          <TicketKanbanBoard
            prefix="neu"
            rows={items}
            total={data?.total ?? items.length}
            onOpen={(t) => select(t.id)}
            onViewTable={() => list.setView('table')}
            prioPill={prioPill}
            slaText={slaText}
          />
        )
      ) : mobile ? (
        <div style={{ display: 'grid', gap: 10 }}>
          {items.map((t) => {
            const sla = slaText(t);
            return (
              <button key={t.id} type="button" className="neu-card" onClick={() => select(t.id)}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                  <span className="neu-tag">{t.ticket_number}</span>
                  <span className={`neu-pill ${prioPill(t.priority)}`}>{t.priority}</span>
                  <span className="neu-pill neutral">{t.status.replace(/_/g, ' ')}</span>
                  <span className={`neu-pill ${sla.cls}`} style={{ marginLeft: 'auto' }}>{sla.text}</span>
                </div>
                <div style={{ fontWeight: 600, fontSize: 15, marginTop: 8, minWidth: 0, overflowWrap: 'anywhere' }}>{t.title}</div>
                <div className="neu-mut" style={{ fontSize: 12.5, marginTop: 4, overflowWrap: 'anywhere' }}>
                  {t.requester_name} · {formatDate(t.created_at)}{t.assignee_name ? ` · ${t.assignee_name}` : ''}
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        items.length > 0 && (
          <div className="neu-tblwrap">
            <div className="neu-tblscroll">
              <table className="neu-tbl">
                <caption className="sr-only">Tickets</caption>
                <thead>
                  <tr>
                    {sortTh('Tag', 'ticket_number')}
                    <th scope="col">Title</th>
                    {sortTh('Priority', 'priority')}
                    {sortTh('Status', 'status')}
                    {sortTh('SLA', 'sla_due_at')}
                    <th scope="col">Requester</th>
                    {sortTh('Created', 'created_at')}
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((t) => {
                    const sla = slaText(t);
                    return (
                      <tr
                        key={t.id}
                        tabIndex={0}
                        onClick={() => select(t.id)}
                        onKeyDown={(e) => {
                          if ((e.target as HTMLElement) !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            select(t.id);
                          }
                        }}
                      >
                        <td><span className="neu-tag">{t.ticket_number}</span></td>
                        <td style={{ fontWeight: 550, color: 'var(--neu-ink)', whiteSpace: 'normal', overflowWrap: 'anywhere', minWidth: 0 }}>{t.title}</td>
                        <td><span className={`neu-pill ${prioPill(t.priority)}`}>{t.priority}</span></td>
                        <td><span className="neu-pill neutral">{t.status.replace(/_/g, ' ')}</span></td>
                        <td><span className={`neu-pill ${sla.cls}`}>{sla.text}</span></td>
                        <td>{t.requester_name}</td>
                        <td className="neu-mut">{formatDate(t.created_at)}</td>
                        <td>
                          <button
                            type="button" className="neu-pgb"
                            aria-label={`Open ${t.ticket_number}`}
                            onClick={(e) => { e.stopPropagation(); select(t.id); }}
                          >Open</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {list.view === 'table' && data && data.total > items.length && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
          <span className="neu-mut" style={{ fontSize: 12.5 }}>
            Showing {items.length} of {data.total} tickets
          </span>
          <button
            type="button" className="neu-btn" style={{ marginLeft: 'auto' }}
            disabled={isLoading} onClick={() => setPageSize((n) => n + PAGE)}
          >
            Load more
          </button>
        </div>
      )}

      {newOpen && (
        <NeuModal label="New Ticket" pending={newPending} onClose={() => setNewOpen(false)}>
          <NewTicketForm
            onDone={() => setNewOpen(false)}
            onPendingChange={setNewPending}
            onNewTicket={(id) => { setNewOpen(false); select(id); }}
          />
        </NeuModal>
      )}
    </div>
  );
}
