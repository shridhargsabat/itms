import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, Download, FileUp, PackageSearch, Search, Tags, Trash2, TriangleAlert, UserCog, X } from 'lucide-react';
import {
  bulkAssignAssets,
  bulkDeleteAssets,
  bulkUpdateAssetStatus,
  exportAssetsCsv,
  getCachedUser,
  getMasters,
  importAssetsCsv,
  listAssets,
  listLocations,
  listUsers,
} from '@/api/client';
import type { ImportResult } from '@/api/client';
import { assetCategoryOptions, ASSET_STATUSES } from '@/api/types';
import type { Asset } from '@/api/types';
import AssetSpecModal from '@/components/AssetSpecModal';
import DataTable, { type Column } from '@/components/DataTable';
import Modal from '@/components/Modal';
import Select from '@/components/Select';
import { Button } from '@/components/Button';
import AddAssetButton from '@/components/AddAssetButton';
import PageHeader from '@/components/PageHeader';
import FilterBar from '@/components/FilterBar';
import EmptyState from '@/components/EmptyState';
import { AssetStatusBadge } from '@/components/TicketBadge';
import { inputCls } from '@/lib/utils';
import { bulkAllowedAssetStatuses } from '@/lib/assetStatus';
import { useServerPagination } from '@/lib/usePagination';

type BulkAction = 'status' | 'assign' | 'delete' | null;

export default function Assets() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<Asset | null>(null);
  const { page, pageSize, setPage, setPageSize, reset, offset } = useServerPagination(20);
  const [importOpen, setImportOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<BulkAction>(null);
  const [bulkStatus, setBulkStatus] = useState('IN_STOCK');
  const [bulkUserId, setBulkUserId] = useState('');
  // #254 (R3-FE-04): the bulk-assign picker is searchable against the server
  // (`listUsers` already supports `search` + returns a total via
  // x-total-count) instead of dumping one capped, unsearchable page.
  const [bulkUserSearch, setBulkUserSearch] = useState('');
  // #254 round 2: debounce the term ~300ms (house pattern) so typing does
  // not fire a server search per keystroke and collapse the options list.
  const [debouncedBulkUserSearch, setDebouncedBulkUserSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedBulkUserSearch(bulkUserSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [bulkUserSearch]);
  // Admin-only mutations (backend gated since PR #96) — hide the controls for other roles.
  const isAdmin = getCachedUser()?.role === 'ADMIN';

  const bulkUserSearchTerm = debouncedBulkUserSearch;
  const { data: usersData, isLoading: bulkUsersLoading } = useQuery({
    queryKey: ['bulk-assign-users', bulkUserSearchTerm],
    queryFn: () => listUsers({ limit: 500, search: bulkUserSearchTerm || undefined }),
    enabled: bulkAction === 'assign',
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['assets'] });
    qc.invalidateQueries({ queryKey: ['metrics'] });
    qc.invalidateQueries({ queryKey: ['cmdb'] });
  };

  const bulkStatusMutation = useMutation({
    mutationFn: ({ ids, status }: { ids: string[]; status: string }) => bulkUpdateAssetStatus(ids, status),
    onSuccess: () => {
      setBulkAction(null);
      setSelectedIds(new Set());
      refresh();
    },
  });
  const bulkAssignMutation = useMutation({
    mutationFn: ({ ids, userId }: { ids: string[]; userId: string | null }) => bulkAssignAssets(ids, userId),
    onSuccess: () => {
      setBulkAction(null);
      setSelectedIds(new Set());
      refresh();
    },
  });
  const bulkDeleteMutation = useMutation({
    mutationFn: (ids: string[]) => bulkDeleteAssets(ids),
    onSuccess: () => {
      setBulkAction(null);
      setSelectedIds(new Set());
      refresh();
    },
  });

  // GL-INV-FE-06: export failures must surface — a mutation puts a failed
  // fetch/blob download into isError (rendered as a role=alert panel below)
  // instead of an unhandled rejection the user never sees.
  const exportMutation = useMutation({
    mutationFn: (exportParams: Parameters<typeof exportAssetsCsv>[0]) => exportAssetsCsv(exportParams),
  });

  const importMutation = useMutation({
    mutationFn: (csvText: string) => importAssetsCsv(csvText),
    onSuccess: (result) => {
      setImportResult(result);
      if (result.imported > 0) {
        qc.invalidateQueries({ queryKey: ['assets'] });
        qc.invalidateQueries({ queryKey: ['metrics'] });
        qc.invalidateQueries({ queryKey: ['cmdb'] });
      }
    },
  });

  const onImport = async () => {
    if (!file) return;
    const csvText = await file.text();
    importMutation.mutate(csvText);
  };

  const onDownloadTemplate = () => {
    const esc = (v: string) =>
      v.includes(',') || v.includes('"') ? `"${v.replace(/"/g, '""')}"` : v;
    const tpl = [
      ['name', 'category', 'serial_number', 'status', 'purchase_date', 'warranty_expiry', 'asset_tag', 'assigned_to', 'specs'].join(','),
      [
        'Dell Latitude 7420',
        'LAPTOP',
        'SN-DELL-001',
        'IN_STOCK',
        '2026-01-15',
        '2029-01-15',
        '',
        'admin@itms.local',
        esc(JSON.stringify({ cpu: 'i7-1185G7', ram: '16GB' })),
      ].join(','),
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

  const onExport = () => {
    exportMutation.mutate({
      search: search || undefined,
      category: category || undefined,
      status: status || undefined,
      location_id: location || undefined,
      sort: sort ?? undefined,
      order: order ?? undefined,
    });
  };

  const search = params.get('search') ?? '';
  const category = params.get('category') ?? '';
  const status = params.get('status') ?? '';
  const location = params.get('location') ?? '';
  const sort = params.get('sort') ?? null;
  const order = (params.get('order') as 'asc' | 'desc' | null) ?? null;

  const locationsQ = useQuery({ queryKey: ['locations'], queryFn: () => listLocations() });
  // GL-CT-05: category filter options come from the masters-editable
  // asset_category lookup, not the hardcoded seed list.
  const mastersQ = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const categoryOptions = assetCategoryOptions(mastersQ.data?.asset_category);
  if (category && !categoryOptions.some((o) => o.value === category)) {
    categoryOptions.push({ value: category, label: category.replace(/_/g, ' ') });
  }

  const filters = {
    search: search || undefined,
    category: category || undefined,
    status: status || undefined,
    location_id: location || undefined,
    sort: sort ?? undefined,
    order: order ?? undefined,
  };
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['assets', filters, page, pageSize],
    queryFn: () => listAssets({ ...filters, limit: pageSize, offset }),
  });

  // any filter change resets to page 1 + clears row selection
  useEffect(() => {
    reset();
    setSelectedIds(new Set());
  }, [search, category, status, location, sort, order]);

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) {
      next.set(key, value);
    } else {
      next.delete(key);
    }
    setParams(next, { replace: true });
  };

  const onSortChange = (s: { key: string; dir: 'asc' | 'desc' } | null) => {
    const next = new URLSearchParams(params);
    if (s) {
      next.set('sort', s.key);
      next.set('order', s.dir);
    } else {
      next.delete('sort');
      next.delete('order');
    }
    setParams(next, { replace: true });
  };

  const hasActiveFilters = Boolean(search || category || status || location);
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    ['search', 'category', 'status', 'location'].forEach((k) => next.delete(k));
    setParams(next, { replace: true });
  };

  const columns: Column<Asset>[] = [
    {
      key: 'asset_tag',
      header: 'Tag',
      sortable: true,
      sortKey: 'tag',
      render: (a) => <span className="whitespace-nowrap font-mono text-xs text-accent">{a.asset_tag}</span>,
    },
    {
      key: 'name',
      header: 'Name',
      sortable: true,
      render: (a) => <span className="font-medium text-primary">{a.name}</span>,
    },
    { key: 'category', header: 'Category', sortable: true },
    {
      key: 'location_name',
      header: 'Location',
      render: (a) => <span className="text-secondary">{a.location_name ?? '—'}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      sortable: true,
      render: (a) => <AssetStatusBadge status={a.status} />,
    },
    {
      key: 'serial_number',
      header: 'Serial',
      sortable: true,
      render: (a) => (
        <span className="whitespace-nowrap font-mono text-xs text-secondary">{a.serial_number ?? '—'}</span>
      ),
    },
    {
      key: 'assigned_user_name',
      header: 'Assigned To',
      render: (a) => <span className="text-secondary">{a.assigned_user_name ?? '—'}</span>,
    },
  ];

  return (
    <div className="glass-refined space-y-5">
      <PageHeader
        title="Assets"
        description={`${data?.total ?? 0} asset${data?.total === 1 ? '' : 's'} in the registry`}
        className="mb-0"
        actions={
          <>
            <AddAssetButton />
            {isAdmin && (
              <Button
                type="button"
                onClick={() => {
                  setImportOpen(true);
                  setFile(null);
                  setImportResult(null);
                }}
                variant="secondary"
                size="lg"
                leftIcon={<FileUp className="h-4 w-4" />}
              >
                Import
              </Button>
            )}
            <Button
              type="button"
              onClick={onExport}
              disabled={exportMutation.isPending}
              loading={exportMutation.isPending}
              variant="secondary"
              size="lg"
              leftIcon={<Download className="h-4 w-4" />}
            >
              Export
            </Button>
          </>
        }
      />

      {exportMutation.isError && (
        <div role="alert" className="rounded-xl glass-card liquid-glass-subcard px-6 py-4 text-center">
          <p className="text-sm font-semibold text-primary">Couldn&apos;t export assets</p>
          <p className="mt-1 text-xs text-red-700 dark:text-red-400">
            {exportMutation.error instanceof Error ? exportMutation.error.message : 'Something went wrong while generating the CSV export.'}
          </p>
        </div>
      )}

      <FilterBar>
        {/* M9: search landmark — Enter submits (param update is live), no reload. */}
        <form role="search" onSubmit={(e) => e.preventDefault()} className="relative min-w-[200px] basis-full flex-1 sm:max-w-xs sm:flex-none sm:basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input name="search"
            type="search"
            inputMode="search"
            aria-label="Search assets"
            className={`${inputCls} pl-9`}
            placeholder="Search assets…"
            value={search}
            onChange={(e) => update('search', e.target.value)}
          />
        </form>
        <Select
          className="w-auto min-w-[130px]"
          value={category}
          onChange={(v) => update('category', v)}
          options={[
            { value: '', label: 'All Categories' },
            ...categoryOptions,
          ]}
        />
        <Select
          className="w-auto min-w-[130px]"
          value={status}
          onChange={(v) => update('status', v)}
          options={[
            { value: '', label: 'All Statuses' },
            ...ASSET_STATUSES.map((s) => ({ value: s, label: s.replace('_', ' ') })),
          ]}
        />
        <Select
          className="w-auto min-w-[150px]"
          value={location}
          onChange={(v) => update('location', v)}
          options={[
            { value: '', label: 'All Locations' },
            ...(locationsQ.data ?? []).map((l) => ({
              value: l.id,
              label: [l.site, l.building, l.floor, l.room].filter(Boolean).join(' / ') || '—',
            })),
          ]}
        />
      </FilterBar>

      {selectedIds.size > 0 && (
        <div className="sticky top-[calc(2.8125rem+env(safe-area-inset-top))] z-30 -mx-6 -mt-5 flex flex-wrap items-center gap-2 glass-chrome border-x-0 border-t-0 px-6 py-2.5 lg:mx-0 lg:mt-0 lg:rounded-t-xl lg:border lg:px-4">
          <span className="text-sm font-medium text-primary">
            {selectedIds.size} selected
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => {
                setBulkStatus('IN_STOCK');
                setBulkAction('status');
              }}
              variant="secondary"
              size="sm"
              leftIcon={<Tags className="h-3.5 w-3.5" />}
            >
              Status…
            </Button>
            <Button
              type="button"
              onClick={() => {
                setBulkUserId('');
                setBulkUserSearch('');
                setBulkAction('assign');
              }}
              variant="secondary"
              size="sm"
              leftIcon={<UserCog className="h-3.5 w-3.5" />}
            >
              Assign…
            </Button>
            <Button
              type="button"
              onClick={() => setBulkAction('delete')}
              variant="secondary"
              size="sm"
              className="border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20"
              leftIcon={<Trash2 className="h-3.5 w-3.5" />}
            >
              Delete…
            </Button>
            <Button
              type="button"
              onClick={() => exportMutation.mutate({ ids: [...selectedIds] })}
              disabled={exportMutation.isPending}
              loading={exportMutation.isPending}
              variant="secondary"
              size="sm"
              leftIcon={<Download className="h-3.5 w-3.5" />}
            >
              Export CSV
            </Button>
            <Button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              aria-label="Clear selection"
              variant="ghost"
              className="h-8 w-8"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {isError ? (
        <div role="alert" className="rounded-xl glass-card liquid-glass-subcard px-6 py-10 text-center">
          <p className="text-sm font-semibold text-primary">Couldn&apos;t load assets</p>
          <p className="mt-1 text-xs text-muted">
            {error instanceof Error ? error.message : 'Something went wrong while fetching the asset list.'}
          </p>
          <Button type="button" variant="secondary" size="sm" onClick={() => void refetch()} className="mt-4">
            Retry
          </Button>
        </div>
      ) : !isLoading && (data?.items ?? []).length === 0 ? (
        <EmptyState
          icon={PackageSearch}
          title="No assets found"
          description={
            hasActiveFilters
              ? 'No assets match the current filters.'
              : 'No assets in the registry yet. Add your first asset to get started.'
          }
          action={
            hasActiveFilters ? (
              <Button type="button" onClick={clearFilters} variant="secondary" size="lg">
                Clear filters
              </Button>
            ) : isAdmin ? (
              <AddAssetButton />
            ) : undefined
          }
        />
      ) : (
        <DataTable
          columns={columns}
          rows={data?.items ?? []}
          total={data?.total}
          page={page}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          sort={sort ? { key: sort, dir: order === 'desc' ? 'desc' : 'asc' } : null}
          onSortChange={onSortChange}
          loading={isLoading}
          emptyMessage="No assets match the current filters."
          caption="Assets"
          highlightId={selected?.id}
          onRowClick={(a) => setSelected(a)}
          selectedIds={isAdmin ? selectedIds : undefined}
          onSelectionChange={isAdmin ? setSelectedIds : undefined}
        />
      )}

      <AssetSpecModal
        asset={selected}
        onClose={() => setSelected(null)}
        onAssetUpdated={(updated) => setSelected((prev) => (prev?.id === updated.id ? updated : prev))}
      />

      {importOpen && (
        <Modal title="Import assets (CSV)" onClose={() => setImportOpen(false)}>
          <div className="space-y-4">
            <p className="text-sm text-secondary">
              Upload a CSV with columns{' '}
              <code className="rounded bg-elevated px-1 py-0.5 font-mono text-xs text-primary">
                name, category, serial_number
              </code>{' '}
              (required) plus optional{' '}
              <code className="rounded bg-elevated px-1 py-0.5 font-mono text-xs text-primary">
                status, purchase_date, warranty_expiry, asset_tag, assigned_to, specs
              </code>
              . Valid rows are imported; invalid rows are reported per line.
            </p>
            <Button
              type="button"
              onClick={onDownloadTemplate}
              variant="text"
              leftIcon={<Download className="h-4 w-4" />}
            >
              Download template CSV
            </Button>
            <input name="import-file"
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setImportResult(null);
              }}
              className="block w-full cursor-pointer rounded-lg glass-dense border-dashed p-3 text-sm text-secondary file:mr-3 file:rounded-md file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-sm file:text-on-accent hover:border-accent/50"
            />
            {file && (
              <p className="text-xs text-secondary">
                Selected: <span className="font-medium text-primary">{file.name}</span> (
                {(file.size / 1024).toFixed(1)} KB)
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                onClick={() => setImportOpen(false)}
                variant="secondary"
                size="lg"
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={onImport}
                disabled={!file}
                loading={importMutation.isPending}
                variant="primary"
                size="lg"
                leftIcon={!importMutation.isPending ? <FileUp className="h-4 w-4" /> : undefined}
              >
                Import {file ? file.name : 'CSV'}
              </Button>
            </div>
            {importMutation.isError && (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">
                {(importMutation.error as Error).message}
              </p>
            )}
            {importResult && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-400">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  {importResult.imported} asset{importResult.imported === 1 ? '' : 's'} imported
                  {importResult.failed.length > 0 &&
                    `, ${importResult.failed.length} row${importResult.failed.length === 1 ? '' : 's'} failed`}
                </div>
                {importResult.failed.length > 0 && (
                  <div className="max-h-56 space-y-2 overflow-y-auto">
                    {importResult.failed.map((f) => (
                      <div
                        key={f.row}
                        className="rounded-lg glass-dense border-red-500/20 px-3 py-2 text-xs"
                      >
                        <div className="flex items-start gap-2">
                          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                          <div className="min-w-0">
                            <p className="font-medium text-primary">
                              Row {f.row} — {f.error}
                            </p>
                            {Object.keys(f.data).length > 0 && (
                              <p className="mt-0.5 truncate text-secondary">
                                {Object.entries(f.data)
                                  .map(([k, v]) => `${k}: ${v}`)
                                  .join(' · ')}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </Modal>
      )}

      {bulkAction === 'status' && (() => {
        // #289: offer only statuses every selected asset can legally reach
        // (backend rejects the batch otherwise). Statuses come from the
        // cached list pages; a selected id absent from cache (never visited
        // page) falls back to the full set and the backend error panel.
        const statusById = new Map<string, Asset['status']>();
        for (const [, cached] of qc.getQueriesData<{ items?: Asset[] }>({ queryKey: ['assets'] })) {
          for (const a of cached?.items ?? []) statusById.set(a.id, a.status);
        }
        for (const a of data?.items ?? []) statusById.set(a.id, a.status);
        const selectedStatuses = [...selectedIds]
          .map((id) => statusById.get(id))
          .filter((s): s is Asset['status'] => s !== undefined);
        const allKnown = selectedStatuses.length === selectedIds.size;
        const bulkOptions = allKnown
          ? bulkAllowedAssetStatuses(selectedStatuses)
          : ASSET_STATUSES;
        return (
        <Modal title={`Set status for ${selectedIds.size} asset${selectedIds.size === 1 ? '' : 's'}`} onClose={() => setBulkAction(null)}>
          <div className="space-y-4">
            <Select
              className="w-full"
              value={bulkStatus}
              onChange={setBulkStatus}
              options={bulkOptions.map((s) => ({ value: s, label: s.replace('_', ' ') }))}
            />
            <Button
              type="button"
              onClick={() => bulkStatusMutation.mutate({ ids: [...selectedIds], status: bulkStatus })}
              disabled={bulkStatusMutation.isPending}
              loading={bulkStatusMutation.isPending}
              fullWidth
              variant="primary"
              size="lg"
            >
              Update status
            </Button>
            {bulkStatusMutation.isError && (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">
                {(bulkStatusMutation.error as Error).message}
              </p>
            )}
          </div>
        </Modal>
        );
      })()}

      {bulkAction === 'assign' && (
        <Modal title={`Assign ${selectedIds.size} asset${selectedIds.size === 1 ? '' : 's'}`} onClose={() => setBulkAction(null)}>
          <div className="space-y-4">
            <label htmlFor="bulk-assign-user-search" className="flex flex-col gap-1">
              <span className="text-xs font-medium text-secondary">Search users</span>
              <input
                id="bulk-assign-user-search"
                name="bulk-assign-user-search"
                type="search"
                value={bulkUserSearch}
                onChange={(e) => { setBulkUserSearch(e.target.value); setBulkUserId(''); }}
                placeholder="Search by name or email…"
                className={inputCls}
              />
            </label>
            <div className="flex gap-2">
              <Select
                className="min-w-0 flex-1"
                value={bulkUserId}
                onChange={setBulkUserId}
                placeholder="Select user…"
                options={(usersData?.items ?? []).map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))}
              />
              <Button
                type="button"
                onClick={() => bulkAssignMutation.mutate({ ids: [...selectedIds], userId: null })}
                disabled={bulkAssignMutation.isPending}
                variant="secondary"
                size="lg"
                className="shrink-0"
              >
                Unassign
              </Button>
            </div>
            {/* #254: honest cap notice — the picker is server-paged at 500,
                so say when the returned page is only part of the matches. */}
            {(usersData?.total ?? 0) > (usersData?.items.length ?? 0) && (
              <p role="status" className="text-xs text-muted">
                Showing first {usersData?.items.length} of {usersData?.total} users — refine the search to narrow the list.
              </p>
            )}
            {bulkUserSearchTerm && !bulkUsersLoading && (usersData?.items.length ?? 0) === 0 && (
              <p role="status" className="text-xs text-muted">No users match “{bulkUserSearchTerm}”.</p>
            )}
            <Button
              type="button"
              onClick={() => bulkAssignMutation.mutate({ ids: [...selectedIds], userId: bulkUserId || null })}
              disabled={!bulkUserId}
              loading={bulkAssignMutation.isPending}
              fullWidth
              variant="primary"
              size="lg"
            >
              Assign to user
            </Button>
            {bulkAssignMutation.isError && (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">
                {(bulkAssignMutation.error as Error).message}
              </p>
            )}
          </div>
        </Modal>
      )}

      {bulkAction === 'delete' && (
        <Modal title={`Delete ${selectedIds.size} asset${selectedIds.size === 1 ? '' : 's'}?`} onClose={() => setBulkAction(null)}>
          <div className="space-y-4">
            <p className="text-sm text-secondary">
              This permanently removes {selectedIds.size} asset{selectedIds.size === 1 ? '' : 's'} from the registry. Tickets keep their history (asset link cleared); CMDB relationships are removed. This cannot be undone.
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                onClick={() => setBulkAction(null)}
                variant="secondary"
                size="lg"
                className="flex-1"
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => bulkDeleteMutation.mutate([...selectedIds])}
                disabled={bulkDeleteMutation.isPending}
                loading={bulkDeleteMutation.isPending}
                variant="danger"
                size="lg"
                className="flex-1"
                leftIcon={!bulkDeleteMutation.isPending ? <Trash2 className="h-4 w-4" /> : undefined}
              >
                Delete
              </Button>
            </div>
            {bulkDeleteMutation.isError && (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">
                {(bulkDeleteMutation.error as Error).message}
              </p>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
