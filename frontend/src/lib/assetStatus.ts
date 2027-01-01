import { ASSET_STATUSES, type AssetStatus } from '@/api/types';

/**
 * #289: mirror of backend `can_transition` (backend_py/itms/routes/assets.py).
 * The backend 422s any other move, so every status select must offer only
 * the targets reachable from the asset's current status:
 *   IN_STOCK / ASSIGNED / MAINTENANCE → any status
 *   RETIRED → IN_STOCK only (plus staying RETIRED)
 * Self-transitions are always allowed (no-op edits save fine).
 */
export function canTransitionAssetStatus(from: AssetStatus, to: AssetStatus): boolean {
  if (from === to) return true;
  if (from === 'RETIRED') return to === 'IN_STOCK';
  return true;
}

/** Statuses reachable from `from` (current status included). */
export function allowedAssetStatuses(from: AssetStatus): AssetStatus[] {
  return ASSET_STATUSES.filter((s) => canTransitionAssetStatus(from, s));
}

/**
 * Statuses reachable from EVERY status in `froms` — the bulk-status set:
 * the backend rejects the whole batch if any one asset can't make the move.
 */
export function bulkAllowedAssetStatuses(froms: AssetStatus[]): AssetStatus[] {
  return ASSET_STATUSES.filter((s) => froms.every((f) => canTransitionAssetStatus(f, s)));
}
