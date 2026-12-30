import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getInsightsToday } from '@/api/client';
import type { TodayItem, UpcomingItem } from '@/api/types';
import { Collapsible, EmptyReveal, PageReveal, Stagger } from '@/motion';
import { Choice } from '@/opus/ui';
import { money } from '@/opus/money';

/**
 * Opus Today landing at `/` (F1, #447): the staff "things need you" inbox
 * over GET /api/v1/insights/today. Action/upcoming links navigate as-is —
 * they may carry `open=<uuid>` deep links, which the destination opus views
 * consume in later slices (glass Tickets already does).
 */

/**
 * Every topic/kind string `backend/src/routes/insights.rs` can emit:
 * item topics PEOPLE/TICKETS/LICENSES/WARRANTY/APPS and upcoming kinds
 * ONBOARDING/RENEWAL/WARRANTY. Both PEOPLE (item spelling) and
 * ONBOARDING (upcoming spelling) label as "People"; RENEWAL labels as
 * "Renewals" — no raw enum may reach the UI.
 */
const TOPIC_LABELS: Record<string, string> = {
  PEOPLE: 'People',
  ONBOARDING: 'People',
  TICKETS: 'Tickets',
  LICENSES: 'Licenses',
  WARRANTY: 'Warranty',
  APPS: 'Apps',
  RENEWAL: 'Renewals',
};

/** Canonical chip key: the two People spellings collapse to one chip. */
const canonicalTopic = (t: string) => (t === 'ONBOARDING' ? 'PEOPLE' : t);

/**
 * Headline count word, prototype-literal (Workspace.tsx NUMBER list):
 * 0–10 spell out capitalised, larger counts fall back to the numeral.
 * The 0 headline branch never renders the word ("Nothing needs you
 * right now"), so 'No' only surfaces for direct helper callers.
 */
const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
export function todayCountWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

const topicLabel = (t: string) => TOPIC_LABELS[t] ?? TOPIC_LABELS[canonicalTopic(t)] ?? t;

/** Canonical chip row at zero items (prototype screenshot): every topic
 *  shown with a 0 count so the filter row never disappears. Keys are the
 *  backend item-topic spellings (PEOPLE first, matching insights order). */
const EMPTY_TOPICS = ['PEOPLE', 'TICKETS', 'LICENSES', 'WARRANTY', 'APPS'];

function savingsLine(item: TodayItem): string | null {
  if (item.savings == null) return null;
  const amount = `${money(item.savings, item.savings_currency)}/yr`;
  // Honesty wording (B2): "unused" only when every counted seat carries
  // last_used_at evidence; otherwise the saving is seats assigned 60+ days
  // ago. Never claim more than the API basis supports.
  const basis = item.savings_basis === 'unused' ? 'unused seats' : 'seats assigned over 60 days ago';
  return `Could save ${amount} — ${basis}`;
}

function fmtDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

function relativeDay(iso: string): string {
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  const days = Math.round((d.getTime() - today) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days > 1) return `in ${days} days`;
  if (days === -1) return 'yesterday';
  return `${-days} days ago`;
}

function groupUpcoming(upcoming: UpcomingItem[]): Array<{ date: string; rows: UpcomingItem[] }> {
  const out: Array<{ date: string; rows: UpcomingItem[] }> = [];
  for (const u of upcoming) {
    const last = out[out.length - 1];
    if (last && last.date === u.date) last.rows.push(u);
    else out.push({ date: u.date, rows: [u] });
  }
  return out;
}

export default function OpusToday() {
  const navigate = useNavigate();
  const [topic, setTopic] = useState<'All' | string>('All');
  // The one user-triggered panel on this page (Collapsible): the API
  // carries no "completed" subset of items, so none is fabricated here —
  // the Coming up list is the panel, open by default.
  const [aheadOpen, setAheadOpen] = useState(true);
  const q = useQuery({ queryKey: ['insights-today'], queryFn: getInsightsToday });

  const items = useMemo(() => q.data?.items ?? [], [q.data]);
  const topics = useMemo(() => [...new Set(items.map((i) => canonicalTopic(i.topic)))], [items]);
  // At zero items the observed set is empty; fall back to the canonical
  // topics so the chip row renders (all counts 0). Selecting one only
  // filters `shown` (still empty) — the n===0 empty state below is keyed
  // on the item count, not the filter, so it can never blank the page.
  const displayTopics = items.length === 0 ? EMPTY_TOPICS : topics;
  const current = topic !== 'All' && displayTopics.includes(topic) ? topic : 'All';
  const shown = items.filter((i) => current === 'All' || canonicalTopic(i.topic) === current);
  const counts = useMemo(() => {
    const c: Partial<Record<string, number>> = { All: items.length };
    for (const t of displayTopics) c[t] = items.filter((i) => canonicalTopic(i.topic) === t).length;
    return c;
  }, [items, displayTopics]);
  const groups = useMemo(() => groupUpcoming(q.data?.upcoming ?? []), [q.data]);

  if (q.isPending) {
    return (
      <div className="op-today" role="status" aria-label="Loading today">
        <header>
          <h1>Today</h1>
          <p className="op-quiet">Loading what needs you…</p>
        </header>
      </div>
    );
  }

  if (q.isError) {
    return (
      <div className="op-today">
        <header>
          <h1>Today</h1>
        </header>
        <div>
          <div className="op-alert" role="alert">
            <span>Today couldn’t load. Check your connection and try again.</span>
            <button type="button" className="op-btn" onClick={() => void q.refetch()}>
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const n = items.length;
  return (
    <>
      <div className="op-today">
        <PageReveal as="header">
          <p style={{ margin: 0 }}>
            {new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
          </p>
          <h1>
            {n === 0 ? (
              'Nothing needs you right now'
            ) : (
              <>
                {todayCountWord(n)} {n === 1 ? 'thing needs you today' : 'things need you today'}
              </>
            )}
          </h1>
          <Choice
            label="Topic"
            options={['All', ...displayTopics]}
            value={current}
            onChange={setTopic}
            counts={counts}
            optionLabels={{ All: 'All', ...Object.fromEntries(displayTopics.map((t) => [t, topicLabel(t)])) }}
          />
        </PageReveal>
        {/* No replayKey: a background refetch keeps the same nodes, so the
            cascade never replays (plan B5 rule 6). Stagger caps animated
            items at 12 with the index capped at 8 steps. */}
        <Stagger as="ul" className="op-todo">
          {shown.map((i) => (
            <li key={i.key}>
              <div>
                <b>{i.title}</b>
                <p>{i.why}</p>
                {savingsLine(i) && <p className="op-save">{savingsLine(i)}</p>}
              </div>
              <button
                type="button"
                className="op-btn"
                aria-label={`${i.action}: ${i.title}`}
                onClick={() => navigate(i.link)}
              >
                {i.action}
              </button>
            </li>
          ))}
          {n === 0 && (
            <li>
              <EmptyReveal>
                <b>You are all caught up</b>
                <p>Overdue tickets, leavers, renewals and risky apps will appear here.</p>
              </EmptyReveal>
            </li>
          )}
        </Stagger>
      </div>

      {/* Always rendered (prototype parity): at zero upcoming items the
          section is just the heading over an empty list — no invented copy.
          The Hide/Show toggle only exists when there is something to hide. */}
      <section className="op-ahead">
        <h2>Coming up in the next two weeks</h2>
        {groups.length > 0 && (
          <button
            type="button"
            className="op-text-btn"
            style={{ minHeight: 44 }}
            aria-expanded={aheadOpen}
            aria-controls="op-today-upcoming"
            onClick={() => setAheadOpen((o) => !o)}
          >
            {aheadOpen ? 'Hide upcoming' : 'Show upcoming'}
          </button>
        )}
        <Collapsible open={aheadOpen} id="op-today-upcoming">
            {/* Inline styles replicate opus.css `.op-ahead > ol` / `> li`
                (direct-child selectors the Collapsible wrapper breaks;
                opus.css is outside this card's owned files). */}
            <ol
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                gap: '28px 24px',
                listStyle: 'none',
                margin: 0,
                padding: 0,
              }}
            >
              {groups.map((g) => (
                <li key={g.date} style={{ borderTop: '2px solid var(--op-ink)', paddingTop: 10, minWidth: 0 }}>
                  <time dateTime={g.date}>
                    <b>{fmtDate(g.date)}</b>
                    <small className="op-quiet">{relativeDay(g.date)}</small>
                  </time>
                  <ul>
                    {g.rows.map((u, idx) => (
                      <li key={`${u.kind}-${u.text}-${idx}`}>
                        <button type="button" className="op-text-btn" onClick={() => navigate(u.link)}>
                          {u.text}
                        </button>
                        <small className="op-quiet">{topicLabel(u.kind)}</small>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </Collapsible>
      </section>
    </>
  );
}
