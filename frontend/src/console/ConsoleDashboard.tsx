import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Activity, Pause, Play, Plus, Search } from 'lucide-react';
import {
  ApiError, getAuditLog, getCachedUser, getDashboardMetrics, listOverdueTickets, listTickets,
} from '@/api/client';
import AddAssetButton from '@/components/AddAssetButton';
import Modal from '@/components/Modal';
import NewTicketForm from '@/components/NewTicketForm';
import VelocityChart from '@/components/VelocityChart';
import ExpiringSoon from '@/components/ExpiringSoon';
import ServiceQueue from '@/components/ServiceQueue';
import { formatDate } from '@/lib/utils';

function timeLeft(iso: string | null): { text: string; cls: string } {
  if (!iso) return { text: 'No SLA', cls: 'neutral' };
  const ms = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(ms);
  const span = abs >= 86_400_000 ? `${Math.floor(abs / 86_400_000)}d` : abs >= 3_600_000 ? `${Math.floor(abs / 3_600_000)}h` : `${Math.max(1, Math.floor(abs / 60_000))}m`;
  if (ms < 0) return { text: `Overdue ${span}`, cls: 'bad' };
  if (ms < 24 * 3_600_000) return { text: `${span} left`, cls: 'risk' };
  return { text: `${span} left`, cls: 'ok' };
}

export default function ConsoleDashboard() {
  const navigate = useNavigate();
  const [newOpen, setNewOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [q, setQ] = useState('');
  const [paused, setPaused] = useState(false);
  const isAdmin = getCachedUser()?.role === 'ADMIN';

  const metrics = useQuery({ queryKey: ['metrics'], queryFn: getDashboardMetrics });
  const audit = useQuery({ queryKey: ['audit'], queryFn: () => getAuditLog({ limit: 8 }), refetchInterval: paused ? false : 30_000 });
  const overdue = useQuery({
    queryKey: ['overdue-tickets'], queryFn: () => listOverdueTickets(5), refetchInterval: 60_000,
  });
  const highOpen = useQuery({
    queryKey: ['con-high-open'], queryFn: () => listTickets({ status: 'OPEN', priority: 'HIGH', limit: 5 }),
    enabled: !isAdmin,
  });
  const attention = isAdmin ? (overdue.data?.items ?? []) : (highOpen.data?.items ?? []);
  const attentionLoading = isAdmin ? overdue.isLoading : highOpen.isLoading;
  const attentionError = isAdmin ? overdue.error : highOpen.error;
  const attentionRetry = isAdmin ? () => void overdue.refetch() : () => void highOpen.refetch();

  // SLA countdown queue: the server sorts by sla_due_at ASC NULLS LAST
  // (backend tickets.rs), so the earliest breach is first even past the
  // limit — a client-side sort of a default-ordered page would miss it.
  const queue = useQuery({
    queryKey: ['con-sla-queue'], queryFn: () => listTickets({ status: 'OPEN', sort: 'sla_due_at', order: 'asc', limit: 8 }), refetchInterval: 60_000,
  });
  const queueRows = queue.data?.items ?? [];

  const m = metrics.data;
  const high = m?.tickets_by_priority.find((b) => b.key === 'HIGH')?.count ?? 0;
  const maxStatus = Math.max(1, ...(m?.assets_by_status.map((b) => b.count) ?? [1]));

  const ledger: Array<{ label: string; to: string; value?: number; sub: React.ReactNode }> = [
    { label: 'Total Assets', to: '/assets', value: m?.asset_count, sub: m ? <><b>{m.in_stock_count} in stock</b></> : '—' },
    { label: 'Open Tickets', to: '/tickets?status=OPEN', value: m?.open_tickets, sub: m ? <><b className={high > 0 ? 'warn' : undefined}>{high} high priority</b></> : '—' },
    { label: 'SLA at risk', to: '/tickets?overdue=true', value: m?.overdue_tickets, sub: m ? (m.overdue_tickets > 0 ? <b className="bad">Breach monitor</b> : 'None overdue') : '—' },
    { label: 'Warranty expiring', to: '/warranty', value: m ? m.warranty_alerts_count + m.license_alerts : undefined, sub: 'Expiring ≤ 45d' },
  ];

  return (
    <div>
      <div className="con-top">
        <div style={{ minWidth: 0 }}>
          <h1>Dashboard</h1>
          <p>Inventory, tickets and recent activity at a glance.</p>
        </div>
        <form
          role="search"
          style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
          onSubmit={(e) => { e.preventDefault(); if (q.trim()) navigate(`/assets?search=${encodeURIComponent(q.trim())}`); }}
        >
          <label className="con-fsearch" style={{ width: 260 }}>
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="sr-only">Search assets</span>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search assets…" aria-label="Search assets" />
          </label>
          <AddAssetButton />
          <button type="button" className="con-btn primary" onClick={() => setNewOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" /> New Ticket
          </button>
        </form>
      </div>

      {metrics.isError && (
        <div role="alert" className="con-alert" style={{ marginBottom: 16 }}>
          Failed to load metrics: {metrics.error instanceof Error ? metrics.error.message : 'unknown error'}{' '}
          <button type="button" className="con-btn" style={{ marginLeft: 8 }} disabled={metrics.isFetching} onClick={() => void metrics.refetch()}>Retry</button>
        </div>
      )}

      <section className="con-metrics" aria-label="Key metrics">
        {ledger.map((l) => (
          <Link key={l.label} to={l.to} className="con-metric">
            <div className="k">{l.label}</div>
            <div className="v">{metrics.isLoading ? '…' : metrics.isError && !m ? '—' : (l.value ?? 0).toLocaleString()}</div>
            <div className="d">{l.sub}</div>
          </Link>
        ))}
      </section>

      {/* Analytics + live queue: same order as Glass (after KPIs, above activity). */}
      <section className="con-grid2" data-testid="analytics-row" style={{ marginTop: 12, alignItems: 'stretch' }}>
        <VelocityChart variant="console" />
        <ExpiringSoon variant="console" />
      </section>
      <div style={{ marginTop: 12 }}>
        <ServiceQueue variant="console" />
      </div>

      <div className="con-grid2">
        <section className="con-sec" aria-label="SLA queue">
          <h2>SLA queue</h2>
          <p className="sub">Open tickets by time left — earliest breach first.</p>
          {queue.isLoading && (
            <div aria-label="Loading">
              {[0, 1, 2].map((i) => <div key={i} className="con-skel" style={{ margin: '10px 14px', width: '70%' }} />)}
            </div>
          )}
          {!queue.isLoading && queue.isError && (
            <div role="alert" className="con-alert" style={{ margin: '0 14px 14px' }}>
              Couldn&apos;t load the SLA queue.{queue.error instanceof Error ? ` — ${queue.error.message}` : ''}{' '}
              <button type="button" className="con-btn" onClick={() => void queue.refetch()}>Retry</button>
            </div>
          )}
          {!queue.isLoading && !queue.isError && queueRows.length === 0 && (
            <p className="sub">No open tickets in the queue.</p>
          )}
          {queueRows.map((t) => {
            const tl = timeLeft(t.sla_due_at);
            return (
              <button key={t.id} type="button" className="con-rowline" onClick={() => navigate(`/tickets?open=${t.id}`)}>
                <span className="con-tag">{t.ticket_number}</span>
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span className="t" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</span>
                  <span className="s">{t.priority} · {t.status.replace('_', ' ')}</span>
                </span>
                <span className={`con-pill ${tl.cls}`}>{tl.text}</span>
              </button>
            );
          })}
        </section>
      </div>

      <div className="con-grid2" style={{ marginTop: 12 }}>
        <section className="con-sec" aria-label="Needs attention">
          <h2>Needs attention</h2>
          <p className="sub">{isAdmin ? 'SLA-overdue tickets, longest breached first.' : 'Open high-priority tickets.'}</p>
          {attentionLoading && (
            <div aria-label="Loading">
              {[0, 1, 2].map((i) => <div key={i} className="con-skel" style={{ margin: '10px 0', width: '70%' }} />)}
            </div>
          )}
          {!attentionLoading && attentionError && (
            <div role="alert" className="con-alert">
              Couldn&apos;t load tickets needing attention.{attentionError instanceof Error ? ` — ${attentionError.message}` : ''}{' '}
              <button type="button" className="con-btn" onClick={attentionRetry}>Retry</button>
            </div>
          )}
          {!attentionLoading && !attentionError && attention.length === 0 && (
            <p className="sub" style={{ padding: '8px 2px' }}>Nothing needs attention right now.</p>
          )}
          {attention.map((t) => {
            const tl = timeLeft(t.sla_due_at);
            return (
              <button key={t.id} type="button" className="con-rowline" onClick={() => navigate(`/tickets?open=${t.id}`)}>
                <span className="con-tag">{t.ticket_number}</span>
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span className="t" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</span>
                  <span className="s">{t.priority} · {t.status.replace('_', ' ')}</span>
                </span>
                <span className={`con-pill ${tl.cls}`}>{tl.text}</span>
              </button>
            );
          })}
        </section>

        <section className="con-sec" aria-label="Assets by status">
          <h2>Assets by status</h2>
          <p className="sub">Registry breakdown from live counts.</p>
          {metrics.isLoading && <div className="con-skel" style={{ width: '60%' }} aria-label="Loading" />}
          {!metrics.isLoading && !metrics.isError && (m?.assets_by_status ?? []).length === 0 && (
            <p className="sub">No assets yet.</p>
          )}
          {(m?.assets_by_status ?? []).map((b) => (
            <div key={b.key} className="con-catrow">
              <span>{b.key.replace(/_/g, ' ')}</span>
              <span className="con-bar"><i style={{ width: `${Math.round((b.count / maxStatus) * 100)}%` }} /></span>
              <b>{b.count}</b>
            </div>
          ))}

          <h2 style={{ marginTop: 24 }}>Quick actions</h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
            <button type="button" className="con-btn primary" onClick={() => setNewOpen(true)}><Plus className="h-4 w-4" aria-hidden="true" /> New Ticket</button>
            <Link className="con-btn" to="/tickets?status=OPEN">Open tickets</Link>
            <Link className="con-btn" to="/assets">Browse assets</Link>
            {isAdmin && <Link className="con-btn" to="/audit">Audit log</Link>}
          </div>
        </section>
      </div>

      <section className="con-sec" aria-label="Recent activity" style={{ marginTop: 28 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Activity className="h-4 w-4" aria-hidden="true" /> Recent activity</h2>
          <button
            type="button"
            className="con-btn"
            style={{ marginLeft: 'auto' }}
            aria-pressed={paused}
            aria-label={paused ? 'Resume auto-refresh' : 'Pause auto-refresh'}
            title={paused ? 'Resume auto-refresh' : 'Pause auto-refresh'}
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? <><Play className="h-3.5 w-3.5" aria-hidden="true" /> paused</> : <><Pause className="h-3.5 w-3.5" aria-hidden="true" /> auto-refresh 30s</>}
          </button>
        </div>
        <p className="sub">Latest audit entries.</p>
        {audit.isLoading && <div className="con-skel" style={{ width: '50%' }} aria-label="Loading" />}
        {audit.isError && (audit.error instanceof ApiError && audit.error.status === 403 ? (
          <div role="alert" className="con-empty">
            <p style={{ fontWeight: 600, color: 'var(--con-ink)' }}>Recent activity isn&apos;t available to your role</p>
            <p className="sub">You don&apos;t have permission to view the audit log.</p>
          </div>
        ) : (
          <div role="alert" className="con-alert">
            Couldn&apos;t load recent activity.{audit.error instanceof Error ? ` — ${audit.error.message}` : ''}{' '}
            <button type="button" className="con-btn" onClick={() => void audit.refetch()}>Retry</button>
          </div>
        ))}
        {!audit.isLoading && !audit.isError && (audit.data?.items ?? []).length === 0 && (
          <p className="sub" style={{ padding: '8px 2px' }}>No recent activity yet.</p>
        )}
        {(audit.data?.items ?? []).map((e) => (
          <div key={e.id} className="con-rowline" style={{ cursor: 'default' }}>
            <span className="s" style={{ whiteSpace: 'nowrap' }}>{formatDate(e.created_at)}</span>
            <span className="t" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.actor_name ?? 'system'}</span>
            <span className="con-mono con-mut" title={e.action}>{e.action}</span>
            <span className="s" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.target_type}</span>
          </div>
        ))}
      </section>

      {newOpen && (
        <Modal title="New Ticket" onClose={() => setNewOpen(false)} preventClose={pending}>
          <NewTicketForm onDone={() => setNewOpen(false)} onPendingChange={setPending} />
        </Modal>
      )}
    </div>
  );
}
