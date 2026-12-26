import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, KeyRound, Pencil, Plus, Trash2, UserMinus, UserPlus } from 'lucide-react';
import {
  assignSeat, createLicense, deleteLicense, getCachedUser, getLicenseAlerts, getLicenseDetail,
  getLicenses, listUsers, revokeSeat, updateLicense,
} from '@/api/client';
import type { CreateLicenseInput, License, LicenseType } from '@/api/types';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { useServerPagination } from '@/lib/usePagination';
import { money } from '@/lib/money';
import { formatDateOnly } from '@/lib/utils';
import { CalmDrawer, CalmModal } from './CalmDialog';

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'JPY', 'AUD', 'SGD', 'AED'];
const TYPES: LicenseType[] = ['SUBSCRIPTION', 'PERPETUAL', 'OPEN_SOURCE'];
type Tab = 'all' | 'expiring' | 'expired';

const fmtMoney = (n: number | null | undefined, cur: string) =>
  n == null ? '—' : money(n, cur);

function daysLeft(d: string | null): number | null {
  if (!d) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(`${d}T00:00:00`);
  return Math.round((exp.getTime() - today.getTime()) / 86_400_000);
}

function expiryPill(l: License): { label: string; cls: string } | null {
  const dl = daysLeft(l.expiry_date);
  if (dl == null) return null;
  if (!l.active) return { label: 'Inactive', cls: 'neutral' };
  if (dl < 0) return { label: `${-dl}d expired`, cls: 'bad' };
  if (dl === 0) return { label: 'expires today', cls: 'bad' };
  if (dl <= 30) return { label: `${dl}d left`, cls: 'bad' };
  if (dl <= 90) return { label: `${dl}d left`, cls: 'risk' };
  return { label: `${dl}d left`, cls: 'ok' };
}

const typeLabel = (t: LicenseType) =>
  t === 'OPEN_SOURCE' ? 'Open source' : t === 'PERPETUAL' ? 'Perpetual' : 'Subscription';

export default function CalmLicenses() {
  const isAdmin = getCachedUser()?.role === 'ADMIN';
  const [params, setParams] = useSearchParams();
  const tab: Tab = (['all', 'expiring', 'expired'] as const).includes(params.get('tab') as Tab)
    ? (params.get('tab') as Tab)
    : 'all';
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<License | null>(null);
  const [selected, setSelected] = useState<License | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const qc = useQueryClient();
  const { page, pageSize, setPage, reset, offset } = useServerPagination(20);

  const all = useQuery({ queryKey: ['licenses', 'summary'], queryFn: () => getLicenses({ limit: 500 }) });
  const pageQ = useQuery({
    queryKey: ['licenses', 'page', tab, page, pageSize],
    queryFn: () => getLicenses({ scope: tab === 'all' ? undefined : tab, limit: pageSize, offset }),
  });
  const alerts = useQuery({ queryKey: ['licenses', 'alerts'], queryFn: () => getLicenseAlerts() });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['licenses'] });
    void qc.invalidateQueries({ queryKey: ['metrics'] });
  };

  const del = useMutation({
    mutationFn: (id: string) => deleteLicense(id),
    onSuccess: () => { setConfirmDel(null); refresh(); },
  });

  const setTab = (t: Tab) => {
    const p = new URLSearchParams(params);
    p.set('tab', t);
    setParams(p, { replace: true });
    reset();
  };

  const allItems = all.data?.items ?? [];
  const totalSeats = useMemo(() => allItems.reduce((a, l) => a + l.seats_total, 0), [allItems]);
  const usedSeats = useMemo(() => allItems.reduce((a, l) => a + l.seats_used, 0), [allItems]);
  const utilPct = totalSeats > 0 ? Math.round((usedSeats / totalSeats) * 100) : 0;
  // Wasted cost grouped per currency — never summed across codes as INR.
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
  const expiringCount = alerts.data?.expiring_90.length ?? 0;
  const expiredCount = alerts.data?.expired.length ?? 0;
  const list = pageQ.data?.items ?? [];
  const total = pageQ.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  const retryAll = () => { void pageQ.refetch(); void all.refetch(); void alerts.refetch(); };

  return (
    <div>
      <div className="calm-top">
        <div>
          <h1>Software Licenses</h1>
          <p>Seat register — track what you pay for vs what you use.</p>
        </div>
        {isAdmin && (
          <span style={{ marginLeft: 'auto' }}>
            <button type="button" className="calm-btn primary" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" /> Register License
            </button>
          </span>
        )}
      </div>

      <div className="calm-metrics" style={{ marginBottom: 16 }}>
        <div className="calm-metric">
          <div className="k">Utilization</div>
          <div className="v">{utilPct}%</div>
          <div className="d">{usedSeats}/{totalSeats} seats in use</div>
        </div>
        <div className="calm-metric">
          <div className="k">Wasted spend / yr</div>
          <div className="v" style={{ fontSize: 22 }}>{wastedText}</div>
          <div className="d">unused seats × cost</div>
        </div>
        <button type="button" className="calm-metric" onClick={() => setTab('expiring')} aria-label="Show expiring licenses" style={{ textAlign: 'left', background: 'none', font: 'inherit', cursor: 'pointer' }}>
          <div className="k">Expiry alerts</div>
          <div className="v">{expiredCount + expiringCount}</div>
          <div className="d">expired + ≤90 days</div>
        </button>
        <div className="calm-metric">
          <div className="k">Licenses</div>
          <div className="v">{allItems.length}</div>
          <div className="d">{totalSeats} seats purchased</div>
        </div>
      </div>
      {(all.data?.total ?? 0) > allItems.length && (
        <p className="calm-mut" style={{ fontSize: 12, marginBottom: 12 }}>
          Showing first 500 of {all.data!.total} licenses
        </p>
      )}

      <div className="calm-tabs" role="group" aria-label="License views" style={{ marginBottom: 14 }}>
        {([
          { id: 'all', label: 'All Licenses' },
          { id: 'expiring', label: `Expiring ≤90d (${expiringCount})` },
          { id: 'expired', label: `Expired (${expiredCount})` },
        ] as { id: Tab; label: string }[]).map((t) => (
          <button
            key={t.id}
            type="button"
            className={`calm-chip${tab === t.id ? ' on' : ''}`}
            aria-pressed={tab === t.id}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {del.isError && (
        <div role="alert" className="calm-alert" style={{ marginBottom: 12 }}>
          Couldn&apos;t delete license{del.error instanceof Error ? ` — ${del.error.message}` : ''}
          <button type="button" className="calm-btn" style={{ marginLeft: 10 }} onClick={() => del.reset()}>Dismiss</button>
        </div>
      )}

      {pageQ.isError ? (
        <div role="alert" className="calm-panel calm-empty">
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn&apos;t load licenses</p>
          <p style={{ margin: '6px 0 12px' }}>
            {pageQ.error instanceof Error ? pageQ.error.message : 'Something went wrong while fetching the license register.'}
          </p>
          <button type="button" className="calm-btn" onClick={retryAll}>Retry</button>
        </div>
      ) : !pageQ.isLoading && list.length === 0 ? (
        <div className="calm-panel calm-empty">
          <KeyRound className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>
            {tab === 'expired' ? 'No expired licenses' : tab === 'expiring' ? 'Nothing expiring soon' : 'No licenses registered yet'}
          </p>
          <p style={{ margin: '6px 0 12px' }}>
            {tab === 'expired'
              ? 'Every license is current — nothing has lapsed.'
              : tab === 'expiring'
                ? 'Nothing expires in the next 90 days. Renewals will surface here automatically.'
                : 'Register your first license to start tracking seats, cost, and renewals.'}
          </p>
          {tab === 'all' && isAdmin && (
            <button type="button" className="calm-btn primary" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" /> Register License
            </button>
          )}
        </div>
      ) : (
        <div className="calm-tblwrap">
          <div className="calm-tblscroll">
            <table className="calm-tbl" style={{ minWidth: 820 }}>
              <caption className="sr-only">Software licenses</caption>
              <thead>
                <tr>
                  <th scope="col">License</th><th scope="col">Type</th><th scope="col">Seats</th>
                  <th scope="col">Cost / seat</th><th scope="col">Expiry</th>
                  {isAdmin && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {pageQ.isLoading && [0, 1, 2].map((i) => (
                  <tr key={i}><td colSpan={isAdmin ? 6 : 5}><div className="calm-skel" style={{ width: '60%' }} /></td></tr>
                ))}
                {list.map((l) => {
                  const util = l.seats_total > 0 ? Math.min(100, Math.round((l.seats_used / l.seats_total) * 100)) : 0;
                  const pill = expiryPill(l);
                  const isConfirming = confirmDel === l.id;
                  return (
                    <tr
                      key={l.id}
                      tabIndex={0}
                      className={selected?.id === l.id ? 'sel' : undefined}
                      onClick={() => setSelected(l)}
                      onKeyDown={(e) => {
                        // Row keys only act on the row itself: keydown from an
                        // inner Edit/Delete/Confirm button bubbles here, and
                        // preventDefault() would cancel that button's
                        // activation and open the drawer instead.
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(l); }
                      }}
                    >
                      <td>
                        <span style={{ fontWeight: 550, color: 'var(--calm-ink)' }}>{l.name}</span>
                        {l.vendor && <span className="calm-mut" style={{ marginLeft: 8 }}>{l.vendor}</span>}
                        {!l.active && <span className="calm-pill neutral" style={{ marginLeft: 8 }}>Inactive</span>}
                      </td>
                      <td>{typeLabel(l.license_type)}</td>
                      <td>
                        <span className="calm-seats">
                          <span className="calm-bar" role="img" aria-label={`${l.seats_used} of ${l.seats_total} seats used`}>
                            <i style={{ width: `${util}%` }} />
                          </span>
                          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{l.seats_used}/{l.seats_total} · {util}%</span>
                        </span>
                      </td>
                      <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {fmtMoney(l.cost_per_seat, l.currency)}
                        {l.cost_per_seat != null && <span className="calm-mut"> /seat</span>}
                      </td>
                      <td>
                        {l.expiry_date ? <span>{formatDateOnly(l.expiry_date)}</span> : <span className="calm-mut">—</span>}
                        {pill && <span className={`calm-pill ${pill.cls}`} style={{ marginLeft: 8 }}>{pill.label}</span>}
                      </td>
                      {isAdmin && (
                        <td onClick={(e) => e.stopPropagation()}>
                          {isConfirming ? (
                            <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                              <span style={{ fontSize: 12 }}>Delete {l.name}?</span>
                              <button
                                type="button" className="calm-btn danger" style={{ minHeight: 32, padding: '4px 10px' }}
                                disabled={del.isPending} onClick={() => del.mutate(l.id)}
                              >
                                {del.isPending ? 'Deleting…' : 'Confirm'}
                              </button>
                              <button type="button" className="calm-btn" style={{ minHeight: 32, padding: '4px 10px' }} onClick={() => setConfirmDel(null)}>No</button>
                            </span>
                          ) : (
                            <span style={{ display: 'inline-flex', gap: 6 }}>
                              <button type="button" className="calm-iconbtn" aria-label={`Edit ${l.name}`} title="Edit" onClick={() => { setSelected(null); setEditing(l); }}>
                                <Pencil className="h-4 w-4" aria-hidden="true" />
                              </button>
                              <button type="button" className="calm-iconbtn" aria-label={`Delete ${l.name}`} title="Delete" onClick={() => setConfirmDel(l.id)}>
                                <Trash2 className="h-4 w-4" aria-hidden="true" />
                              </button>
                            </span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="calm-pager">
            <span>{total.toLocaleString()} licenses · page {page} of {pages}</span>
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
              <button type="button" className="calm-pgb" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
              <button type="button" className="calm-pgb" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
            </span>
          </div>
        </div>
      )}

      {selected && (
        <CalmLicenseDrawer
          license={selected}
          isAdmin={isAdmin}
          onClose={() => setSelected(null)}
          onChanged={refresh}
        />
      )}
      {(creating || editing) && (
        <CalmLicenseForm
          license={editing}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={() => { refresh(); }}
        />
      )}
    </div>
  );
}

function CalmLicenseDrawer({
  license: lic, isAdmin, onClose, onChanged,
}: {
  license: License; isAdmin: boolean; onClose: () => void; onChanged: () => void;
}) {
  const detail = useQuery({ queryKey: ['license', lic.id], queryFn: () => getLicenseDetail(lic.id) });
  const users = useQuery({ queryKey: ['users'], queryFn: () => listUsers({ limit: 500 }) });
  const qc = useQueryClient();
  const [assigning, setAssigning] = useState(false);
  const [pickUser, setPickUser] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['license', lic.id] });
    onChanged();
  };
  const assign = useMutation({
    mutationFn: (userId: string) => assignSeat(lic.id, userId),
    onSuccess: () => { setPickUser(''); setAssigning(false); invalidate(); },
  });
  const revoke = useMutation({
    mutationFn: (userId: string) => revokeSeat(lic.id, userId),
    onSuccess: () => { setConfirmRevoke(null); invalidate(); },
  });
  const pending = assign.isPending || revoke.isPending;
  const err = assign.error ?? revoke.error;

  const allocations = detail.data?.allocations ?? [];
  const userList = (Array.isArray(users.data) ? users.data : (users.data?.items ?? [])) as { id: string; name?: string | null; email: string; active?: boolean }[];
  const available = allocations.length < lic.seats_total;
  // #258 (R3-FE-08): backend requires an ACTIVE user for a seat —
  // inactive accounts must not be offered (already-allocated excluded too).
  const assignableUsers = userList.filter((u) => u.active !== false && !allocations.some((a) => a.user_id === u.id));
  const dl = daysLeft(lic.expiry_date);

  return (
    <CalmDrawer label={`License ${lic.name}`} closeLabel="Close license details" pending={pending} onClose={onClose}>
      <h2 style={{ fontSize: 19, fontWeight: 700, letterSpacing: '-0.02em' }}>{lic.name}</h2>
      <span className="calm-pill neutral" style={{ display: 'inline-block', marginTop: 6 }}>
        {typeLabel(lic.license_type)}{!lic.active ? ' · Inactive' : ''}
      </span>
      {err && (
        <div role="alert" className="calm-alert" style={{ marginTop: 14 }}>
          {err instanceof Error ? err.message : 'Something went wrong.'}
        </div>
      )}
      <div style={{ marginTop: 14 }}>
        <div className="calm-fact"><span className="fk">Vendor</span><span className="fv">{lic.vendor ?? '—'}</span></div>
        <div className="calm-fact"><span className="fk">Seats</span><span className="fv">{lic.seats_used}/{lic.seats_total} used</span></div>
        <div className="calm-fact"><span className="fk">Cost</span><span className="fv">{fmtMoney(lic.cost_per_seat, lic.currency)}{lic.cost_per_seat ? '/seat' : ''}</span></div>
        <div className="calm-fact"><span className="fk">Total cost</span><span className="fv">{fmtMoney(lic.cost_total, lic.currency)}</span></div>
        <div className="calm-fact">
          <span className="fk">Expires</span>
          <span className="fv">
            {lic.expiry_date ? `${formatDateOnly(lic.expiry_date)}${dl != null ? ` (${dl < 0 ? `${-dl}d ago` : `${dl}d left`})` : ''}` : '—'}
          </span>
        </div>
        {lic.renewal_cost != null && (
          <div className="calm-fact"><span className="fk">Renewal cost</span><span className="fv">{fmtMoney(lic.renewal_cost, lic.currency)}</span></div>
        )}
      </div>
      {lic.notes && <p style={{ fontSize: 13, color: 'var(--calm-body)', marginTop: 10 }}>{lic.notes}</p>}

      <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 20, marginBottom: 8 }}>Assigned seats</h3>
      {detail.isLoading && <p className="calm-mut" style={{ fontSize: 13 }}>Loading assigned seats…</p>}
      {detail.isError && (
        <div role="alert" style={{ fontSize: 13 }}>
          Couldn&apos;t load assigned seats.{' '}
          <button type="button" className="calm-btn" style={{ minHeight: 32 }} onClick={() => void detail.refetch()}>Retry</button>
        </div>
      )}
      {isAdmin && available && !assigning && (
        <button type="button" className="calm-btn primary" onClick={() => setAssigning(true)} disabled={pending} style={{ marginBottom: 10 }}>
          <UserPlus className="h-4 w-4" aria-hidden="true" /> Assign seat
        </button>
      )}
      {isAdmin && assigning && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
          <span style={{ flex: '1 1 160px', minWidth: 0 }}>
            <Select
              ariaLabel="User to assign"
              value={pickUser}
              onChange={setPickUser}
              disabled={assign.isPending}
              placeholder="Choose a user…"
              options={assignableUsers.map((u) => ({ value: u.id, label: `${u.name ?? u.email} (${u.email})` }))}
            />
          </span>
          <button
            type="button" className="calm-btn primary" disabled={!pickUser || assign.isPending}
            onClick={() => pickUser && assign.mutate(pickUser)}
          >
            {assign.isPending ? 'Assigning…' : 'Assign'}
          </button>
          <button type="button" className="calm-btn" disabled={assign.isPending} onClick={() => setAssigning(false)}>Cancel</button>
        </div>
      )}
      {!detail.isLoading && allocations.length === 0 && (
        <p className="calm-mut" style={{ fontSize: 13 }}>No seats assigned yet.</p>
      )}
      {allocations.map((a) => (
        <div key={a.id} className="calm-fact">
          <span className="fk" style={{ minWidth: 0 }}>
            <span style={{ color: 'var(--calm-ink)', fontWeight: 550 }}>{a.user_name ?? a.user_id}</span>
            <span className="calm-mut" style={{ display: 'block' }}>{a.user_email ?? ''}</span>
          </span>
          <span className="fv" style={{ flexShrink: 0 }}>
            {isAdmin && (confirmRevoke === a.user_id ? (
              <span style={{ display: 'inline-flex', gap: 6 }}>
                <button type="button" className="calm-btn danger" style={{ minHeight: 32, padding: '4px 10px' }} disabled={revoke.isPending} onClick={() => revoke.mutate(a.user_id)}>
                  {revoke.isPending ? 'Revoking…' : 'Confirm'}
                </button>
                <button type="button" className="calm-btn" style={{ minHeight: 32, padding: '4px 10px' }} onClick={() => setConfirmRevoke(null)}>No</button>
              </span>
            ) : (
              <button type="button" className="calm-btn danger" style={{ minHeight: 32, padding: '4px 10px' }} disabled={pending} onClick={() => setConfirmRevoke(a.user_id)}>
                <UserMinus className="h-4 w-4" aria-hidden="true" /> Revoke
              </button>
            ))}
          </span>
        </div>
      ))}
      {!available && allocations.length > 0 && (
        <p style={{ marginTop: 10, fontSize: 12, color: 'var(--calm-warn)', display: 'flex', gap: 6, alignItems: 'center' }}>
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          All {lic.seats_total} seats are assigned — reduce elsewhere or buy more.
        </p>
      )}
    </CalmDrawer>
  );
}

function CalmLicenseForm({
  license, onClose, onSaved,
}: {
  license: License | null; onClose: () => void; onSaved: () => void;
}) {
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
      const payload: CreateLicenseInput = {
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
    onSuccess: () => { onSaved(); onClose(); },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Failed to save'),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const errs: { name?: string; seats?: string } = {};
    if (!name.trim()) errs.name = 'Software name is required';
    if (!seats.trim()) {
      errs.seats = 'Seats is required';
    } else {
      const n = Number(seats);
      if (!Number.isInteger(n) || n < 0) errs.seats = 'Seats must be a whole number of 0 or more';
    }
    setErrors(errs);
    setErr('');
    if (errs.name) { document.getElementById('calm-license-name')?.focus(); return; }
    if (errs.seats) { document.getElementById('calm-license-seats')?.focus(); return; }
    save.mutate();
  };

  const num = (label: string, value: string, set: (v: string) => void, id?: string, placeholder?: string) => (
    <label className="calm-field">
      {label}
      <input
        id={id} className="calm-input" type="number" min={0} value={value} placeholder={placeholder}
        disabled={save.isPending} onChange={(ev) => set(ev.target.value)}
      />
    </label>
  );

  return (
    <CalmModal label={license ? 'Edit License' : 'Register License'} onClose={onClose} pending={save.isPending}>
      <form onSubmit={submit} style={{ display: 'grid', gap: 12 }} noValidate>
        <label className="calm-field" htmlFor="calm-license-name">
          Software name *
          <input
            id="calm-license-name" name="license-name" className="calm-input" value={name}
            aria-required="true" aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? 'calm-license-name-error' : undefined}
            disabled={save.isPending} placeholder="e.g. Microsoft 365 Business"
            onChange={(e) => { setName(e.target.value); if (errors.name) setErrors((er) => ({ ...er, name: undefined })); }}
          />
          {errors.name && <span id="calm-license-name-error" role="alert" className="calm-fielderr">{errors.name}</span>}
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
          <label className="calm-field">
            Vendor
            <input className="calm-input" value={vendor} disabled={save.isPending} onChange={(e) => setVendor(e.target.value)} placeholder="e.g. Microsoft" />
          </label>
          <span className="calm-field">
            Type
            <Select ariaLabel="License type" value={type} disabled={save.isPending} onChange={(v) => setType(v as LicenseType)} options={TYPES.map((t) => ({ value: t, label: typeLabel(t) }))} />
          </span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
          <label className="calm-field" htmlFor="calm-license-seats">
            Seats purchased *
            <input
              id="calm-license-seats" name="seats" className="calm-input" type="number" min={0} value={seats}
              aria-required="true" aria-invalid={Boolean(errors.seats)}
              aria-describedby={errors.seats ? 'calm-license-seats-error' : undefined}
              disabled={save.isPending}
              onChange={(e) => { setSeats(e.target.value); if (errors.seats) setErrors((er) => ({ ...er, seats: undefined })); }}
            />
            {errors.seats && <span id="calm-license-seats-error" role="alert" className="calm-fielderr">{errors.seats}</span>}
          </label>
          <span className="calm-field">
            Currency
            <Select ariaLabel="Currency" value={currency} disabled={save.isPending} onChange={setCurrency} options={CURRENCIES.map((c) => ({ value: c, label: c }))} />
          </span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
          {num('Cost / seat / yr', costPerSeat, setCostPerSeat, undefined, 'e.g. 6120')}
          {num('Total cost / yr', costTotal, setCostTotal, undefined, 'e.g. 153000')}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
          <label className="calm-field">
            Expiry date
            <DatePicker ariaLabel="Expiry date" value={expiry} disabled={save.isPending} onChange={setExpiry} />
          </label>
          {num('Renewal cost', renewal, setRenewal)}
        </div>
        <label className="calm-field">
          Notes
          <textarea className="calm-input" value={notes} disabled={save.isPending} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {err && <p role="alert" className="calm-fielderr">{err}</p>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="calm-btn" disabled={save.isPending} onClick={onClose}>Cancel</button>
          <button type="submit" className="calm-btn primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : license ? 'Save changes' : 'Register'}
          </button>
        </div>
      </form>
    </CalmModal>
  );
}
