import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Tags, Trash2, UserCog, X } from 'lucide-react';
import {
  bulkAssignAssets, bulkDeleteAssets, bulkUpdateAssetStatus, exportAssetsCsv, listUsers,
} from '@/api/client';
import { ASSET_STATUSES, type Asset } from '@/api/types';
import Select from '@/components/Select';
import { bulkAllowedAssetStatuses } from '@/lib/assetStatus';

/** Family class prefixes used by the calm/console/neu shells (`calm-btn`, …). */
export type FamilyPrefix = 'calm' | 'con' | 'neu';

/** Shape shared by CalmModal / ConsoleModal / NeuModal. */
export type FamilyModalComponent = ComponentType<{
  label: string;
  onClose: () => void;
  pending?: boolean;
  closeLabel?: string;
  children: ReactNode;
}>;

/**
 * Row-selection state for the Assets list. Selection is page-scoped in
 * practice (callers clear it on filter/page change, mirroring the glass
 * view); `toggleSelectAll` only adds/removes the current page's ids.
 */
export function useAssetSelection() {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const clearSelection = () => setSelectedIds(new Set());
  const toggleSelection = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleSelectAll = (pageIds: string[], checked: boolean) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      pageIds.forEach((id) => (checked ? next.add(id) : next.delete(id)));
      return next;
    });
  return { selectedIds, setSelectedIds, clearSelection, toggleSelection, toggleSelectAll };
}

/** Header select-all checkbox (indeterminate when only part of the page is selected). */
export function AssetSelectAllCheckbox({
  prefix, pageIds, selectedIds, onToggle,
}: {
  prefix: FamilyPrefix;
  pageIds: string[];
  selectedIds: Set<string>;
  onToggle: (pageIds: string[], checked: boolean) => void;
}) {
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
  const someSelected = pageIds.some((id) => selectedIds.has(id));
  return (
    <input
      type="checkbox"
      className={`${prefix}-checkbox`}
      aria-label="Select all assets"
      checked={allSelected}
      ref={(el) => {
        if (el) el.indeterminate = someSelected && !allSelected;
      }}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onToggle(pageIds, e.target.checked)}
    />
  );
}

/** Per-row selection checkbox. Stops propagation so toggling a row never opens the detail drawer. */
export function AssetRowCheckbox({
  prefix, asset, checked, onToggle,
}: {
  prefix: FamilyPrefix;
  asset: Asset;
  checked: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <input
      type="checkbox"
      className={`${prefix}-checkbox`}
      aria-label={`Select ${asset.asset_tag}`}
      checked={checked}
      onClick={(e) => e.stopPropagation()}
      onChange={() => onToggle(asset.id)}
    />
  );
}

type BulkAction = 'status' | 'assign' | 'delete' | null;

/**
 * Shared bulk-action bar + status/assign/delete dialogs for the design
 * families (calm/console/neu), mirroring the glass Assets view: bulk status
 * change (only statuses every selected asset can legally reach), bulk
 * assign/unassign via a server-searched user picker, bulk delete behind an
 * in-app confirm, and export of the selected ids. Family styling comes from
 * the `prefix` classes; the confirm/form dialogs render through the family's
 * own Modal component so focus-trap and pending-dismissal match the shell.
 */
export function AssetsBulkControls({
  prefix, Modal, selectedIds, selectedAssets, onClearSelection,
}: {
  prefix: FamilyPrefix;
  Modal: FamilyModalComponent;
  selectedIds: Set<string>;
  selectedAssets: Asset[];
  onClearSelection: () => void;
}) {
  const qc = useQueryClient();
  const [bulkAction, setBulkAction] = useState<BulkAction>(null);
  const [bulkStatus, setBulkStatus] = useState('IN_STOCK');
  const [bulkUserId, setBulkUserId] = useState('');
  const [bulkUserSearch, setBulkUserSearch] = useState('');
  const [debouncedBulkUserSearch, setDebouncedBulkUserSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedBulkUserSearch(bulkUserSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [bulkUserSearch]);

  const { data: usersData, isLoading: bulkUsersLoading } = useQuery({
    queryKey: ['bulk-assign-users', debouncedBulkUserSearch],
    queryFn: () => listUsers({ limit: 500, search: debouncedBulkUserSearch || undefined }),
    enabled: bulkAction === 'assign',
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['assets'] });
    qc.invalidateQueries({ queryKey: ['metrics'] });
    qc.invalidateQueries({ queryKey: ['cmdb'] });
  };
  const done = () => {
    setBulkAction(null);
    onClearSelection();
    refresh();
  };
  const bulkStatusMutation = useMutation({
    mutationFn: ({ ids, status }: { ids: string[]; status: string }) => bulkUpdateAssetStatus(ids, status),
    onSuccess: done,
  });
  const bulkAssignMutation = useMutation({
    mutationFn: ({ ids, userId }: { ids: string[]; userId: string | null }) => bulkAssignAssets(ids, userId),
    onSuccess: done,
  });
  const bulkDeleteMutation = useMutation({
    mutationFn: (ids: string[]) => bulkDeleteAssets(ids),
    onSuccess: done,
  });
  const exportSelectedMutation = useMutation({
    mutationFn: (ids: string[]) => exportAssetsCsv({ ids }),
  });

  if (selectedIds.size === 0) return null;
  const ids = [...selectedIds];
  const count = selectedIds.size;
  // Bulk-status options: only statuses every selected asset can reach. The
  // families clear selection on filter/page change, so selectedAssets is the
  // full selection; any id missing from it falls back to the full set.
  const byId = new Map(selectedAssets.map((a) => [a.id, a.status] as const));
  const selectedStatuses = ids
    .map((id) => byId.get(id))
    .filter((s): s is Asset['status'] => s !== undefined);
  const bulkOptions =
    selectedStatuses.length === ids.length ? bulkAllowedAssetStatuses(selectedStatuses) : ASSET_STATUSES;
  const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

  return (
    <>
      <div
        className={`${prefix}-panel`}
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '10px 14px', marginBottom: 12 }}
      >
        <span style={{ fontWeight: 600, fontSize: 13 }}>{count} selected</span>
        <span style={{ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <button
            type="button"
            className={`${prefix}-btn`}
            onClick={() => {
              setBulkStatus('IN_STOCK');
              setBulkAction('status');
            }}
          >
            <Tags className="h-4 w-4" aria-hidden="true" /> Status…
          </button>
          <button
            type="button"
            className={`${prefix}-btn`}
            onClick={() => {
              setBulkUserId('');
              setBulkUserSearch('');
              setBulkAction('assign');
            }}
          >
            <UserCog className="h-4 w-4" aria-hidden="true" /> Assign…
          </button>
          <button type="button" className={`${prefix}-btn danger`} onClick={() => setBulkAction('delete')}>
            <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete…
          </button>
          <button
            type="button"
            className={`${prefix}-btn`}
            disabled={exportSelectedMutation.isPending}
            onClick={() => exportSelectedMutation.mutate(ids)}
          >
            <Download className="h-4 w-4" aria-hidden="true" /> {exportSelectedMutation.isPending ? 'Exporting…' : 'Export CSV'}
          </button>
          <button
            type="button"
            className={`${prefix}-iconbtn`}
            aria-label="Clear selection"
            onClick={onClearSelection}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </span>
      </div>
      {exportSelectedMutation.isError && (
        <div role="alert" className={`${prefix}-alert`} style={{ marginBottom: 12 }}>
          Couldn&apos;t export assets — {errText(exportSelectedMutation.error, 'Something went wrong while generating the CSV export.')}
        </div>
      )}

      {bulkAction === 'status' && (
        <Modal
          label={`Set status for ${count} asset${count === 1 ? '' : 's'}`}
          onClose={() => setBulkAction(null)}
          pending={bulkStatusMutation.isPending}
        >
          <div style={{ display: 'grid', gap: 12 }}>
            <Select
              ariaLabel="Bulk status"
              value={bulkStatus}
              onChange={setBulkStatus}
              options={bulkOptions.map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))}
            />
            <button
              type="button"
              className={`${prefix}-btn primary`}
              disabled={bulkStatusMutation.isPending}
              onClick={() => bulkStatusMutation.mutate({ ids, status: bulkStatus })}
            >
              {bulkStatusMutation.isPending ? 'Updating…' : 'Update status'}
            </button>
            {bulkStatusMutation.isError && (
              <div role="alert" className={`${prefix}-alert`}>
                {errText(bulkStatusMutation.error, 'Could not update asset statuses.')}
              </div>
            )}
          </div>
        </Modal>
      )}

      {bulkAction === 'assign' && (
        <Modal
          label={`Assign ${count} asset${count === 1 ? '' : 's'}`}
          onClose={() => setBulkAction(null)}
          pending={bulkAssignMutation.isPending}
        >
          <div style={{ display: 'grid', gap: 12 }}>
            <label className={`${prefix}-field`}>
              Search users
              <input
                type="search"
                className={`${prefix}-input`}
                value={bulkUserSearch}
                disabled={bulkAssignMutation.isPending}
                onChange={(e) => {
                  setBulkUserSearch(e.target.value);
                  setBulkUserId('');
                }}
                placeholder="Search by name or email…"
              />
            </label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Select
                  ariaLabel="Bulk assignee"
                  disabled={bulkAssignMutation.isPending}
                  value={bulkUserId}
                  onChange={setBulkUserId}
                  placeholder="Select user…"
                  options={(usersData?.items ?? []).map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))}
                />
              </div>
              <button
                type="button"
                className={`${prefix}-btn`}
                disabled={bulkAssignMutation.isPending}
                onClick={() => bulkAssignMutation.mutate({ ids, userId: null })}
              >
                Unassign
              </button>
            </div>
            {(usersData?.total ?? 0) > (usersData?.items.length ?? 0) && (
              <p role="status" className={`${prefix}-mut`} style={{ fontSize: 12 }}>
                Showing first {usersData?.items.length} of {usersData?.total} users — refine the search to narrow the list.
              </p>
            )}
            {debouncedBulkUserSearch && !bulkUsersLoading && (usersData?.items.length ?? 0) === 0 && (
              <p role="status" className={`${prefix}-mut`} style={{ fontSize: 12 }}>
                No users match “{debouncedBulkUserSearch}”.
              </p>
            )}
            <button
              type="button"
              className={`${prefix}-btn primary`}
              disabled={!bulkUserId || bulkAssignMutation.isPending}
              onClick={() => bulkAssignMutation.mutate({ ids, userId: bulkUserId || null })}
            >
              {bulkAssignMutation.isPending ? 'Assigning…' : 'Assign to user'}
            </button>
            {bulkAssignMutation.isError && (
              <div role="alert" className={`${prefix}-alert`}>
                {errText(bulkAssignMutation.error, 'Could not assign assets.')}
              </div>
            )}
          </div>
        </Modal>
      )}

      {bulkAction === 'delete' && (
        <Modal
          label={`Delete ${count} asset${count === 1 ? '' : 's'}?`}
          onClose={() => setBulkAction(null)}
          pending={bulkDeleteMutation.isPending}
        >
          <div style={{ display: 'grid', gap: 12 }}>
            <p className={`${prefix}-mut`} style={{ fontSize: 13.5, margin: 0 }}>
              This permanently removes {count} asset{count === 1 ? '' : 's'} from the registry. Tickets keep their history (asset link cleared); CMDB relationships are removed. This cannot be undone.
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className={`${prefix}-btn`}
                disabled={bulkDeleteMutation.isPending}
                style={{ flex: 1 }}
                onClick={() => setBulkAction(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`${prefix}-btn danger`}
                disabled={bulkDeleteMutation.isPending}
                style={{ flex: 1 }}
                onClick={() => bulkDeleteMutation.mutate(ids)}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" /> {bulkDeleteMutation.isPending ? 'Deleting…' : 'Delete'}
              </button>
            </div>
            {bulkDeleteMutation.isError && (
              <div role="alert" className={`${prefix}-alert`}>
                {errText(bulkDeleteMutation.error, 'Could not delete assets.')}
              </div>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
