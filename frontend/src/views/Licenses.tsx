import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarClock,
  Infinity as InfinityIcon,
  KeyRound,
  LoaderCircle,
  Pencil,
  Plus,
  Trash2,
  UserMinus,
  UserPlus,
} from 'lucide-react';
import { cn, inputCls, labelCls } from '@/lib/utils';
import EmptyState from '@/components/EmptyState';
import FilterBar from '@/components/FilterBar';
import PageHeader from '@/components/PageHeader';
import Modal from '@/components/Modal';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { getCachedUser, listUsers } from '@/api/client';
import {
  assignSeat,
  createLicense,
  deleteLicense,
  getLicenseAlerts,
  getLicenseDetail,
  getLicenses,
  revokeSeat,
  updateLicense,
} from '@/api/client';
import { useServerPagination } from '@/lib/usePagination';
import { money } from '@/lib/money';
import PaginationFooter from '@/components/PaginationFooter';
import { Button } from '@/components/Button';
import { FieldError, errProps } from '@/components/FieldError';
import type { License, LicenseType } from '@/api/types';

const TYPE_STYLE: Record<LicenseType, string> = {
  SUBSCRIPTION: 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/30',
  PERPETUAL: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  OPEN_SOURCE: 'bg-elevated/10 text-secondary border-edge2/30',
};

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'JPY', 'AUD', 'SGD', 'AED'];

const fmtMoney = (n: number | null | undefined, cur: string) =>
  n == null ? '—' : money(n, cur);

function daysLeft(d: string | null): number | null {
  if (!d) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(d + 'T00:00:00');
  return Math.round((exp.getTime() - today.getTime()) / 86400000);
}

type Tab = 'all' | 'expiring' | 'expired';

export default function Licenses() {
  const me = getCachedUser();
  const isAdmin = me?.role === 'ADMIN';
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab | null) ?? 'all';
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<License | null>(null); // detail modal
  const [editing, setEditing] = useState<License | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const qc = useQueryClient();

  const { page, pageSize, setPage, setPageSize, reset, offset } = useServerPagination(20);
  // Full register in the background — the utilization/wasted summary must be
  // independent of the current page. The visible list is server-paginated.
  const all = useQuery({ queryKey: ['licenses', 'summary'], queryFn: () => getLicenses({ limit: 500 }) });
  const pageQ = useQuery({
    queryKey: ['licenses', 'page', tab, page, pageSize],
    queryFn: () =>
      getLicenses({ scope: tab === 'all' ? undefined : tab, limit: pageSize, offset }),
  });
  const alerts = useQuery({ queryKey: ['licenses', 'alerts'], queryFn: () => getLicenseAlerts() });

  const setTab = (t: Tab) => {
    const p = new URLSearchParams(params);
    p.set('tab', t);
    setParams(p, { replace: true });
    reset();
  };

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['licenses'] });
    // GL-CT-02: the dashboard metrics query key is ['metrics'] (Dashboard.tsx);
    // ['dashboard'] matched nothing and left stale KPI counts.
    qc.invalidateQueries({ queryKey: ['metrics'] });
  };

  const del = useMutation({
    mutationFn: (id: string) => deleteLicense(id),
    // R3-FE-06 (#256): clear the confirm pair on success; failures keep it
    // (and surface via the alert below) so the user can retry or cancel.
    onSuccess: () => { setConfirmDel(null); refresh(); },
  });

  // utilization summary
  const allItems = all.data?.items ?? [];
  const totalSeats = useMemo(() => allItems.reduce((a, l) => a + l.seats_total, 0), [allItems]);
  const usedSeats = useMemo(() => allItems.reduce((a, l) => a + l.seats_used, 0), [allItems]);
  const utilPct = totalSeats > 0 ? Math.round((usedSeats / totalSeats) * 100) : 0;
  // wasted cost: (seats_total - seats_used) * cost_per_seat for paid subs,
  // grouped per currency — never summed across codes as if all INR.
  const wastedByCurrency = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of allItems) {
      if (!l.cost_per_seat) continue;
      const cur = (l.currency ?? '').trim().toUpperCase() || 'INR';
      m.set(cur, (m.get(cur) ?? 0) + (l.seats_total - l.seats_used) * l.cost_per_seat);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [allItems]);
  const wastedText = wastedByCurrency.length > 0
    ? wastedByCurrency.map(([cur, n]) => fmtMoney(n, cur)).join(' · ')
    : fmtMoney(0, 'INR');

  // Buckets are nested server-side (expiring_30 ⊆ expiring_60 ⊆ expiring_90),
  // so expiring_90 alone is the full ≤90d set — one definition for KPI and
  // tab badges. Alert-tab lists are server-paginated via pageQ (backend scope
  // param mirrors the same predicates), so badge counts and list totals agree.
  const expiring = alerts.data?.expiring_90 ?? [];
  const expired = alerts.data?.expired ?? [];
  const list = pageQ.data?.items ?? [];
  const total = pageQ.data?.total ?? 0;
  const alertCount = expired.length + expiring.length;

  return (
    <div className="glass-refined flex flex-col gap-4">
      <PageHeader
        title="Software Licenses"
        description="Seat register — track what you pay for vs what you use."
        actions={
          isAdmin ? (
            <Button
              onClick={() => setCreating(true)}
              variant="primary"
              leftIcon={<Plus className="h-4 w-4" />}
            >
              Register License
            </Button>
          ) : undefined
        }
      />

      {/* utilization summary */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl glass-card p-3">
          <p className="text-xs uppercase tracking-wide text-muted">Utilization</p>
          <p className={cn('mt-1 text-lg font-bold tabular-nums', utilPct < 70 ? 'text-red-700 dark:text-red-400' : utilPct < 90 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400')}>
            {utilPct}%
          </p>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-elevated">
            <div
              className={cn('h-full rounded-full', utilPct < 70 ? 'bg-red-400' : utilPct < 90 ? 'bg-amber-400' : 'bg-emerald-400')}
              style={{ width: `${Math.min(utilPct, 100)}%` }}
            />
          </div>
          <p className="mt-1 text-xs text-muted">{usedSeats}/{totalSeats} seats in use</p>
        </div>
        <div className="rounded-xl glass-card p-3">
          <p className="text-xs uppercase tracking-wide text-muted">Wasted spend / yr</p>
          <p className="mt-1 text-lg font-bold tabular-nums text-amber-700 dark:text-amber-400">{wastedText}</p>
          <p className="mt-1 text-xs text-muted">unused seats × cost</p>
        </div>
        <button onClick={() => setTab('expiring')} className="rounded-xl glass-card p-3 text-left transition hover:border-accent/40">
          <p className="text-xs uppercase tracking-wide text-muted">Expiry alerts</p>
          <p className={cn('mt-1 text-lg font-bold tabular-nums', alertCount > 0 ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400')}>{alertCount}</p>
          <p className="mt-1 text-xs text-muted">expired + ≤90 days</p>
        </button>
      </div>
      {(all.data?.total ?? 0) > allItems.length && (
        <p className="text-xs text-muted">
          Showing first 500 of {all.data!.total} licenses
        </p>
      )}

      {/* tabs */}
      <FilterBar>
        {(
          [
            { id: 'all', label: 'All Licenses' },
            { id: 'expiring', label: `Expiring ≤90d (${expiring.length})` },
            { id: 'expired', label: `Expired (${expired.length})` },
          ] as { id: Tab; label: string }[]
        ).map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              'flex-1 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors',
              tab === t.id ? 'bg-elevated text-primary' : 'text-secondary hover:text-primary',
            )}
          >
            {t.label}
          </button>
        ))}
      </FilterBar>

      {/* R3-FE-06 (#256): a failed delete must surface, never dead-click. */}
      {del.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl glass-card liquid-glass-subcard px-4 py-3">
          <p className="text-sm text-secondary">
            <span className="font-medium text-primary">Couldn&apos;t delete license</span>
            {del.error instanceof Error ? ` — ${del.error.message}` : ''}.{' '}
            The license is unchanged.
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={() => del.reset()}>
            Dismiss
          </Button>
        </div>
      )}

      {/* list */}
      <div className="flex flex-col gap-3">
        {pageQ.isLoading && (
          <div className="flex justify-center py-10">
            <LoaderCircle className="h-6 w-6 animate-spin text-muted" />
          </div>
        )}
        {pageQ.isError ? (
          <div role="alert" className="rounded-xl glass-card liquid-glass-subcard px-6 py-10 text-center">
            <p className="text-sm font-semibold text-primary">Couldn&apos;t load licenses</p>
            <p className="mt-1 text-xs text-muted">
              {pageQ.error instanceof Error
                ? pageQ.error.message
                : 'Something went wrong while fetching the license register.'}
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => {
                void pageQ.refetch();
                void all.refetch();
                void alerts.refetch();
              }}
            >
              Retry
            </Button>
          </div>
        ) : (
          !pageQ.isLoading &&
          list.length === 0 && (
          <EmptyState
            icon={KeyRound}
            title={tab === 'expired' ? 'No expired licenses' : tab === 'expiring' ? 'Nothing expiring soon' : 'No licenses registered yet'}
            description={
              tab === 'expired'
                ? 'Every license is current — nothing has lapsed.'
                : tab === 'expiring'
                  ? 'Nothing expires in the next 90 days. Renewals will surface here automatically.'
                  : 'Register your first license to start tracking seats, cost, and renewals.'
            }
            action={
              tab === 'all' && isAdmin ? (
                <Button
                  onClick={() => setCreating(true)}
                  variant="primary"
                  leftIcon={<Plus className="h-4 w-4" />}
                >
                  Register License
                </Button>
              ) : undefined
            }
          />
          )
        )}
        {list.map((l) => (
          <LicenseCard
            key={l.id}
            l={l}
            isAdmin={isAdmin}
            onOpen={() => setSelected(l)}
            onEdit={(e) => { setSelected(null); setEditing(e); }}
            onDelete={() => { if (!del.isPending) del.mutate(l.id); }}
            deletePending={del.isPending}
            confirmDel={confirmDel === l.id}
            setConfirmDel={(v) => setConfirmDel(v ? l.id : null)}
          />
        ))}

        {!pageQ.isLoading && total > 0 && (
          <PaginationFooter
            variant="static"
            page={page}
            pageSize={pageSize}
            total={total}
            rowsLength={list.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        )}
      </div>

      {/* detail modal */}
      {selected && (
        <LicenseDetailModal
          license={selected}
          isAdmin={isAdmin}
          onClose={() => setSelected(null)}
          onChanged={refresh}
        />
      )}
      {(creating || editing) && (
        <LicenseFormModal
          license={editing}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={refresh}
        />
      )}
    </div>
  );
}

function LicenseCard({
  l,
  isAdmin,
  onOpen,
  onEdit,
  onDelete,
  deletePending,
  confirmDel,
  setConfirmDel,
}: {
  l: License;
  isAdmin: boolean;
  onOpen: () => void;
  onEdit: (l: License) => void;
  onDelete: () => void;
  // R3-FE-06 (#256): while a delete is in flight the Confirm/No pair is
  // disabled so a double-click cannot double-fire the DELETE.
  deletePending: boolean;
  confirmDel: boolean;
  setConfirmDel: (v: boolean) => void;
}) {
  const dl = daysLeft(l.expiry_date);
  const util = l.seats_total > 0 ? Math.min(100, Math.round((l.seats_used / l.seats_total) * 100)) : 0;
  return (
    <div data-testid="license-card" className="flex flex-col gap-2 rounded-xl glass-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button onClick={onOpen} className="flex flex-wrap items-center gap-2 text-left">
          <span className="text-sm font-medium text-primary">{l.name}</span>
          {l.vendor && <span className="text-[11px] text-muted">{l.vendor}</span>}
          <span className={cn('rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide', TYPE_STYLE[l.license_type])}>
            {l.license_type === 'OPEN_SOURCE' ? 'Open source' : l.license_type === 'PERPETUAL' ? 'Perpetual' : 'Subscription'}
          </span>
        </button>
        <div className="flex items-center gap-2">
          {l.expiry_date && dl != null && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-semibold',
                dl < 0 ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400' : dl <= 30 ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400' : dl <= 60 ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400' : dl <= 90 ? 'border-amber-500/20 bg-amber-500/5 text-amber-700 dark:text-amber-400' : 'border-edge2 bg-elevated text-secondary',
              )}
            >
              <CalendarClock className="h-3 w-3" />
              {dl < 0 ? `${-dl}d expired` : dl === 0 ? 'expires today' : `${dl}d left`}
            </span>
          )}
          {isAdmin && (
            <>
              <Button onClick={() => onEdit(l)} variant="ghost" size="icon" className="border border-edge p-1.5" title="Edit">
                <Pencil className="h-3.5 w-3.5" />
              </Button>
              {confirmDel ? (
                <>
                  <button onClick={onDelete} disabled={deletePending} className="rounded-lg bg-red-500 px-2 py-1.5 text-[11px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{deletePending ? 'Deleting…' : 'Confirm'}</button>
                  <button onClick={() => setConfirmDel(false)} disabled={deletePending} className="rounded-lg border border-edge px-2 py-1.5 text-[11px] text-secondary disabled:cursor-not-allowed disabled:opacity-50">No</button>
                </>
              ) : (
                <Button onClick={() => setConfirmDel(true)} disabled={deletePending} variant="ghost" size="icon" className="border border-edge p-1.5 text-red-700 dark:text-red-400 hover:bg-red-500/10" title="Delete">
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-elevated">
          <div
            className={cn('h-full rounded-full', util < 50 ? 'bg-red-400' : util < 80 ? 'bg-amber-400' : 'bg-emerald-400')}
            style={{ width: `${util}%` }}
          />
        </div>
        <span className="shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-muted">
          {l.seats_used}/{l.seats_total} seats · {util}%
        </span>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-muted">
        <span>{fmtMoney(l.cost_per_seat, l.currency)}/seat</span>
        <span>{fmtMoney((l.seats_total * (l.cost_per_seat ?? 0)) || null, l.currency)} total</span>
        {l.cost_per_seat && l.seats_total > l.seats_used && (
          <span className="font-medium text-amber-700 dark:text-amber-400">
            ~{fmtMoney((l.seats_total - l.seats_used) * l.cost_per_seat, l.currency)} unused/yr
          </span>
        )}
        {l.license_type === 'OPEN_SOURCE' && (
          <span className="inline-flex items-center gap-1"><InfinityIcon className="h-3 w-3" /> unlimited</span>
        )}
      </div>
    </div>
  );
}

function LicenseDetailModal({
  license: lic,
  isAdmin,
  onClose,
  onChanged,
}: {
  license: License;
  isAdmin: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const detail = useQuery({ queryKey: ['license', lic.id], queryFn: () => getLicenseDetail(lic.id) });
  const users = useQuery({ queryKey: ['users'], queryFn: () => listUsers({ limit: 500 }) });
  const qc = useQueryClient();
  const [assigning, setAssigning] = useState(false);
  const [pickUser, setPickUser] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);

  const assign = useMutation({
    mutationFn: (userId: string) => assignSeat(lic.id, userId),
    onSuccess: () => {
      setPickUser('');
      setAssigning(false);
      qc.invalidateQueries({ queryKey: ['license', lic.id] });
      onChanged();
    },
  });
  const revoke = useMutation({
    mutationFn: (userId: string) => revokeSeat(lic.id, userId),
    onSuccess: () => {
      setConfirmRevoke(null);
      qc.invalidateQueries({ queryKey: ['license', lic.id] });
      onChanged();
    },
  });

  const allocations = detail.data?.allocations ?? [];
  const userList = Array.isArray(users.data) ? users.data : (users.data?.items ?? []);
  const available = allocations.length < lic.seats_total;
  // #258 (R3-FE-08): the backend requires an ACTIVE user for a seat
  // (licenses.rs assign checks users.active) — inactive accounts must not
  // be offered, and already-allocated users are excluded too.
  const assignableUsers = userList.filter(
    (u) => u.active !== false && !allocations.some((a) => a.user_id === u.id),
  );
  const dl = daysLeft(lic.expiry_date);

  return (
    <Modal onClose={onClose} title={lic.name}>
      <div className="glass-refined flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg glass-dense p-2.5">
            <p className="text-xs uppercase text-muted">Vendor</p>
            <p className="mt-0.5 font-medium">{lic.vendor ?? '—'}</p>
          </div>
          <div className="rounded-lg glass-dense p-2.5">
            <p className="text-xs uppercase text-muted">Type</p>
            <p className="mt-0.5 font-medium">{lic.license_type.replace('_', ' ')}</p>
          </div>
          <div className="rounded-lg glass-dense p-2.5">
            <p className="text-xs uppercase text-muted">Seats</p>
            <p className="mt-0.5 font-medium">
              {lic.seats_used}/{lic.seats_total} used
            </p>
          </div>
          <div className="rounded-lg glass-dense p-2.5">
            <p className="text-xs uppercase text-muted">Cost</p>
            <p className="mt-0.5 font-medium">
              {fmtMoney(lic.cost_per_seat, lic.currency)}
              {lic.cost_per_seat ? '/seat' : ''}
            </p>
          </div>
          {lic.expiry_date && (
            <div className={cn('rounded-lg p-2.5', dl != null && dl <= 30 ? 'border border-red-500/30 bg-red-500/10' : 'glass-dense')}>
              <p className="text-xs uppercase text-muted">Expires</p>
              <p className={cn('mt-0.5 font-medium', dl != null && dl <= 30 && 'text-red-700 dark:text-red-400')}>
                {lic.expiry_date} {dl != null && `(${dl < 0 ? `${-dl}d ago` : `${dl}d left`})`}
              </p>
            </div>
          )}
          {lic.renewal_cost != null && (
            <div className="rounded-lg glass-dense p-2.5">
              <p className="text-xs uppercase text-muted">Renewal cost</p>
              <p className="mt-0.5 font-medium">{fmtMoney(lic.renewal_cost, lic.currency)}</p>
            </div>
          )}
        </div>
        {lic.notes && <p className="rounded-lg glass-dense p-2.5 text-xs text-secondary">{lic.notes}</p>}

        {/* R3-FE-07 (#257): a failed revoke must surface inside the modal. */}
        {revoke.isError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2">
            <p className="text-xs text-secondary">
              <span className="font-medium text-red-700 dark:text-red-400">Couldn&apos;t revoke seat</span>
              {revoke.error instanceof Error ? ` — ${revoke.error.message}` : ''}.{' '}
              The seat is still assigned.
            </p>
            <Button type="button" variant="ghost" size="sm" onClick={() => revoke.reset()}>
              Dismiss
            </Button>
          </div>
        )}

        {/* #258 (R3-FE-08): a failed assign (404/400 — e.g. inactive user)
            must surface inside the modal instead of failing silently. */}
        {assign.isError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2">
            <p className="text-xs text-secondary">
              <span className="font-medium text-red-700 dark:text-red-400">Couldn&apos;t assign seat</span>
              {assign.error instanceof Error ? ` — ${assign.error.message}` : ''}.{' '}
              The seat is still unassigned.
            </p>
            <Button type="button" variant="ghost" size="sm" onClick={() => assign.reset()}>
              Dismiss
            </Button>
          </div>
        )}

        {/* allocations */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Assigned seats</p>
            {isAdmin && available && (
              <Button
                onClick={() => setAssigning((v) => !v)}
                variant="primary"
                size="sm"
                className="px-2.5 py-1.5 text-[11px]"
                leftIcon={<UserPlus className="h-3.5 w-3.5" />}
              >
                Assign seat
              </Button>
            )}
          </div>
          {assigning && (
            <div className="mb-2 flex items-center gap-2 rounded-lg border border-accent/30 bg-accent/5 p-2">
              <Select
                value={pickUser}
                onChange={setPickUser}
                options={assignableUsers.map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))}
                placeholder="Choose a user…"
              />
              <Button
                onClick={() => pickUser && assign.mutate(pickUser)}
                disabled={!pickUser || assign.isPending}
                loading={assign.isPending}
                variant="primary"
                size="sm"
                className="shrink-0"
              >
                Assign
              </Button>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            {allocations.length === 0 && (
              <p className="text-xs text-muted">No seats assigned yet.</p>
            )}
            {allocations.map((a) => (
              <div key={a.id} className="flex items-center justify-between rounded-lg glass-dense px-3 py-2">
                <div>
                  <p className="text-xs font-medium">{a.user_name}</p>
                  <p className="text-xs text-muted">{a.user_email}</p>
                </div>
                {isAdmin && (confirmRevoke === a.user_id ? (
                  <div className="flex gap-1.5">
                    <button onClick={() => { if (!revoke.isPending) revoke.mutate(a.user_id); }} disabled={revoke.isPending} className="rounded-lg bg-red-500 px-2 py-1 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{revoke.isPending ? 'Revoking…' : 'Confirm'}</button>
                    <button onClick={() => setConfirmRevoke(null)} disabled={revoke.isPending} className="rounded-lg border border-edge px-2 py-1 text-xs text-secondary disabled:cursor-not-allowed disabled:opacity-50">No</button>
                  </div>
                ) : (
                  <button onClick={() => setConfirmRevoke(a.user_id)} disabled={revoke.isPending} className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 px-2 py-1 text-xs text-red-700 dark:text-red-400 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50">
                    <UserMinus className="h-3 w-3" /> Revoke
                  </button>
                ))}
              </div>
            ))}
          </div>
          {!available && (
            <p className="mt-2 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-3 w-3" /> All {lic.seats_total} seats are assigned — reduce elsewhere or buy more.
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}

function LicenseFormModal({ license, onClose, onSaved }: { license: License | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(license?.name ?? '');
  const [vendor, setVendor] = useState(license?.vendor ?? '');
  const [type, setType] = useState<LicenseType>(license?.license_type ?? 'SUBSCRIPTION');
  const [seats, setSeats] = useState(String(license?.seats_total ?? 1));
  const [costPerSeat, setCostPerSeat] = useState(license?.cost_per_seat != null ? String(license.cost_per_seat) : '');
  const [costTotal, setCostTotal] = useState(license?.cost_total != null ? String(license.cost_total) : '');
  const [currency, setCurrency] = useState(license?.currency ?? 'INR');
  const [expiry, setExpiry] = useState(license?.expiry_date ?? '');
  const [renewal, setRenewal] = useState(license?.renewal_cost != null ? String(license.renewal_cost) : '');
  const [notes, setNotes] = useState(license?.notes ?? '');
  const [err, setErr] = useState('');
  const [errors, setErrors] = useState<{ name?: string; seats?: string }>({});
  const qc = useQueryClient();

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        vendor: vendor.trim() || null,
        license_type: type,
        seats_total: Number(seats),
        cost_per_seat: costPerSeat ? Number(costPerSeat) : null,
        cost_total: costTotal ? Number(costTotal) : null,
        currency: currency.trim() || 'INR',
        expiry_date: expiry || null,
        renewal_cost: renewal ? Number(renewal) : null,
        notes: notes.trim() || null,
      };
      return license ? updateLicense(license.id, payload) : createLicense(payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['licenses'] });
      onSaved();
      onClose();
    },
    onError: (e) => setErr((e as Error).message || 'Failed to save'),
  });

  // FORM-02: submit-time inline validation — an empty/invalid submit shows
  // FieldError messages and focuses the first invalid field, never silent.
  const submit = () => {
    const e: { name?: string; seats?: string } = {};
    if (!name.trim()) e.name = 'Software name is required';
    if (!seats.trim()) {
      e.seats = 'Seats is required';
    } else {
      const n = Number(seats);
      if (!Number.isInteger(n) || n < 0) e.seats = 'Seats must be a whole number of 0 or more';
    }
    setErrors(e);
    if (e.name) {
      document.getElementById('license-name')?.focus();
      return;
    }
    if (e.seats) {
      document.getElementById('license-seats')?.focus();
      return;
    }
    save.mutate();
  };

  return (
    <Modal onClose={onClose} title={license ? 'Edit License' : 'Register License'}>
      <div className="glass-refined flex flex-col gap-3.5">
        <label className="flex flex-col gap-1" htmlFor="license-name">
          <span className={labelCls}>Software name *</span>
          <input name="license-name"
            id="license-name"
            className={inputCls}
            value={name}
            aria-required="true"
            {...errProps('license-name', errors.name)}
            onChange={(e) => {
              setName(e.target.value);
              if (errors.name) setErrors((e) => ({ ...e, name: undefined }));
            }}
            placeholder="e.g. Microsoft 365 Business"
          />
          <FieldError id="license-name-error" error={errors.name} />
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className={labelCls}>Vendor</span>
            <input name="vendor" className={inputCls} value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="e.g. Microsoft" />
          </label>
          <label className="flex flex-col gap-1">
            <span className={labelCls}>Type</span>
            <Select
              value={type}
              onChange={(v) => setType(v as LicenseType)}
              options={['SUBSCRIPTION', 'PERPETUAL', 'OPEN_SOURCE'].map((t) => ({ value: t, label: t === 'OPEN_SOURCE' ? 'Open source' : t === 'PERPETUAL' ? 'Perpetual' : 'Subscription' }))}
            />
          </label>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1" htmlFor="license-seats">
            <span className={labelCls}>Seats purchased *</span>
            <input name="seats"
              id="license-seats"
              className={inputCls}
              type="number"
              min={0}
              value={seats}
              aria-required="true"
              {...errProps('license-seats', errors.seats)}
              onChange={(e) => {
                setSeats(e.target.value);
                if (errors.seats) setErrors((er) => ({ ...er, seats: undefined }));
              }}
            />
            <FieldError id="license-seats-error" error={errors.seats} />
          </label>
          <label className="flex flex-col gap-1">
            <span className={labelCls}>Currency</span>
            <Select
              value={currency}
              onChange={setCurrency}
              options={CURRENCIES.map((c) => ({ value: c, label: c }))}
            />
          </label>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className={labelCls}>Cost / seat / yr</span>
            <input name="cost-per-seat" className={inputCls} type="number" min={0} value={costPerSeat} onChange={(e) => setCostPerSeat(e.target.value)} placeholder="e.g. 6,120" />
          </label>
          <label className="flex flex-col gap-1">
            <span className={labelCls}>Total cost / yr</span>
            <input name="cost-total" className={inputCls} type="number" min={0} value={costTotal} onChange={(e) => setCostTotal(e.target.value)} placeholder="e.g. 153,000" />
          </label>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className={labelCls}>Expiry date</span>
            <DatePicker name="expiry-date" ariaLabel="Expiry date" value={expiry} onChange={setExpiry} />
          </label>
          <label className="flex flex-col gap-1">
            <span className={labelCls}>Renewal cost</span>
            <input name="renewal-cost" className={inputCls} type="number" min={0} value={renewal} onChange={(e) => setRenewal(e.target.value)} />
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className={labelCls}>Notes</span>
          <textarea name="notes" className={cn(inputCls, 'min-h-[64px]')} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {err && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{err}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} variant="secondary">Cancel</Button>
          <Button
            onClick={submit}
            disabled={save.isPending}
            loading={save.isPending}
            variant="primary"
          >
            {license ? 'Save changes' : 'Register'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
