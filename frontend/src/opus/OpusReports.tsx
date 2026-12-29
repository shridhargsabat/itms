import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Check, Copy, Download, FileSearch, Printer, Repeat } from 'lucide-react';
import { ApiError, getRepeatIncidents, getReport } from '@/api/client';
import type { RepeatIncident, ReportCell, ReportColumn, ReportGroup } from '@/api/types';
import Select from '@/components/Select';
import { Badge, Choice, Find, OpusEmptyState, fmtDateGB } from '@/opus/ui';
import { money } from '@/opus/money';
import { Stagger, StaggerItem, staggerProps } from '@/motion';

/**
 * Opus Reports (F8, #454) — the B3 7-report suite plus the legacy
 * repeat-incidents report as an 8th grouped entry (glass parity).
 *
 * Parity / contract notes (brief §3–§5):
 * - Server `title/about/group/dated/summary/generated_for` are rendered
 *   verbatim from the payload — never recomputed client-side. The local
 *   registry below only drives the grouped nav (and which control a report
 *   gets before its payload arrives).
 * - Dated reports get the 7/28-day `Choice` (days in the queryKey); undated
 *   reports get a client-side `Find` over the formatted rows.
 * - Copy TSV and Download CSV act on the FILTERED rows. CSV = UTF-8 BOM +
 *   quote escaping + formula-injection escaping (string cells only).
 * - All three actions (Copy / Download / Print) are disabled on zero rows
 *   (card #454 overrides the prototype, which left Print enabled).
 * - The B3 endpoints are staff-tier while `/reports` carries no nav staff
 *   flag: OpusShell hides Reports for non-staff, and a direct load by an
 *   employee renders the in-surface staff panel on 403 (via ApiError
 *   status, never message matching). Repeat-incidents is not staff-gated
 *   server-side, so its branch keeps working if reached.
 * - Motion (C10): summary/body panel swap via shared `StaggerItem`
 *   (immediate finite animation, keyed by report+period so filter/refetch
 *   never replays it), rows via shared `staggerProps` (≤12). Deliberately
 *   NOT `Reveal`: its pending state statically applies opacity/transform
 *   with no `@media print` reset, which would print a tall/unrevealed
 *   panel faded+offset. StaggerItem has no pending state — at rest
 *   (incl. print) elements carry their own styles, so `@media print`
 *   output is unchanged.
 */

interface ReportEntry {
  id: string;
  title: string;
  group: ReportGroup;
  dated: boolean;
}

/** Display order = grouped (Tickets → Devices → Software → People). */
const GROUPS: ReportGroup[] = ['Tickets', 'Devices', 'Software', 'People'];

const REPEAT_ID = 'repeat-incidents';

const ENTRIES: ReportEntry[] = [
  { id: 'team-performance', title: 'Team performance', group: 'Tickets', dated: true },
  { id: 'problem-types', title: 'Problem types', group: 'Tickets', dated: true },
  { id: REPEAT_ID, title: 'Repeat incidents', group: 'Tickets', dated: false },
  { id: 'asset-register', title: 'Asset register', group: 'Devices', dated: false },
  { id: 'replacement-plan', title: 'Replacement plan', group: 'Devices', dated: false },
  { id: 'license-usage', title: 'License use and savings', group: 'Software', dated: false },
  { id: 'app-risk', title: 'App risk register', group: 'Software', dated: false },
  { id: 'leaver-check', title: 'Leaver check', group: 'People', dated: false },
];

const COPY_BLOCKED = 'Your browser blocked copying. Select the table and copy it by hand.';

// ── Cell formatting (prototype `show()`/`fmtDate`, UTC-pinned for date-only
// strings so a western-TZ browser never shifts YYYY-MM-DD back a day) ───────

const reportDateFmt = new Intl.DateTimeFormat('en-GB', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

function formatReportDate(s: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) return reportDateFmt.format(d);
  }
  return fmtDateGB(s);
}

export function formatCell(c: ReportCell, col: ReportColumn): string {
  if (c === null || c === '') return '–';
  if (col.type === 'money') {
    const n = Number(c);
    return Number.isFinite(n) ? money(n) : String(c);
  }
  if (col.type === 'date') return formatReportDate(String(c));
  if (col.type === 'percent') return `${c}%`;
  return String(c);
}

function isNumberColumn(col: ReportColumn): boolean {
  return col.type === 'money' || col.type === 'number' || col.type === 'percent';
}

// ── Export text (prototype lib/reports.ts `safe`/`quote`/`toText`) ─────────
// ① Formula-injection first: string cells starting with =, +, -, @, tab or
// CR get a leading apostrophe (numbers are never escaped — a numeric -5
// stays -5 so sheets can sum it). ② Then quote iff the cell contains the
// separator or a quote/CR/LF, doubling internal quotes. Escape BEFORE
// quoting. Rows join with \r\n; null exports as empty.

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function safeCell(c: ReportCell | string): string {
  return typeof c === 'string' && FORMULA_PREFIX.test(c) ? `'${c}` : String(c ?? '');
}

function quoteCell(s: string, sep: string): string {
  return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** Header + rows as TSV (`\t`, for clipboard) or CSV (`,`, for download). */
export function toText(columns: ReportColumn[], rows: ReportCell[][], sep: ',' | '\t'): string {
  const header = columns.map((c) => c.name + (c.type === 'percent' ? ' (%)' : ''));
  return [header, ...rows]
    .map((r) => r.map((c) => quoteCell(safeCell(c), sep)).join(sep))
    .join('\r\n');
}

/** Client-side CSV of the repeat-incident findings — glass `repeatIncidentsCsv` verbatim. */
function csvCell(v: string | number | null): string {
  const s = v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function repeatIncidentsCsv(rows: RepeatIncident[]): string {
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

/** Download via a body-attached anchor — Firefox ignores detached-anchor clicks. */
function downloadCsv(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ── View ────────────────────────────────────────────────────────────────────

export default function OpusReports() {
  const [id, setId] = useState('team-performance');
  const [period, setPeriod] = useState<7 | 28>(28);
  const [q, setQ] = useState('');
  const [copied, setCopied] = useState<'' | 'yes' | 'no'>('');
  const [repeatDays, setRepeatDays] = useState(90);
  const [repeatMin, setRepeatMin] = useState(2);

  const entry = ENTRIES.find((e) => e.id === id) ?? ENTRIES[0];
  const isRepeat = id === REPEAT_ID;

  const suite = useQuery({
    queryKey: ['report', id, period],
    queryFn: () => getReport(id, entry.dated ? period : undefined),
    enabled: !isRepeat,
  });

  const repeat = useQuery({
    queryKey: ['repeat-incidents', repeatDays, repeatMin],
    queryFn: () => getRepeatIncidents({ days: repeatDays, min_count: repeatMin }),
    enabled: isRepeat,
  });

  const data = suite.data;
  const shownRows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    if (!needle) return data.rows;
    return data.rows.filter((r) =>
      r.map((c, i) => formatCell(c, data.columns[i])).join(' ').toLowerCase().includes(needle),
    );
  }, [data, q]);

  const findings = repeat.data ?? [];
  const is403 = suite.isError && suite.error instanceof ApiError && suite.error.status === 403;

  const pick = (next: string) => {
    setId(next);
    setQ('');
    setCopied('');
  };

  const setFilter = (v: string) => {
    setQ(v);
    setCopied('');
  };

  const copySuite = async () => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(toText(data.columns, shownRows, '\t'));
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  };

  const downloadSuite = () => {
    if (!data || shownRows.length === 0) return;
    // The leading BOM tells Excel the file is UTF-8, so names such as Tomás open correctly.
    downloadCsv(
      `${data.id}-${new Date().toISOString().slice(0, 10)}.csv`,
      '\ufeff' + toText(data.columns, shownRows, ','),
    );
  };

  const exportRepeat = () => {
    if (findings.length === 0) return;
    downloadCsv(`repeat-incidents-${repeatDays}d.csv`, repeatIncidentsCsv(findings));
  };

  const suiteActionsDisabled = !data || suite.isLoading || suite.isError || shownRows.length === 0;
  const repeatActionsDisabled =
    findings.length === 0 || repeat.isLoading || repeat.isError;

  return (
    <>
      {/* Audit #16: shared ~44px page-head (the sidebar/report titles were
          ~30px regular, lighter than every other page). */}
      <header className="op-page-head">
        <div>
          <h1>Reports</h1>
          <p>Answers from your tickets, devices, software and people.</p>
        </div>
      </header>
      <div className="op-reports">
      <nav className="op-reports-nav" aria-label="Reports">
        {GROUPS.map((g) => (
          <div key={g} className="op-reports-group">
            <h2>{g}</h2>
            <ul>
              {ENTRIES.filter((e) => e.group === g).map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    aria-current={e.id === id ? 'true' : undefined}
                    onClick={() => pick(e.id)}
                  >
                    {e.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="op-reports-pick">
        <span>Report</span>
        <Select
          ariaLabel="Report"
          value={id}
          onChange={pick}
          options={ENTRIES.map((e) => ({ value: e.id, label: `${e.group} — ${e.title}` }))}
        />
      </div>

      <article className="op-reports-article">
        {isRepeat ? (
          <>
            <header>
              <h2>Repeat incidents</h2>
              <p>
                Repeat-incident detection — tickets grouped by title + asset to
                surface recurring issues (no problem records, just insight).
              </p>
            </header>

            <div className="op-reports-tools">
              <div className="op-reports-filters">
                <span className="op-reports-filter">
                  <label htmlFor="op-reports-days">Look back</label>
                  <Select
                    id="op-reports-days"
                    ariaLabel="Look back"
                    value={String(repeatDays)}
                    onChange={(v) => setRepeatDays(Number(v))}
                    options={[
                      { value: '30', label: '30 days' },
                      { value: '90', label: '90 days' },
                      { value: '180', label: '6 months' },
                      { value: '365', label: '12 months' },
                    ]}
                  />
                </span>
                <span className="op-reports-filter">
                  <label htmlFor="op-reports-min">Show groups with</label>
                  <Select
                    id="op-reports-min"
                    ariaLabel="Minimum occurrences"
                    value={String(repeatMin)}
                    onChange={(v) => setRepeatMin(Number(v))}
                    options={[
                      { value: '2', label: '≥ 2 tickets' },
                      { value: '3', label: '≥ 3 tickets' },
                      { value: '5', label: '≥ 5 tickets' },
                    ]}
                  />
                  <span>occurrences</span>
                </span>
                {repeat.isFetching && !repeat.isLoading && (
                  <span className="op-reports-refresh">refreshing…</span>
                )}
              </div>
              <div className="op-reports-actions">
                <button
                  type="button"
                  className="op-btn"
                  onClick={exportRepeat}
                  disabled={repeatActionsDisabled}
                  title={findings.length === 0 ? 'No findings to export' : 'Download these findings as CSV'}
                >
                  <Download aria-hidden="true" className="h-5 w-5" /> Download CSV
                </button>
              </div>
            </div>

            {/* Panel-swap entrance on report pick (shared StaggerItem). */}
            <StaggerItem key={id} index={0}>
            {repeat.isError ? (
              <div role="alert" className="op-reports-alert">
                <div className="op-reports-alert-text">
                  <p className="op-reports-alert-title">Couldn&apos;t load repeat incidents</p>
                  <p>
                    {repeat.error instanceof Error
                      ? repeat.error.message
                      : 'Something went wrong while fetching the report.'}
                  </p>
                </div>
                <button type="button" className="op-btn" onClick={() => void repeat.refetch()}>
                  Retry
                </button>
              </div>
            ) : repeat.isLoading ? (
              <div className="op-reports-skelbox" aria-label="Loading repeat incidents">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="op-reports-skel" />
                ))}
              </div>
            ) : findings.length === 0 ? (
              <OpusEmptyState compact icon={Repeat} title="No repeat patterns in this window" description="The service desk is healthy." />
            ) : (
              <>
                <Stagger className="op-rep-list">
                  {findings.map((r) => (
                    <div key={`${r.title}|${r.assetTag ?? ''}`} className="op-rep-card">
                      <div className="op-rep-head">
                        <div className="op-rep-main">
                          <div className="op-rep-title">
                            <Repeat aria-hidden="true" className="h-5 w-5 shrink-0" />
                            <span>{r.title}</span>
                          </div>
                          <div className="op-rep-meta">
                            <Badge v={r.ticketType} tone="neutral" />
                            {r.assetTag && <span className="op-rep-tag">{r.assetTag}</span>}
                            <span>last: {fmtDateGB(r.lastAt)}</span>
                          </div>
                        </div>
                        <div className="op-rep-count">
                          <div className="op-rep-countnum">{r.count}</div>
                          <div className="op-rep-countlabel">tickets</div>
                        </div>
                      </div>
                      <div className="op-rep-chips">
                        {r.ticketNumbers.map((n) => (
                          <Badge key={n} tone="neutral">{n}</Badge>
                        ))}
                      </div>
                    </div>
                  ))}
                </Stagger>
                <p className="op-reports-foot">
                  {findings.length} {findings.length === 1 ? 'finding' : 'findings'}
                </p>
              </>
            )}
            </StaggerItem>
          </>
        ) : (
          <>
            {!is403 && (
              <header>
                <h2>{data?.title ?? entry.title}</h2>
                {data && <p>{data.about}</p>}
              </header>
            )}

            {is403 ? (
              <div role="alert" className="op-reports-panel">
                <h2>Reports are for IT staff.</h2>
                <p>Your role can&apos;t open reports. If you need one, ask IT support.</p>
                <Link to="/" className="op-btn">
                  Back to Today
                </Link>
              </div>
            ) : (
              <>
                {data && (
                  <StaggerItem as="p" index={0} className="op-reports-finding">
                    {data.summary}
                  </StaggerItem>
                )}

                <div className="op-reports-tools">
                  {entry.dated ? (
                    <Choice
                      label="Period"
                      options={['7', '28']}
                      optionLabels={{ '7': 'Last 7 days', '28': 'Last 28 days' }}
                      value={String(period)}
                      onChange={(v) => {
                        setPeriod(Number(v) as 7 | 28);
                        setCopied('');
                      }}
                    />
                  ) : (
                    <Find label="Filter this report" value={q} onChange={setFilter} />
                  )}
                  <div className="op-reports-actions">
                    <button
                      type="button"
                      className="op-btn primary"
                      disabled={suiteActionsDisabled}
                      onClick={() => void copySuite()}
                    >
                      {copied === 'yes' ? (
                        <Check aria-hidden="true" className="h-5 w-5" />
                      ) : (
                        <Copy aria-hidden="true" className="h-5 w-5" />
                      )}
                      {copied === 'yes' ? 'Copied' : 'Copy for a spreadsheet'}
                    </button>
                    <button
                      type="button"
                      className="op-btn"
                      disabled={suiteActionsDisabled}
                      onClick={downloadSuite}
                    >
                      <Download aria-hidden="true" className="h-5 w-5" /> Download CSV
                    </button>
                    <button
                      type="button"
                      className="op-btn"
                      disabled={suiteActionsDisabled}
                      onClick={() => window.print()}
                    >
                      <Printer aria-hidden="true" className="h-5 w-5" /> Print
                    </button>
                  </div>
                </div>

                <p
                  role="status"
                  className={copied === 'no' ? 'op-reports-copyerr' : 'sr-only'}
                >
                  {copied === 'no' ? COPY_BLOCKED : copied === 'yes' ? 'Report copied' : ''}
                </p>

                {/* Panel-swap entrance: keyed by report+period so picking a
                    new report (or period) replays it, while typing in the
                    client-side Find filter or a background refetch does not. */}
                <StaggerItem key={`${id}-${period}`} index={0}>
                {suite.isError ? (
                  <div role="alert" className="op-reports-alert">
                    <div className="op-reports-alert-text">
                      <p className="op-reports-alert-title">Couldn&apos;t load this report</p>
                      <p>
                        {suite.error instanceof Error
                          ? suite.error.message
                          : 'Something went wrong while fetching the report.'}
                      </p>
                    </div>
                    <button type="button" className="op-btn" onClick={() => void suite.refetch()}>
                      Retry
                    </button>
                  </div>
                ) : suite.isLoading || !data ? (
                  <div className="op-reports-skelbox" aria-label="Loading report">
                    {[0, 1, 2].map((i) => (
                      <div key={i} className="op-reports-skel" />
                    ))}
                  </div>
                ) : shownRows.length ? (
                  <div
                    className="op-reports-scroll"
                    tabIndex={0}
                    role="region"
                    aria-label={`${data.title} table`}
                  >
                    <table>
                      <thead>
                        <tr>
                          {data.columns.map((c) => (
                            <th
                              key={c.name}
                              scope="col"
                              className={isNumberColumn(c) ? 'op-reports-num' : undefined}
                            >
                              {c.name}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {shownRows.map((r, i) => (
                          <tr key={i} {...staggerProps(i)}>
                            {r.map((c, j) => (
                              <td
                                key={j}
                                className={isNumberColumn(data.columns[j]) ? 'op-reports-num' : undefined}
                              >
                                {formatCell(c, data.columns[j])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : q ? (
                  <OpusEmptyState compact icon={FileSearch} title="No rows match your filter" onClear={() => setFilter('')} />
                ) : (
                  <OpusEmptyState compact icon={FileSearch} title="Nothing to report" />
                )}
                </StaggerItem>

                {data && (
                  <p className="op-reports-foot">
                    {shownRows.length} {shownRows.length === 1 ? 'row' : 'rows'}
                    {q ? ` of ${data.rows.length}` : ''}. {data.generated_for}
                  </p>
                )}
              </>
            )}
          </>
        )}
      </article>
      </div>
    </>
  );
}
