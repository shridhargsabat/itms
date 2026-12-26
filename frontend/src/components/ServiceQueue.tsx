import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CheckCircle2, Search, Ticket, X } from 'lucide-react';
import { getCachedUser, listTickets, patchTicketStatus, getSlaPolicy } from '@/api/client';
import { ALLOWED_TICKET_TRANSITIONS } from '@/api/types';
import type { Ticket as TicketRecord, TicketStatus } from '@/api/types';
import { PriorityBadge, StatusBadge } from '@/components/TicketBadge';
import SlaChip from '@/components/SlaChip';
import Select from '@/components/Select';
import EmptyState from '@/components/EmptyState';
import { Button } from '@/components/Button';
import type { DashboardWidgetVariant } from '@/components/VelocityChart';
import { cn } from '@/lib/utils';

// TFE-28: fallback only — live values come from GET /sla/policy (slaHours below).
const FALLBACK_SLA_HOURS: Record<string, number> = { URGENT: 4, HIGH: 8, MEDIUM: 24, LOW: 72 };

/** Server-side live statuses for the queue query (C2 multi-status). */
const QUEUE_STATUS = 'OPEN,IN_PROGRESS';

// FE-03 (#147): focusable selector for the drawer trap (mirrors Tickets TFE-32 / Modal.tsx).
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Live service queue (Task 9): OPEN/IN_PROGRESS tickets with client-side
 * filter, PriorityBadge + SlaChip rows, and an inspect slide-over with an
 * inline status Select. No admin gate — every signed-in user sees it.
 */
export default function ServiceQueue({ className, variant = 'glass' }: { className?: string; variant?: DashboardWidgetVariant }) {
  const panelCls = variant === 'glass' ? 'liquid-glass-panel' : 'dash-panel';
  const rowCls = variant === 'glass' ? 'liquid-glass-subcard' : 'dash-row';
  const pillCls = variant === 'glass' ? 'liquid-glass-pill' : 'dash-pill';
  const qc = useQueryClient();
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<TicketStatus | null>(null);
  // TFE-30: last-selected snapshot so the drawer survives refetches that drop
  // the ticket from the live window.
  const [snapshot, setSnapshot] = useState<TicketRecord | null>(null);
  // FE-06 (#150): status-update error is per-ticket local state (id-gated at
  // render) so a mid-flight failure can't bleed onto another ticket.
  const [statusError, setStatusError] = useState<{ id: string; message: string } | null>(null);

  // CT-01 (#155): EMPLOYEE is read-only — the staff-only status mutation is
  // gated on this (mirrors Tickets.tsx isStaff).
  const user = getCachedUser();
  const isStaff = user?.role !== 'EMPLOYEE';

  // FE-06 (#150): latest open selection for mutation callbacks. Assigned
  // during render (not in an effect) so a mutation settling between render
  // and passive effects still compares against the current selection.
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['service-queue'],
    // TFE-02: server-side live-status filter (C2) — no more newest-25 window.
    queryFn: () => listTickets({ status: QUEUE_STATUS, limit: 50 }),
    refetchInterval: 60_000,
  });

  // TFE-28: live SLA policy with const fallback (policy rarely changes).
  const slaPolicy = useQuery({ queryKey: ['sla-policy'], queryFn: getSlaPolicy, staleTime: 5 * 60_000 });
  const slaHours = useMemo<Record<string, number>>(() => {
    if (!slaPolicy.data) return FALLBACK_SLA_HOURS;
    const hours = { ...FALLBACK_SLA_HOURS };
    for (const [k, v] of Object.entries(slaPolicy.data)) {
      if (v && typeof v.hours === 'number') hours[k] = v.hours;
    }
    return hours;
  }, [slaPolicy.data]);

  const rows = useMemo(() => {
    const items = data?.items ?? [];
    const q = filter.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.ticket_number.toLowerCase().includes(q) ||
        (t.asset_tag ?? '').toLowerCase().includes(q),
    );
  }, [data, filter]);

  const liveSelected = (data?.items ?? []).find((t) => t.id === selectedId) ?? null;
  const selected = liveSelected ?? (selectedId && snapshot?.id === selectedId ? snapshot : null);
  const selectionStale = selected !== null && liveSelected === null;
  // FE-15: the queue reads a 50-row server window — when data.total exceeds
  // it, say so with a link to the full Tickets view instead of implying the
  // queue is the whole backlog.
  const queueTotal = data?.total ?? 0;
  const queueShown = data?.items.length ?? 0;
  const queueTruncated = queueTotal > queueShown;
  // TFE-19: badges/Select render the post-mutation status (cache lags behind).
  const displayStatus: TicketStatus = confirmed ?? selected?.status ?? 'OPEN';

  const close = () => {
    setSelectedId(null);
    setConfirmed(null);
    setSnapshot(null);
    // FE-06 (#150): never carry the update error to the next ticket.
    setStatusError(null);
  };

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented || document.querySelector('[role="listbox"]')) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selected]);

  // FE-03 (#147): drawer focus trap + return focus (mirrors Tickets TFE-32 /
  // Modal.tsx). The listbox guard lets an open Select menu own keyboard
  // handling; cleanup returns focus to the invoking row.
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerOpen = selected !== null;
  useEffect(() => {
    if (!drawerOpen) return;
    const container = drawerRef.current;
    if (!container) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!document.querySelector('[role="listbox"]')) {
      const first = container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (first ?? container).focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      if (document.querySelector('[role="listbox"]')) return;
      const scope = drawerRef.current;
      if (!scope) return;
      const items = Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !scope.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !scope.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previouslyFocused?.focus();
    };
  }, [drawerOpen]);

  const updateStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: TicketStatus }) =>
      patchTicketStatus(id, status),
    // FE-06 (#150): only surface the outcome when the mutated ticket is still
    // the open selection — invalidations still run so caches stay fresh.
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['service-queue'] });
      qc.invalidateQueries({ queryKey: ['tickets'] });
      qc.invalidateQueries({ queryKey: ['metrics'] });
      if (t.id === selectedIdRef.current) {
        setConfirmed(t.status);
      }
    },
    onError: (err, vars) => {
      if (vars.id === selectedIdRef.current) {
        setStatusError({
          id: vars.id,
          message: err instanceof Error ? err.message : 'Failed to update status.',
        });
      }
    },
  });

  return (
    <>
      <section
        data-testid="service-queue"
        data-variant={variant}
        className={cn(panelCls, 'min-w-0 space-y-3 rounded-[28px] p-5 sm:p-6', className)}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-primary">Live Service Queue</h2>
          {/* UX-44 (#218): visible label (was placeholder + aria-label only). */}
          <div className="flex items-center gap-2">
            <label htmlFor="service-queue-filter" className="shrink-0 text-xs font-medium text-secondary">
              Filter
            </label>
            <div className="relative">
              <Search className="absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                id="service-queue-filter"
                name="filter"
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter tickets..."
                className={cn(pillCls, 'rounded-full py-1.5 pr-4 pl-8 text-xs text-primary focus:outline-none')}
              />
            </div>
          </div>
        </div>
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-16 animate-pulse rounded-[20px] bg-elevated" />
            ))}
          </div>
        ) : isError ? (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3">
            <p className="text-sm text-red-700 dark:text-red-400">
              Failed to load the service queue.
            </p>
            {/* R4-FE-10 (#323): immediate retry instead of waiting for the 60s poll. */}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void refetch()}
              className="mt-2"
            >
              Retry
            </Button>
          </div>
        ) : rows.length === 0 ? (
          // GL-TKT-FE-05 (#348): a filter that matches nothing is not an
          // empty queue — say which it is.
          filter.trim() && (data?.items.length ?? 0) > 0 ? (
            <EmptyState
              icon={Ticket}
              title="No matches for this filter"
              description={`No tickets match “${filter.trim()}”. Try a different filter — the queue itself is not empty.`}
            />
          ) : (
            <EmptyState
              icon={Ticket}
              title="Queue is clear"
              description="No open tickets match. New incidents and requests will show up here automatically."
            />
          )
        ) : (
          <>
          <div className="space-y-2">
            {rows.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setSelectedId(t.id);
                  setSnapshot(t);
                  setConfirmed(null);
                  setStatusError(null);
                }}
                className={cn(rowCls, 'w-full cursor-pointer rounded-[20px] p-3.5 transition')}
              >
                <span className="flex flex-wrap items-center justify-between gap-3 text-left">
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-accent">
                        {t.ticket_number}
                      </span>
                      <span className="truncate text-xs font-medium text-primary sm:text-sm" title={t.title}>
                        {t.title}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-xs text-muted">
                      CI: {t.asset_tag ?? '—'} · Assignee: {t.assignee_name ?? 'Unassigned'}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <PriorityBadge priority={t.priority} />
                    <SlaChip dueAt={t.sla_due_at} policyHours={slaHours[t.priority]} />
                  </span>
                </span>
              </button>
            ))}
          </div>
          {queueTruncated && (
            <p className="pt-1 text-center text-xs text-muted">
              {`Showing ${queueShown} of ${queueTotal} tickets — `}
              <Link to="/tickets" className="font-semibold text-accent hover:underline">
                View all in Tickets
              </Link>
            </p>
          )}
          </>
        )}
      </section>

      {selected &&
        createPortal(
          <>
            <div
              data-testid="service-queue-scrim"
              className="fixed inset-0 z-[60] bg-black/40 backdrop-blur-sm"
              onClick={close}
            />
            <div
              data-testid="service-queue-drawer"
              ref={drawerRef}
              role="dialog"
              aria-modal="true"
              tabIndex={-1}
              aria-label={`Inspect ${selected.ticket_number}`}
              className={cn(panelCls, 'fixed inset-y-0 right-0 z-[60] w-full max-w-md overflow-y-auto p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))]')}
            >
            <div className="flex flex-col justify-between gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold text-accent">
                    {selected.ticket_number}
                  </span>
                  {/* UX-14b (#188): 44px close hit area; icon stays h-4 (16px). */}
                  <button
                    type="button"
                    onClick={close}
                    aria-label="Close ticket details"
                    className={cn(rowCls, 'flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full p-1.5')}
                  >
                    <X className="h-4 w-4 text-secondary" />
                  </button>
                </div>
                <h3 className="text-base font-semibold text-primary">{selected.title}</h3>
                {selectionStale && (
                  <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-700 dark:text-amber-400">
                    This ticket is no longer in the queue — showing its last-known details.
                  </p>
                )}
                <p className="text-xs leading-relaxed text-secondary">
                  {selected.description || 'No description provided.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <StatusBadge status={displayStatus} />
                  <PriorityBadge priority={selected.priority} />
                  <SlaChip dueAt={selected.sla_due_at} policyHours={slaHours[selected.priority]} status={displayStatus} />
                </div>
                {/* CT-01 (#155): staff-only mutation — EMPLOYEE keeps the
                    read-only StatusBadge above and never sees this Select. */}
                {isStaff && (
                  <div>
                    <label className="mb-1 block text-[11px] text-muted">Update Status</label>
                    {/* UX-43 (#217): menu labels prettified like StatusBadge; values stay raw enums. */}
                    <Select
                      className="w-full"
                      value={displayStatus}
                      ariaLabel="Update Status"
                      disabled={updateStatus.isPending}
                      onChange={(v) => {
                        // R4-FE-03 (#311): freeze while a PATCH is in flight —
                        // displayStatus still holds the old status until success.
                        if (updateStatus.isPending) return;
                        // TFE-20: selecting the current status is a no-op (no pointless PATCH).
                        if (v === displayStatus) return;
                        setConfirmed(null);
                        setStatusError(null);
                        updateStatus.mutate({ id: selected.id, status: v as TicketStatus });
                      }}
                      options={[displayStatus, ...(ALLOWED_TICKET_TRANSITIONS[displayStatus] ?? [])].map((s) => ({ value: s, label: s.replace('_', ' ') }))}
                    />
                    {confirmed && (
                      <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Status updated to {confirmed}
                      </p>
                    )}
                    {statusError && statusError.id === selected.id && (
                      <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-400">
                        {statusError.message}
                      </p>
                    )}
                  </div>
                )}
              </div>
              <Link
                to={`/tickets?open=${selected.id}`}
                className="text-xs font-semibold text-accent hover:underline"
              >
                Open in Service Desk →
              </Link>
            </div>
          </div>
          </>,
          document.body,
        )}
    </>
  );
}
