import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Download, FileUp, PackageSearch, Search } from 'lucide-react';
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
import { downloadAssetsTemplateCsv } from '@/lib/assetCsvTemplate';
import {
  AssetRowCheckbox, AssetSelectAllCheckbox, AssetsBulkControls, useAssetSelection,
} from '@/components/AssetsBulk';
import { AssetDetailSections, AssetSpecifications } from '@/components/AssetDrawerSections';
import { NeuDrawer, NeuModal } from './NeuDialog';

const PAGE_SIZE = 20;

function statusPill(s: string): { label: string; cls: string } {
  const label = s.replace(/_/g, ' ');
  if (s === 'ASSIGNED') return { label, cls: 'ok' };
  if (s === 'MAINTENANCE') return { label, cls: 'risk' };
  if (s === 'RETIRED') return { label, cls: 'neutral' };
  return { label, cls: 'neutral' };
}

/**
 * Neu asset detail drawer: facts + docs + admin assign/edit/spec/delete
 * (same API fns as the glass AssetSpecModal). Built on NeuDrawer (focus
 * trap, Escape/scrim/X blocked while any mutation is pending); delete is
 * confirmed in a NeuModal — never stacked on the drawer: opening the
 * confirm closes the drawer, and a failed delete renders its alert
 * inside the modal (and again in the drawer if the user cancels back).
 */
function NeuAssetDrawer({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const qc = useQueryClient();
  const isAdmin = getCachedUser()?.role === 'ADMIN';
  const [assignUserId, setAssignUserId] = useState(asset.assigned_to_user_id ?? '');
  const [form, setForm] = useState({ name: asset.name, status: asset.status, category: asset.category, serial_number: asset.serial_number ?? '' });
  const [specKey, setSpecKey] = useState('');
  const [specVal, setSpecVal] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setAssignUserId(asset.assigned_to_user_id ?? '');
    setForm({ name: asset.name, status: asset.status, category: asset.category, serial_number: asset.serial_number ?? '' });
    setConfirmDelete(false);
  }, [asset.id, asset.assigned_to_user_id, asset.name, asset.status, asset.category, asset.serial_number]);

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
  // Freeze every control (not just the one driving the pending mutation)
  // while any save is in flight, so no second mutation can start mid-save.
  const pending = assignM.isPending || editM.isPending || deleteM.isPending;

  const pill = statusPill(asset.status);

  if (confirmDelete) {
    return (
      <NeuModal
        label={`Delete ${asset.asset_tag}?`}
        onClose={() => setConfirmDelete(false)}
        pending={deleteM.isPending}
        closeLabel="Cancel delete"
      >
        {deleteM.isError && (
          <div role="alert" className="neu-alert" style={{ marginBottom: 12 }}>
            {deleteM.error instanceof Error ? deleteM.error.message : 'Could not delete this asset.'}
          </div>
        )}
        <p style={{ fontSize: 13.5, color: 'var(--neu-body)', margin: '0 0 16px' }}>
          Delete {asset.asset_tag} ({asset.name})? This cannot be undone.
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="neu-btn danger" disabled={pending} onClick={() => deleteM.mutate()}>
            {deleteM.isPending ? 'Deleting…' : 'Yes, delete'}
          </button>
          <button type="button" className="neu-btn" disabled={pending} onClick={() => setConfirmDelete(false)}>
            Cancel
          </button>
        </div>
      </NeuModal>
    );
  }

  return (
    <NeuDrawer label={`Asset ${asset.asset_tag}`} onClose={onClose} pending={pending} closeLabel="Close asset details">
      <div style={{ minWidth: 0 }}>
        <div className="neu-tag" style={{ fontSize: 13 }}>{asset.asset_tag}</div>
        <h2 style={{ fontSize: 19, fontWeight: 700, letterSpacing: '-0.02em', marginTop: 2, overflowWrap: 'anywhere' }}>{asset.name}</h2>
        <span className={`neu-pill ${pill.cls}`} style={{ display: 'inline-block', marginTop: 6 }}>{pill.label}</span>
      </div>

      {err && <div role="alert" className="neu-alert" style={{ marginTop: 14 }}>{err instanceof Error ? err.message : 'Something went wrong.'}</div>}

      <div style={{ marginTop: 16 }}>
        <div className="neu-fact"><span className="fk">Category</span><span className="fv">{asset.category.replace(/_/g, ' ')}</span></div>
        <div className="neu-fact"><span className="fk">Serial</span><span className="fv neu-mono">{asset.serial_number ?? '—'}</span></div>
        <div className="neu-fact"><span className="fk">Assigned to</span><span className="fv">{asset.assigned_user_name ?? 'Unassigned'}</span></div>
        <div className="neu-fact"><span className="fk">Location</span><span className="fv">{asset.location_name ?? '—'}</span></div>
        <div className="neu-fact"><span className="fk">Vendor</span><span className="fv">{asset.vendor_name ?? '—'}</span></div>
        <div className="neu-fact"><span className="fk">Purchased</span><span className="fv">{formatDateOnly(asset.purchase_date)}</span></div>
        <div className="neu-fact"><span className="fk">Warranty expiry</span><span className="fv">{formatDateOnly(asset.warranty_expiry)}</span></div>
        <div className="neu-fact"><span className="fk">Updated</span><span className="fv">{formatDateOnly(asset.updated_at)}</span></div>
      </div>

      <AssetSpecifications
        prefix="neu"
        asset={asset}
        isAdmin={isAdmin}
        pending={pending}
        onSaveSpecs={(specs) => editM.mutate({ specs })}
      />

      <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 20, marginBottom: 6 }}>Documents</h3>
      {docsQ.isLoading && <p className="neu-mut" style={{ fontSize: 13 }}>Loading documents…</p>}
      {docsQ.isError && <p className="neu-mut" style={{ fontSize: 13 }}>Couldn't load documents.</p>}
      {!docsQ.isLoading && !docsQ.isError && (docsQ.data ?? []).length === 0 && <p className="neu-mut" style={{ fontSize: 13 }}>No documents attached.</p>}
      {(docsQ.data ?? []).map((d) => (
        <div key={d.id} className="neu-fact">
          <span className="fk" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.filename}</span>
          <span className="fv" style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexShrink: 0 }}>
            <span className="neu-mut">{formatDateOnly(d.created_at)}</span>
            <a
              href={assetDocumentUrl(asset.id, d.id)}
              download={d.filename}
              style={{ color: 'var(--neu-accent)', fontWeight: 600, textDecoration: 'none' }}
            >
              Download
            </a>
          </span>
        </div>
      ))}

      <AssetDetailSections prefix="neu" asset={asset} isAdmin={isAdmin} pending={pending} />

      {isAdmin && (
        <>
          <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Assign</h3>
          <label className="neu-field" style={{ marginBottom: 8 }}>Search users
            <input name="assign-user-search" type="search" className="neu-input" value={assignSearch} disabled={pending}
              onChange={(e) => { setAssignSearch(e.target.value); setAssignUserId(''); }} placeholder="Search by name or email…" />
          </label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Select
                ariaLabel="Assignee"
                disabled={pending}
                value={assignUserId}
                onChange={setAssignUserId}
                options={[
                  { value: '', label: 'Unassigned' },
                  ...(usersQ.data?.items ?? []).map((u) => ({ value: u.id, label: u.name ?? u.email })),
                ]}
              />
            </div>
            <button type="button" className="neu-btn primary" disabled={pending || (asset.status === 'RETIRED' && Boolean(assignUserId))} onClick={() => assignM.mutate()}>
              {assignM.isPending ? 'Saving…' : 'Assign'}
            </button>
          </div>
          {(usersQ.data?.total ?? 0) > (usersQ.data?.items.length ?? 0) && (
            <p role="status" className="neu-mut" style={{ fontSize: 12, marginTop: 6 }}>
              Showing first {usersQ.data?.items.length} of {usersQ.data?.total} users — refine the search to narrow the list.
            </p>
          )}
          {assignSearchTerm && (usersQ.data?.items.length ?? 0) === 0 && !usersQ.isLoading && (
            <p role="status" className="neu-mut" style={{ fontSize: 12, marginTop: 6 }}>No users match “{assignSearchTerm}”.</p>
          )}

          <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Edit asset</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              editM.mutate({ name: form.name, status: form.status as Asset['status'], category: form.category as Asset['category'], serial_number: form.serial_number || undefined });
            }}
            style={{ display: 'grid', gap: 8 }}
          >
            <label style={{ fontSize: 12, color: 'var(--neu-muted)' }}>Name
              <input className="neu-input" style={{ marginTop: 4 }} value={form.name} disabled={pending} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            </label>
            <label style={{ fontSize: 12, color: 'var(--neu-muted)' }}>Serial number
              <input className="neu-input" style={{ marginTop: 4 }} value={form.serial_number} disabled={pending} onChange={(e) => setForm({ ...form, serial_number: e.target.value })} />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 8 }}>
              <span><span style={{ fontSize: 12, color: 'var(--neu-muted)', display: 'block', marginBottom: 4 }}>Status</span>
                <Select ariaLabel="Asset status" disabled={pending} value={form.status} onChange={(v) => setForm({ ...form, status: v as Asset['status'] })} options={allowedAssetStatuses(asset.status).map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))} />
              </span>
              <span><span style={{ fontSize: 12, color: 'var(--neu-muted)', display: 'block', marginBottom: 4 }}>Category</span>
                <Select ariaLabel="Asset category" disabled={pending} value={form.category} onChange={(v) => setForm({ ...form, category: v as Asset['category'] })} options={categoryOptions.length ? categoryOptions : [{ value: form.category, label: form.category.replace(/_/g, ' ') }]} />
              </span>
            </div>
            <button type="submit" className="neu-btn primary" disabled={pending}>{editM.isPending ? 'Saving…' : 'Save changes'}</button>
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
            <input className="neu-input" style={{ flex: '1 1 120px', width: 'auto' }} placeholder="Key (e.g. RAM)" aria-label="Spec key" disabled={pending} value={specKey} onChange={(e) => setSpecKey(e.target.value)} />
            <input className="neu-input" style={{ flex: '1 1 120px', width: 'auto' }} placeholder="Value (e.g. 16GB)" aria-label="Spec value" disabled={pending} value={specVal} onChange={(e) => setSpecVal(e.target.value)} />
            <button type="submit" className="neu-btn" disabled={pending}>Add spec</button>
          </form>

          <h3 style={{ fontSize: 13, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Danger zone</h3>
          <button type="button" className="neu-btn danger" disabled={pending} onClick={() => setConfirmDelete(true)}>Delete asset</button>
        </>
      )}
    </NeuDrawer>
  );
}

export default function NeuAssets() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<Asset | null>(null);
  const [page, setPage] = useState(1);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isAdmin = getCachedUser()?.role === 'ADMIN';
  const { selectedIds, setSelectedIds, clearSelection, toggleSelection, toggleSelectAll } = useAssetSelection();

  const search = params.get('search') ?? '';
  // Search input is local and debounced (~300ms) into the URL param so
  // typing doesn't fire a list query per keystroke. The debounce writes
  // via a functional setParams(prev => …) so it never closes over stale
  // params, and the sync effect keeps the input aligned with the URL.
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

  useEffect(() => { setPage(1); setSelectedIds(new Set()); }, [search, category, status, location]);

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
      <div className="neu-top">
        <div style={{ minWidth: 0 }}>
          <h1>Assets</h1>
          <p>{total.toLocaleString()} asset{total === 1 ? '' : 's'} in the registry</p>
        </div>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
          {isAdmin && (
            <>
              <button type="button" className="neu-btn" onClick={() => fileRef.current?.click()}>
                <FileUp className="h-4 w-4" aria-hidden="true" /> Import
              </button>
              <button type="button" className="neu-btn" onClick={downloadAssetsTemplateCsv}>
                <Download className="h-4 w-4" aria-hidden="true" /> Download template CSV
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
          <button type="button" className="neu-btn" disabled={exportM.isPending} onClick={() => exportM.mutate()}>
            <Download className="h-4 w-4" aria-hidden="true" /> {exportM.isPending ? 'Exporting…' : 'Export'}
          </button>
          <AddAssetButton />
        </span>
      </div>

      {importResult && (
        <div role="status" className="neu-panel" style={{ padding: '10px 14px', marginBottom: 12, fontSize: 13 }}>
          Imported {importResult.imported} asset{importResult.imported === 1 ? '' : 's'}
          {importResult.failed.length > 0 && `, ${importResult.failed.length} failed`}
          {importResult.failed.slice(0, 3).map((f, i) => <div key={i} className="neu-mut">Row {f.row}: {f.error}</div>)}
        </div>
      )}
      {exportM.isError && <div role="alert" className="neu-alert" style={{ marginBottom: 12 }}>Couldn't export assets{exportM.error instanceof Error ? ` — ${exportM.error.message}` : ''}</div>}
      {importM.isError && <div role="alert" className="neu-alert" style={{ marginBottom: 12 }}>Couldn't import assets{importM.error instanceof Error ? ` — ${importM.error.message}` : ''}</div>}

      <div className="neu-filters">
        <form role="search" onSubmit={(e) => e.preventDefault()} className="neu-fsearch">
          <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
          <input type="search" aria-label="Search assets" placeholder="Search assets…" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
        </form>
        <Select ariaLabel="Category" value={category} onChange={(v) => update('category', v)} options={[{ value: '', label: 'All Categories' }, ...categoryOptions]} />
        <Select ariaLabel="Status" value={status} onChange={(v) => update('status', v)} options={[{ value: '', label: 'All Statuses' }, ...ASSET_STATUSES.map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))]} />
        <Select
          ariaLabel="Location" value={location} onChange={(v) => update('location', v)}
          options={[{ value: '', label: 'All Locations' }, ...(locationsQ.data ?? []).map((l) => ({ value: l.id, label: [l.site, l.building, l.floor, l.room].filter(Boolean).join(' / ') || '—' }))]}
        />
        {hasFilters && <button type="button" className="neu-btn" onClick={clearFilters}>Clear filters</button>}
      </div>

      {isAdmin && (
        <AssetsBulkControls
          prefix="neu"
          Modal={NeuModal}
          selectedIds={selectedIds}
          selectedAssets={data?.items ?? []}
          onClearSelection={clearSelection}
        />
      )}

      {isError ? (
        <div role="alert" className="neu-panel neu-empty">
          <p style={{ fontWeight: 600, color: 'var(--neu-ink)' }}>Couldn't load assets</p>
          <p style={{ margin: '6px 0 12px' }}>{error instanceof Error ? error.message : 'Something went wrong while fetching the asset list.'}</p>
          <button type="button" className="neu-btn" onClick={() => void refetch()}>Retry</button>
        </div>
      ) : !isLoading && (data?.items ?? []).length === 0 ? (
        <div className="neu-panel neu-empty">
          <PackageSearch className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--neu-ink)' }}>No assets found</p>
          <p style={{ margin: '6px 0 12px' }}>{hasFilters ? 'No assets match the current filters.' : 'No assets in the registry yet.'}</p>
          {hasFilters
            ? <button type="button" className="neu-btn" onClick={clearFilters}>Clear filters</button>
            : isAdmin ? <AddAssetButton /> : null}
        </div>
      ) : (
        <div className="neu-tblwrap">
          <div className="neu-tblscroll">
            <table className="neu-tbl">
              <caption className="sr-only">Assets</caption>
              <thead>
                <tr>
                  {isAdmin && (
                    <th scope="col">
                      <AssetSelectAllCheckbox
                        prefix="neu"
                        pageIds={(data?.items ?? []).map((a) => a.id)}
                        selectedIds={selectedIds}
                        onToggle={toggleSelectAll}
                      />
                    </th>
                  )}
                  <th scope="col">Tag</th><th scope="col">Name</th><th scope="col">Category</th><th scope="col">Status</th><th scope="col">Assignee</th><th scope="col">Location</th><th scope="col">Updated</th><th scope="col">Actions</th></tr>
              </thead>
              <tbody>
                {isLoading && [0, 1, 2, 3].map((i) => (
                  <tr key={i}><td colSpan={isAdmin ? 9 : 8}><div className="neu-skel" style={{ width: '60%' }} /></td></tr>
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
                        // Open button must not re-trigger the row handler
                        // (it would preventDefault the button's activation
                        // and open the drawer instead of the button flow).
                        if ((e.target as HTMLElement) !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelected(a);
                        }
                      }}
                    >
                      {isAdmin && (
                        <td>
                          <AssetRowCheckbox prefix="neu" asset={a} checked={selectedIds.has(a.id)} onToggle={toggleSelection} />
                        </td>
                      )}
                      <td><span className="neu-tag">{a.asset_tag}</span></td>
                      <td style={{ fontWeight: 550, color: 'var(--neu-ink)', whiteSpace: 'normal', overflowWrap: 'anywhere', minWidth: 0 }}>{a.name}</td>
                      <td>{a.category.replace(/_/g, ' ')}</td>
                      <td><span className={`neu-pill ${pill.cls}`}>{pill.label}</span></td>
                      <td>{a.assigned_user_name ?? '—'}</td>
                      <td>{a.location_name ?? '—'}</td>
                      <td className="neu-mut">{formatDateOnly(a.updated_at)}</td>
                      <td>
                        <button
                          type="button" className="neu-pgb"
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
          <div className="neu-pager">
            <span>{total.toLocaleString()} assets · page {page} of {pages}</span>
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
              <button type="button" className="neu-pgb" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
              <button type="button" className="neu-pgb" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
            </span>
          </div>
        </div>
      )}

      {selected && <NeuAssetDrawer asset={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
