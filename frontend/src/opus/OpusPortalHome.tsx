import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { Check, ClipboardList, Laptop, Plus, Search } from 'lucide-react';
import { getCachedUser, getPortalSummary, listKbArticles, suggestArticles } from '@/api/client';
import type { KbArticle } from '@/api/types';
import {
  AskItDialog,
  type AskPreset,
  DeviceDrawing,
  PortalError,
  PortalLoading,
  PortalTracker,
  coverOf,
  fmtDate,
  fmtShort,
  useDebounced,
} from './OpusPortalShared';
import { OpusEmptyState } from './ui';
import { PageReveal, staggerProps } from '@/motion';

function HelpCard({ article, onAsk, index }: { article: KbArticle; onAsk: () => void; index: number }) {
  const [fixed, setFixed] = useState(false);
  const paragraphs = article.body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return (
    <div className="op-p-answer" {...staggerProps(index)}>
      <h2>{article.title}</h2>
      {paragraphs.map((p, i) => (
        <p key={i}>{p}</p>
      ))}
      {fixed ? (
        <p role="status">
          <Check aria-hidden="true" className="h-4 w-4" /> Great, no need to contact IT.
        </p>
      ) : (
        <div className="op-p-actions">
          <button type="button" className="op-btn" onClick={() => setFixed(true)}>
            That fixed it
          </button>
          <button type="button" className="op-btn" onClick={onAsk}>
            Still stuck, ask IT
          </button>
        </div>
      )}
    </div>
  );
}

export default function OpusPortalHome() {
  const navigate = useNavigate();
  const me = getCachedUser();
  const [q, setQ] = useState('');
  const [topic, setTopic] = useState<string | null>(null);
  const [ask, setAsk] = useState<AskPreset | null>(null);
  const debouncedQ = useDebounced(q);

  const summary = useQuery({ queryKey: ['portal-summary'], queryFn: getPortalSummary });
  const chips = useQuery({
    queryKey: ['kb-articles', 'portal-chips'],
    queryFn: () => listKbArticles({ limit: 8 }),
  });
  const words = debouncedQ.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const suggest = useQuery({
    queryKey: ['kb-suggest', debouncedQ.trim()],
    queryFn: () => suggestArticles(debouncedQ.trim()),
    enabled: words.length > 0,
  });

  const chipArticles = chips.data?.items ?? [];
  const found = words.length > 0 ? (suggest.data ?? []).slice(0, 2) : chipArticles.filter((k) => k.id === topic);
  const firstName = (summary.data?.user.name ?? me?.name ?? '').split(' ')[0];
  const onboarding = summary.data?.onboarding ?? null;
  const openRecent = (summary.data?.recent_tickets ?? []).filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS');

  return (
    <div className="op-p-home">
      {/* Hero reveal: PageReveal sequences the greeting, ask box, topic
          chips and answers. The hero element itself is mounted outside
          every query conditional, so the pending→success swap in
          .op-p-mine below never remounts (and never replays) it. */}
      <PageReveal as="div" className="op-p-hello">
        <h1>Hi {firstName}, what do you need?</h1>
        <label className="op-p-ask">
          <Search aria-hidden="true" className="h-5 w-5 shrink-0" />
          <input
            id="help-search"
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setTopic(null);
            }}
            placeholder="Describe the problem, such as “VPN drops”"
            aria-label="Describe the problem"
          />
        </label>
        {chipArticles.length > 0 && (
          <div className="op-p-topics">
            {chipArticles.map((k) => (
              <button
                key={k.id}
                type="button"
                aria-pressed={topic === k.id}
                onClick={() => {
                  setQ('');
                  setTopic(topic === k.id ? null : k.id);
                }}
              >
                {k.title}
              </button>
            ))}
          </div>
        )}
        <div aria-live="polite">
          {found.map((k, i) => (
            <HelpCard key={k.id} index={i} article={k} onAsk={() => setAsk({ subject: q.trim() || k.title, ticketType: 'SERVICE_REQUEST' })} />
          ))}
          {words.length > 0 && suggest.isFetched && found.length === 0 && (
            <div className="op-p-answer" {...staggerProps(0)}>
              <h2>No article covers that yet</h2>
              <div className="op-p-actions">
                <button type="button" className="op-btn primary" onClick={() => setAsk({ subject: q.trim(), ticketType: 'SERVICE_REQUEST' })}>
                  Ask IT
                </button>
              </div>
            </div>
          )}
        </div>
      </PageReveal>

      <div className="op-p-mine">
        {summary.isPending ? (
          <PortalLoading label="Loading your portal…" />
        ) : summary.isError ? (
          <PortalError error={summary.error} fallback="Could not load your requests and devices." onRetry={() => void summary.refetch()} />
        ) : (
          <>
            {onboarding && (
              <p className="op-p-notice">
                <b>
                  {onboarding.event_type === 'OFFBOARDING'
                    ? `Your last day is ${onboarding.start_date ? fmtDate(onboarding.start_date) : ''}.`.replace(' .', '.').replace('  ', ' ')
                    : `Welcome. You start on ${onboarding.start_date ? fmtDate(onboarding.start_date) : ''}.`.replace(' .', '.').replace('  ', ' ')}
                </b>{' '}
                <Link to="/portal/team">See what happens with your devices</Link>
              </p>
            )}
            <section>
              <header className="op-p-sec-head">
                <h2>Your open requests</h2>
                <button type="button" className="op-btn primary" onClick={() => setAsk({})}>
                  <Plus aria-hidden="true" className="h-4 w-4" />
                  Ask IT for help
                </button>
              </header>
              {openRecent.length ? (
                <ul className="op-p-requests">
                  {openRecent.map((t, i) => (
                    <li key={t.id} {...staggerProps(i)}>
                      <button type="button" onClick={() => navigate(`/portal/tickets?open=${t.id}`)}>
                        <span>
                          <b>{t.title}</b>
                          <small>
                            {t.ticket_number} · {fmtShort(t.updated_at)}
                          </small>
                        </span>
                        <PortalTracker status={t.status} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <OpusEmptyState compact icon={ClipboardList} title="Nothing open" description="Anything you ask for will show its progress here." />
              )}
            </section>
            <section>
              <header className="op-p-sec-head">
                <h2>Your devices</h2>
                <Link to="/portal/assets">See all</Link>
              </header>
              {(summary.data?.devices ?? []).length ? (
                <ul className="op-p-shelf">
                  {(summary.data?.devices ?? []).map((a, i) => {
                    const cover = coverOf(a.warranty_expiry);
                    return (
                      <li key={a.id} {...staggerProps(i)}>
                        <DeviceDrawing category={a.category} />
                        <b>{a.name ?? a.asset_tag}</b>
                        <small>
                          {cover === 'Expired'
                            ? 'Out of cover'
                            : cover === 'No cover date'
                              ? 'No cover date recorded'
                              : `Covered until ${fmtDate(a.warranty_expiry)}`}
                        </small>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <OpusEmptyState compact icon={Laptop} title="No devices yet" />
              )}
            </section>
          </>
        )}
      </div>
      {ask && <AskItDialog preset={ask} onClose={() => setAsk(null)} />}
    </div>
  );
}
