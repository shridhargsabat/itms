import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getPortalApps } from '@/api/client';
import type { AppCheckResult } from '@/api/types';
import { LayoutGrid } from 'lucide-react';
import { Find, OpusEmptyState, licenseTypeLabel } from './ui';
import { Reveal, staggerProps } from '@/motion';
import { AskItDialog, type AskPreset, PortalError, PortalHead, PortalLoading, useDebounced } from './OpusPortalShared';

const VERDICT_LABEL: Record<AppCheckResult['verdict'], string> = {
  YES: 'Yes',
  NO: 'No',
  NOT_YET: 'Not yet',
};

export default function OpusPortalApps() {
  const [q, setQ] = useState('');
  const [ask, setAsk] = useState<AskPreset | null>(null);
  const debouncedQ = useDebounced(q);
  const trimmed = debouncedQ.trim();

  const apps = useQuery({
    queryKey: ['portal-apps', trimmed],
    queryFn: () => getPortalApps(trimmed),
  });
  const rows = apps.data ?? [];

  return (
    <div>
      <PortalHead title="Can I use this app for work?">Check here before you sign up or put it on expenses.</PortalHead>
      <Find label="App name" value={q} onChange={setQ} />
      {apps.isPending ? (
        <PortalLoading label="Checking…" />
      ) : apps.isError ? (
        <PortalError error={apps.error} fallback="Could not check apps right now." onRetry={() => void apps.refetch()} />
      ) : (
        <>
          {trimmed && rows.length === 0 ? (
            <div className="op-p-answer">
              <h2>IT has not checked “{trimmed}”</h2>
              <div className="op-p-actions">
                <button
                  type="button"
                  className="op-btn primary"
                  onClick={() => setAsk({ subject: `Can we use ${trimmed}?`, ticketType: 'SERVICE_REQUEST' })}
                >
                  Ask IT to check it
                </button>
              </div>
            </div>
          ) : !trimmed && rows.length === 0 ? (
            <OpusEmptyState compact icon={LayoutGrid} title="Nothing to check yet" />
          ) : null}
          <ul className="op-p-verdicts">
            {rows.map((a, i) => (
              <li key={`${a.name}|${a.what}|${a.verdict}|${i}`} {...staggerProps(i)}>
                {/* Verdict pop: the Yes/No word scales in via the shared
                    Reveal pop (fade-floor pending state, CSS-gated to
                    full motion — static text in reduced/off). */}
                <Reveal as="strong" from="scale" className={a.verdict === 'YES' ? 'yes' : a.verdict === 'NO' ? 'no' : ''}>
                  {VERDICT_LABEL[a.verdict]}
                </Reveal>
                <div>
                  <h2>{a.name}</h2>
                  <p>
                    {a.what ? `${licenseTypeLabel(a.what)}. ` : ''}
                    {a.reason}
                  </p>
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
