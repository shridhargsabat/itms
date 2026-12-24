import { describe, expect, it } from 'vitest';
import {
  allowedAssetStatuses,
  bulkAllowedAssetStatuses,
  canTransitionAssetStatus,
} from './assetStatus';

// Mirrors backend can_transition (assets.rs): RETIRED -> IN_STOCK only.
describe('assetStatus transitions (#289)', () => {
  it('IN_STOCK / ASSIGNED / MAINTENANCE can reach every status', () => {
    for (const from of ['IN_STOCK', 'ASSIGNED', 'MAINTENANCE'] as const) {
      expect(allowedAssetStatuses(from)).toEqual(['IN_STOCK', 'ASSIGNED', 'MAINTENANCE', 'RETIRED']);
    }
  });

  it('RETIRED can only stay RETIRED or return to IN_STOCK', () => {
    expect(allowedAssetStatuses('RETIRED')).toEqual(['IN_STOCK', 'RETIRED']);
    expect(canTransitionAssetStatus('RETIRED', 'ASSIGNED')).toBe(false);
    expect(canTransitionAssetStatus('RETIRED', 'MAINTENANCE')).toBe(false);
    expect(canTransitionAssetStatus('RETIRED', 'IN_STOCK')).toBe(true);
  });

  it('bulk set is the intersection across the selection', () => {
    expect(bulkAllowedAssetStatuses(['IN_STOCK', 'ASSIGNED'])).toEqual([
      'IN_STOCK', 'ASSIGNED', 'MAINTENANCE', 'RETIRED',
    ]);
    // One RETIRED asset in the batch narrows everyone to IN_STOCK/RETIRED.
    expect(bulkAllowedAssetStatuses(['IN_STOCK', 'RETIRED'])).toEqual(['IN_STOCK', 'RETIRED']);
    expect(bulkAllowedAssetStatuses([])).toEqual(['IN_STOCK', 'ASSIGNED', 'MAINTENANCE', 'RETIRED']);
  });
});
