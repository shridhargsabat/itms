import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getPortalAssets } from '@/api/client';
import { AskItDialog, type AskPreset, DeviceDrawing, PortalError, PortalHead, PortalLoading, categoryLabel, relative } from './OpusPortalShared';
import { Laptop } from 'lucide-react';
import { OpusEmptyState } from './ui';
import { staggerProps } from '@/motion';

export default function OpusPortalDevices() {
  const [ask, setAsk] = useState<AskPreset | null>(null);
  const assets = useQuery({ queryKey: ['portal-assets'], queryFn: getPortalAssets });

  return (
    <div>
      <PortalHead title="My devices">Everything IT has given you. Return it when you leave.</PortalHead>
      {assets.isPending ? (
        <PortalLoading label="Loading your devices…" />
      ) : assets.isError ? (
        <PortalError error={assets.error} fallback="Could not load your devices." onRetry={() => void assets.refetch()} />
      ) : (
        <>
          {!assets.data?.length && <OpusEmptyState icon={Laptop} title="No devices yet" description="Devices IT has assigned to you will appear here." />}
          <ul className="op-p-devices">
            {assets.data?.map((a, i) => (
              <li key={a.id} {...staggerProps(i)}>
                <DeviceDrawing category={a.category} />
                <div>
                  <h2>{a.name ?? a.asset_tag}</h2>
                  <p>
                    Asset tag {a.asset_tag}
                    <br />
                    Serial {a.serial_number ?? '—'}
                    {a.expected_eol && (
                      <>
                        <br />
                        Due for replacement {relative(a.expected_eol)}
                      </>
                    )}
                  </p>
                  <button
                    type="button"
                    className="op-btn"
                    onClick={() => setAsk({ assetId: a.id, ticketType: 'INCIDENT', subject: `Problem with my ${categoryLabel(a.category)}` })}
                  >
                    Report a problem
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {ask && <AskItDialog preset={ask} onClose={() => setAsk(null)} />}
    </div>
  );
}
