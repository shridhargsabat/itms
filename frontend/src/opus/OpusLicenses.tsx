import { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { KeyRound, Plus } from 'lucide-react';
import {
  assignSeat,
  createLicense,
  deleteLicense,
  getCachedUser,
  getLicenseAlerts,
  getLicenseDetail,
  getLicenses,
  listUsers,
  revokeSeat,
  updateLicense,
} from '@/api/client';
import type { License, LicenseAllocation, LicenseType } from '@/api/types';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { FieldError, errProps } from '@/components/FieldError';
import { OpusDrawer, OpusModal } from '@/opus/OpusDialog';
import { AnimatedNumber, staggerProps, useMotionMode, useSlidingIndicator } from '@/motion';
import { Badge, Find, Meter, OpusCheckbox, OpusEmptyState, OpusPagination, OpusToast, Who, fmtDateGB, useOpusToast } from '@/opus/ui';
import { money } from '@/opus/money';
import { useServerPagination } from '@/lib/usePagination';

/**
 * Opus Licenses (F5, #451) — prototype seat-economics layout over the real
 * register API: savings hero, per-license seat meter, and one primary
 * action per row (Add seats when over limit, Reclaim aging seats, Drop
 * empty seats, else "In balance"). Glass/calm/console parity kept: server
 * scope tabs (?tab=all|expiring|expired) + server search, server
 * pagination, add/edit form (same fields/validation), detail drawer with
 * allocations (assign/revoke), expiry alerts, edit and delete.
 *
 * Honesty rules (B2): a seat is "aging" when COALESCE(last_used_at,
 * assigned_at) is more than 60 days old — the licenses API does not send
 * last_used_at yet (nothing populates it), so in practice the basis is
 * the assigned date and copy says "assigned 60+ days ago", never
 * "unused". An over-limit license contributes no saving (revoking seats
 * there does not cut paid seats) — prototype `seatsOf` rule. Currencies
 * are never summed across codes: the hero groups by currency.
 *
 * Aging counts come from each license's detail allocations (bounded by
 * the 500-row summary window glass already fetches for its stats; only
 * licenses with seats in use need a detail call). Rows sort over-limit
 * first, then by saving desc — within the server page being displayed.
 *
 * Deviations (stated): delete lives in the detail drawer (the prototype
 * row carries a single primary action); `?open=<uuid>` deep links are
 * consumed here (glass ignores them) per the B2 Today-link design note.
 */

const AGING_DAYS = 60;
const DAY_MS = 86_400_000;
const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'JPY', 'AUD', 'SGD', 'AED'];
const TYPES: LicenseType[] = ['SUBSCRIPTION', 'PERPETUAL', 'OPEN_SOURCE'];

type Tab = 'all' | 'expiring' | 'expired';

const typeLabel = (t: LicenseType) =>
  t === 'OPEN_SOURCE' ? 'Open source' : t === 'PERPETUAL' ? 'Perpetual' : 'Subscription';

const fmtMoney = (n: number | null | undefined, cur: string) =>
  n == null ? '—' : money(n, cur);

function daysLeft(d: string | null): number | null {
  if (!d) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(`${d}T00:00:00`);
  return Math.round((exp.getTime() - today.getTime()) / DAY_MS);
}

/** Aging basis: last use when the API ever sends it, else the assigned date. */
function allocationBasis(a: LicenseAllocation): string {
  return a.last_used_at ?? a.assigned_at;
}

function isAgingSeat(a: LicenseAllocation, now = Date.now()): boolean {
  if (a.revoked_at) return false;
  const t = new Date(allocationBasis(a)).getTime();
  return Number.isFinite(t) && t < now - AGING_DAYS * DAY_MS;
}

function agingAllocations(list: LicenseAllocation[]): LicenseAllocation[] {
  return list.filter((a) => isAgingSeat(a));
}

interface SeatFigures {
  used: number;
  total: number;
  over: number;
  free: number;
  aging: number;
  /** allocations loaded (or settled-error fallback)? false only while in flight */
  agingKnown: boolean;
  /** detail fetch settled with an error — aging is unknown, not zero */
  agingFailed: boolean;
  saving: number;
}

function seatFigures(
  l: License,
  allocations: LicenseAllocation[] | null,
  agingFailed = false,
): SeatFigures {
  const over = Math.max(0, l.seats_used - l.seats_total);
  const free = Math.max(0, l.seats_total - l.seats_used);
  const aging = allocations ? agingAllocations(allocations).length : 0;
  const saving =
    over > 0 || !l.cost_per_seat ? 0 : (free + aging) * l.cost_per_seat;
  return { used: l.seats_used, total: l.seats_total, over, free, aging, agingKnown: allocations !== null, agingFailed, saving };
}

function plural(n: number, one: string, many?: string): string {
  return n === 1 ? one : (many ?? `${one}s`);
}

export default function OpusLicenses() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { toast, show: showToast, dismiss } = useOpusToast();
  const isAdmin = getCachedUser()?.role === 'ADMIN';
  const motionMode = useMotionMode();
  const tabsRef = useRef<HTMLDivElement | null>(null);

  const tab: Tab = (['all', 'expiring', 'expired'] as const).includes(params.get('tab') as Tab)
    ? (params.get('tab') as Tab)
    : 'all';
  const openParam = params.get('open');
  // One pill glides between the scope tabs by transform (full mode; the
  // pressed button's own background is the reduced/off fallback — same
  // binding as the shared Choice). Labels keep their counts inline.
  useSlidingIndicator(tabsRef, tab);

  const { page, pageSize, setPage, reset, offset } = useServerPagination(20);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    if (searchInput.trim() === debouncedSearch) return;
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      reset();
    }, 300);
    return () => clearTimeout(t);
    // reset is stable-enough (setPage(1)); re-running on it would loop timers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput, debouncedSearch]);

  const summaryQ = useQuery({
    queryKey: ['licenses', 'summary'],
    queryFn: () => getLicenses({ limit: 500 }),
  });
  const pageQ = useQuery({
    queryKey: ['licenses', 'page', tab, debouncedSearch, page, pageSize],
    queryFn: () =>
      getLicenses({
        search: debouncedSearch || undefined,
        scope: tab === 'all' ? undefined : tab,
        limit: pageSize,
        offset,
      }),
    // Hold the previous page's rows during a tab/search/page refetch so a
    // tab change never flashes "Loading licenses…" when data already
    // exists (plan B5/C8). Only the cold first load has no data to hold.
    placeholderData: keepPreviousData,
  });
  const alertsQ = useQuery({ queryKey: ['licenses', 'alerts'], queryFn: () => getLicenseAlerts() });

  const summaryItems = summaryQ.data?.items ?? [];
  const pageItemsEarly = pageQ.data?.items ?? [];

  // Aging counts need allocations; only licenses with seats in use can have
  // aging seats. Same ['license', id] key the drawer/reclaim dialog read.
  // Page rows beyond the 500-row summary window are included too, so their
  // primary action never strands on "Checking seats…".
  const detailIds = useMemo(() => {
    const ids = new Set<string>();
    for (const l of summaryItems) if (l.active && l.seats_used > 0) ids.add(l.id);
    for (const l of pageItemsEarly) if (l.seats_used > 0) ids.add(l.id);
    return [...ids];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaryQ.dataUpdatedAt, pageQ.dataUpdatedAt]);
  const detailQueries = useQueries({
    queries: detailIds.map((id) => ({
      queryKey: ['license', id],
      queryFn: () => getLicenseDetail(id),
      retry: false,
    })),
  });
  const detailStamp = detailQueries.map((q) => q.dataUpdatedAt).join(',');
  const detailErrorStamp = detailQueries.map((q) => (q.isError ? q.errorUpdatedAt : 0)).join(',');
  // A settled detail error is "known" for the row action (fall back to the
  // summary free-seat figures) but flagged agingFailed so the row alerts +
  // retries and the hero does not silently pretend aging was counted.
  const detailErrorIds = new Set(
    detailIds.filter((_id, i) => detailQueries[i]?.isError),
  );
  const allocationsById = useMemo(() => {
    const m = new Map<string, LicenseAllocation[]>();
    detailIds.forEach((id, i) => {
      const data = detailQueries[i]?.data;
      if (data) m.set(id, data.allocations);
      else if (detailQueries[i]?.isError) m.set(id, []);
    });
    return m;
    // detailStamp/detailErrorStamp stand in for detailQueries (identity changes each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailIds, detailStamp, detailErrorStamp]);
  const detailsPending = detailQueries.some((q) => q.isPending);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['licenses'] });
    void qc.invalidateQueries({ queryKey: ['metrics'] });
  };

  // ── Seat-count PATCH (Add / Drop) ─────────────────────────────────────────
  const [seatsErrorById, setSeatsErrorById] = useState<Map<string, string>>(new Map());
  const seatsM = useMutation({
    mutationFn: (v: { id: string; seatsTotal: number; message: string }) =>
      updateLicense(v.id, { seats_total: v.seatsTotal }),
    onSuccess: (_data, v) => {
      setSeatsErrorById((prev) => {
        const next = new Map(prev);
        next.delete(v.id);
        return next;
      });
      void qc.invalidateQueries({ queryKey: ['license', v.id] });
      refresh();
      showToast(v.message);
    },
    onError: (err, v) => {
      setSeatsErrorById((prev) => {
        const next = new Map(prev);
        next.set(v.id, err instanceof Error ? err.message : 'Could not update seats.');
        return next;
      });
    },
  });
  const patchSeats = (l: License, seatsTotal: number, message: string) =>
    seatsM.mutate({ id: l.id, seatsTotal, message });

  // ── Selection / ?open= deep link ──────────────────────────────────────────
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('open'));
  useEffect(() => {
    setSelectedId(openParam);
  }, [openParam]);
  const selectLicense = (id: string | null) => {
    setSelectedId(id);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set('open', id);
        else next.delete('open');
        return next;
      },
      { replace: true },
    );
  };

  const pageItems = pageItemsEarly;
  const loadedLicenses = new Map<string, License>();
  for (const l of summaryItems) loadedLicenses.set(l.id, l);
  for (const l of pageItems) loadedLicenses.set(l.id, l);
  const openFetchQ = useQuery({
    queryKey: ['license', selectedId],
    queryFn: () => getLicenseDetail(selectedId!),
    enabled: Boolean(selectedId && !loadedLicenses.has(selectedId)),
    retry: false,
  });
  const selectedLicense: License | null = selectedId
    ? (loadedLicenses.get(selectedId) ?? openFetchQ.data?.license ?? null)
    : null;

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<License | null>(null);
  const [reclaimLicense, setReclaimLicense] = useState<License | null>(null);

  const openReclaim = (l: License) => {
    setReclaimLicense(l);
    if (selectedId === l.id) selectLicense(null);
  };

  const setTab = (t: Tab) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('tab', t);
        return next;
      },
      { replace: true },
    );
    reset();
  };

  // ── Hero savings (per currency; active licenses; cost known) ─────────────
  const heroByCurrency = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of summaryItems) {
      if (!l.active || !l.cost_per_seat) continue;
      const s = seatFigures(l, allocationsById.get(l.id) ?? null, detailErrorIds.has(l.id));
      if (s.saving > 0) m.set(l.currency, (m.get(l.currency) ?? 0) + s.saving);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaryQ.dataUpdatedAt, allocationsById]);

  // Savings counts up per currency (AnimatedNumber renders the final
  // formatted text synchronously, then rewrites it per frame in full
  // motion; reduced/off keep the exact API text). Currencies are never
  // summed across codes — one count per `heroByCurrency` entry.

  // ── Rows: over-limit first, then saving desc (within this server page) ───
  const rows = useMemo(() => {
    const withFigs = pageItems.map((l) => ({
      l,
      f: seatFigures(l, allocationsById.get(l.id) ?? null, detailErrorIds.has(l.id)),
    }));
    withFigs.sort(
      (a, b) =>
        Number(b.f.over > 0) - Number(a.f.over > 0) ||
        b.f.saving - a.f.saving ||
        a.l.name.localeCompare(b.l.name),
    );
    return withFigs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageQ.dataUpdatedAt, allocationsById]);

  const total = pageQ.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const expiringCount = alertsQ.data?.expiring_90.length ?? 0;
  const expiredCount = alertsQ.data?.expired.length ?? 0;
  const alertIds = useMemo(() => {
    const s = new Set<string>();
    for (const l of alertsQ.data?.expired ?? []) s.add(l.id);
    for (const l of alertsQ.data?.expiring_90 ?? []) s.add(l.id);
    return s;
  }, [alertsQ.data]);

  const retryAll = () => {
    void pageQ.refetch();
    void summaryQ.refetch();
    void alertsQ.refetch();
  };

  // Audit #16: the savings figure used to be the page <h1> ("₹0 a year") with
  // no page title. The shared page-head now carries the title + the one
  // Register CTA; the savings band sits below it and collapses to a single
  // quiet line when nothing is saveable yet.
  const savingsPending = summaryQ.isPending || detailsPending;
  const savingsZero = !savingsPending && heroByCurrency.length === 0;

  return (
    <div className="op-lic">
      <header className="op-page-head">
        <div>
          <h1>Licenses</h1>
          <p>Track what you pay for against what you use.</p>
        </div>
        {isAdmin && (
          <button type="button" className="op-btn primary" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" className="h-5 w-5" /> Add license
          </button>
        )}
      </header>

      {savingsZero ? (
        <p className="op-lic-savingsband">
          No savings found yet — empty paid seats and seats assigned 60+ days ago will
          show here once they carry a cost per seat.
        </p>
      ) : (
        <div className="op-lic-hero">
          <p className="op-quiet" style={{ margin: 0 }}>You could save</p>
          <p className="op-lic-hero-fig">
            {savingsPending ? (
              'Counting…'
            ) : heroByCurrency.length > 0 ? (
              heroByCurrency.map(([cur, n], i) => (
                <span key={cur}>
                  {i > 0 ? ' · ' : null}
                  <AnimatedNumber value={n} format={(v) => fmtMoney(v, cur)} />
                </span>
              ))
            ) : (
              fmtMoney(0, summaryItems[0]?.currency ?? 'INR')
            )}
            <small> a year</small>
          </p>
          <p style={{ margin: 0 }}>
            by dropping empty paid seats and reclaiming seats assigned 60+ days ago.
          </p>
          <p className="op-quiet" style={{ margin: '6px 0 0', fontSize: 13 }}>
            Both empty and aging seats need a cost per seat to count. Amounts are grouped
            by currency{detailsPending && summaryQ.data ? ' — still counting aging seats' : ''}
            {detailErrorIds.size > 0 ? ' — aging seats couldn’t be checked for some licenses' : ''}.
          </p>
        </div>
      )}

      {(summaryQ.data?.total ?? 0) > summaryItems.length && (
        <p className="op-quiet" style={{ fontSize: 13, marginTop: -8 }}>
          Showing first 500 of {summaryQ.data!.total} {plural(summaryQ.data!.total, 'license')} in the saving summary.
        </p>
      )}

      <div className="op-lic-toolbar">
        <Find label="Search licenses" value={searchInput} onChange={setSearchInput} />
        <div className="op-choice" role="group" aria-label="License views" ref={tabsRef}>
          <span className="mo-indicator op-choice-pill" data-mo-indicator="" aria-hidden="true" />
          {([
            { id: 'all', label: `All Licenses${summaryQ.data ? ` (${summaryQ.data.total})` : ''}` },
            { id: 'expiring', label: `Expiring within 90 days (${expiringCount})` },
            { id: 'expired', label: `Expired (${expiredCount})` },
          ] as { id: Tab; label: string }[]).map((t) => (
            <button
              key={t.id}
              type="button"
              data-mo-key={t.id}
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {pageQ.isError ? (
        <div role="alert" className="op-asset-panel">
          <p className="op-asset-panel-title">Couldn’t load licenses</p>
          <p className="op-quiet">
            {pageQ.error instanceof Error
              ? pageQ.error.message
              : 'Something went wrong while fetching the license register.'}
          </p>
          <button type="button" className="op-btn" onClick={retryAll}>
            Retry
          </button>
        </div>
      ) : pageQ.isLoading ? (
        <p className="op-empty" role="status">
          Loading licenses…
        </p>
      ) : rows.length === 0 ? (
        <OpusEmptyState
          icon={KeyRound}
          title={debouncedSearch ? `No licenses match “${debouncedSearch}”` : tab === 'expired' ? 'No expired licenses' : tab === 'expiring' ? 'Nothing expiring soon' : 'No licenses registered yet'}
          description={debouncedSearch ? undefined : tab === 'expired' ? 'Every license is current — nothing has lapsed.' : tab === 'expiring' ? 'Nothing expires in the next 90 days. Renewals will surface here automatically.' : 'Add your first license to start tracking seats, cost, and renewals.'}
          onClear={debouncedSearch ? () => setSearchInput('') : undefined}
        />
      ) : (
        <>
          <ul className="op-lic-rows">
            {rows.map(({ l, f }, i) => (
              <LicenseRow
                key={l.id}
                index={i}
                animateEntrance={motionMode === 'full'}
                l={l}
                f={f}
                isAdmin={isAdmin}
                seatsPending={seatsM.isPending}
                seatsError={seatsErrorById.get(l.id)}
                onOpen={() => selectLicense(l.id)}
                onAddSeats={() =>
                  patchSeats(l, l.seats_total + f.over, `${f.over} ${plural(f.over, 'seat')} added to ${l.name}`)
                }
                onDropSeats={() =>
                  patchSeats(l, l.seats_total - f.free, `${f.free} empty ${plural(f.free, 'seat')} dropped from ${l.name}`)
                }
                onReclaim={() => openReclaim(l)}
                onRetryDetail={() => {
                  const i = detailIds.indexOf(l.id);
                  if (i >= 0) void detailQueries[i]?.refetch();
                }}
              />
            ))}
          </ul>
          <OpusPagination
            page={page}
            totalPages={pages}
            onPageChange={(p) => setPage(p)}
            summary={<>{total.toLocaleString()} {plural(total, 'license')}</>}
          />
        </>
      )}

      {selectedId && openFetchQ.isError && !selectedLicense && (
        <div role="alert" className="op-asset-panel">
          <p className="op-asset-panel-title">Couldn’t load that license</p>
          <p className="op-quiet">
            {openFetchQ.error instanceof Error ? openFetchQ.error.message : 'Something went wrong.'}
          </p>
          <button type="button" className="op-btn" onClick={() => selectLicense(null)}>
            Dismiss
          </button>
        </div>
      )}

      {selectedLicense && (
        <LicenseDetailDrawer
          license={selectedLicense}
          isAdmin={isAdmin}
          hasAlert={alertIds.has(selectedLicense.id)}
          seatsPending={seatsM.isPending}
          seatsError={seatsErrorById.get(selectedLicense.id)}
          onClose={() => selectLicense(null)}
          onEdit={(lic) => {
            selectLicense(null);
            setEditing(lic);
          }}
          onReclaim={(lic) => openReclaim(lic)}
          onAddSeats={(lic, f) =>
            patchSeats(lic, lic.seats_total + f.over, `${f.over} ${plural(f.over, 'seat')} added to ${lic.name}`)
          }
          onDropSeats={(lic, f) =>
            patchSeats(lic, lic.seats_total - f.free, `${f.free} empty ${plural(f.free, 'seat')} dropped from ${lic.name}`)
          }
          onDeleted={(lic) => {
            selectLicense(null);
            refresh();
            showToast(`${lic.name} deleted`);
          }}
        />
      )}

      {reclaimLicense && (
        <ReclaimDialog
          license={reclaimLicense}
          onClose={() => setReclaimLicense(null)}
          onReclaimed={(message) => {
            setReclaimLicense(null);
            refresh();
            showToast(message);
          }}
        />
      )}

      {(creating || editing) && (
        <LicenseFormModal
          key={editing?.id ?? 'new'}
          license={editing}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          onSaved={(message) => {
            refresh();
            showToast(message);
          }}
        />
      )}

      <OpusToast toast={toast} onDismiss={dismiss} />
    </div>
  );
}

function LicenseRow({
  l,
  f,
  index,
  animateEntrance,
  isAdmin,
  seatsPending,
  seatsError,
  onOpen,
  onAddSeats,
  onDropSeats,
  onReclaim,
  onRetryDetail,
}: {
  l: License;
  f: SeatFigures;
  /** Row position — the shared stagger caps entrances at the first 12. */
  index: number;
  /** False in reduced/off motion: rows render plain, no cascade. */
  animateEntrance: boolean;
  isAdmin: boolean;
  seatsPending: boolean;
  seatsError?: string;
  onOpen: () => void;
  onAddSeats: () => void;
  onDropSeats: () => void;
  onReclaim: () => void;
  onRetryDetail: () => void;
}) {
  const dl = daysLeft(l.expiry_date);
  const summary = f.over > 0
    ? `${f.used} people share ${f.total} paid seats. That is a risk in an audit.`
    : f.aging > 0
      ? `${f.used} of ${f.total} seats assigned, ${f.aging} assigned 60+ days ago.`
      : f.free > 0
        ? `${f.used} of ${f.total} seats assigned, ${f.free} empty.`
        : `${f.used} of ${f.total} seats assigned.`;
  const expiryText = l.expiry_date
    ? dl != null && dl < 0
      ? `Expired ${fmtDateGB(l.expiry_date)}`
      : `Expires ${fmtDateGB(l.expiry_date)}${dl != null ? ` (${dl} ${plural(dl, 'day')} left)` : ''}`
    : 'No expiry recorded';
  const checkingSeats = !f.agingKnown && f.used > 0 && f.over === 0;

  return (
    // Keyed by license id at the call site: held rows keep their DOM node
    // across a background refetch, so the cascade never replays (B5.6);
    // only newly-mounted rows (first load / new tab) cascade, ≤12.
    <li className="op-lic-row" {...(animateEntrance ? staggerProps(index) : {})}>
      <div className="op-lic-main">
        <button
          type="button"
          className="op-text-btn op-lic-name"
          onClick={onOpen}
          aria-label={`${l.name}${l.vendor ? `, ${l.vendor}` : ''}`}
        >
          <b>{l.name}</b>
        </button>
        <Meter
          value={f.used}
          max={f.total}
          idle={f.aging}
          label={`${f.used} of ${f.total} seats assigned, ${f.aging} assigned 60+ days ago`}
        />
        <p className="op-lic-summary">{summary}</p>
        <p className="op-lic-factsline">
          {[l.vendor, typeLabel(l.license_type), l.cost_per_seat != null ? `${fmtMoney(l.cost_per_seat, l.currency)}/seat` : null, expiryText, !l.active ? 'Inactive' : null]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      {isAdmin ? (
        f.over > 0 ? (
          <button
            type="button"
            className="op-btn primary"
            disabled={seatsPending}
            onClick={onAddSeats}
            aria-label={`Add ${f.over} ${plural(f.over, 'seat')} to ${l.name}`}
          >
            {seatsPending ? 'Adding…' : `Add ${f.over} ${plural(f.over, 'seat')}`}
          </button>
        ) : checkingSeats ? (
          <button type="button" className="op-btn" disabled>
            Checking seats…
          </button>
        ) : f.aging > 0 ? (
          <button type="button" className="op-btn" disabled={seatsPending} onClick={onReclaim}>
            Reclaim {f.aging} {plural(f.aging, 'seat')}
          </button>
        ) : f.free > 0 ? (
          <button
            type="button"
            className="op-btn"
            disabled={seatsPending}
            onClick={onDropSeats}
            aria-label={`Drop ${f.free} empty ${plural(f.free, 'seat')} from ${l.name}`}
          >
            {seatsPending ? 'Dropping…' : `Drop ${f.free} empty ${plural(f.free, 'seat')}`}
          </button>
        ) : (
          <Badge v="In balance" />
        )
      ) : f.over > 0 ? (
        <Badge v="Over limit" />
      ) : (
        <Badge v="In balance" />
      )}
      {f.agingFailed && (
        <div role="alert" className="op-lic-alertline">
          <span>Couldn’t check aging seats for {l.name}.</span>
          <button type="button" className="op-btn" onClick={onRetryDetail}>
            Retry
          </button>
        </div>
      )}
      {seatsError && (
        <p role="alert" className="op-dialog-error op-lic-rowerr">
          Couldn’t update seats for {l.name} — {seatsError}
        </p>
      )}
    </li>
  );
}

function LicenseDetailDrawer({
  license: lic,
  isAdmin,
  hasAlert,
  seatsPending,
  seatsError,
  onClose,
  onEdit,
  onReclaim,
  onAddSeats,
  onDropSeats,
  onDeleted,
}: {
  license: License;
  isAdmin: boolean;
  hasAlert: boolean;
  seatsPending: boolean;
  seatsError?: string;
  onClose: () => void;
  onEdit: (l: License) => void;
  onReclaim: (l: License) => void;
  onAddSeats: (l: License, f: SeatFigures) => void;
  onDropSeats: (l: License, f: SeatFigures) => void;
  onDeleted: (l: License) => void;
}) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['license', lic.id], queryFn: () => getLicenseDetail(lic.id), retry: false });
  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => listUsers({ limit: 500 }),
    enabled: isAdmin,
  });
  const [assigning, setAssigning] = useState(false);
  const [pickUser, setPickUser] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);

  const fresh: License = detail.data?.license ?? lic;
  const allocations = detail.data?.allocations ?? [];
  const f = seatFigures(fresh, detail.data ? allocations : null);
  const dl = daysLeft(fresh.expiry_date);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['license', lic.id] });
    void qc.invalidateQueries({ queryKey: ['licenses'] });
    void qc.invalidateQueries({ queryKey: ['metrics'] });
  };

  const assign = useMutation({
    mutationFn: (userId: string) => assignSeat(lic.id, userId),
    onSuccess: () => {
      setPickUser('');
      setAssigning(false);
      invalidate();
    },
  });
  const revoke = useMutation({
    mutationFn: (userId: string) => revokeSeat(lic.id, userId),
    onSuccess: () => {
      setConfirmRevoke(null);
      invalidate();
    },
  });
  const del = useMutation({
    mutationFn: () => deleteLicense(lic.id),
    onSuccess: () => onDeleted(fresh),
  });

  const pending = assign.isPending || revoke.isPending || del.isPending || seatsPending;
  const userList = Array.isArray(users.data) ? users.data : (users.data?.items ?? []);
  // Backend requires an ACTIVE user for a seat; allocated users are excluded.
  const assignableUsers = userList.filter(
    (u) => u.active !== false && !allocations.some((a) => a.user_id === u.id),
  );
  const available = allocations.length < fresh.seats_total;

  const yearlyCost =
    fresh.cost_total ?? (fresh.cost_per_seat != null ? fresh.seats_total * fresh.cost_per_seat : null);

  return (
    <OpusDrawer label={lic.name} onClose={onClose} pending={pending}>
      <div className="op-asset-detail">
        <p className="op-asset-tagline">
          <span>{fresh.vendor ?? '—'}</span>
          <Badge v={f.over > 0 ? 'Over limit' : 'In balance'} />
        </p>

        <div>
          <Meter
            value={f.used}
            max={f.total}
            idle={f.aging}
            label={`${f.used} of ${f.total} seats assigned, ${f.aging} assigned 60+ days ago`}
          />
          <p style={{ margin: '8px 0 0' }}>
            {f.over > 0
              ? `${f.over} ${plural(f.over, 'person', 'people')} more than you pay for. An audit would flag this.`
              : f.aging > 0
                ? `${f.aging} ${plural(f.aging, 'seat was', 'seats were')} assigned 60+ days ago and ${f.free} ${plural(f.free, 'seat is', 'seats are')} empty.`
                : f.free > 0
                  ? `${f.free} paid ${plural(f.free, 'seat is', 'seats are')} empty.`
                  : 'Every paid seat is assigned.'}
          </p>
        </div>

        {isAdmin && (
          <div className="op-asset-actions">
            {f.over > 0 && (
              <button type="button" className="op-btn primary" disabled={seatsPending} onClick={() => onAddSeats(fresh, f)}>
                {seatsPending ? 'Adding…' : `Add ${f.over} ${plural(f.over, 'seat')}${fresh.cost_per_seat ? ` for ${fmtMoney(f.over * fresh.cost_per_seat, fresh.currency)}` : ''}`}
              </button>
            )}
            {f.aging > 0 && (
              <button type="button" className={`op-btn${f.over > 0 ? '' : ' primary'}`} disabled={seatsPending} onClick={() => onReclaim(fresh)}>
                Reclaim {f.aging} {plural(f.aging, 'seat')}
              </button>
            )}
            {!f.over && f.free > 0 && (
              <button type="button" className="op-btn" disabled={seatsPending} onClick={() => onDropSeats(fresh, f)}>
                {seatsPending ? 'Dropping…' : `Drop ${f.free} empty ${plural(f.free, 'seat')}`}
              </button>
            )}
            <button type="button" className="op-btn" disabled={pending} onClick={() => onEdit(fresh)}>
              Edit
            </button>
          </div>
        )}
        {seatsError && (
          <p role="alert" className="op-dialog-error">
            Couldn’t update seats — {seatsError}
          </p>
        )}
        {hasAlert && (
          <p role="status" className="op-lic-alertline">
            <KeyRound aria-hidden="true" className="op-asset-inline-icon" /> This license is
            expired or expires within 90 days — see the Expiring/Expired tabs.
          </p>
        )}

        <dl className="facts">
          <div><dt>Vendor</dt><dd>{fresh.vendor ?? '—'}</dd></div>
          <div><dt>Type</dt><dd>{typeLabel(fresh.license_type)}</dd></div>
          <div><dt>Seats</dt><dd>{f.used}/{f.total} used</dd></div>
          <div>
            <dt>Cost per seat</dt>
            <dd>{fmtMoney(fresh.cost_per_seat, fresh.currency)}{fresh.cost_per_seat != null ? ' / year' : ''}</dd>
          </div>
          <div><dt>Yearly cost</dt><dd>{fmtMoney(yearlyCost, fresh.currency)}</dd></div>
          <div>
            <dt>Expires</dt>
            <dd>
              {fresh.expiry_date
                ? `${fmtDateGB(fresh.expiry_date)}${dl != null ? ` (${dl < 0 ? `${-dl} ${plural(-dl, 'day')} ago` : `${dl} ${plural(dl, 'day')} left`})` : ''}`
                : '—'}
            </dd>
          </div>
          {fresh.renewal_cost != null && (
            <div><dt>Renewal cost</dt><dd>{fmtMoney(fresh.renewal_cost, fresh.currency)}</dd></div>
          )}
          {!fresh.active && (
            <div><dt>Status</dt><dd>Inactive</dd></div>
          )}
        </dl>
        {fresh.notes && <p className="op-quiet" style={{ margin: 0, overflowWrap: 'anywhere' }}>{fresh.notes}</p>}

        {revoke.isError && (
          <div role="alert" className="op-lic-alertline">
            <span>
              Couldn’t revoke seat{revoke.error instanceof Error ? ` — ${revoke.error.message}` : ''}.
              The seat is still assigned.
            </span>
            <button type="button" className="op-btn" disabled={revoke.isPending} onClick={() => revoke.reset()}>
              Dismiss
            </button>
          </div>
        )}
        {assign.isError && (
          <div role="alert" className="op-lic-alertline">
            <span>
              Couldn’t assign seat{assign.error instanceof Error ? ` — ${assign.error.message}` : ''}.
              The seat is still unassigned.
            </span>
            <button type="button" className="op-btn" disabled={assign.isPending} onClick={() => assign.reset()}>
              Dismiss
            </button>
          </div>
        )}

        <section className="op-asset-part" aria-label="Assigned seats">
          <div className="op-lic-parthead">
            <h3 style={{ margin: 0 }}>People ({detail.data ? allocations.length : f.used})</h3>
            {isAdmin && available && detail.data && (
              <button
                type="button"
                className="op-btn primary"
                disabled={pending}
                onClick={() => setAssigning((v) => !v)}
                aria-expanded={assigning}
              >
                Assign seat
              </button>
            )}
          </div>
          {assigning && isAdmin && (
            <div className="op-asset-assignrow">
              <Select
                ariaLabel="Choose a user"
                value={pickUser}
                onChange={setPickUser}
                options={assignableUsers.map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))}
                placeholder="Choose a user…"
                disabled={assign.isPending}
              />
              <button
                type="button"
                className="op-btn primary"
                disabled={!pickUser || assign.isPending}
                onClick={() => pickUser && assign.mutate(pickUser)}
              >
                {assign.isPending ? 'Assigning…' : 'Assign'}
              </button>
            </div>
          )}
          {detail.isPending ? (
            <p role="status" className="op-quiet" style={{ margin: 0 }}>
              Loading assigned seats…
            </p>
          ) : detail.isError ? (
            <div role="alert" className="op-lic-alertline">
              <span>
                Couldn’t load assigned seats{detail.error instanceof Error ? ` — ${detail.error.message}` : ''}.
              </span>
              <button type="button" className="op-btn" onClick={() => void detail.refetch()}>
                Retry
              </button>
            </div>
          ) : allocations.length === 0 ? (
            <p className="op-quiet" style={{ margin: 0 }}>
              No seats assigned yet.
            </p>
          ) : (
            <ul className="op-asset-list">
              {allocations.map((a) => (
                <li key={a.id} className="op-lic-allocrow">
                  <span className="op-asset-list-main">
                    <Who name={a.user_name ?? undefined} />
                    <small>
                      {a.user_email ?? ''}
                      {a.assigned_at ? ` · Assigned ${fmtDateGB(a.assigned_at)}` : ''}
                    </small>
                    {isAgingSeat(a) && (
                      <small className="op-lic-aging">Assigned 60+ days ago</small>
                    )}
                  </span>
                  {isAdmin &&
                    (confirmRevoke === a.user_id ? (
                      <span className="op-asset-confirm-btns">
                        <button
                          type="button"
                          className="op-btn op-tkt-danger"
                          disabled={revoke.isPending}
                          onClick={() => !revoke.isPending && revoke.mutate(a.user_id)}
                        >
                          {revoke.isPending ? 'Revoking…' : 'Confirm'}
                        </button>
                        <button type="button" className="op-btn" disabled={revoke.isPending} onClick={() => setConfirmRevoke(null)}>
                          No
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="op-btn"
                        disabled={pending}
                        onClick={() => setConfirmRevoke(a.user_id)}
                        aria-label={`Revoke seat for ${a.user_name ?? a.user_email ?? 'user'}`}
                      >
                        Revoke
                      </button>
                    ))}
                </li>
              ))}
            </ul>
          )}
          {detail.data && !available && (
            <p className="op-quiet" style={{ margin: '8px 0 0', fontSize: 13 }}>
              All {fresh.seats_total} seats are assigned.
            </p>
          )}
        </section>

        {isAdmin && (
          <section className="op-asset-part" aria-label="Danger zone">
            {del.isError && (
              <p role="alert" className="op-dialog-error">
                Couldn’t delete license{del.error instanceof Error ? ` — ${del.error.message}` : ''}.
                The license is unchanged.
              </p>
            )}
            {confirmDel ? (
              <div className="op-asset-confirm">
                <span>
                  Delete {fresh.name}? This removes the license and its seat assignments.
                </span>
                <span className="op-asset-confirm-btns">
                  <button
                    type="button"
                    className="op-btn op-tkt-danger"
                    disabled={del.isPending}
                    onClick={() => !del.isPending && del.mutate()}
                  >
                    {del.isPending ? 'Deleting…' : 'Confirm delete'}
                  </button>
                  <button type="button" className="op-btn" disabled={del.isPending} onClick={() => setConfirmDel(false)}>
                    No
                  </button>
                </span>
              </div>
            ) : (
              <button type="button" className="op-btn" disabled={pending} onClick={() => setConfirmDel(true)}>
                Delete license
              </button>
            )}
          </section>
        )}
      </div>
    </OpusDrawer>
  );
}

function ReclaimDialog({
  license: lic,
  onClose,
  onReclaimed,
}: {
  license: License;
  onClose: () => void;
  onReclaimed: (message: string) => void;
}) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['license', lic.id], queryFn: () => getLicenseDetail(lic.id), retry: false });
  const allocations = detail.data?.allocations ?? [];
  const aging = useMemo(() => agingAllocations(allocations), [allocations]);

  const [picked, setPicked] = useState<Set<string>>(new Set());
  const initializedRef = useRef(false);
  useEffect(() => {
    if (!initializedRef.current && detail.data) {
      initializedRef.current = true;
      setPicked(new Set(aging.map((a) => a.user_id)));
    }
    // Initialize once from the first loaded aging list (prototype behaviour:
    // every aging seat starts picked).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.dataUpdatedAt]);

  const effectivePicked = aging.filter((a) => picked.has(a.user_id));
  const [failure, setFailure] = useState<string | null>(null);

  const reclaimM = useMutation({
    mutationFn: async (targets: LicenseAllocation[]) => {
      const failed: { alloc: LicenseAllocation; message: string }[] = [];
      for (const a of targets) {
        try {
          await revokeSeat(lic.id, a.user_id);
        } catch (e) {
          failed.push({ alloc: a, message: e instanceof Error ? e.message : 'revoke failed' });
        }
      }
      return { targets, failed };
    },
    onSuccess: ({ targets, failed }) => {
      void qc.invalidateQueries({ queryKey: ['license', lic.id] });
      void qc.invalidateQueries({ queryKey: ['licenses'] });
      void qc.invalidateQueries({ queryKey: ['metrics'] });
      if (failed.length === 0) {
        onReclaimed(
          `${targets.length} ${plural(targets.length, 'seat')} reclaimed from ${lic.name}`,
        );
        return;
      }
      const ok = targets.length - failed.length;
      const names = failed.map((f) => f.alloc.user_name ?? f.alloc.user_email ?? 'a user').join(', ');
      setFailure(
        `Reclaimed ${ok} of ${targets.length} ${plural(targets.length, 'seat')}. Couldn’t reclaim: ${names} (${failed[0].message}). The rest are unchanged.`,
      );
    },
    onError: (err) => {
      setFailure(`Couldn’t reclaim those seats${err instanceof Error ? ` — ${err.message}` : ''}. Nothing was changed.`);
    },
  });

  const savings =
    lic.cost_per_seat != null && effectivePicked.length > 0
      ? effectivePicked.length * lic.cost_per_seat
      : null;

  return (
    <OpusModal label={`Reclaim ${lic.name} seats`} onClose={onClose} pending={reclaimM.isPending}>
      <p style={{ margin: 0 }}>
        These seats were assigned 60+ days ago. People whose seat is ticked will lose
        access to {lic.name}.
      </p>

      {failure && (
        <p role="alert" className="op-dialog-error">
          {failure}
        </p>
      )}

      {detail.isPending ? (
        <p role="status" className="op-quiet" style={{ margin: 0 }}>
          Loading seats…
        </p>
      ) : detail.isError ? (
        <div role="alert" className="op-lic-alertline">
          <span>
            Couldn’t load seats{detail.error instanceof Error ? ` — ${detail.error.message}` : ''}.
          </span>
          <button type="button" className="op-btn" disabled={reclaimM.isPending} onClick={() => void detail.refetch()}>
            Retry
          </button>
        </div>
      ) : aging.length === 0 ? (
        <p className="op-quiet" style={{ margin: 0 }}>
          No seats were assigned 60+ days ago.
        </p>
      ) : (
        <div className="op-lic-checklist" role="group" aria-label="Seats assigned 60+ days ago">
          {aging.map((a) => (
            <label key={a.id} className="op-lic-checkrow">
              <OpusCheckbox
                checked={picked.has(a.user_id)}
                disabled={reclaimM.isPending}
                onChange={(e) =>
                  setPicked((prev) => {
                    const next = new Set(prev);
                    if (e.target.checked) next.add(a.user_id);
                    else next.delete(a.user_id);
                    return next;
                  })
                }
              />
              <span>
                <b>{a.user_name ?? a.user_email ?? 'Unknown user'}</b>
                <small className="op-lic-checksub">
                  {a.user_email ? `${a.user_email} · ` : ''}Assigned{' '}
                  {fmtDateGB(a.assigned_at)} (60+ days ago)
                </small>
              </span>
            </label>
          ))}
        </div>
      )}

      {savings != null && (
        <p role="status" className="op-quiet" style={{ margin: 0 }}>
          Reclaiming {effectivePicked.length} {plural(effectivePicked.length, 'seat')} saves{' '}
          {fmtMoney(savings, lic.currency)} a year.
        </p>
      )}

      <div className="op-dialog-actions">
        <button type="button" className="op-btn" disabled={reclaimM.isPending} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="op-btn primary"
          disabled={effectivePicked.length === 0 || reclaimM.isPending || detail.isPending}
          onClick={() => {
            setFailure(null);
            reclaimM.mutate(effectivePicked);
          }}
        >
          {reclaimM.isPending
            ? 'Reclaiming…'
            : `Reclaim ${effectivePicked.length || 'no'} ${plural(effectivePicked.length, 'seat')}`}
        </button>
      </div>
    </OpusModal>
  );
}

function LicenseFormModal({
  license,
  onClose,
  onSaved,
}: {
  license: License | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const qc = useQueryClient();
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
      void qc.invalidateQueries({ queryKey: ['licenses'] });
      void qc.invalidateQueries({ queryKey: ['metrics'] });
      onSaved(license ? `${name.trim()} updated` : `${name.trim()} registered`);
      onClose();
    },
    onError: (e) => setErr((e as Error).message || 'Failed to save'),
  });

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
    setErr('');
    save.mutate();
  };

  const pending = save.isPending;

  return (
    <OpusModal label={license ? 'Edit license' : 'Add license'} onClose={onClose} pending={pending}>
      <div className="op-lic-form">
        <label className="op-field" htmlFor="license-name">
          <span>Software name *</span>
          <input
            name="license-name"
            id="license-name"

            value={name}
            disabled={pending}
            aria-required="true"
            {...errProps('license-name', errors.name)}
            onChange={(e) => {
              setName(e.target.value);
              if (errors.name) setErrors((er) => ({ ...er, name: undefined }));
            }}
            placeholder="e.g. Microsoft 365 Business"
          />
          <FieldError id="license-name-error" error={errors.name} />
        </label>
        <div className="op-lic-formgrid">
          <label className="op-field">
            <span>Vendor</span>
            <input name="vendor" value={vendor} disabled={pending} onChange={(e) => setVendor(e.target.value)} placeholder="e.g. Microsoft" />
          </label>
          <label className="op-field">
            <span>Type</span>
            <Select
              ariaLabel="License type"
              value={type}
              disabled={pending}
              onChange={(v) => setType(v as LicenseType)}
              options={TYPES.map((t) => ({ value: t, label: typeLabel(t) }))}
            />
          </label>
        </div>
        <div className="op-lic-formgrid">
          <label className="op-field" htmlFor="license-seats">
            <span>Seats purchased *</span>
            <input
              name="seats"
              id="license-seats"
              type="number"
              min={0}
              value={seats}
              disabled={pending}
              aria-required="true"
              {...errProps('license-seats', errors.seats)}
              onChange={(e) => {
                setSeats(e.target.value);
                if (errors.seats) setErrors((er) => ({ ...er, seats: undefined }));
              }}
            />
            <FieldError id="license-seats-error" error={errors.seats} />
          </label>
          <label className="op-field">
            <span>Currency</span>
            <Select
              ariaLabel="Currency"
              value={currency}
              disabled={pending}
              onChange={setCurrency}
              options={CURRENCIES.map((c) => ({ value: c, label: c }))}
            />
          </label>
        </div>
        <div className="op-lic-formgrid">
          <label className="op-field">
            <span>Cost / seat / yr</span>
            <input name="cost-per-seat" type="number" min={0} value={costPerSeat} disabled={pending} onChange={(e) => setCostPerSeat(e.target.value)} placeholder="e.g. 6,120" />
          </label>
          <label className="op-field">
            <span>Total cost / yr</span>
            <input name="cost-total" type="number" min={0} value={costTotal} disabled={pending} onChange={(e) => setCostTotal(e.target.value)} placeholder="e.g. 153,000" />
          </label>
        </div>
        <div className="op-lic-formgrid">
          <label className="op-field">
            <span>Expiry date</span>
            <DatePicker name="expiry-date" ariaLabel="Expiry date" value={expiry} disabled={pending} onChange={setExpiry} />
          </label>
          <label className="op-field">
            <span>Renewal cost</span>
            <input name="renewal-cost" type="number" min={0} value={renewal} disabled={pending} onChange={(e) => setRenewal(e.target.value)} />
          </label>
        </div>
        <label className="op-field">
          <span>Notes</span>
          <textarea name="notes" style={{ minHeight: 64 }} value={notes} disabled={pending} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {err && (
          <p role="alert" className="op-dialog-error">
            {err}
          </p>
        )}
        <div className="op-dialog-actions">
          <button type="button" className="op-btn" disabled={pending} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="op-btn primary" disabled={pending} onClick={submit}>
            {pending ? 'Saving…' : license ? 'Save changes' : 'Add license'}
          </button>
        </div>
      </div>
    </OpusModal>
  );
}
