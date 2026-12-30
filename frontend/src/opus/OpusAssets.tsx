import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  FileUp,
  KeyRound,
  Laptop,
  Monitor,
  Network,
  Package,
  Plus,
  Server,
  SlidersHorizontal,
  Tags,
  TriangleAlert,
  Trash2,
  UserCog,
  X,
} from 'lucide-react';
import {
  assignAsset,
  assetDocumentUrl,
  bulkAssignAssets,
  bulkDeleteAssets,
  bulkUpdateAssetStatus,
  createClaim,
  exportAssetsCsv,
  extendAssetWarranty,
  getAssetLifecycle,
  getCachedUser,
  getMasters,
  importAssetsCsv,
  listAssetDocuments,
  listAssetMoves,
  listAssets,
  listClaims,
  listLocations,
  listUsers,
  listVendors,
  updateAsset,
} from '@/api/client';
import type { ImportResult } from '@/api/client';
import { assetCategoryOptions, ASSET_STATUSES } from '@/api/types';
import type { Asset, AssetStatus, UpdateAssetInput } from '@/api/types';
import AddAssetForm from '@/components/AddAssetForm';
import DatePicker from '@/components/DatePicker';
import Select from '@/components/Select';
import { OpusDrawer, OpusModal } from '@/opus/OpusDialog';
import { Badge, Find, OpusCheckbox, OpusEmptyState, OpusPagination, OpusToast, Who, fmtDateGB, plural, useOpusToast } from '@/opus/ui';
import { money } from '@/opus/money';
import { allowedAssetStatuses, bulkAllowedAssetStatuses } from '@/lib/assetStatus';
import { pretty } from '@/lib/utils';
import { useClientPagination } from '@/lib/usePagination';
import { AnimatedNumber, Stagger, celebrate } from '@/motion';

/**
 * Opus Assets (F4, #450) — prototype "Who has what" grouped by holder,
 * driven by the glass views/Assets.tsx + AssetSpecModal parity contract:
 * same server filters (category/status/location/sort/order), search across
 * person + device, server total, CSV import/export, bulk status/assign/
 * delete (admin), add-asset dialog (shared AddAssetForm incl. invoice
 * mode), full detail drawer (edit incl. specs/vendor/location/dates,
 * assign/unassign, extend cover, retire, documents, moves, claims,
 * lifecycle), and `?open=` deep links (fetch-if-not-in-window).
 *
 * Deviation (stated): the registry loads as one bounded 500-row window
 * (server cap) with client search/pagination over it — glass paginates 20
 * server-side per page, which would fragment the holder groups. The
 * window bound is disclosed in the footer; narrowing filters shrinks it.
 */

const WINDOW_LIMIT = 500;
const PAGE_SIZE_OPTIONS = [20, 50, 100, 200, 500];

const STATUS_LABEL: Record<AssetStatus, string> = {
  IN_STOCK: 'In stock',
  ASSIGNED: 'In use',
  MAINTENANCE: 'In repair',
  RETIRED: 'Retired',
};

const SORT_OPTIONS = [
  { value: '', label: 'Default order' },
  { value: 'name:asc', label: 'Name ↑' },
  { value: 'name:desc', label: 'Name ↓' },
  { value: 'tag:asc', label: 'Tag ↑' },
  { value: 'tag:desc', label: 'Tag ↓' },
  { value: 'category:asc', label: 'Category ↑' },
  { value: 'category:desc', label: 'Category ↓' },
  { value: 'status:asc', label: 'Status ↑' },
  { value: 'status:desc', label: 'Status ↓' },
  { value: 'serial_number:asc', label: 'Serial ↑' },
  { value: 'serial_number:desc', label: 'Serial ↓' },
  { value: 'updated_at:asc', label: 'Updated ↑' },
  { value: 'updated_at:desc', label: 'Updated ↓' },
];

const DAY_MS = 86_400_000;

function warrantyDaysLeft(asset: Asset): number | null {
  if (!asset.warranty_expiry) return null;
  return Math.ceil((new Date(asset.warranty_expiry).getTime() - Date.now()) / DAY_MS);
}

/** Prototype coverOf: Expired / Ending soon (within 90 days) / Covered; no expiry → null. */
export function coverOf(asset: Asset): 'Covered' | 'Ending soon' | 'Expired' | null {
  const d = warrantyDaysLeft(asset);
  if (d === null) return null;
  if (d < 0) return 'Expired';
  if (d <= 90) return 'Ending soon';
  return 'Covered';
}

function fmtCost(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  return money(v);
}

function deprecBasis(asset: Asset): string {
  const base = asset.purchase_date ?? asset.expected_eol;
  if (!base) return 'Add a purchase date to track depreciation';
  return `3-year straight-line from ${fmtDateGB(base)}`;
}

function CategoryIcon({ category }: { category: string }) {
  const Icon =
    category === 'LAPTOP' ? Laptop
    : category === 'DESKTOP' || category === 'MONITOR' ? Monitor
    : category === 'SERVER' ? Server
    : category === 'NETWORK_DEVICE' ? Network
    : category === 'LICENSE' ? KeyRound
    : Package;
  return <Icon aria-hidden="true" className="op-asset-cat-icon" />;
}

/** Purchased → warranty → expected EOL bar (prototype LifeBar). */
export function LifeBar({ asset }: { asset: Asset }) {
  const toMs = (d: string | null) => (d ? new Date(d).getTime() : NaN);
  const from = toMs(asset.purchase_date ?? asset.warranty_expiry ?? asset.expected_eol);
  const today = Date.now();
  const to = Math.max(toMs(asset.expected_eol) || 0, toMs(asset.warranty_expiry) || 0, today, from);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  const pct = (ms: number) => `${Math.min(100, Math.max(0, ((ms - from) / (to - from)) * 100))}%`;
  const parts: string[] = [];
  if (asset.purchase_date) parts.push(`Bought ${fmtDateGB(asset.purchase_date)}`);
  if (asset.warranty_expiry) parts.push(`cover ends ${fmtDateGB(asset.warranty_expiry)}`);
  if (asset.expected_eol) parts.push(`replace by ${fmtDateGB(asset.expected_eol)}`);
  return (
    <div className="op-life" role="img" aria-label={parts.join(', ')}>
      <div className="op-life-track">
        {asset.warranty_expiry && (
          <i style={{ width: pct(toMs(asset.warranty_expiry)) }} />
        )}
        <b style={{ left: pct(today) }} />
      </div>
      <div className="op-life-ends">
        {asset.purchase_date && (
          <span>Bought<br />{fmtDateGB(asset.purchase_date)}</span>
        )}
        {asset.warranty_expiry && (
          <span>Cover ends<br />{fmtDateGB(asset.warranty_expiry)}</span>
        )}
        {asset.expected_eol && (
          <span>Replace by<br />{fmtDateGB(asset.expected_eol)}</span>
        )}
      </div>
    </div>
  );
}

interface AssetGroup {
  key: string;
  title: string;
  sub: string;
  person: string | null;
  items: Asset[];
}

/** Holder groups over the loaded window: per-person first (assigned and
 *  not retired), then In stock / In maintenance / Shared equipment /
 *  Retired — real ITMS statuses only, never invented ones. */
export function groupAssets(rows: Asset[]): AssetGroup[] {
  const byPerson = new Map<string, Asset[]>();
  const stock: Asset[] = [];
  const maintenance: Asset[] = [];
  const shared: Asset[] = [];
  const retired: Asset[] = [];
  for (const a of rows) {
    if (a.status === 'RETIRED') {
      retired.push(a);
    } else if (a.assigned_to_user_id) {
      const list = byPerson.get(a.assigned_user_name ?? a.assigned_to_user_id) ?? [];
      list.push(a);
      byPerson.set(a.assigned_user_name ?? a.assigned_to_user_id, list);
    } else if (a.status === 'MAINTENANCE') {
      maintenance.push(a);
    } else if (a.status === 'ASSIGNED') {
      shared.push(a);
    } else {
      stock.push(a);
    }
  }
  const groups: AssetGroup[] = [...byPerson.entries()]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([name, items]) => ({
      key: `person:${name}`,
      title: name,
      sub: `${items.length} device${items.length === 1 ? '' : 's'}`,
      person: name,
      items,
    }));
  if (stock.length) groups.push({ key: 'stock', title: 'In stock', sub: 'Ready to hand out', person: null, items: stock });
  if (maintenance.length) groups.push({ key: 'maintenance', title: 'In maintenance', sub: 'Away for repair', person: null, items: maintenance });
  if (shared.length) groups.push({ key: 'shared', title: 'Shared equipment', sub: 'In use, not assigned to a person', person: null, items: shared });
  if (retired.length) groups.push({ key: 'retired', title: 'Retired', sub: 'Out of service', person: null, items: retired });
  return groups;
}

function Fact({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="op-asset-fact">
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}

interface DrawerProps {
  asset: Asset;
  onClose: () => void;
  onToast?: (message: string) => void;
}

/** Asset detail drawer (glass AssetSpecModal parity, opus-styled). Exported
 *  for OpusWarranty (Plan replacement / row open). */
export function OpusAssetDrawer({ asset: assetProp, onClose, onToast }: DrawerProps) {
  const qc = useQueryClient();
  const isAdmin = getCachedUser()?.role === 'ADMIN';
  const [liveAsset, setLiveAsset] = useState<Asset>(assetProp);
  useEffect(() => {
    setLiveAsset(assetProp);
  }, [assetProp]);
  const asset = liveAsset;

  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<UpdateAssetInput>({});
  const [specRows, setSpecRows] = useState<Array<[string, string]>>([]);
  const [assignUserId, setAssignUserId] = useState('');
  const [assignSearch, setAssignSearch] = useState('');
  const [debouncedAssignSearch, setDebouncedAssignSearch] = useState('');
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [claimIssue, setClaimIssue] = useState('');
  const [claimVendor, setClaimVendor] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedAssignSearch(assignSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [assignSearch]);
  useEffect(() => {
    setClaimVendor('');
    setClaimIssue('');
    setConfirmRetire(false);
    setEditing(false);
  }, [asset.id]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['assets'] });
    qc.invalidateQueries({ queryKey: ['metrics'] });
    qc.invalidateQueries({ queryKey: ['alerts'] });
    qc.invalidateQueries({ queryKey: ['lifecycle'] });
    qc.invalidateQueries({ queryKey: ['cmdb'] });
  };
  const sync = (updated: Asset) => {
    if (updated && typeof updated.id === 'string') setLiveAsset(updated);
  };

  const saveM = useMutation({
    mutationFn: (input: UpdateAssetInput) => updateAsset(asset.id, input),
    onSuccess: (updated) => {
      sync(updated);
      refresh();
      setEditing(false);
      setForm({});
      setSpecRows([]);
      onToast?.(`Saved ${updated.asset_tag}`);
    },
  });
  const assignM = useMutation({
    mutationFn: (uid: string | null) => assignAsset(asset.id, uid),
    onSuccess: (updated) => {
      sync(updated);
      refresh();
      setAssignUserId('');
      setAssignSearch('');
      onToast?.(updated.assigned_to_user_id ? `${updated.asset_tag} assigned` : `${updated.asset_tag} unassigned`);
    },
  });
  const extendM = useMutation({
    mutationFn: () => extendAssetWarranty(asset.id),
    onSuccess: (updated) => {
      sync(updated);
      refresh();
      onToast?.(`Cover on ${updated.asset_tag} extended by a year`);
    },
  });
  const retireM = useMutation({
    mutationFn: () => updateAsset(asset.id, { status: 'RETIRED' }),
    onSuccess: (updated) => {
      sync(updated);
      refresh();
      setConfirmRetire(false);
      onToast?.(`${updated.asset_tag} retired`);
    },
  });

  const lifecycleQ = useQuery({ queryKey: ['lifecycle', asset.id], queryFn: () => getAssetLifecycle(asset.id) });
  const movesQ = useQuery({ queryKey: ['asset-moves', asset.id], queryFn: () => listAssetMoves(asset.id) });
  const docsQ = useQuery({ queryKey: ['asset-documents', asset.id], queryFn: () => listAssetDocuments(asset.id) });
  const claimsQ = useQuery({ queryKey: ['claims', 'asset', asset.id], queryFn: () => listClaims({ asset_id: asset.id }) });
  const vendorsQ = useQuery({ queryKey: ['vendors'], queryFn: () => listVendors() });
  const locationsQ = useQuery({ queryKey: ['locations'], queryFn: () => listLocations() });
  const mastersQ = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000, enabled: editing });
  const usersQ = useQuery({
    queryKey: ['users', 'asset-assign', debouncedAssignSearch],
    queryFn: () => listUsers({ limit: 500, search: debouncedAssignSearch || undefined }),
    enabled: isAdmin,
  });
  const addClaimM = useMutation({
    mutationFn: (input: { vendor_id: string; issue: string }) =>
      createClaim({ vendor_id: input.vendor_id, asset_id: asset.id, issue: input.issue, replacement: false }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['claims', 'asset', asset.id] });
      setClaimIssue('');
      onToast?.('Claim logged');
    },
  });

  const pending =
    saveM.isPending || assignM.isPending || extendM.isPending || retireM.isPending || addClaimM.isPending;
  const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

  const days = warrantyDaysLeft(asset);
  const cover = coverOf(asset);
  const specEntries = Object.entries(asset.specs ?? {});
  const editCategoryOptions = assetCategoryOptions(mastersQ.data?.asset_category);
  const currentCategory = form.category ?? asset.category;
  if (!editCategoryOptions.some((o) => o.value === currentCategory)) {
    editCategoryOptions.push({ value: currentCategory, label: currentCategory.replace(/_/g, ' ') });
  }
  const claimVendorId = claimVendor || asset.vendor_id || '';
  const canRetire = isAdmin && asset.status !== 'RETIRED' && allowedAssetStatuses(asset.status).includes('RETIRED');
  const retireBusy = retireM.isPending || assignM.isPending || saveM.isPending;

  const openEdit = () => {
    setForm({
      name: asset.name,
      category: asset.category,
      serial_number: asset.serial_number ?? undefined,
      status: asset.status,
      purchase_date: asset.purchase_date,
      warranty_expiry: asset.warranty_expiry,
      unit_cost: asset.unit_cost ?? undefined,
      expected_eol: asset.expected_eol,
      vendor_id: asset.vendor_id ?? undefined,
      location_id: asset.location_id ?? undefined,
    });
    setSpecRows(
      Object.entries(asset.specs ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v ?? '')]),
    );
    setEditing(true);
  };

  const setF = (patch: UpdateAssetInput) => setForm((f) => ({ ...f, ...patch }));

  return (
    <OpusDrawer label={asset.name} onClose={onClose} pending={pending}>
      <div className="op-asset-detail">
        <p className="op-asset-tagline">
          <span className="op-asset-tag">{asset.asset_tag}</span>
          <Badge v={STATUS_LABEL[asset.status]} />
          {cover && <Badge v={cover} />}
        </p>
        <p className="op-quiet">{asset.category.replace(/_/g, ' ')}</p>

        {!editing && (
          <>
            <LifeBar asset={asset} />
            {isAdmin && (
              <div className="op-asset-actions">
                {asset.status !== 'RETIRED' && (
                  <button
                    type="button"
                    className="op-btn primary"
                    disabled={extendM.isPending}
                    onClick={() => extendM.mutate()}
                  >
                    {extendM.isPending ? 'Extending…' : 'Extend cover 1 year'}
                  </button>
                )}
                {!editing && (
                  <button type="button" className="op-btn" disabled={pending} onClick={openEdit}>
                    Edit
                  </button>
                )}
                {canRetire && !confirmRetire && (
                  <button type="button" className="op-btn" disabled={retireBusy} onClick={() => setConfirmRetire(true)}>
                    Retire
                  </button>
                )}
              </div>
            )}
            {confirmRetire && (
              <div className="op-asset-confirm" role="group" aria-label={`Retire ${asset.asset_tag}?`}>
                <span>Retire {asset.asset_tag}? It leaves the active registry.</span>
                <span className="op-asset-confirm-btns">
                  <button type="button" className="op-btn primary" disabled={retireM.isPending} onClick={() => retireM.mutate()}>
                    {retireM.isPending ? 'Retiring…' : 'Yes, retire'}
                  </button>
                  <button type="button" className="op-btn" disabled={retireM.isPending} onClick={() => setConfirmRetire(false)}>
                    No
                  </button>
                </span>
              </div>
            )}
            {extendM.isError && (
              <p role="alert" className="op-dialog-error">
                {errText(extendM.error, 'Could not extend cover.')}
              </p>
            )}
            {retireM.isError && (
              <p role="alert" className="op-dialog-error">
                {errText(retireM.error, 'Could not retire asset.')}
              </p>
            )}

            <dl className="op-asset-facts">
              <Fact k="Serial number">{asset.serial_number ?? '—'}</Fact>
              <Fact k="Assigned to">{asset.assigned_user_name ?? 'Unassigned'}</Fact>
              <Fact k="Supplier">{asset.vendor_name ?? '—'}</Fact>
              <Fact k="Site / location">{asset.location_name ?? '—'}</Fact>
              <Fact k="Purchase price">{fmtCost(asset.unit_cost)}</Fact>
              <Fact k="Current value">
                {fmtCost(asset.current_value)}
                <span className="op-quiet"> · {deprecBasis(asset)}</span>
              </Fact>
              <Fact k="Cover">
                {fmtDateGB(asset.warranty_expiry)}
                {days !== null && (
                  <span className="op-quiet"> · {days < 0 ? `${plural(-days, 'day')} expired` : `${plural(days, 'day')} left`}</span>
                )}
              </Fact>
              <Fact k="Expected EOL">{asset.expected_eol ? fmtDateGB(asset.expected_eol) : '—'}</Fact>
            </dl>

            {isAdmin && (
              <section className="op-asset-part" aria-label="Assign">
                <h3>Assign</h3>
                <label className="op-field">
                  <span>Search users</span>
                  <input
                    name="asset-assign-search"
                    type="search"
                    className="op-asset-input"
                    value={assignSearch}
                    disabled={assignM.isPending}
                    onChange={(e) => {
                      setAssignSearch(e.target.value);
                      setAssignUserId('');
                    }}
                    placeholder="Search by name or email…"
                  />
                </label>
                <div className="op-asset-assignrow">
                  <Select
                    ariaLabel="Assignee"
                    disabled={assignM.isPending}
                    value={assignUserId}
                    onChange={setAssignUserId}
                    placeholder="Select user…"
                    options={(usersQ.data?.items ?? []).map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))}
                  />
                  <button
                    type="button"
                    className="op-btn primary"
                    disabled={assignM.isPending || !assignUserId || asset.status === 'RETIRED'}
                    title={asset.status === 'RETIRED' ? 'A retired asset can’t be assigned — restore it to In Stock first' : undefined}
                    onClick={() => assignM.mutate(assignUserId)}
                  >
                    {assignM.isPending ? 'Saving…' : asset.assigned_to_user_id ? 'Reassign' : 'Assign'}
                  </button>
                  <button
                    type="button"
                    className="op-btn"
                    disabled={assignM.isPending || !asset.assigned_to_user_id}
                    onClick={() => assignM.mutate(null)}
                  >
                    Unassign
                  </button>
                </div>
                {(usersQ.data?.total ?? 0) > (usersQ.data?.items.length ?? 0) && (
                  <p role="status" className="op-quiet">
                    Showing first {usersQ.data?.items.length} of {plural(usersQ.data?.total ?? 0, 'user')} — refine the search.
                  </p>
                )}
                {debouncedAssignSearch && !usersQ.isLoading && (usersQ.data?.items.length ?? 0) === 0 && (
                  <p role="status" className="op-quiet">No users match “{debouncedAssignSearch}”.</p>
                )}
                {assignM.isError && (
                  <p role="alert" className="op-dialog-error">
                    {errText(assignM.error, 'Assignment failed.')}
                  </p>
                )}
              </section>
            )}

            <section className="op-asset-part" aria-label="Specifications">
              <h3>Specifications</h3>
              {specEntries.length === 0 ? (
                <p className="op-quiet">No specifications recorded.</p>
              ) : (
                <dl className="op-asset-facts">
                  {specEntries.map(([k, v]) => (
                    <Fact key={k} k={k}>{pretty(v)}</Fact>
                  ))}
                </dl>
              )}
            </section>

            <section className="op-asset-part" aria-label="Documents">
              <h3>Documents</h3>
              {docsQ.isLoading ? (
                <p className="op-quiet">Loading documents…</p>
              ) : docsQ.isError ? (
                <p role="alert" className="op-dialog-error">
                  Failed to load documents{docsQ.error instanceof Error ? `: ${docsQ.error.message}` : '.'}
                </p>
              ) : (docsQ.data ?? []).length === 0 ? (
                <p className="op-quiet">No documents attached.</p>
              ) : (
                <ul className="op-asset-list">
                  {docsQ.data!.map((d) => (
                    <li key={d.id}>
                      <span className="op-asset-list-main">{d.filename}</span>
                      <span className="op-quiet">{fmtDateGB(d.created_at)}</span>
                      <a className="op-text-btn" href={assetDocumentUrl(asset.id, d.id)} download={d.filename}>
                        Download
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="op-asset-part" aria-label="Move history">
              <h3>Move history</h3>
              {movesQ.isError ? (
                <p role="alert" className="op-dialog-error">Couldn’t load move history.</p>
              ) : (movesQ.data ?? []).length === 0 ? (
                <p className="op-quiet">No moves recorded yet — change the location in Edit to log one.</p>
              ) : (
                <ul className="op-asset-list">
                  {movesQ.data!.map((m) => (
                    <li key={m.id}>
                      <span className="op-asset-list-main">
                        {m.from_location_name ?? '—'} <ArrowRight aria-hidden="true" className="op-asset-inline-icon" /> {m.to_location_name ?? '—'}
                        {m.note ? <span className="op-quiet"> · {m.note}</span> : null}
                        {m.actor_name ? <span className="op-quiet"> · {m.actor_name}</span> : null}
                      </span>
                      <span className="op-quiet">{fmtDateGB(m.created_at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="op-asset-part" aria-label="Vendor claims">
              <h3>Vendor claims</h3>
              {isAdmin && (
                <>
                  <div className="op-asset-assignrow">
                    <Select
                      ariaLabel="Claim vendor"
                      disabled={addClaimM.isPending}
                      value={claimVendorId}
                      onChange={setClaimVendor}
                      options={[{ value: '', label: 'Choose vendor' }, ...(vendorsQ.data ?? []).map((v) => ({ value: v.id, label: v.name }))]}
                    />
                    <label className="op-field op-asset-claimissue">
                      <span className="op-sr-only">Claim issue</span>
                      <input
                        name="claim-issue"
                        aria-label="Claim issue"
                        className="op-asset-input"
                        placeholder="Issue (e.g. RMA — power port dead)"
                        value={claimIssue}
                        disabled={addClaimM.isPending}
                        onChange={(e) => setClaimIssue(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="op-btn primary"
                      disabled={addClaimM.isPending || !claimVendorId || !claimIssue.trim()}
                      onClick={() => addClaimM.mutate({ vendor_id: claimVendorId, issue: claimIssue.trim() })}
                    >
                      {addClaimM.isPending ? 'Logging…' : 'Log claim'}
                    </button>
                  </div>
                  {vendorsQ.isError && (
                    <p role="alert" className="op-dialog-error">Couldn’t load vendors for claims.</p>
                  )}
                  {addClaimM.isError && (
                    <p role="alert" className="op-dialog-error">{errText(addClaimM.error, 'Failed to log the claim.')}</p>
                  )}
                </>
              )}
              {(claimsQ.data ?? []).length === 0 ? (
                <p className="op-quiet">No claims logged for this asset.</p>
              ) : (
                <ul className="op-asset-list">
                  {claimsQ.data!.map((c) => (
                    <li key={c.id}>
                      <span className="op-asset-list-main">
                        {c.issue}
                        <span className="op-quiet">
                          {' · '}{[c.vendor_name, c.ticket_number, c.outcome].filter(Boolean).join(' · ') || '—'}
                          {c.replacement ? ' · replacement' : ''}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="op-asset-part" aria-label="Lifecycle history">
              <h3>Lifecycle history</h3>
              {(lifecycleQ.data ?? []).length === 0 ? (
                <p className="op-quiet">No lifecycle transitions recorded yet.</p>
              ) : (
                <ul className="op-asset-list">
                  {lifecycleQ.data!.map((ev) => (
                    <li key={ev.id}>
                      <span className="op-asset-list-main">
                        {ev.from_status ? STATUS_LABEL[ev.from_status] : '—'} <ArrowRight aria-hidden="true" className="op-asset-inline-icon" /> {STATUS_LABEL[ev.to_status]}
                        {ev.note ? <span className="op-quiet"> · {ev.note}</span> : null}
                      </span>
                      <span className="op-quiet">{fmtDateGB(ev.created_at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}

        {editing && (
          <form
            className="op-asset-edit"
            onSubmit={(ev) => {
              ev.preventDefault();
              const specs: Record<string, string> = {};
              for (const [k, v] of specRows) {
                const key = k.trim();
                if (key) specs[key] = v.trim();
              }
              saveM.mutate({ ...form, specs });
            }}
          >
            <label className="op-field">
              <span>Name</span>
              <input name="name" className="op-asset-input" value={form.name ?? ''} disabled={saveM.isPending} onChange={(e) => setF({ name: e.target.value })} />
            </label>
            <div className="op-asset-editgrid">
              <label className="op-field">
                <span>Category</span>
                <Select disabled={saveM.isPending} value={form.category ?? asset.category} onChange={(v) => setF({ category: v })} options={editCategoryOptions} />
              </label>
              <label className="op-field">
                <span>Serial number</span>
                <input name="serial-number" className="op-asset-input" value={form.serial_number ?? ''} disabled={saveM.isPending} onChange={(e) => setF({ serial_number: e.target.value })} />
              </label>
              <label className="op-field">
                <span>Purchase date</span>
                <DatePicker name="purchase-date" ariaLabel="Purchase Date" value={form.purchase_date ?? ''} disabled={saveM.isPending} onChange={(v) => setF({ purchase_date: v || null })} />
              </label>
              <label className="op-field">
                <span>Warranty expiry</span>
                <DatePicker name="warranty-expiry" ariaLabel="Warranty Expiry" value={form.warranty_expiry ?? ''} disabled={saveM.isPending} onChange={(v) => setF({ warranty_expiry: v || null })} />
              </label>
              <label className="op-field">
                <span>Unit cost (₹)</span>
                <input name="unit-cost" type="number" min="0" step="0.01" className="op-asset-input" value={form.unit_cost ?? ''} disabled={saveM.isPending} onChange={(e) => setF({ unit_cost: e.target.value === '' ? null : Number(e.target.value) })} />
              </label>
              <label className="op-field">
                <span>Expected EOL</span>
                <DatePicker name="expected-eol" ariaLabel="Expected EOL" value={form.expected_eol ?? ''} disabled={saveM.isPending} onChange={(v) => setF({ expected_eol: v || null })} />
              </label>
            </div>
            <label className="op-field">
              <span>Status</span>
              <Select
                disabled={saveM.isPending}
                value={form.status ?? asset.status}
                onChange={(v) => setF({ status: v })}
                options={allowedAssetStatuses(asset.status).map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
              />
            </label>
            <p className="op-quiet">Allowed: In stock ↔ In use · → Maintenance · → Retired; Maintenance ↔ In stock/In use; Retired → In stock</p>
            <label className="op-field">
              <span>Vendor</span>
              <Select
                disabled={saveM.isPending}
                value={form.vendor_id ?? asset.vendor_id ?? ''}
                onChange={(v) => setF({ vendor_id: v || null })}
                options={[{ value: '', label: 'None' }, ...(vendorsQ.data ?? []).map((v) => ({ value: v.id, label: v.name }))]}
              />
            </label>
            <label className="op-field">
              <span>Location</span>
              <Select
                disabled={saveM.isPending}
                value={form.location_id ?? asset.location_id ?? ''}
                onChange={(v) => setF({ location_id: v || null })}
                options={[
                  { value: '', label: 'Unplaced' },
                  ...(locationsQ.data ?? []).map((l) => ({
                    value: l.id,
                    label: [l.site, l.building, l.floor, l.room].filter(Boolean).join(' / ') || l.id.slice(0, 8),
                  })),
                ]}
              />
            </label>
            <div>
              <span className="op-asset-fieldlabel">Specifications</span>
              <div className="op-asset-specrows">
                {specRows.map(([k, v], i) => (
                  <div key={i} className="op-asset-specrow">
                    <input name="spec-key" aria-label={`Specification key ${i + 1}`} className="op-asset-input" placeholder="Key (e.g. processor)" value={k} disabled={saveM.isPending} onChange={(e) => setSpecRows((rows) => rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
                    <input name="spec-value" aria-label={`Specification value ${i + 1}`} className="op-asset-input" placeholder="Value (e.g. Intel i7-13700H)" value={v} disabled={saveM.isPending} onChange={(e) => setSpecRows((rows) => rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
                    <button type="button" className="op-iconbtn" aria-label={`Remove spec ${k || i + 1}`} disabled={saveM.isPending} onClick={() => setSpecRows((rows) => rows.filter((_, j) => j !== i))}>
                      <X aria-hidden="true" />
                    </button>
                  </div>
                ))}
                <button type="button" className="op-btn" disabled={saveM.isPending} onClick={() => setSpecRows((rows) => [...rows, ['', '']])}>
                  <Plus aria-hidden="true" /> Add specification
                </button>
              </div>
            </div>
            {saveM.isError && (
              <p role="alert" className="op-dialog-error">
                {errText(saveM.error, 'Update failed.')}
              </p>
            )}
            <div className="op-dialog-actions">
              <button type="button" className="op-btn" disabled={saveM.isPending} onClick={() => { setEditing(false); setForm({}); setSpecRows([]); }}>
                Cancel
              </button>
              <button type="submit" className="op-btn primary" disabled={saveM.isPending}>
                {saveM.isPending ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </form>
        )}
      </div>
    </OpusDrawer>
  );
}

type BulkAction = 'status' | 'assign' | 'delete' | null;

/** ≤640px branch (same matchMedia pattern as OpusTickets): the filter
 *  selects move behind a Filters sheet instead of stacking in the toolbar. */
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

export default function OpusAssets() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { toast, show: showToast, dismiss } = useOpusToast();
  const isAdmin = getCachedUser()?.role === 'ADMIN';

  const search = params.get('search') ?? '';
  const category = params.get('category') ?? '';
  const status = params.get('status') ?? '';
  const location = params.get('location') ?? '';
  const sort = params.get('sort') ?? null;
  const order = (params.get('order') as 'asc' | 'desc' | null) ?? null;
  const openParam = params.get('open');

  const [searchInput, setSearchInput] = useState(search);
  const mobile = useIsMobile();
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => {
    setSearchInput(search);
  }, [search]);
  useEffect(() => {
    if (searchInput === search) return;
    const t = setTimeout(() => {
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        if (searchInput) next.set('search', searchInput);
        else next.delete('search');
        return next;
      }, { replace: true });
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput, search, setParams]);

  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('open'));
  useEffect(() => {
    setSelectedId(openParam);
  }, [openParam]);
  const selectAsset = (id: string | null) => {
    setSelectedId(id);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id) next.set('open', id);
      else next.delete('open');
      return next;
    }, { replace: true });
  };

  const baseFilters = {
    category: category || undefined,
    status: status || undefined,
    location_id: location || undefined,
    sort: sort ?? undefined,
    order: order ?? undefined,
  };
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['assets', 'opus-window', baseFilters],
    queryFn: () => listAssets({ ...baseFilters, limit: WINDOW_LIMIT }),
  });
  const windowRows = data?.items ?? [];
  const total = data?.total ?? 0;

  // Client search across person + device over the window (name, tag,
  // serial, assignee, location, category).
  const q = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!q) return windowRows;
    return windowRows.filter((a) =>
      [a.name, a.asset_tag, a.serial_number ?? '', a.assigned_user_name ?? '', a.location_name ?? '', a.category, a.vendor_name ?? '']
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }, [windowRows, q]);

  const [pageSize, setPageSizeState] = useState(200);
  const { page, setPage, pageRows, total: filteredTotal } = useClientPagination(filtered, pageSize);
  useEffect(() => {
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredTotal, search, category, status, location, sort, order]);
  const pageCount = Math.max(1, Math.ceil(filteredTotal / pageSize));

  // Deep-link fetch-if-not-in-window (no GET /assets/{id} endpoint exists;
  // the bounded unfiltered window is the fetch-record path).
  const loadedMatch = selectedId ? (windowRows.find((a) => a.id === selectedId) ?? null) : null;
  const openQ = useQuery({
    queryKey: ['asset-open', selectedId],
    queryFn: async () => {
      const res = await listAssets({ limit: WINDOW_LIMIT });
      return res.items.find((a) => a.id === selectedId) ?? null;
    },
    enabled: Boolean(selectedId && !loadedMatch),
    retry: false,
  });
  const selected = loadedMatch ?? openQ.data ?? null;
  const badOpen = Boolean(selectedId && !loadedMatch && !openQ.isPending && openQ.data === null && !openQ.isError);
  const openError = Boolean(selectedId && openQ.isError);

  const locationsQ = useQuery({ queryKey: ['locations'], queryFn: () => listLocations() });
  const mastersQ = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const categoryOptions = assetCategoryOptions(mastersQ.data?.asset_category);
  if (category && !categoryOptions.some((o) => o.value === category)) {
    categoryOptions.push({ value: category, label: category.replace(/_/g, ' ') });
  }

  const updateParam = (key: string, value: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    }, { replace: true });
  };
  const hasActiveFilters = Boolean(search || category || status || location);
  const clearFilters = () => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      ['search', 'category', 'status', 'location'].forEach((k) => next.delete(k));
      return next;
    }, { replace: true });
  };
  const sortValue = sort ? `${sort}:${order === 'desc' ? 'desc' : 'asc'}` : '';
  const onSortChange = (v: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (!v) {
        next.delete('sort');
        next.delete('order');
      } else {
        const [s, o] = v.split(':');
        next.set('sort', s);
        next.set('order', o);
      }
      return next;
    }, { replace: true });
  };

  // Bulk selection (admin)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<BulkAction>(null);
  const [bulkStatus, setBulkStatus] = useState('IN_STOCK');
  const [bulkUserId, setBulkUserId] = useState('');
  const [bulkUserSearch, setBulkUserSearch] = useState('');
  const [debouncedBulkUserSearch, setDebouncedBulkUserSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedBulkUserSearch(bulkUserSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [bulkUserSearch]);
  useEffect(() => {
    setSelectedIds(new Set());
  }, [search, category, status, location]);
  const bulkUsersQ = useQuery({
    queryKey: ['bulk-assign-users', debouncedBulkUserSearch],
    queryFn: () => listUsers({ limit: 500, search: debouncedBulkUserSearch || undefined }),
    enabled: bulkAction === 'assign',
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['assets'] });
    qc.invalidateQueries({ queryKey: ['metrics'] });
    qc.invalidateQueries({ queryKey: ['cmdb'] });
    qc.invalidateQueries({ queryKey: ['alerts'] });
  };
  const bulkStatusM = useMutation({
    mutationFn: ({ ids, status: s }: { ids: string[]; status: string }) => bulkUpdateAssetStatus(ids, s),
    onSuccess: () => {
      setBulkAction(null);
      setSelectedIds(new Set());
      refresh();
      showToast('Status updated');
    },
  });
  const bulkAssignM = useMutation({
    mutationFn: ({ ids, userId }: { ids: string[]; userId: string | null }) => bulkAssignAssets(ids, userId),
    onSuccess: () => {
      setBulkAction(null);
      setSelectedIds(new Set());
      refresh();
      showToast('Assignment updated');
    },
  });
  const bulkDeleteM = useMutation({
    mutationFn: (ids: string[]) => bulkDeleteAssets(ids),
    onSuccess: () => {
      setBulkAction(null);
      setSelectedIds(new Set());
      refresh();
      showToast('Assets deleted');
    },
  });
  const exportM = useMutation({
    mutationFn: (p: Parameters<typeof exportAssetsCsv>[0]) => exportAssetsCsv(p),
  });
  const onExport = () =>
    exportM.mutate({
      search: search || undefined,
      category: category || undefined,
      status: status || undefined,
      location_id: location || undefined,
      sort: sort ?? undefined,
      order: order ?? undefined,
    });

  // Import dialog
  const [importOpen, setImportOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const importM = useMutation({
    mutationFn: (csvText: string) => importAssetsCsv(csvText),
    onSuccess: (result) => {
      setImportResult(result);
      if (result.imported > 0) {
        refresh();
        showToast(`${result.imported} asset${result.imported === 1 ? '' : 's'} imported`);
      }
    },
  });
  const onDownloadTemplate = () => {
    const esc = (v: string) => (v.includes(',') || v.includes('"') ? `"${v.replace(/"/g, '""')}"` : v);
    const tpl = [
      ['name', 'category', 'serial_number', 'status', 'purchase_date', 'warranty_expiry', 'asset_tag', 'assigned_to', 'specs'].join(','),
      ['Dell Latitude 7420', 'LAPTOP', 'SN-DELL-001', 'IN_STOCK', '2026-01-15', '2029-01-15', '', 'admin@itms.local', esc(JSON.stringify({ cpu: 'i7-1185G7', ram: '16GB' }))].join(','),
      ['HP ProBook 450', 'DESKTOP', 'SN-HP-002', 'ASSIGNED', '2025-08-01', '2028-08-01', '', 'pratik@sonalapparels.in', ''].join(','),
    ].join('\n');
    const blob = new Blob([tpl], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'assets-template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const [addOpen, setAddOpen] = useState(false);
  const groups = useMemo(() => groupAssets(pageRows), [pageRows]);
  const truncated = total > windowRows.length;

  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const selectedAssets = windowRows.filter((a) => selectedIds.has(a.id));
  const bulkOptions =
    selectedAssets.length === selectedIds.size && selectedAssets.length > 0
      ? bulkAllowedAssetStatuses(selectedAssets.map((a) => a.status))
      : ASSET_STATUSES;

  const renderRow = (a: Asset) => {
    const cover = coverOf(a);
    return (
      <li key={a.id}>
        <div
          className="op-asset-row"
          role="button"
          tabIndex={0}
          aria-label={`${a.name}, ${a.asset_tag}`}
          onClick={() => selectAsset(a.id)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              selectAsset(a.id);
            }
          }}
        >
          {isAdmin && (
            <OpusCheckbox
              aria-label={`Select ${a.name} (${a.asset_tag})`}
              checked={selectedIds.has(a.id)}
              onClick={(e) => e.stopPropagation()}
              onChange={() => toggleSelected(a.id)}
            />
          )}
          <CategoryIcon category={a.category} />
          <span className="op-asset-row-main">
            <b>{a.name}</b>
            <small>
              {a.asset_tag}
              {a.serial_number ? ` · ${a.serial_number}` : ''}
            </small>
          </span>
          {cover && cover !== 'Covered' && a.status !== 'RETIRED' && <Badge v={cover} />}
        </div>
      </li>
    );
  };

  // Filter selects: inline on desktop, behind the Filters drawer on
  // mobile (one copy in the DOM at a time — Tickets pattern).
  const filterFieldCount = [category, status, location, sortValue].filter(Boolean).length;
  const filterFields = (
    <>
      <Select ariaLabel="Category" value={category} onChange={(v) => updateParam('category', v)} options={[{ value: '', label: 'All Categories' }, ...categoryOptions]} />
      <Select ariaLabel="Status" value={status} onChange={(v) => updateParam('status', v)} options={[{ value: '', label: 'All Statuses' }, ...ASSET_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))]} />
      <Select
        ariaLabel="Location"
        value={location}
        onChange={(v) => updateParam('location', v)}
        options={[{ value: '', label: 'All Locations' }, ...(locationsQ.data ?? []).map((l) => ({ value: l.id, label: [l.site, l.building, l.floor, l.room].filter(Boolean).join(' / ') || '—' }))]}
      />
      <Select ariaLabel="Sort assets" value={sortValue} onChange={onSortChange} options={SORT_OPTIONS} />
    </>
  );

  return (
    <div className="op-assets">
      <header className="op-page-head">
        <div>
          <h1>Who has what</h1>
          <p>{total.toLocaleString()} asset{total === 1 ? '' : 's'} in the registry</p>
        </div>
        <div className="op-head-tools">
          {isAdmin && (
            <button
              type="button"
              className="op-btn"
              onClick={() => {
                setImportOpen(true);
                setImportFile(null);
                setImportResult(null);
              }}
            >
              <FileUp aria-hidden="true" /> Import
            </button>
          )}
          <button type="button" className="op-btn" disabled={exportM.isPending} onClick={onExport}>
            <Download aria-hidden="true" /> {exportM.isPending ? 'Exporting…' : 'Export'}
          </button>
          {isAdmin && (
            <button type="button" className="op-btn primary" onClick={() => setAddOpen(true)}>
              <Plus aria-hidden="true" /> Add asset
            </button>
          )}
        </div>
      </header>

      {exportM.isError && (
        <div role="alert" className="op-asset-panel">
          <p className="op-asset-panel-title">Couldn’t export assets</p>
          <p className="op-quiet">{exportM.error instanceof Error ? exportM.error.message : 'Something went wrong while generating the CSV export.'}</p>
        </div>
      )}

      {(badOpen || openError) && (
        <div role="alert" className="op-asset-panel">
          <p className="op-asset-panel-title">Couldn’t open that asset</p>
          <p className="op-quiet">
            {openError ? 'The asset could not be loaded.' : 'No asset with that id was found in the registry window.'}
          </p>
          <button type="button" className="op-btn" onClick={() => selectAsset(null)}>Dismiss</button>
        </div>
      )}

      <div className="op-asset-filters">
        <Find label="Find a person or device" value={searchInput} onChange={setSearchInput} />
        {!mobile && filterFields}
        {mobile && (
          <button
            type="button"
            className="op-btn"
            aria-haspopup="dialog"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen(true)}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            Filters{filterFieldCount > 0 ? ` (${filterFieldCount})` : ''}
          </button>
        )}
      </div>

      {mobile && filtersOpen && (
        <OpusDrawer label="Filters" onClose={() => setFiltersOpen(false)}>
          <div className="op-asset-filter-sheet">
            {filterFields}
            {hasActiveFilters && (
              <button type="button" className="op-btn" onClick={clearFilters}>Clear all</button>
            )}
            <button type="button" className="op-btn primary" onClick={() => setFiltersOpen(false)}>
              Done
            </button>
          </div>
        </OpusDrawer>
      )}

      {isAdmin && selectedIds.size > 0 && (
        // mo-sheet: the shared in-place entrance (transform/opacity only,
        // full mode). The bar mounts only as the direct result of the
        // user's selection, so the slide itself adds no layout shift —
        // geometry does not animate, only the transform does.
        <div className="op-asset-bulkbar mo-sheet" role="region" aria-label="Bulk actions">
          <span><AnimatedNumber value={selectedIds.size} /> selected</span>
          <button type="button" className="op-btn" onClick={() => { setBulkStatus('IN_STOCK'); setBulkAction('status'); }}>
            <Tags aria-hidden="true" /> Status…
          </button>
          <button type="button" className="op-btn" onClick={() => { setBulkUserId(''); setBulkUserSearch(''); setBulkAction('assign'); }}>
            <UserCog aria-hidden="true" /> Assign…
          </button>
          <button type="button" className="op-btn" onClick={() => setBulkAction('delete')}>
            <Trash2 aria-hidden="true" /> Delete…
          </button>
          <button type="button" className="op-btn" disabled={exportM.isPending} onClick={() => exportM.mutate({ ids: [...selectedIds] })}>
            <Download aria-hidden="true" /> Export CSV
          </button>
          <button type="button" className="op-iconbtn" aria-label="Clear selection" onClick={() => setSelectedIds(new Set())}>
            <X aria-hidden="true" />
          </button>
        </div>
      )}

      {isError ? (
        <div role="alert" className="op-asset-panel">
          <p className="op-asset-panel-title">Couldn’t load assets</p>
          <p className="op-quiet">{error instanceof Error ? error.message : 'Something went wrong while fetching the asset list.'}</p>
          <button type="button" className="op-btn" onClick={() => void refetch()}>Retry</button>
        </div>
      ) : isLoading ? (
        <p className="op-empty" role="status">Loading assets…</p>
      ) : filteredTotal === 0 ? (
        windowRows.length === 0 && !hasActiveFilters ? (
          <OpusEmptyState
            icon={Package}
            title="No assets in the registry yet"
            description="Assets will appear here once IT registers them."
            action={
              isAdmin ? (
                <button type="button" className="op-btn primary" onClick={() => setAddOpen(true)}>
                  <Plus aria-hidden="true" /> Add asset
                </button>
              ) : undefined
            }
          />
        ) : (
          <OpusEmptyState
            icon={Package}
            title={hasActiveFilters || q ? `No person or device matches “${searchInput}”` : 'No assets found'}
            description="Try a different search or clear the filters."
            onClear={clearFilters}
          />
        )
      ) : (
        <>
          {/* Holder groups stagger in capped at 12 items (Stagger's own
              cap); sections keep their keys across background refetches,
              so entrances never replay for already-shown holders. */}
          <Stagger className="op-holders">
            {groups.map((g) => (
              <section key={g.key} className="op-holder" aria-label={g.title}>
                <h2>
                  {g.person ? <Who name={g.person} /> : g.title}
                  <small>{g.person ? g.sub : `${g.items.length} · ${g.sub}`}</small>
                </h2>
                <ul>{g.items.map(renderRow)}</ul>
              </section>
            ))}
          </Stagger>

          <OpusPagination
            page={page}
            totalPages={pageCount}
            onPageChange={(p) => setPage(p)}
            summary={<>Showing {filteredTotal === 0 ? 0 : (page - 1) * pageSize + 1}–{Math.min(page * pageSize, filteredTotal)} of {filteredTotal.toLocaleString()} matching{q ? ' (searched in the loaded window)' : ''}</>}
            pageSize={pageSize}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            onPageSizeChange={(n) => { setPageSizeState(n); setPage(1); }}
          />
          {truncated && (
            <p role="status" className="op-quiet">
              Showing the first {windowRows.length} of {plural(total, 'asset')} matching the filters — narrow the filters to see the rest.
            </p>
          )}
        </>
      )}

      {selected && (
        <OpusAssetDrawer
          key={selected.id}
          asset={selected}
          onClose={() => selectAsset(null)}
          onToast={(m) => showToast(m)}
        />
      )}

      {addOpen && (
        <OpusModal label="Add Asset" onClose={() => setAddOpen(false)}>
          <AddAssetForm
            onDone={() => {
              setAddOpen(false);
              refresh();
              celebrate({ kind: 'check' });
              showToast('Asset added');
            }}
          />
        </OpusModal>
      )}

      {importOpen && (
        <OpusModal label="Import assets (CSV)" onClose={() => setImportOpen(false)} pending={importM.isPending}>
          <div className="op-asset-import">
            <p className="op-quiet">
              Upload a CSV with columns <code>name, category, serial_number</code> (required) plus optional{' '}
              <code>status, purchase_date, warranty_expiry, asset_tag, assigned_to, specs</code>. Valid rows are imported; invalid rows are reported per line.
            </p>
            <button type="button" className="op-text-btn" onClick={onDownloadTemplate}>
              <Download aria-hidden="true" /> Download template CSV
            </button>
            <input
              ref={fileRef}
              name="import-file"
              type="file"
              accept=".csv,text/csv"
              aria-label="Import assets CSV"
              className="op-asset-fileinput"
              onChange={(e) => {
                setImportFile(e.target.files?.[0] ?? null);
                setImportResult(null);
              }}
            />
            {importFile && <p className="op-quiet">Selected: {importFile.name} ({(importFile.size / 1024).toFixed(1)} KB)</p>}
            <div className="op-dialog-actions">
              <button type="button" className="op-btn" disabled={importM.isPending} onClick={() => setImportOpen(false)}>Cancel</button>
              <button
                type="button"
                className="op-btn primary"
                disabled={!importFile || importM.isPending}
                onClick={async () => {
                  if (!importFile) return;
                  importM.mutate(await importFile.text());
                }}
              >
                <FileUp aria-hidden="true" /> {importM.isPending ? 'Importing…' : `Import ${importFile ? importFile.name : 'CSV'}`}
              </button>
            </div>
            {importM.isError && (
              <p role="alert" className="op-dialog-error">{importM.error instanceof Error ? importM.error.message : 'Import failed.'}</p>
            )}
            {importResult && (
              <div className="op-asset-import-result">
                <p role="status">
                  <CheckCircle2 aria-hidden="true" /> {importResult.imported} asset{importResult.imported === 1 ? '' : 's'} imported
                  {importResult.failed.length > 0 && `, ${importResult.failed.length} row${importResult.failed.length === 1 ? '' : 's'} failed`}
                </p>
                {importResult.failed.map((f) => (
                  <p key={f.row} className="op-asset-import-fail">
                    <TriangleAlert aria-hidden="true" /> Row {f.row} — {f.error}
                    {Object.keys(f.data).length > 0 && (
                      <span className="op-quiet"> · {Object.entries(f.data).map(([k, v]) => `${k}: ${v}`).join(' · ')}</span>
                    )}
                  </p>
                ))}
              </div>
            )}
          </div>
        </OpusModal>
      )}

      {bulkAction === 'status' && (
        <OpusModal label={`Set status for ${selectedIds.size} asset${selectedIds.size === 1 ? '' : 's'}`} onClose={() => setBulkAction(null)} pending={bulkStatusM.isPending}>
          <div className="op-asset-bulkform">
            <Select ariaLabel="Bulk status" className="op-asset-fullselect" value={bulkStatus} onChange={setBulkStatus} options={bulkOptions.map((s) => ({ value: s, label: STATUS_LABEL[s] }))} />
            <button type="button" className="op-btn primary" disabled={bulkStatusM.isPending} onClick={() => bulkStatusM.mutate({ ids: [...selectedIds], status: bulkStatus })}>
              {bulkStatusM.isPending ? 'Updating…' : 'Update status'}
            </button>
            {bulkStatusM.isError && <p role="alert" className="op-dialog-error">{bulkStatusM.error instanceof Error ? bulkStatusM.error.message : 'Update failed.'}</p>}
          </div>
        </OpusModal>
      )}

      {bulkAction === 'assign' && (
        <OpusModal label={`Assign ${selectedIds.size} asset${selectedIds.size === 1 ? '' : 's'}`} onClose={() => setBulkAction(null)} pending={bulkAssignM.isPending}>
          <div className="op-asset-bulkform">
            <label className="op-field">
              <span>Search users</span>
              <input
                id="bulk-assign-user-search"
                name="bulk-assign-user-search"
                type="search"
                className="op-asset-input"
                value={bulkUserSearch}
                disabled={bulkAssignM.isPending}
                onChange={(e) => {
                  setBulkUserSearch(e.target.value);
                  setBulkUserId('');
                }}
                placeholder="Search by name or email…"
              />
            </label>
            <div className="op-asset-assignrow">
              <Select
                ariaLabel="Bulk assignee"
                disabled={bulkAssignM.isPending}
                value={bulkUserId}
                onChange={setBulkUserId}
                placeholder="Select user…"
                options={(bulkUsersQ.data?.items ?? []).map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))}
              />
              <button type="button" className="op-btn" disabled={bulkAssignM.isPending} onClick={() => bulkAssignM.mutate({ ids: [...selectedIds], userId: null })}>
                Unassign
              </button>
            </div>
            {(bulkUsersQ.data?.total ?? 0) > (bulkUsersQ.data?.items.length ?? 0) && (
              <p role="status" className="op-quiet">
                Showing first {bulkUsersQ.data?.items.length} of {plural(bulkUsersQ.data?.total ?? 0, 'user')} — refine the search to narrow the list.
              </p>
            )}
            {debouncedBulkUserSearch && !bulkUsersQ.isLoading && (bulkUsersQ.data?.items.length ?? 0) === 0 && (
              <p role="status" className="op-quiet">No users match “{debouncedBulkUserSearch}”.</p>
            )}
            <button type="button" className="op-btn primary" disabled={!bulkUserId || bulkAssignM.isPending} onClick={() => bulkAssignM.mutate({ ids: [...selectedIds], userId: bulkUserId || null })}>
              {bulkAssignM.isPending ? 'Assigning…' : 'Assign to user'}
            </button>
            {bulkAssignM.isError && <p role="alert" className="op-dialog-error">{bulkAssignM.error instanceof Error ? bulkAssignM.error.message : 'Assignment failed.'}</p>}
          </div>
        </OpusModal>
      )}

      {bulkAction === 'delete' && (
        <OpusModal label={`Delete ${selectedIds.size} asset${selectedIds.size === 1 ? '' : 's'}?`} onClose={() => setBulkAction(null)} pending={bulkDeleteM.isPending}>
          <div className="op-asset-bulkform">
            <p className="op-quiet">
              This permanently removes {selectedIds.size} asset{selectedIds.size === 1 ? '' : 's'} from the registry. Tickets keep their history (asset link cleared); CMDB relationships are removed. This cannot be undone.
            </p>
            <div className="op-dialog-actions">
              <button type="button" className="op-btn" disabled={bulkDeleteM.isPending} onClick={() => setBulkAction(null)}>Cancel</button>
              <button type="button" className="op-btn primary" disabled={bulkDeleteM.isPending} onClick={() => bulkDeleteM.mutate([...selectedIds])}>
                {bulkDeleteM.isPending ? 'Deleting…' : 'Delete'}
              </button>
            </div>
            {bulkDeleteM.isError && <p role="alert" className="op-dialog-error">{bulkDeleteM.error instanceof Error ? bulkDeleteM.error.message : 'Delete failed.'}</p>}
          </div>
        </OpusModal>
      )}

      <OpusToast toast={toast} onDismiss={dismiss} />
    </div>
  );
}
