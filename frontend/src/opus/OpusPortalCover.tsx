import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getPortalAssets } from '@/api/client';
import type { Asset } from '@/api/types';
import { ShieldCheck } from 'lucide-react';
import { staggerProps } from '@/motion';
import { Badge, OpusEmptyState } from './ui';
import {
  AskItDialog,
  type AskPreset,
  PortalError,
  PortalHead,
  PortalLoading,
  categoryLabel,
  coverOf,
  daysUntil,
  fmtDate,
} from './OpusPortalShared';

function coverLine(a: Asset): string {
  const cover = coverOf(a.warranty_expiry);
  if (cover === 'No cover date') return 'We do not have a cover date for this device yet.';
  if (cover === 'Expired') return `Cover ended on ${fmtDate(a.warranty_expiry)}. Still tell us if it breaks, we will repair or replace it.`;
  return `The supplier repairs it until ${fmtDate(a.warranty_expiry)}.${cover === 'Ending soon' ? ' If something is wrong, report it before then.' : ''}`;
}

export default function OpusPortalCover() {
  const [ask, setAsk] = useState<AskPreset | null>(null);
  const assets = useQuery({ queryKey: ['portal-assets'], queryFn: getPortalAssets });

  return (
    <div>
      <PortalHead title="Repairs and cover">Check whether a repair is covered before you book anything.</PortalHead>
      {assets.isPending ? (
        <PortalLoading label="Loading your devices…" />
      ) : assets.isError ? (
        <PortalError error={assets.error} fallback="Could not load your devices." onRetry={() => void assets.refetch()} />
      ) : (
        <>
          {!assets.data?.length && <OpusEmptyState icon={ShieldCheck} title="No devices yet" description="Cover details for your devices will appear here once IT assigns one." />}
          <ul className="op-p-covers">
            {assets.data?.map((a, i) => {
              const cover = coverOf(a.warranty_expiry);
              const eolDays = daysUntil(a.expected_eol);
              const replaceDue = eolDays != null && eolDays <= 180;
              const type = categoryLabel(a.category);
              return (
                <li key={a.id} {...staggerProps(i)}>
                  <Badge v={cover === 'No cover date' ? 'No cover date' : cover} />
                  <div>
                    <h2>{a.name ?? a.asset_tag}</h2>
                    <p>{coverLine(a)}</p>
                  </div>
                  {replaceDue ? (
                    <button
                      type="button"
                      className="op-btn primary"
                      onClick={() => setAsk({ assetId: a.id, ticketType: 'INCIDENT', subject: `Replace my ${type}` })}
                    >
                      Ask for a replacement
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="op-btn"
                      onClick={() => setAsk({ assetId: a.id, ticketType: 'INCIDENT', subject: `Repair my ${type}` })}
                    >
                      Book a repair
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {ask && <AskItDialog preset={ask} onClose={() => setAsk(null)} />}
    </div>
  );
}
