import { useQuery } from '@tanstack/react-query';
import { Check, Users } from 'lucide-react';
import { getPortalSummary, getPortalTeam } from '@/api/client';
import type { PortalNextMove } from '@/api/types';
import { PortalError, PortalHead, PortalLoading, daysUntil, fmtDate, fmtShort } from './OpusPortalShared';
import { staggerProps } from '@/motion';
import { OpusEmptyState, Who } from './ui';

function moveChip(move: PortalNextMove): string {
  const datePart = move.date ? ` ${fmtShort(move.date)}` : '';
  if (move.kind === 'ONBOARDING') return `Joins${datePart}`;
  const d = daysUntil(move.date);
  return `${d != null && d < 0 ? 'Left' : 'Leaves'}${datePart}`;
}

/** Prototype label rewrites — no-ops when server titles differ (W2/G7). */
function taskLabel(title: string): string {
  return title
    .replace('Collect', 'Return your')
    .replace('Remove from', 'You will lose access to')
    .replace('Hand over', 'You will get a')
    .replace('Give a', 'You will get a');
}

export default function OpusPortalTeam() {
  const team = useQuery({ queryKey: ['portal-team'], queryFn: getPortalTeam });
  const summary = useQuery({ queryKey: ['portal-summary'], queryFn: getPortalSummary });
  const onboarding = summary.data?.onboarding ?? null;
  const dept = team.data?.department?.trim();

  return (
    <div>
      <PortalHead title={dept ? `${dept} team` : 'My team'} />
      {team.isPending ? (
        <PortalLoading label="Loading your team…" />
      ) : team.isError ? (
        <PortalError error={team.error} fallback="Could not load your team." onRetry={() => void team.refetch()} />
      ) : (
        <>
          {onboarding && (
            <section className="op-p-notice">
              <h2>
                {onboarding.event_type === 'OFFBOARDING'
                  ? `Before you leave${onboarding.start_date ? ` on ${fmtDate(onboarding.start_date)}` : ''}`
                  : `Ready for you${onboarding.start_date ? ` on ${fmtDate(onboarding.start_date)}` : ''}`}
              </h2>
              <ul>
                {onboarding.tasks
                  .filter((t) => t.category.trim().toLowerCase() !== 'records')
                  .map((t, i) => {
                    const done = t.status === 'DONE';
                    return (
                      <li key={t.id} {...staggerProps(i)}>
                        {done && <Check aria-hidden="true" className="h-4 w-4" />}
                        {taskLabel(t.title)}
                        {done && ' (done)'}
                      </li>
                    );
                  })}
              </ul>
            </section>
          )}

          {(team.data?.colleagues.length ?? 0) > 0 ? (
            <ul className="op-p-rows">
              {team.data?.colleagues.map((p, i) => (
                <li key={p.id} {...staggerProps(i)}>
                  <div className="op-p-mate">
                    <Who name={p.name} bare />
                    <div>
                      <h2>{p.name}</h2>
                      <p>
                        {p.role}
                        {p.site ? `, ${p.site}` : ''}
                      </p>
                    </div>
                  </div>
                  {p.next_move && <span className="op-p-chip">{moveChip(p.next_move)}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <OpusEmptyState icon={Users} title="No one else in your department yet" description="People in your department will appear here." />
          )}

          {(team.data?.it_contacts.length ?? 0) > 0 && (
            <>
              <h2 className="op-p-subtitle">Your IT team</h2>
              <ul className="op-p-rows">
                {team.data?.it_contacts.map((p, i) => (
                  <li key={p.id} {...staggerProps(i)}>
                    <div className="op-p-mate">
                      <Who name={p.name} bare />
                      <div>
                        <h2>{p.name}</h2>
                        <p>
                          {p.role}
                          {p.site ? `, ${p.site}` : ''}
                        </p>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
