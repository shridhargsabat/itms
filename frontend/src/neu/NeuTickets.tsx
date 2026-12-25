import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, Search } from 'lucide-react';
import {
  getTicket, listAssets, listTickets, listUsers, patchTicketStatus, updateTicket,
} from '@/api/client';
import { ALLOWED_TICKET_TRANSITIONS, PRIORITIES, TICKET_TYPES } from '@/api/types';
import type { Ticket, TicketStatus, UpdateTicketInput } from '@/api/types';
import Select from '@/components/Select';
import { ConvertToKbButton, TicketSlaPanel, TicketThread, useTicketStaff } from '@/components/TicketThread';
import { isStaffRole } from '@/lib/roleLabel';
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
      <button type="button" className="neu-btn" onClick={onBack} style={{ marginBottom: 14 }}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All tickets
      </button>
      {ticketQ.isLoading && <div className="neu-skel" style={{ width: '60%' }} aria-label="Loading" />}
      {!!ticketQ.isError && (
        <div role="alert" className="neu-alert">
          Couldn&apos;t load this ticket.{ticketQ.error instanceof Error ? ` — ${ticketQ.error.message}` : ''}{' '}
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
          <TicketSlaPanel ticket={t} variant="neu" />
          {t.description && <p style={{ fontSize: 14, lineHeight: 1.55, color: 'var(--neu-body)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{t.description}</p>}

          <div style={{ marginTop: 16 }}>
            <div className="neu-fact"><span className="fk">Requester</span><span className="fv">{t.requester_name}</span></div>
            <div className="neu-fact"><span className="fk">Assignee</span><span className="fv">{t.assignee_name ?? 'Unassigned'}</span></div>
            <div className="neu-fact"><span className="fk">Asset</span><span className="fv">{t.asset_tag ?? '—'}</span></div>
            <div className="neu-fact"><span className="fk">Type</span><span className="fv">{t.ticket_type.replace(/_/g, ' ')}</span></div>
            <div className="neu-fact"><span className="fk">Created</span><span className="fv">{formatDate(t.created_at)}</span></div>
          </div>

          {err && <div role="alert" className="neu-alert" style={{ marginTop: 14 }}>{err instanceof Error ? err.message : 'Something went wrong.'}</div>}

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
                  type="button" className="neu-btn primary" disabled={anyPending || status === t.status}
                  onClick={() => statusM.mutate(status as TicketStatus)}
                >
                  {statusM.isPending ? 'Saving…' : 'Update status'}
                </button>
              </div>
            </>
          )}

          {isClosed && isStaff && (
            <p role="note" className="neu-mut" style={{ fontSize: 13, marginTop: 14 }}>
              This ticket is closed. Reopen it above to make changes or add comments.
            </p>
          )}

          {isStaff && (
            <>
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
                <span><span style={{ fontSize: 12, color: 'var(--neu-muted)', display: 'block', marginBottom: 4 }}>Type</span>
                  <Select ariaLabel="Ticket type" value={ticketType} disabled={editDisabled || anyPending} onChange={setTicketType} options={TICKET_TYPES.map((tp) => ({ value: tp, label: tp.replace(/_/g, ' ') }))} />
                </span>
                <span><span style={{ fontSize: 12, color: 'var(--neu-muted)', display: 'block', marginBottom: 4 }}>Priority</span>
                  <Select ariaLabel="Priority" value={priority} disabled={editDisabled || anyPending} onChange={setPriority} options={PRIORITIES.map((p) => ({ value: p, label: p }))} />
                </span>
                <button type="submit" className="neu-btn primary" disabled={editDisabled || anyPending}>{saveM.isPending ? 'Saving…' : 'Save changes'}</button>
              </form>

              <div style={{ display: 'grid', gap: 8, marginTop: 18 }}>
                <span><span style={{ fontSize: 12, color: 'var(--neu-muted)', display: 'block', marginBottom: 4 }}>Assignee</span>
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
                  <div role="alert" className="neu-alert">
                    Couldn&apos;t load users.{usersQ.error instanceof Error ? ` — ${usersQ.error.message}` : ''}{' '}
                    <button type="button" className="neu-btn" onClick={() => void usersQ.refetch()}>Retry</button>
                  </div>
                )}
                <span><span style={{ fontSize: 12, color: 'var(--neu-muted)', display: 'block', marginBottom: 4 }}>Linked asset</span>
                  <Select
                    searchable
                    ariaLabel="Ticket linked asset" value={t.asset_id ?? ''} disabled={editM.isPending || isClosed}
                    options={assetPickerOptions}
                    onChange={(v) => { if (v === (t.asset_id ?? '')) return; editM.mutate({ asset_id: v || null }); }}
                  />
                </span>
                {assetsQ.isError && (
                  <div role="alert" className="neu-alert">
                    Couldn&apos;t load assets.{assetsQ.error instanceof Error ? ` — ${assetsQ.error.message}` : ''}{' '}
                    <button type="button" className="neu-btn" onClick={() => void assetsQ.refetch()}>Retry</button>
                  </div>
                )}
              </div>
            </>
          )}

          <TicketThread key={t.id} ticketId={id} variant="neu" isAdmin={isAdmin} isStaff={isStaff} readOnly={isClosed} />
          <ConvertToKbButton ticket={t} variant="neu" isStaff={isStaff} />
        </>
      )}
    </div>
  );
}

export default function NeuTickets() {
  const mobile = useIsMobile();
  const [params] = useSearchParams();
  const [chip, setChip] = useState<string | undefined>(() => params.get('status') ?? undefined);
  // Honour a deep link such as /tickets?priority=HIGH (Dashboard metric):
  // it is a server query param, never a client-side filter of page one.
  const priority = params.get('priority') ?? undefined;
  const [searchInput, setSearchInput] = useState('');
  // Debounce search ~300ms before it drives the query.
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput), 300);
    return () => clearTimeout(t);
  }, [searchInput]);
  const [openId, setOpenId] = useState<string | null>(() => params.get('open'));
  // Explicit paging: the header shows the full total, so grow the page
  // size with a Load more control instead of silently capping at 50.
  const PAGE = 50;
  const [pageSize, setPageSize] = useState(PAGE);
  useEffect(() => { setPageSize(PAGE); }, [chip, search, priority]);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['tickets', { status: chip, priority, search, limit: pageSize }],
    queryFn: () => listTickets({ status: chip, priority, search: search || undefined, limit: pageSize }),
    enabled: !openId,
  });

  if (openId) return <NeuTicketDetail id={openId} onBack={() => setOpenId(null)} />;

  const items = data?.items ?? [];
  return (
    <div>
      <div className="neu-top">
        <div style={{ minWidth: 0 }}>
          <h1>Tickets</h1>
          <p>{data ? `${data.total} ticket${data.total === 1 ? '' : 's'}` : 'Service desk'}{priority ? ` · ${priority} priority` : ''}</p>
        </div>
      </div>

      <form role="search" onSubmit={(e) => e.preventDefault()} className="neu-fsearch" style={{ marginBottom: 12 }}>
        <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
        <input type="search" aria-label="Search tickets" placeholder="Search tickets…" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
      </form>

      <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 6, marginBottom: 10, maxWidth: '100%' }} role="group" aria-label="Filter by status">
        {CHIPS.map((c) => (
          <button
            key={c.label} type="button"
            className={`neu-chip${chip === c.status ? ' on' : ''}`}
            aria-pressed={chip === c.status}
            onClick={() => setChip(c.status)}
          >
            {c.label}
          </button>
        ))}
      </div>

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
        </div>
      )}

      {mobile ? (
        <div style={{ display: 'grid', gap: 10 }}>
          {items.map((t) => {
            const sla = slaText(t);
            return (
              <button key={t.id} type="button" className="neu-card" onClick={() => setOpenId(t.id)}>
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
                  <tr><th scope="col">Tag</th><th scope="col">Title</th><th scope="col">Priority</th><th scope="col">Status</th><th scope="col">SLA</th><th scope="col">Requester</th><th scope="col">Created</th><th scope="col">Actions</th></tr>
                </thead>
                <tbody>
                  {items.map((t) => {
                    const sla = slaText(t);
                    return (
                      <tr
                        key={t.id}
                        tabIndex={0}
                        onClick={() => setOpenId(t.id)}
                        onKeyDown={(e) => {
                          // Inner-button guard: Enter/Space on the row's own
                          // Open button must not trigger the row handler.
                          if ((e.target as HTMLElement) !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setOpenId(t.id);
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
                            onClick={(e) => { e.stopPropagation(); setOpenId(t.id); }}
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

      {data && data.total > items.length && (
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
    </div>
  );
}
