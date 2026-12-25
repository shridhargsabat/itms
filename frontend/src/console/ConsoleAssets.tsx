import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Download, FileUp, PackageSearch, Search, X } from 'lucide-react';
import {
  assignAsset, assetDocumentUrl, bulkDeleteAssets, exportAssetsCsv, getCachedUser, getMasters, importAssetsCsv,
  listAssetDocuments, listAssets, listLocations, listUsers, updateAsset,
} from '@/api/client';
import type { ImportResult } from '@/api/client';
import { assetCategoryOptions, ASSET_STATUSES } from '@/api/types';
import type { Asset, UpdateAssetInput } from '@/api/types';
import AddAssetButton from '@/components/AddAssetButton';
import Select from '@/components/Select';
import { formatDateOnly } from '@/lib/utils';
import { allowedAssetStatuses } from '@/lib/assetStatus';

const PAGE_SIZE = 20;

/** Mirror of the glass AssetSpecModal focus-trap selector (#340). */
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function statusPill(s: string): { label: string; cls: string } {
  const label = s.replace(/_/g, ' ');
  if (s === 'ASSIGNED') return { label, cls: 'ok' };
  if (s === 'MAINTENANCE') return { label, cls: 'risk' };
  if (s === 'RETIRED') return { label, cls: 'neutral' };
  return { label, cls: 'neutral' };
}

/** Console asset detail drawer: facts + docs + admin assign/edit/spec/delete (same API fns as glass AssetSpecModal). */
function ConsoleAssetDrawer({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const qc = useQueryClient();
  const isAdmin = getCachedUser()?.role === 'ADMIN';
  const [assignUserId, setAssignUserId] = useState(asset.assigned_to_user_id ?? '');
  const [form, setForm] = useState({ name: asset.name, status: asset.status, category: asset.category, serial_number: asset.serial_number ?? '' });
  const [specKey, setSpecKey] = useState('');
  const [specVal, setSpecVal] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  // #342-class guard: while any mutation is pending, dismissal (Escape,
  // scrim, X) is blocked so a save can't be orphaned by closing mid-flight.
  const pendingRef = useRef(false);

  useEffect(() => {
    setAssignUserId(asset.assigned_to_user_id ?? '');
    setForm({ name: asset.name, status: asset.status, category: asset.category, serial_number: asset.serial_number ?? '' });
    setConfirmDelete(false);
  }, [asset.id, asset.assigned_to_user_id, asset.name, asset.status, asset.category, asset.serial_number]);

  // Focus trap + restore (#340 pattern): initial focus lands inside the
  // drawer, Tab cycles within it (unless a Select listbox owns the keys),
  // and closing returns focus to the row that opened it. Escape respects
  // the pending guard above.
  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = drawerRef.current;
    if (container && !document.querySelector('[role="listbox"]')) {
      (container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? container).focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!pendingRef.current) onClose();
        return;
      }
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
  }, [onClose]);

  // #254 (R3-FE-04): searchable assignee picker (server `search` + total)
  // instead of one capped, unsearchable page of users.
  const [assignSearch, setAssignSearch] = useState('');
  // #254 round 2: debounce the term ~300ms (house pattern) so typing does
  // not fire a server search per keystroke and collapse the options list.
  const [debouncedAssignSearch, setDebouncedAssignSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedAssignSearch(assignSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [assignSearch]);
  const assignSearchTerm = debouncedAssignSearch;
  const usersQ = useQuery({ queryKey: ['users', assignSearchTerm], queryFn: () => listUsers({ limit: 500, search: assignSearchTerm || undefined }), enabled: isAdmin });
  const docsQ = useQuery({ queryKey: ['asset-docs', asset.id], queryFn: () => listAssetDocuments(asset.id) });
  const mastersQ = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const categoryOptions = assetCategoryOptions(mastersQ.data?.asset_category);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['assets'] });
    qc.invalidateQueries({ queryKey: ['metrics'] });
    qc.invalidateQueries({ queryKey: ['cmdb'] });
  };
  const assignM = useMutation({
    mutationFn: () => assignAsset(asset.id, assignUserId || null),
    onSuccess: () => { refresh(); onClose(); },
  });
  const editM = useMutation({
    mutationFn: (input: UpdateAssetInput) => updateAsset(asset.id, input),
    onSuccess: () => { refresh(); onClose(); },
  });
  const deleteM = useMutation({
    mutationFn: () => bulkDeleteAssets([asset.id]),
    onSuccess: () => { refresh(); onClose(); },
  });
  const err = assignM.error ?? editM.error ?? deleteM.error;
  const pending = assignM.isPending || editM.isPending || deleteM.isPending;
  pendingRef.current = pending;
  const tryClose = () => { if (!pendingRef.current) onClose(); };

  const specs = Object.entries(asset.specs ?? {});
  const pill = statusPill(asset.status);

  return createPortal(
    <>
      <div className="con-drawer-scrim" onClick={tryClose} aria-hidden="true" />
      <div ref={drawerRef} role="dialog" aria-modal="true" aria-label={`Asset ${asset.asset_tag}`} className="con-drawer">
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="con-tag" style={{ fontSize: 13 }}>{asset.asset_tag}</div>
            <h2 style={{ fontSize: 19, fontWeight: 700, letterSpacing: '-0.02em', marginTop: 2 }}>{asset.name}</h2>
            <span className={`con-pill ${pill.cls}`} style={{ display: 'inline-block', marginTop: 6 }}>{pill.label}</span>
          </div>
          <button type="button" className="con-iconbtn" disabled={pending} onClick={tryClose} aria-label="Close asset details"><X className="h-5 w-5" aria-hidden="true" /></button>
        </div>

        {err && <div role="alert" className="con-alert" style={{ marginTop: 14 }}>{err instanceof Error ? err.message : 'Something went wrong.'}</div>}

        <div style={{ marginTop: 16 }}>
          <div className="con-fact"><span className="fk">Category</span><span className="fv">{asset.category.replace(/_/g, ' ')}</span></div>
          <div className="con-fact"><span className="fk">Serial</span><span className="fv con-mono">{asset.serial_number ?? '—'}</span></div>
          <div className="con-fact"><span className="fk">Assigned to</span><span className="fv">{asset.assigned_user_name ?? 'Unassigned'}</span></div>
          <div className="con-fact"><span className="fk">Location</span><span className="fv">{asset.location_name ?? '—'}</span></div>
          <div className="con-fact"><span className="fk">Vendor</span><span className="fv">{asset.vendor_name ?? '—'}</span></div>
          <div className="con-fact"><span className="fk">Purchased</span><span className="fv">{formatDateOnly(asset.purchase_date)}</span></div>
          <div className="con-fact"><span className="fk">Warranty expiry</span><span className="fv">{formatDateOnly(asset.warranty_expiry)}</span></div>
          <div className="con-fact"><span className="fk">Updated</span><span className="fv">{formatDateOnly(asset.updated_at)}</span></div>
        </div>

        <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 20, marginBottom: 6 }}>Specifications</h3>
        {specs.length === 0 ? <p className="con-mut" style={{ fontSize: 13 }}>No specs recorded.</p> : specs.map(([k, v]) => (
          <div key={k} className="con-fact"><span className="fk">{k}</span><span className="fv">{String(v)}</span></div>
        ))}

        <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 20, marginBottom: 6 }}>Documents</h3>
        {docsQ.isLoading && <p className="con-mut" style={{ fontSize: 13 }}>Loading documents…</p>}
        {docsQ.isError && <p className="con-mut" style={{ fontSize: 13 }}>Couldn&apos;t load documents.</p>}
        {!docsQ.isLoading && !docsQ.isError && (docsQ.data ?? []).length === 0 && <p className="con-mut" style={{ fontSize: 13 }}>No documents attached.</p>}
        {(docsQ.data ?? []).map((d) => (
          <div key={d.id} className="con-fact">
            <span className="fk" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.filename}</span>
            <span className="fv" style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexShrink: 0 }}>
              <span className="con-mut">{formatDateOnly(d.created_at)}</span>
              <a
                href={assetDocumentUrl(asset.id, d.id)}
                download={d.filename}
                style={{ color: 'var(--con-accent)', fontWeight: 600, textDecoration: 'none' }}
              >
                Download
              </a>
            </span>
          </div>
        ))}

        {isAdmin && (
          <>
            <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Assign</h3>
            <label className="con-field" style={{ marginBottom: 8 }}>Search users
              <input name="assign-user-search" type="search" className="con-input" value={assignSearch} disabled={assignM.isPending}
                onChange={(e) => { setAssignSearch(e.target.value); setAssignUserId(''); }} placeholder="Search by name or email…" />
            </label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Select
                  ariaLabel="Assignee"
                  disabled={assignM.isPending}
                  value={assignUserId}
                  onChange={setAssignUserId}
                  options={[
                    { value: '', label: 'Unassigned' },
                    ...(usersQ.data?.items ?? []).map((u) => ({ value: u.id, label: u.name ?? u.email })),
                  ]}
                />
              </div>
              <button type="button" className="con-btn primary" disabled={assignM.isPending || (asset.status === 'RETIRED' && Boolean(assignUserId))} onClick={() => assignM.mutate()}>
                {assignM.isPending ? 'Saving…' : 'Assign'}
              </button>
            </div>
            {(usersQ.data?.total ?? 0) > (usersQ.data?.items.length ?? 0) && (
              <p role="status" className="con-mut" style={{ fontSize: 12, marginTop: 6 }}>
                Showing first {usersQ.data?.items.length} of {usersQ.data?.total} users — refine the search to narrow the list.
              </p>
            )}
            {assignSearchTerm && (usersQ.data?.items.length ?? 0) === 0 && !usersQ.isLoading && (
              <p role="status" className="con-mut" style={{ fontSize: 12, marginTop: 6 }}>No users match “{assignSearchTerm}”.</p>
            )}

            <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Edit asset</h3>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                editM.mutate({ name: form.name, status: form.status as Asset['status'], category: form.category as Asset['category'], serial_number: form.serial_number || undefined });
              }}
              style={{ display: 'grid', gap: 8 }}
            >
              <label style={{ fontSize: 12, color: 'var(--con-muted)' }}>Name
                <input className="con-input" style={{ marginTop: 4 }} value={form.name} disabled={editM.isPending} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
              </label>
              <label style={{ fontSize: 12, color: 'var(--con-muted)' }}>Serial number
                <input className="con-input" style={{ marginTop: 4 }} value={form.serial_number} disabled={editM.isPending} onChange={(e) => setForm({ ...form, serial_number: e.target.value })} />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <span><span style={{ fontSize: 12, color: 'var(--con-muted)', display: 'block', marginBottom: 4 }}>Status</span>
                  <Select ariaLabel="Asset status" disabled={editM.isPending} value={form.status} onChange={(v) => setForm({ ...form, status: v as Asset['status'] })} options={allowedAssetStatuses(asset.status).map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))} />
                </span>
                <span><span style={{ fontSize: 12, color: 'var(--con-muted)', display: 'block', marginBottom: 4 }}>Category</span>
                  <Select ariaLabel="Asset category" disabled={editM.isPending} value={form.category} onChange={(v) => setForm({ ...form, category: v as Asset['category'] })} options={categoryOptions.length ? categoryOptions : [{ value: form.category, label: form.category.replace(/_/g, ' ') }]} />
                </span>
              </div>
              <button type="submit" className="con-btn primary" disabled={editM.isPending}>{editM.isPending ? 'Saving…' : 'Save changes'}</button>
            </form>

            <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Add specification</h3>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!specKey.trim()) return;
                editM.mutate({ specs: { ...(asset.specs ?? {}), [specKey.trim()]: specVal } });
              }}
              style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
            >
              <input className="con-input" style={{ flex: '1 1 120px', width: 'auto' }} placeholder="Key (e.g. RAM)" aria-label="Spec key" disabled={editM.isPending} value={specKey} onChange={(e) => setSpecKey(e.target.value)} />
              <input className="con-input" style={{ flex: '1 1 120px', width: 'auto' }} placeholder="Value (e.g. 16GB)" aria-label="Spec value" disabled={editM.isPending} value={specVal} onChange={(e) => setSpecVal(e.target.value)} />
              <button type="submit" className="con-btn" disabled={editM.isPending}>Add spec</button>
            </form>

            <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Danger zone</h3>
            {!confirmDelete ? (
              <button type="button" className="con-btn danger" onClick={() => setConfirmDelete(true)}>Delete asset</button>
            ) : (
              <div role="alert" className="con-alert">
                Delete {asset.asset_tag}? This cannot be undone.{' '}
                <span style={{ display: 'inline-flex', gap: 8, marginTop: 8 }}>
                  <button type="button" className="con-btn danger" disabled={deleteM.isPending} onClick={() => deleteM.mutate()}>{deleteM.isPending ? 'Deleting…' : 'Yes, delete'}</button>
                  <button type="button" className="con-btn" onClick={() => setConfirmDelete(false)}>Cancel</button>
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </>,
    document.body,
  );
}

export default function ConsoleAssets() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<Asset | null>(null);
  const [page, setPage] = useState(1);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isAdmin = getCachedUser()?.role === 'ADMIN';

  const search = params.get('search') ?? '';
  // Search input is local and debounced (~300ms) into the URL param so
  // typing doesn't fire a list query per keystroke.
  const [searchInput, setSearchInput] = useState(search);
  useEffect(() => { setSearchInput(search); }, [search]);
  useEffect(() => {
    if (searchInput === search) return;
    const t = setTimeout(() => {
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        if (searchInput) next.set('search', searchInput); else next.delete('search');
        return next;
      }, { replace: true });
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput, search, setParams]);
  const category = params.get('category') ?? '';
  const status = params.get('status') ?? '';
  const location = params.get('location') ?? '';
  const filters = {
    search: search || undefined, category: category || undefined, status: status || undefined,
    location_id: location || undefined,
  };

  const locationsQ = useQuery({ queryKey: ['locations'], queryFn: () => listLocations() });
  const mastersQ = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const categoryOptions = assetCategoryOptions(mastersQ.data?.asset_category);
  if (category && !categoryOptions.some((o) => o.value === category)) {
    categoryOptions.push({ value: category, label: category.replace(/_/g, ' ') });
  }

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['assets', filters, page],
    queryFn: () => listAssets({ ...filters, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
  });
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  useEffect(() => { setPage(1); }, [search, category, status, location]);

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };
  const hasFilters = Boolean(search || category || status || location);
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    ['search', 'category', 'status', 'location'].forEach((k) => next.delete(k));
    setParams(next, { replace: true });
  };

  const exportM = useMutation({ mutationFn: () => exportAssetsCsv({ ...filters }) });
  const importM = useMutation({
    mutationFn: (csv: string) => importAssetsCsv(csv),
    onSuccess: (r) => {
      setImportResult(r);
      if (r.imported > 0) {
        qc.invalidateQueries({ queryKey: ['assets'] });
        qc.invalidateQueries({ queryKey: ['metrics'] });
        qc.invalidateQueries({ queryKey: ['cmdb'] });
      }
    },
  });

  return (
    <div>
      <div className="con-top">
        <div>
          <h1>Assets</h1>
          <p>{total.toLocaleString()} asset{total === 1 ? '' : 's'} in the registry</p>
        </div>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {isAdmin && (
            <>
              <button type="button" className="con-btn" onClick={() => fileRef.current?.click()}>
                <FileUp className="h-4 w-4" aria-hidden="true" /> Import
              </button>
              <input
                ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" aria-label="Import assets CSV"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) importM.mutate(await f.text());
                }}
              />
            </>
          )}
          <button type="button" className="con-btn" disabled={exportM.isPending} onClick={() => exportM.mutate()}>
            <Download className="h-4 w-4" aria-hidden="true" /> {exportM.isPending ? 'Exporting…' : 'Export'}
          </button>
          <AddAssetButton />
        </span>
      </div>

      {importResult && (
        <div role="status" className="con-panel" style={{ padding: '10px 14px', marginBottom: 12, fontSize: 13 }}>
          Imported {importResult.imported} asset{importResult.imported === 1 ? '' : 's'}
          {importResult.failed.length > 0 && `, ${importResult.failed.length} failed`}
          {importResult.failed.slice(0, 3).map((f, i) => <div key={i} className="con-mut">Row {f.row}: {f.error}</div>)}
        </div>
      )}
      {exportM.isError && <div role="alert" className="con-alert" style={{ marginBottom: 12 }}>Couldn&apos;t export assets{exportM.error instanceof Error ? ` — ${exportM.error.message}` : ''}</div>}
      {importM.isError && <div role="alert" className="con-alert" style={{ marginBottom: 12 }}>Couldn&apos;t import assets{importM.error instanceof Error ? ` — ${importM.error.message}` : ''}</div>}

      <div className="con-filters">
        <form role="search" onSubmit={(e) => e.preventDefault()} className="con-fsearch">
          <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
          <input type="search" aria-label="Search assets" placeholder="Search assets…" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
        </form>
        <Select ariaLabel="Category" value={category} onChange={(v) => update('category', v)} options={[{ value: '', label: 'All Categories' }, ...categoryOptions]} />
        <Select ariaLabel="Status" value={status} onChange={(v) => update('status', v)} options={[{ value: '', label: 'All Statuses' }, ...ASSET_STATUSES.map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))]} />
        <Select
          ariaLabel="Location" value={location} onChange={(v) => update('location', v)}
          options={[{ value: '', label: 'All Locations' }, ...(locationsQ.data ?? []).map((l) => ({ value: l.id, label: [l.site, l.building, l.floor, l.room].filter(Boolean).join(' / ') || '—' }))]}
        />
        {hasFilters && <button type="button" className="con-btn" onClick={clearFilters}>Clear filters</button>}
      </div>

      {isError ? (
        <div role="alert" className="con-panel con-empty">
          <p style={{ fontWeight: 600, color: 'var(--con-ink)' }}>Couldn&apos;t load assets</p>
          <p style={{ margin: '6px 0 12px' }}>{error instanceof Error ? error.message : 'Something went wrong while fetching the asset list.'}</p>
          <button type="button" className="con-btn" onClick={() => void refetch()}>Retry</button>
        </div>
      ) : !isLoading && (data?.items ?? []).length === 0 ? (
        <div className="con-panel con-empty">
          <PackageSearch className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--con-ink)' }}>No assets found</p>
          <p style={{ margin: '6px 0 12px' }}>{hasFilters ? 'No assets match the current filters.' : 'No assets in the registry yet.'}</p>
          {hasFilters
            ? <button type="button" className="con-btn" onClick={clearFilters}>Clear filters</button>
            : isAdmin ? <AddAssetButton /> : null}
        </div>
      ) : (
        <div className="con-tblwrap">
          <div className="con-tblscroll">
            <table className="con-tbl">
              <caption className="sr-only">Assets</caption>
              <thead>
                <tr><th scope="col">Tag</th><th scope="col">Name</th><th scope="col">Category</th><th scope="col">Status</th><th scope="col">Assignee</th><th scope="col">Location</th><th scope="col">Updated</th><th scope="col">Actions</th></tr>
              </thead>
              <tbody>
                {isLoading && [0, 1, 2, 3].map((i) => (
                  <tr key={i}><td colSpan={8}><div className="con-skel" style={{ width: '60%' }} /></td></tr>
                ))}
                {(data?.items ?? []).map((a) => {
                  const pill = statusPill(a.status);
                  return (
                    <tr
                      key={a.id}
                      className={selected?.id === a.id ? 'sel' : undefined}
                      tabIndex={0}
                      onClick={() => setSelected(a)}
                      onKeyDown={(e) => {
                        // Inner-button guard: keydown from the row's own
                        // Open button must not re-trigger the row handler.
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelected(a);
                        }
                      }}
                    >
                      <td><span className="con-tag">{a.asset_tag}</span></td>
                      <td style={{ fontWeight: 550, color: 'var(--con-ink)' }}>{a.name}</td>
                      <td>{a.category.replace(/_/g, ' ')}</td>
                      <td><span className={`con-pill ${pill.cls}`}>{pill.label}</span></td>
                      <td>{a.assigned_user_name ?? '—'}</td>
                      <td>{a.location_name ?? '—'}</td>
                      <td className="con-mut">{formatDateOnly(a.updated_at)}</td>
                      <td>
                        <button
                          type="button" className="con-pgb"
                          aria-label={`Open ${a.asset_tag}`}
                          onClick={(e) => { e.stopPropagation(); setSelected(a); }}
                        >Open</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="con-pager">
            <span>{total.toLocaleString()} assets · page {page} of {pages}</span>
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
              <button type="button" className="con-pgb" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
              <button type="button" className="con-pgb" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
            </span>
          </div>
        </div>
      )}

      {selected && <ConsoleAssetDrawer asset={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
