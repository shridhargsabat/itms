import { lazy, Suspense, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, LoaderCircle, Plus, Search } from 'lucide-react';
import {
  exportTicketsCsv, getCachedUser, getTicket, listAssets, listTickets, listUsers, patchTicketStatus, updateTicket,
} from '@/api/client';
import { ALLOWED_TICKET_TRANSITIONS, PRIORITIES, TICKET_TYPES } from '@/api/types';
import type { Ticket, TicketStatus, UpdateTicketInput } from '@/api/types';
import Select from '@/components/Select';
import { ConvertToKbButton, TicketSlaPanel, TicketThread, useTicketStaff } from '@/components/TicketThread';
import { isStaffRole } from '@/lib/roleLabel';
import NewTicketForm from '@/components/NewTicketForm';
import { ConsoleModal } from './ConsoleDialog';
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

function ConsoleTicketDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient();
  const { roles, isStaff, isAdmin } = useTicketStaff();
  const ticketQ = useQuery({ queryKey: ['ticket', id], queryFn: () => getTicket(id) });
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [ticketType, setTicketType] = useState('');

  useEffect(() => {
    if (ticketQ.data) {
      setTitle(ticketQ.data.title);
      setDesc(ticketQ.data.description);
      setStatus(ticketQ.data.status);
      setPriority(ticketQ.data.priority);
      setTicketType(ticketQ.data.ticket_type);
    }
  }, [ticketQ.data]);

  // Staff pickers (glass drawer pattern): first 200 users/assets, staff
  // tier only for assignees, current values pinned past page 1.
  const usersQ = useQuery({ queryKey: ['users', 'picker'], queryFn: () => listUsers({ limit: 200 }), enabled: isStaff });
  const assetsQ = useQuery({ queryKey: ['assets', 'picker'], queryFn: () => listAssets({ limit: 200 }), enabled: isStaff });
  const staffUsers = (usersQ.data?.items ?? []).filter((u) => isStaffRole(u.role, roles) && u.active);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['tickets'] });
    qc.invalidateQueries({ queryKey: ['ticket', id] });
    qc.invalidateQueries({ queryKey: ['ticket-timeline', id] });
    qc.invalidateQueries({ queryKey: ['metrics'] });
    qc.invalidateQueries({ queryKey: ['service-queue'] });
  };
  const statusM = useMutation({
    mutationFn: (st: TicketStatus) => patchTicketStatus(id, st),
    onSuccess: invalidate,
  });
  // Optimistic priority/assignee/asset (glass editTicket pattern): apply
  // immediately, roll back on error; the inline alert below surfaces it.
  const optimisticEdit = (input: UpdateTicketInput) => {
    const apply = (old: Ticket) => ({
      ...old,
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.ticket_type !== undefined ? { ticket_type: input.ticket_type as Ticket['ticket_type'] } : {}),
      ...(input.assignee_id === undefined ? {} : {
        assignee_id: input.assignee_id,
        assignee_name: input.assignee_id === null
          ? null
          : (usersQ.data?.items.find((u) => u.id === input.assignee_id)?.name ?? old.assignee_name),
      }),
      ...(input.asset_id === undefined ? {} : {
        asset_id: input.asset_id,
        asset_tag: input.asset_id === null ? null : (assetsQ.data?.items.find((a) => a.id === input.asset_id)?.asset_tag ?? old.asset_tag),
        asset_name: input.asset_id === null ? null : (assetsQ.data?.items.find((a) => a.id === input.asset_id)?.name ?? old.asset_name),
      }),
    });
    return apply;
  };
  type OptCtx = { prevSingle?: Ticket; prevLists: Array<[readonly unknown[], unknown]> };
  const saveM = useMutation({
    mutationFn: () => updateTicket(id, { title, description: desc, priority: priority as Ticket['priority'], ticket_type: ticketType as Ticket['ticket_type'] }),
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: ['ticket', id] });
      await qc.cancelQueries({ queryKey: ['tickets'] });
      const ctx: OptCtx = {
        prevSingle: qc.getQueryData<Ticket>(['ticket', id]),
        prevLists: qc.getQueriesData<{ items: Ticket[]; total: number }>({ queryKey: ['tickets'] }) as Array<[readonly unknown[], unknown]>,
      };
      const apply = optimisticEdit({ title, description: desc, priority: priority as Ticket['priority'], ticket_type: ticketType });
      qc.setQueryData<Ticket>(['ticket', id], (old) => (old ? apply(old) : old));
      qc.setQueriesData<{ items: Ticket[]; total: number }>({ queryKey: ['tickets'] }, (old) =>
        old ? { ...old, items: old.items.map((t) => (t.id === id ? apply(t) : t)) } : old);
      return ctx;
    },
    onError: (_err, _vars, ctx) => {
      const c = ctx as OptCtx | undefined;
      c?.prevLists.forEach(([key, data]) => qc.setQueryData(key as readonly unknown[], data));
      if (c && c.prevSingle !== undefined) qc.setQueryData<Ticket>(['ticket', id], c.prevSingle);
    },
    onSuccess: invalidate,
  });
  const editM = useMutation({
    mutationFn: (input: UpdateTicketInput) => updateTicket(id, input),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: ['ticket', id] });
      await qc.cancelQueries({ queryKey: ['tickets'] });
      const ctx: OptCtx = {
        prevSingle: qc.getQueryData<Ticket>(['ticket', id]),
        prevLists: qc.getQueriesData<{ items: Ticket[]; total: number }>({ queryKey: ['tickets'] }) as Array<[readonly unknown[], unknown]>,
      };
      const apply = optimisticEdit(input);
      qc.setQueryData<Ticket>(['ticket', id], (old) => (old ? apply(old) : old));
      qc.setQueriesData<{ items: Ticket[]; total: number }>({ queryKey: ['tickets'] }, (old) =>
        old ? { ...old, items: old.items.map((t) => (t.id === id ? apply(t) : t)) } : old);
      return ctx;
    },
    onError: (_err, _vars, ctx) => {
      const c = ctx as OptCtx | undefined;
      c?.prevLists.forEach(([key, data]) => qc.setQueryData(key as readonly unknown[], data));
      if (c && c.prevSingle !== undefined) qc.setQueryData<Ticket>(['ticket', id], c.prevSingle);
    },
    onSettled: invalidate,
  });

  const t = ticketQ.data;
  const err = statusM.error ?? saveM.error ?? editM.error;
  // #319: a CLOSED ticket is read-only for edits/comments, but the status
  // control stays live so it can be reopened (CLOSED→OPEN) — staff only.
  const isClosed = t?.status === 'CLOSED';
  const anyPending = statusM.isPending || saveM.isPending || editM.isPending;
  const editDisabled = isClosed || saveM.isPending;

  const assetPickerOptions = [
    { value: '', label: 'None (optional)' },
    ...(t?.asset_id && !(assetsQ.data?.items ?? []).some((a) => a.id === t.asset_id)
      ? [{ value: t.asset_id, label: `${t.asset_tag ?? ''} · ${t.asset_name ?? ''}` }]
      : []),
    ...(assetsQ.data?.items ?? []).map((a) => ({ value: a.id, label: `${a.asset_tag} · ${a.name}` })),
  ];

  return (
    <div>
      <button type="button" className="con-btn" onClick={onBack} style={{ marginBottom: 14 }}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All tickets
      </button>
      {ticketQ.isLoading && <div className="con-skel" style={{ width: '60%' }} aria-label="Loading" />}
      {!!ticketQ.isError && (
        <div role="alert" className="con-alert">
          Couldn&apos;t load this ticket.{ticketQ.error instanceof Error ? ` — ${ticketQ.error.message}` : ''}{' '}
          <button type="button" className="con-btn" onClick={() => void ticketQ.refetch()}>Retry</button>
        </div>
      )}
      {t && (
        <>
          <span className="con-tag">{t.ticket_number}</span>
          <h1 style={{ fontSize: 21, fontWeight: 700, letterSpacing: '-0.02em', margin: '4px 0 10px' }}>{t.title}</h1>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
            <span className={`con-pill ${prioPill(t.priority)}`}>{t.priority}</span>
            <span className="con-pill neutral">{t.status.replace(/_/g, ' ')}</span>
            <span className={`con-pill ${slaText(t).cls}`}>{slaText(t).text}</span>
          </div>
          <TicketSlaPanel ticket={t} variant="console" />
          {t.description && <p style={{ fontSize: 14, lineHeight: 1.55, color: 'var(--con-body)', whiteSpace: 'pre-wrap' }}>{t.description}</p>}

          <div style={{ marginTop: 16 }}>
            <div className="con-fact"><span className="fk">Requester</span><span className="fv">{t.requester_name}</span></div>
            <div className="con-fact"><span className="fk">Assignee</span><span className="fv">{t.assignee_name ?? 'Unassigned'}</span></div>
            <div className="con-fact"><span className="fk">Asset</span><span className="fv">{t.asset_tag ?? '—'}</span></div>
            <div className="con-fact"><span className="fk">Type</span><span className="fv">{t.ticket_type.replace(/_/g, ' ')}</span></div>
            <div className="con-fact"><span className="fk">Created</span><span className="fv">{formatDate(t.created_at)}</span></div>
          </div>

          {err && <div role="alert" className="con-alert" style={{ marginTop: 14 }}>{err instanceof Error ? err.message : 'Something went wrong.'}</div>}

          {isStaff && (
            <>
              <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 22, marginBottom: 8 }}>Change status</h2>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Select
                    ariaLabel="Ticket status" value={status} disabled={anyPending} onChange={setStatus}
                    options={[t.status, ...(ALLOWED_TICKET_TRANSITIONS[t.status] ?? [])].map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))}
                  />
                </div>
                <button
                  type="button" className="con-btn primary" disabled={anyPending || status === t.status}
                  onClick={() => statusM.mutate(status as TicketStatus)}
                >
                  {statusM.isPending ? 'Saving…' : 'Update status'}
                </button>
              </div>
            </>
          )}

          {isClosed && (
            <p role="note" className="con-mut" style={{ fontSize: 13, marginTop: 14 }}>
              This ticket is closed. Reopen it to make changes or add comments.
            </p>
          )}

          {isStaff && (
            <>
              <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 22, marginBottom: 8 }}>Edit ticket</h2>
              <form
                onSubmit={(e) => { e.preventDefault(); if (!editDisabled && !anyPending) saveM.mutate(); }}
                style={{ display: 'grid', gap: 8 }}
              >
                <label style={{ fontSize: 12, color: 'var(--con-muted)' }}>Title
                  <input className="con-input" style={{ marginTop: 4 }} value={title} disabled={editDisabled || anyPending} onChange={(e) => setTitle(e.target.value)} required />
                </label>
                <label style={{ fontSize: 12, color: 'var(--con-muted)' }}>Description
                  <textarea className="con-input" style={{ marginTop: 4, minHeight: 90 }} value={desc} disabled={editDisabled || anyPending} onChange={(e) => setDesc(e.target.value)} />
                </label>
                <span><span style={{ fontSize: 12, color: 'var(--con-muted)', display: 'block', marginBottom: 4 }}>Type</span>
                  <Select ariaLabel="Ticket type" value={ticketType} disabled={editDisabled || anyPending} onChange={setTicketType} options={TICKET_TYPES.map((tp) => ({ value: tp, label: tp.replace(/_/g, ' ') }))} />
                </span>
                <span><span style={{ fontSize: 12, color: 'var(--con-muted)', display: 'block', marginBottom: 4 }}>Priority</span>
                  <Select ariaLabel="Priority" value={priority} disabled={editDisabled || anyPending} onChange={setPriority} options={PRIORITIES.map((p) => ({ value: p, label: p }))} />
                </span>
                <button type="submit" className="con-btn primary" disabled={editDisabled || anyPending}>{saveM.isPending ? 'Saving…' : 'Save changes'}</button>
              </form>

              <div style={{ display: 'grid', gap: 8, marginTop: 18 }}>
                <span><span style={{ fontSize: 12, color: 'var(--con-muted)', display: 'block', marginBottom: 4 }}>Assignee</span>
                  <Select
                    searchable
                    ariaLabel="Ticket assignee" value={t.assignee_id ?? ''} disabled={editM.isPending || isClosed}
                    options={[
                      { value: '', label: 'Unassigned' },
                      ...(t.assignee_id && !staffUsers.some((u) => u.id === t.assignee_id)
                        ? [{ value: t.assignee_id, label: t.assignee_name ?? 'Current assignee' }]
                        : []),
                      ...staffUsers.map((u) => ({ value: u.id, label: `${u.name} (${u.department})` })),
                    ]}
                    onChange={(v) => { if (v === (t.assignee_id ?? '')) return; editM.mutate({ assignee_id: v || null }); }}
                  />
                </span>
                {usersQ.isError && (
                  <div role="alert" className="con-alert">
                    Couldn&apos;t load users.{usersQ.error instanceof Error ? ` — ${usersQ.error.message}` : ''}{' '}
                    <button type="button" className="con-btn" onClick={() => void usersQ.refetch()}>Retry</button>
                  </div>
                )}
                <span><span style={{ fontSize: 12, color: 'var(--con-muted)', display: 'block', marginBottom: 4 }}>Linked asset</span>
                  <Select
                    searchable
                    ariaLabel="Ticket linked asset" value={t.asset_id ?? ''} disabled={editM.isPending || isClosed}
                    options={assetPickerOptions}
                    onChange={(v) => { if (v === (t.asset_id ?? '')) return; editM.mutate({ asset_id: v || null }); }}
                  />
                </span>
                {assetsQ.isError && (
                  <div role="alert" className="con-alert">
                    Couldn&apos;t load assets.{assetsQ.error instanceof Error ? ` — ${assetsQ.error.message}` : ''}{' '}
                    <button type="button" className="con-btn" onClick={() => void assetsQ.refetch()}>Retry</button>
                  </div>
                )}
              </div>
            </>
          )}

          <TicketThread key={t.id} ticketId={id} variant="console" isAdmin={isAdmin} isStaff={isStaff} readOnly={isClosed} />
          <ConvertToKbButton ticket={t} variant="console" isStaff={isStaff} />
        </>
      )}
    </div>
  );
}

function ConsoleTicketsMobile() {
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

  if (openId) return <ConsoleTicketDetail id={openId} onBack={() => select(null)} />;

  const items = data?.items ?? [];
  const p = 'con';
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
          <p style={{ fontWeight: 600, color: `var(--con-ink)` }}>No tickets found</p>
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
        <ConsoleModal label="New Ticket" pending={newPending} onClose={() => setNewOpen(false)}>
          <NewTicketForm
            onDone={() => setNewOpen(false)}
            onPendingChange={setNewPending}
            onNewTicket={(id) => { setNewOpen(false); select(id); }}
          />
        </ConsoleModal>
      )}
    </div>
  );
}

/** Console tickets: mobile cards ≤640px (P1 scope); desktop keeps the glass view until P2. */
export default function ConsoleTickets() {
  const mobile = useIsMobile();
  if (!mobile) {
    return (
      <Suspense fallback={<div className="flex items-center justify-center py-16" role="status" aria-label="Loading page"><LoaderCircle className="h-6 w-6 animate-spin" aria-hidden="true" /></div>}>
        <GlassTickets />
      </Suspense>
    );
  }
  return <ConsoleTicketsMobile />;
}
