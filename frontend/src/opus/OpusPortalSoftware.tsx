import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ApiError, getPortalLicenses, releasePortalSeat } from '@/api/client';
import type { PortalSeat } from '@/api/types';
import { KeyRound } from 'lucide-react';
import { OpusModal } from './OpusDialog';
import { OpusEmptyState, licenseTypeLabel } from './ui';
import {
  AskItDialog,
  type AskPreset,
  PortalError,
  PortalHead,
  PortalLoading,
  errText,
  fmtShort,
  relative,
} from './OpusPortalShared';
import { moneyLabel } from './money';
import { staggerProps } from '@/motion';
import { AnimatedList } from '@/motion/AnimatedList';

function mineLine(seat: PortalSeat): string {
  const used = seat.last_used_at ? `Last used ${relative(seat.last_used_at)}.` : `Given to you ${fmtShort(seat.assigned_at)}.`;
  const cost = seat.cost_per_seat != null ? ` Costs ${moneyLabel(seat.cost_per_seat, seat.currency)} a year.` : '';
  return `${used}${cost}`;
}

export default function OpusPortalSoftware() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [ask, setAsk] = useState<AskPreset | null>(null);
  const [releasing, setReleasing] = useState<PortalSeat | null>(null);

  const licenses = useQuery({ queryKey: ['portal-licenses'], queryFn: getPortalLicenses });
  const mine = licenses.data?.mine ?? [];
  const mineIds = new Set(mine.map((s) => s.license_id));
  const catalogue = (licenses.data?.catalogue ?? []).filter((l) => !mineIds.has(l.id));

  const releaseM = useMutation({
    mutationFn: (licenseId: string) => releasePortalSeat(licenseId),
    onSuccess: () => {
      setReleasing(null);
      void queryClient.invalidateQueries({ queryKey: ['portal-licenses'] });
      void queryClient.invalidateQueries({ queryKey: ['portal-summary'] });
    },
  });

  return (
    <div>
      <PortalHead title="My software">Give back what you do not use and it goes to someone who needs it.</PortalHead>
      {licenses.isPending ? (
        <PortalLoading label="Loading your software…" />
      ) : licenses.isError ? (
        <PortalError error={licenses.error} fallback="Could not load your software." onRetry={() => void licenses.refetch()} />
      ) : (
        <>
          {/* AnimatedList is the in-flow exit primitive for give-back: on
              release the refetch drops the seat and the row leaves via its
              exit animation in place. Nothing here moves focus — the
              confirm modal unmounts first (focus restores to the row's
              Give-back button), and when that button itself exits with
              the row, focus falls back to <body> instead of being stolen.
              renderItem returns a fragment: AnimatedList owns the <li>,
              whose grid (.op-p-rows > li) places the title div and the
              button exactly as before. The entrance cascade rides
              staggerProps on the catalogue rows below (global index,
              ≤12 shared cap). */}
          {mine.length ? (
            <AnimatedList
              as="ul"
              className="op-p-rows"
              items={mine}
              getKey={(s) => s.license_id}
              renderItem={(s) => (
                <>
                  <div>
                    <h2>{s.name}</h2>
                    <p>{mineLine(s)}</p>
                  </div>
                  <button type="button" className="op-btn" aria-label={`Give back ${s.name}`} onClick={() => setReleasing(s)}>
                    I don’t need this
                  </button>
                </>
              )}
            />
          ) : (
            <OpusEmptyState compact icon={KeyRound} title="No software yet" description="Software IT has assigned to you will appear here." />
          )}

          {catalogue.length > 0 && (
            <>
              <h2 className="op-p-subtitle">You can ask for</h2>
              <ul className="op-p-rows">
                {catalogue.map((l, i) => (
                  <li key={l.id} {...staggerProps(mine.length + i)}>
                    <div>
                      <h2>{l.name}</h2>
                      <p>
                        {licenseTypeLabel(l.license_type)},{' '}
                        {l.free_seats > 0 ? `${l.free_seats} seat${l.free_seats === 1 ? '' : 's'} free now` : 'no free seats, so it needs approval'}
                      </p>
                    </div>
                    {l.pending_request_ticket_id ? (
                      <button
                        type="button"
                        className="op-btn"
                        aria-label={`Asked for ${l.name}, see progress`}
                        onClick={() => navigate(`/portal/tickets?open=${l.pending_request_ticket_id}`)}
                      >
                        Asked, see progress
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="op-btn"
                        aria-label={`Ask for access to ${l.name}`}
                        onClick={() => setAsk({ licenseId: l.id, ticketType: 'ACCESS', subject: `Access to ${l.name}` })}
                      >
                        Ask for access
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}

      {releasing && (
        <OpusModal label={`Give back ${releasing.name}?`} onClose={() => setReleasing(null)} pending={releaseM.isPending} className="op-portal">
          <p>
            IT will take this seat back and it can go to someone who needs it. You will lose access to {releasing.name}.
          </p>
          {releaseM.isError && (
            <p role="alert" className="op-dialog-error">
              {releaseM.error instanceof ApiError && releaseM.error.status === 404
                ? 'You no longer have this seat.'
                : errText(releaseM.error, 'Could not give that back. Try again.')}
            </p>
          )}
          <div className="op-p-actions">
            <button type="button" className="op-btn" disabled={releaseM.isPending} onClick={() => setReleasing(null)}>
              Keep it
            </button>
            <button
              type="button"
              className="op-btn primary"
              disabled={releaseM.isPending}
              onClick={() => releaseM.mutate(releasing.license_id)}
            >
              Give back
            </button>
          </div>
        </OpusModal>
      )}
      {ask && <AskItDialog preset={ask} onClose={() => setAsk(null)} />}
    </div>
  );
}
