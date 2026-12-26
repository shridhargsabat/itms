import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createClaim, getAssetLifecycle, listAssetMoves, listClaims, listVendors,
} from '@/api/client';
import type { Asset } from '@/api/types';
import Select from '@/components/Select';
import { formatDateOnly, pretty } from '@/lib/utils';
import type { FamilyPrefix } from '@/components/AssetsBulk';

const headingStyle = { fontSize: 13, fontWeight: 650, marginTop: 20, marginBottom: 6 } as const;

/**
 * Specifications list with per-row edit/remove for admins (mirrors the glass
 * drawer's spec editor): Edit swaps the row for key/value inputs + Save/Cancel;
 * Remove drops the key. Both persist through the caller's `onSaveSpecs`
 * (the family's existing updateAsset mutation), so the pending freeze and
 * error surface stay with the drawer. Non-admins see the read-only list.
 */
export function AssetSpecifications({
  prefix, asset, isAdmin, pending, onSaveSpecs,
}: {
  prefix: FamilyPrefix;
  asset: Asset;
  isAdmin: boolean;
  pending: boolean;
  onSaveSpecs: (specs: Record<string, unknown>) => void;
}) {
  const specs = Object.entries(asset.specs ?? {});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editKey, setEditKey] = useState('');
  const [editVal, setEditVal] = useState('');

  const startEdit = (k: string, v: unknown) => {
    setEditingKey(k);
    setEditKey(k);
    setEditVal(typeof v === 'string' ? v : JSON.stringify(v ?? ''));
  };
  const saveEdit = () => {
    if (editingKey === null) return;
    const nextKey = editKey.trim();
    if (!nextKey) return;
    const nextSpecs: Record<string, unknown> = {};
    for (const [k, v] of specs) {
      if (k === editingKey) nextSpecs[nextKey] = editVal.trim();
      else nextSpecs[k] = v;
    }
    setEditingKey(null);
    onSaveSpecs(nextSpecs);
  };
  const removeSpec = (k: string) => {
    const nextSpecs: Record<string, unknown> = {};
    for (const [key, v] of specs) if (key !== k) nextSpecs[key] = v;
    onSaveSpecs(nextSpecs);
  };

  return (
    <>
      <h3 style={headingStyle}>Specifications</h3>
      {specs.length === 0 && <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>No specs recorded.</p>}
      {specs.map(([k, v]) => {
        if (isAdmin && editingKey === k) {
          return (
            <div key={k} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
              <input
                className={`${prefix}-input`}
                style={{ flex: '1 1 110px', width: 'auto' }}
                aria-label={`Edit spec key ${k}`}
                disabled={pending}
                value={editKey}
                onChange={(e) => setEditKey(e.target.value)}
              />
              <input
                className={`${prefix}-input`}
                style={{ flex: '1 1 110px', width: 'auto' }}
                aria-label={`Edit spec value ${k}`}
                disabled={pending}
                value={editVal}
                onChange={(e) => setEditVal(e.target.value)}
              />
              <button
                type="button"
                className={`${prefix}-btn primary`}
                disabled={pending || !editKey.trim()}
                aria-label={`Save spec ${k}`}
                onClick={saveEdit}
              >
                Save
              </button>
              <button
                type="button"
                className={`${prefix}-btn`}
                disabled={pending}
                aria-label={`Cancel editing spec ${k}`}
                onClick={() => setEditingKey(null)}
              >
                Cancel
              </button>
            </div>
          );
        }
        return (
          <div key={k} className={`${prefix}-fact`}>
            <span className="fk">{k}</span>
            <span className="fv" style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{pretty(v)}</span>
            {isAdmin && (
              <span style={{ display: 'inline-flex', gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  className={`${prefix}-btn`}
                  disabled={pending}
                  aria-label={`Edit spec ${k}`}
                  onClick={() => startEdit(k, v)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className={`${prefix}-btn danger`}
                  disabled={pending}
                  aria-label={`Remove spec ${k}`}
                  onClick={() => removeSpec(k)}
                >
                  Remove
                </button>
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}

/**
 * Drawer sections shared by the design families, mirroring the glass
 * AssetSpecModal: Asset moves, Vendor Claims (list + admin create-claim with
 * vendor picker), and Lifecycle History. Data comes from the same API fns as
 * glass (`listAssetMoves`, `listClaims`, `createClaim`, `getAssetLifecycle`,
 * `listVendors`); styling rides the family `prefix` classes.
 */
export function AssetDetailSections({
  prefix, asset, isAdmin, pending = false,
}: {
  prefix: FamilyPrefix;
  asset: Asset;
  isAdmin: boolean;
  pending?: boolean;
}) {
  const qc = useQueryClient();
  const lifecycleQ = useQuery({
    queryKey: ['lifecycle', asset.id],
    queryFn: () => getAssetLifecycle(asset.id),
  });
  const movesQ = useQuery({
    queryKey: ['asset-moves', asset.id],
    queryFn: () => listAssetMoves(asset.id),
  });
  const claimsQ = useQuery({
    queryKey: ['claims', 'asset', asset.id],
    queryFn: () => listClaims({ asset_id: asset.id }),
  });
  const vendorsQ = useQuery({
    queryKey: ['vendors'],
    queryFn: () => listVendors(),
    enabled: isAdmin,
  });

  const [claimVendor, setClaimVendor] = useState('');
  const [claimIssue, setClaimIssue] = useState('');
  // Glass parity: preselect the asset's own vendor so it is submittable.
  const claimVendorId = claimVendor || asset.vendor_id || '';
  const addClaim = useMutation({
    mutationFn: (input: { vendor_id: string; issue: string }) =>
      createClaim({ vendor_id: input.vendor_id, asset_id: asset.id, issue: input.issue, replacement: false }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['claims', 'asset', asset.id] });
      setClaimIssue('');
    },
  });
  const claimPending = pending || addClaim.isPending;

  return (
    <>
      <h3 style={headingStyle}>Asset moves</h3>
      {movesQ.isLoading && <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>Loading moves…</p>}
      {movesQ.isError && <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>Couldn&apos;t load asset moves.</p>}
      {!movesQ.isLoading && !movesQ.isError && (movesQ.data ?? []).length === 0 && (
        <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>No moves recorded yet.</p>
      )}
      {(movesQ.data ?? []).map((m) => (
        <div key={m.id} className={`${prefix}-fact`}>
          <span className="fk" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {m.from_location_name ?? '—'} → {m.to_location_name ?? '—'}
          </span>
          <span className="fv" style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexShrink: 0 }}>
            {m.note && <span className={`${prefix}-mut`}>{m.note}{m.actor_name ? ` · ${m.actor_name}` : ''}</span>}
            <span className={`${prefix}-mut`}>{formatDateOnly(m.created_at)}</span>
          </span>
        </div>
      ))}

      <h3 style={headingStyle}>Vendor Claims</h3>
      {claimsQ.isLoading && <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>Loading claims…</p>}
      {claimsQ.isError && <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>Couldn&apos;t load vendor claims.</p>}
      {!claimsQ.isLoading && !claimsQ.isError && (claimsQ.data ?? []).length === 0 && (
        <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>No claims logged for this asset.</p>
      )}
      {(claimsQ.data ?? []).map((c) => (
        <div key={c.id} className={`${prefix}-fact`} style={{ alignItems: 'flex-start' }}>
          <span className="fk" style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
            {c.issue}
            <span className={`${prefix}-mut`} style={{ display: 'block', fontSize: 12 }}>
              {[c.vendor_name, c.ticket_number, c.outcome].filter(Boolean).join(' · ') || '—'}{c.replacement ? ' · replacement' : ''}
            </span>
          </span>
        </div>
      ))}
      {isAdmin && (
        <form
          style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (claimVendorId && claimIssue.trim()) {
              addClaim.mutate({ vendor_id: claimVendorId, issue: claimIssue.trim() });
            }
          }}
        >
          <div style={{ flex: '1 1 140px', minWidth: 0 }}>
            <Select
              ariaLabel="Claim vendor"
              disabled={claimPending}
              value={claimVendorId}
              onChange={setClaimVendor}
              placeholder="— choose vendor —"
              options={[
                { value: '', label: '— choose vendor —' },
                ...(vendorsQ.data ?? []).map((v) => ({ value: v.id, label: v.name })),
              ]}
            />
          </div>
          <input
            className={`${prefix}-input`}
            style={{ flex: '1 1 160px', width: 'auto' }}
            aria-label="Claim issue"
            placeholder="Issue (e.g. 'RMA — power port dead')"
            disabled={claimPending}
            value={claimIssue}
            onChange={(e) => setClaimIssue(e.target.value)}
          />
          <button
            type="submit"
            className={`${prefix}-btn primary`}
            disabled={claimPending || !claimVendorId || !claimIssue.trim()}
          >
            {addClaim.isPending ? 'Logging…' : 'Log claim'}
          </button>
        </form>
      )}
      {addClaim.isError && (
        <div role="alert" className={`${prefix}-alert`} style={{ marginTop: 8 }}>
          {addClaim.error instanceof Error ? addClaim.error.message : 'Failed to log the claim.'}
        </div>
      )}
      {isAdmin && vendorsQ.isError && (
        <p role="alert" className={`${prefix}-mut`} style={{ fontSize: 12, marginTop: 6 }}>
          Couldn&apos;t load vendors for claims.
        </p>
      )}

      <h3 style={headingStyle}>Lifecycle History</h3>
      {lifecycleQ.isLoading && <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>Loading lifecycle…</p>}
      {lifecycleQ.isError && <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>Couldn&apos;t load lifecycle history.</p>}
      {!lifecycleQ.isLoading && !lifecycleQ.isError && (lifecycleQ.data ?? []).length === 0 && (
        <p className={`${prefix}-mut`} style={{ fontSize: 13 }}>No lifecycle transitions recorded yet.</p>
      )}
      {(lifecycleQ.data ?? []).map((ev) => (
        <div key={ev.id} className={`${prefix}-fact`}>
          <span className="fk">
            {(ev.from_status ?? '—').replace(/_/g, ' ')} → {ev.to_status.replace(/_/g, ' ')}
          </span>
          <span className="fv" style={{ flexShrink: 0 }}>
            {formatDateOnly(ev.created_at)}{ev.note ? ` · ${ev.note}` : ''}
          </span>
        </div>
      ))}
    </>
  );
}
