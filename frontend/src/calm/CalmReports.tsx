import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Download, Repeat, TrendingUp, TriangleAlert } from 'lucide-react';
import { getRepeatIncidents } from '@/api/client';
import type { RepeatIncident } from '@/api/types';
import Select from '@/components/Select';

/** CSV-escape one cell (quote-wrapping + doubled quotes). */
function csvCell(v: string | number | null): string {
  const s = v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Client-side CSV of the rendered repeat-incident findings — no new endpoint. */
function repeatIncidentsCsv(rows: RepeatIncident[]): string {
  const header = ['Title', 'Type', 'Count', 'Last occurrence', 'Asset tag', 'Tickets'].join(',');
  const lines = rows.map((r) =>
    [
      csvCell(r.title),
      csvCell(r.ticketType),
      csvCell(r.count),
      csvCell(new Date(r.lastAt).toISOString().slice(0, 10)),
      csvCell(r.assetTag),
      csvCell(r.ticketNumbers.join('; ')),
    ].join(','),
  );
  return [header, ...lines].join('\n');
}

/**
 * Calm Reports — behaviour parity with views/Reports.tsx: repeat-incident
 * detection (#49) with look-back/min-count filters and client CSV export.
 * Glass exposes no role gate on this route, so none is added here; the
 * planned-reports roadmap stubs (#56) are preserved verbatim.
 */
export default function CalmReports() {
  const [days, setDays] = useState(90);
  const [minCount, setMinCount] = useState(2);

  const report = useQuery({
    queryKey: ['repeat-incidents', days, minCount],
    queryFn: () => getRepeatIncidents({ days, min_count: minCount }),
  });

  const findings = report.data ?? [];

  const exportCsv = () => {
    if (findings.length === 0) return;
    const blob = new Blob([repeatIncidentsCsv(findings)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `repeat-incidents-${days}d.csv`;
    // Attach before click — Firefox ignores programmatic clicks on detached
    // anchors (matches Assets/client downloadBlob + glass Reports).
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div className="calm-top">
        <div>
          <h1>Reports</h1>
          <p>Repeat-incident detection — tickets grouped by title + asset to surface recurring issues (no problem records, just insight).</p>
        </div>
        <span style={{ marginLeft: 'auto' }}>
          <button
            type="button" className="calm-btn"
            onClick={exportCsv}
            disabled={findings.length === 0 || report.isLoading || report.isError}
            title={findings.length === 0 ? 'No findings to export' : 'Download these findings as CSV'}
          >
            <Download className="h-4 w-4" aria-hidden="true" /> Export CSV
          </button>
        </span>
      </div>

      <div className="calm-filters">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--calm-muted)', flexWrap: 'wrap' }}>
          <label htmlFor="calm-report-days">Look back</label>
          <Select
            id="calm-report-days"
            ariaLabel="Look back"
            value={String(days)}
            onChange={(v) => setDays(Number(v))}
            options={[
              { value: '30', label: '30 days' },
              { value: '90', label: '90 days' },
              { value: '180', label: '6 months' },
              { value: '365', label: '12 months' },
            ]}
          />
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--calm-muted)', flexWrap: 'wrap' }}>
          <label htmlFor="calm-report-min">Show groups with</label>
          <Select
            id="calm-report-min"
            ariaLabel="Minimum occurrences"
            value={String(minCount)}
            onChange={(v) => setMinCount(Number(v))}
            options={[
              { value: '2', label: '≥ 2 tickets' },
              { value: '3', label: '≥ 3 tickets' },
              { value: '5', label: '≥ 5 tickets' },
            ]}
          />
          <span>occurrences</span>
        </span>
        {report.isFetching && !report.isLoading && <span className="calm-mut" style={{ fontSize: 11 }}>refreshing…</span>}
      </div>

      {report.isError ? (
        <div role="alert" className="calm-panel calm-empty">
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn&apos;t load repeat incidents</p>
          <p style={{ margin: '6px 0 12px' }}>
            {report.error instanceof Error ? report.error.message : 'Something went wrong while fetching the report.'}
          </p>
          <button type="button" className="calm-btn" onClick={() => void report.refetch()}>Retry</button>
        </div>
      ) : report.isLoading ? (
        <div style={{ display: 'grid', gap: 8 }} aria-label="Loading repeat incidents">
          {[0, 1, 2].map((i) => <div key={i} className="calm-skel" style={{ height: 72 }} />)}
        </div>
      ) : findings.length === 0 ? (
        <div className="calm-panel calm-empty">
          <TriangleAlert className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No repeat patterns</p>
          <p style={{ marginTop: 6 }}>No repeat patterns in this window — the service desk is healthy.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 10 }}>
          {findings.map((r) => (
            <section key={`${r.title}|${r.assetTag ?? ''}`} aria-label={`Repeat incident: ${r.title}`} className="calm-panel" style={{ padding: '14px 16px' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <Repeat className="h-4 w-4 shrink-0" aria-hidden="true" style={{ color: 'var(--calm-accent-deep)', flexShrink: 0 }} />
                    <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--calm-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.title}</span>
                  </div>
                  <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--calm-muted)' }}>
                    <span className="calm-pill neutral">{r.ticketType}</span>
                    {r.assetTag && <span className="calm-mono" style={{ border: '1px solid var(--calm-line)', borderRadius: 6, padding: '2px 6px' }}>{r.assetTag}</span>}
                    <span>last: {new Date(r.lastAt).toLocaleDateString()}</span>
                  </div>
                </div>
                <div style={{ flexShrink: 0, background: 'var(--calm-bad-bg)', borderRadius: 8, padding: '6px 10px', textAlign: 'right' }}>
                  <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1, fontVariantNumeric: 'tabular-nums', color: 'var(--calm-bad)' }}>{r.count}</div>
                  <div style={{ fontSize: 10, color: 'var(--calm-muted)', marginTop: 2 }}>tickets</div>
                </div>
              </div>
              <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {r.ticketNumbers.map((n) => (
                  <span key={n} className="calm-mono" style={{ background: 'var(--calm-hover)', borderRadius: 6, padding: '2px 6px', fontSize: 10, color: 'var(--calm-body)' }}>{n}</span>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Planned canned reports (#56) — non-interactive stubs, as in glass. */}
      <section aria-label="Planned reports" style={{ marginTop: 28 }}>
        <h2 style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--calm-muted)', marginBottom: 8 }}>Planned</h2>
        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(min(260px, 100%), 1fr))' }}>
          <div aria-disabled="true" className="calm-panel" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 16, opacity: 0.6 }}>
            <span style={{ display: 'flex', height: 36, width: 36, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: 'var(--calm-accent-soft)', color: 'var(--calm-accent-deep)' }}>
              <TrendingUp className="h-4 w-4" aria-hidden="true" />
            </span>
            <span style={{ minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: 'var(--calm-ink)' }}>Ticket volume trends</span>
              <span style={{ display: 'block', fontSize: 11, color: 'var(--calm-muted)' }}>Coming soon</span>
            </span>
          </div>
          <div aria-disabled="true" className="calm-panel" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 16, opacity: 0.6 }}>
            <span style={{ display: 'flex', height: 36, width: 36, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: 'var(--calm-accent-soft)', color: 'var(--calm-accent-deep)' }}>
              <CalendarClock className="h-4 w-4" aria-hidden="true" />
            </span>
            <span style={{ minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: 'var(--calm-ink)' }}>SLA compliance</span>
              <span style={{ display: 'block', fontSize: 11, color: 'var(--calm-muted)' }}>Coming soon</span>
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
