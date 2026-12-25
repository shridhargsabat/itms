import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Pencil, Plus, Search, Trash2, Zap } from 'lucide-react';
import {
  createCanned, createKbArticle, deleteCanned, deleteKbArticle, getCachedUser, getKbArticle,
  listCanned, listKbArticles, updateKbArticle,
} from '@/api/client';
import type { KbArticle } from '@/api/types';
import { TICKET_TYPES } from '@/api/types';
import { formatDate } from '@/lib/utils';
import { formatEnum } from '@/lib/formatEnum';
import { useServerPagination } from '@/lib/usePagination';
import Select from '@/components/Select';
import { CalmDrawer, CalmModal } from './CalmDialog';

/**
 * Calm Knowledge Base — behaviour parity with views/KnowledgeBase.tsx:
 * articles by ticket type + canned responses, server pagination, ?open=
 * deep-link fetch for off-page targets (R4-CT-06), rows_affected 404 on
 * update surfaces as an error (PR #357), staff = create/edit, admin =
 * delete. Search is debounced ~300ms into the `search` URL param via a
 * functional setParams (preserving ?open=), same pattern as CalmMasters.
 * Body text is plain pre-wrap text, exactly as glass renders it (no markdown).
 */
const TYPE_OPTIONS = TICKET_TYPES.map((t) => ({ value: t, label: formatEnum(t) }));

export default function CalmKnowledgeBase() {
  const user = getCachedUser();
  const isStaff = user?.role !== 'EMPLOYEE';
  const isAdmin = user?.role === 'ADMIN';
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const search = params.get('search') ?? '';

  const [typeFilter, setTypeFilter] = useState('ALL');
  const [tab, setTab] = useState<'articles' | 'canned'>('articles');
  const [editing, setEditing] = useState<KbArticle | null>(null);
  const [creating, setCreating] = useState(false);
  const [showCannedForm, setShowCannedForm] = useState(false);
  const [reading, setReading] = useState<KbArticle | null>(null);
  const [confirmDelArticle, setConfirmDelArticle] = useState<string | null>(null);
  const [confirmDelCanned, setConfirmDelCanned] = useState<string | null>(null);

  // Debounced search: input is local, the debounced value lands in the URL
  // param with a functional update so ?open= survives typing (CalmMasters).
  const [searchInput, setSearchInput] = useState(search);
  useEffect(() => { setSearchInput(search); }, [search]);
  useEffect(() => {
    if (searchInput === search) return;
    const t = window.setTimeout(() => {
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        if (searchInput) next.set('search', searchInput); else next.delete('search');
        return next;
      }, { replace: true });
    }, 300);
    return () => window.clearTimeout(t);
  }, [searchInput, search, setParams]);

  const { page, pageSize, setPage, offset } = useServerPagination(20);

  const articles = useQuery({
    queryKey: ['kb-articles', typeFilter, search, page, pageSize],
    queryFn: () =>
      listKbArticles({ ticket_type: typeFilter, search: search || undefined, limit: pageSize, offset }),
  });
  // Any type filter or search change resets to page 1 (setPage is the stable
  // state setter from useServerPagination).
  useEffect(() => { setPage(1); }, [typeFilter, search, setPage]);

  // ?open= deep link to an article off the current page — fetch it directly
  // (mirrors glass R4-CT-06). Gated on the list having settled so an on-page
  // target never triggers it.
  const openOnPage = Boolean(openId && articles.data?.items.some((a) => a.id === openId));
  const openArticleQuery = useQuery({
    queryKey: ['kb-article', openId],
    queryFn: () => getKbArticle(openId!),
    enabled: Boolean(openId && articles.data && !openOnPage),
    retry: false,
  });
  const openArticle = !openOnPage ? openArticleQuery.data : undefined;
  const canned = useQuery({ queryKey: ['kb-canned'], queryFn: () => listCanned() });

  // Purge deferred until ?open= no longer keys the deleted article.
  const [pendingPurge, setPendingPurge] = useState<string | null>(null);
  useEffect(() => {
    if (pendingPurge && openId !== pendingPurge) {
      qc.removeQueries({ queryKey: ['kb-article', pendingPurge] });
      setPendingPurge(null);
    }
  }, [openId, pendingPurge, qc]);

  const delArticle = useMutation({
    mutationFn: (id: string) => deleteKbArticle(id),
    onSuccess: (_data, id) => {
      qc.invalidateQueries({ queryKey: ['kb-articles'] });
      qc.cancelQueries({ queryKey: ['kb-article', id] });
      setConfirmDelArticle(null);
      setReading((r) => (r?.id === id ? null : r));
      if (id === openId) {
        setPendingPurge(id);
        setParams((prev) => {
          const next = new URLSearchParams(prev);
          next.delete('open');
          return next;
        }, { replace: true });
      } else {
        qc.removeQueries({ queryKey: ['kb-article', id] });
      }
    },
  });
  const delCanned = useMutation({
    mutationFn: (id: string) => deleteCanned(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['kb-canned'] });
      setConfirmDelCanned(null);
    },
  });

  const openEdit = (a: KbArticle) => { setReading(null); setEditing(a); };

  const articleActions = (a: KbArticle) => {
    if (confirmDelArticle === a.id) {
      // Mutex: when this article's reader drawer is open it owns the only
      // Confirm/No pair — suppress the row (list / deep-link card) pair so
      // exactly one confirm set exists in the DOM.
      if (reading?.id === a.id) return null;
      return (
        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12 }}>Delete {a.title}?</span>
          <button
            type="button" className="calm-btn danger" style={{ minHeight: 32, padding: '4px 10px' }}
            disabled={delArticle.isPending}
            onClick={() => delArticle.mutate(a.id)}
          >
            {delArticle.isPending ? 'Deleting…' : 'Confirm'}
          </button>
          <button
            type="button" className="calm-btn" style={{ minHeight: 32, padding: '4px 10px' }}
            disabled={delArticle.isPending}
            onClick={() => setConfirmDelArticle(null)}
          >
            No
          </button>
        </span>
      );
    }
    return (
      <span style={{ display: 'inline-flex', gap: 4 }}>
        {isStaff && (
          <button
            type="button" className="calm-iconbtn" aria-label={`Edit ${a.title}`} title="Edit"
            disabled={delArticle.isPending}
            onClick={() => openEdit(a)}
          >
            <Pencil className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        {isAdmin && (
          <button
            type="button" className="calm-iconbtn" style={{ color: 'var(--calm-bad)' }}
            aria-label={`Delete ${a.title}`} title="Delete"
            disabled={delArticle.isPending}
            onClick={() => setConfirmDelArticle(a.id)}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </span>
    );
  };

  const pages = Math.max(1, Math.ceil((articles.data?.total ?? 0) / pageSize));

  return (
    <div>
      <div className="calm-top">
        <div>
          <h1>Knowledge Base</h1>
          <p>Solutions by ticket type · canned responses for agents</p>
        </div>
        {isStaff && (
          <span style={{ marginLeft: 'auto' }}>
            <button type="button" className="calm-btn primary" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" /> New article
            </button>
          </span>
        )}
      </div>

      {isStaff && (
        <div className="calm-tabs" role="group" aria-label="Knowledge base views" style={{ marginBottom: 14 }}>
          <button
            type="button" className={`calm-chip${tab === 'articles' ? ' on' : ''}`}
            aria-pressed={tab === 'articles'} onClick={() => setTab('articles')}
          >
            Articles
          </button>
          <button
            type="button" className={`calm-chip${tab === 'canned' ? ' on' : ''}`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            aria-pressed={tab === 'canned'} onClick={() => setTab('canned')}
          >
            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
            Canned responses
          </button>
        </div>
      )}

      {tab === 'articles' ? (
        <>
          <div className="calm-filters">
            <div className="calm-tabs" role="group" aria-label="Ticket type filter">
              {['ALL', ...TICKET_TYPES].map((t) => (
                <button
                  key={t} type="button"
                  className={`calm-chip${typeFilter === t ? ' on' : ''}`}
                  aria-pressed={typeFilter === t}
                  onClick={() => setTypeFilter(t)}
                >
                  {t === 'ALL' ? 'All types' : formatEnum(t)}
                </button>
              ))}
            </div>
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                setParams((prev) => {
                  const next = new URLSearchParams(prev);
                  if (searchInput) next.set('search', searchInput); else next.delete('search');
                  return next;
                }, { replace: true });
              }}
              className="calm-fsearch"
              style={{ marginLeft: 'auto' }}
            >
              <Search className="h-4 w-4 shrink-0" aria-hidden="true" style={{ flexShrink: 0 }} />
              <input
                name="search" type="search" inputMode="search"
                aria-label="Search articles" placeholder="Search articles…"
                value={searchInput} onChange={(e) => setSearchInput(e.target.value)}
              />
            </form>
          </div>

          {/* While the reader drawer is open the delete error renders inside
              it (visible); this list alert covers row-initiated deletes. */}
          {delArticle.isError && !reading && (
            <div role="alert" className="calm-alert" style={{ marginBottom: 12 }}>
              Couldn&apos;t delete article{delArticle.error instanceof Error ? ` — ${delArticle.error.message}` : ''}
              <button type="button" className="calm-btn" style={{ marginLeft: 10 }} onClick={() => delArticle.reset()}>Dismiss</button>
            </div>
          )}

          {articles.isError ? (
            <div role="alert" className="calm-panel calm-empty">
              <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn&apos;t load articles</p>
              <p style={{ margin: '6px 0 12px' }}>
                {articles.error instanceof Error ? articles.error.message : 'Something went wrong while fetching articles.'}
              </p>
              <button type="button" className="calm-btn" onClick={() => void articles.refetch()}>Retry</button>
            </div>
          ) : (
            <>
              {/* Off-page ?open= deep-link target, fetched above (glass parity). */}
              {openArticle && (
                <section
                  aria-label={`Article: ${openArticle.title}`}
                  className="calm-panel"
                  style={{ padding: '14px 16px', marginBottom: 12, borderColor: 'var(--calm-accent)' }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <span className="calm-pill neutral">{formatEnum(openArticle.ticket_type)}</span>
                        {openArticle.source_ticket_id && (
                          <Link to={`/tickets?open=${openArticle.source_ticket_id}`} style={{ fontSize: 11, color: 'var(--calm-accent-deep)' }}>
                            from ticket
                          </Link>
                        )}
                        <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--calm-ink)', margin: 0 }}>{openArticle.title}</h3>
                      </div>
                      <p className="calm-kb-body">{openArticle.body}</p>
                      <p className="calm-mut" style={{ fontSize: 11, marginTop: 6 }}>
                        {openArticle.updated_by_name ?? '—'} · {formatDate(openArticle.updated_at)}
                      </p>
                    </div>
                    <span onClick={(e) => e.stopPropagation()}>{articleActions(openArticle)}</span>
                  </div>
                </section>
              )}
              {!openArticle && openId && !openOnPage && openArticleQuery.isPending && articles.data && (
                <p className="calm-mut" style={{ fontSize: 13, marginBottom: 12 }}>Loading linked article…</p>
              )}
              {!openArticle && openId && !openOnPage && openArticleQuery.isError && (
                <p className="calm-mut" style={{ fontSize: 13, marginBottom: 12 }}>Linked article could not be loaded.</p>
              )}

              {!articles.isLoading && !openArticle && (articles.data?.items.length ?? 0) === 0 ? (
                <div className="calm-panel calm-empty">
                  <BookOpen className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
                  <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No articles yet</p>
                  <p style={{ margin: '6px 0 12px' }}>
                    {isStaff
                      ? 'Capture your first resolved ticket via “Convert to article”.'
                      : 'No solutions match this search. Try different keywords.'}
                  </p>
                  {isStaff && (
                    <button type="button" className="calm-btn primary" onClick={() => setCreating(true)}>
                      <Plus className="h-4 w-4" aria-hidden="true" /> New article
                    </button>
                  )}
                </div>
              ) : (
                <div className="calm-tblwrap">
                  <div className="calm-tblscroll">
                    <table className="calm-tbl" style={{ minWidth: (isStaff || isAdmin) ? 720 : 640 }}>
                      <caption className="sr-only">Knowledge base articles</caption>
                      <thead>
                        <tr>
                          <th scope="col">Article</th>
                          <th scope="col">Type</th>
                          <th scope="col">Updated</th>
                          {(isStaff || isAdmin) && <th scope="col">Actions</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {articles.isLoading && [0, 1, 2].map((i) => (
                          <tr key={i}><td colSpan={4}><div className="calm-skel" style={{ width: '60%' }} /></td></tr>
                        ))}
                        {articles.data?.items.map((a) => (
                          <tr
                            key={a.id}
                            tabIndex={0}
                            className={a.id === openId ? 'sel' : undefined}
                            aria-selected={a.id === openId}
                            onClick={() => setReading(a)}
                            onKeyDown={(e) => {
                              // Row keys only act on the row itself: keydown from an
                              // inner Edit/Delete button bubbles here, and
                              // preventDefault() would cancel that button's
                              // activation and open the reader instead.
                              if (e.target !== e.currentTarget) return;
                              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setReading(a); }
                            }}
                          >
                            <td style={{ whiteSpace: 'normal', minWidth: 0 }}>
                              <span style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>{a.title}</span>
                              {a.source_ticket_id && (
                                <Link
                                  to={`/tickets?open=${a.source_ticket_id}`}
                                  style={{ fontSize: 11, color: 'var(--calm-accent-deep)', marginLeft: 8 }}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  from ticket
                                </Link>
                              )}
                              <p className="calm-kb-body calm-mut">{a.body}</p>
                            </td>
                            <td><span className="calm-pill neutral">{formatEnum(a.ticket_type)}</span></td>
                            <td>
                              <span>{a.updated_by_name ?? '—'}</span>
                              <span className="calm-mut" style={{ display: 'block', fontSize: 11 }}>{formatDate(a.updated_at)}</span>
                            </td>
                            {(isStaff || isAdmin) && (
                              <td onClick={(e) => e.stopPropagation()}>{articleActions(a)}</td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {!articles.isLoading && (articles.data?.total ?? 0) > 0 && (
                    <div className="calm-pager">
                      <span>{articles.data?.total} articles · page {page} of {pages}</span>
                      <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                        <button type="button" className="calm-pgb" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
                        <button type="button" className="calm-pgb" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
                      </span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <div>
          {delCanned.isError && (
            <div role="alert" className="calm-alert" style={{ marginBottom: 12 }}>
              Couldn&apos;t delete canned response{delCanned.error instanceof Error ? ` — ${delCanned.error.message}` : ''}
              <button type="button" className="calm-btn" style={{ marginLeft: 10 }} onClick={() => delCanned.reset()}>Dismiss</button>
            </div>
          )}
          {isStaff && !showCannedForm && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
              <button type="button" className="calm-btn" onClick={() => setShowCannedForm(true)}>
                <Zap className="h-4 w-4" aria-hidden="true" /> New canned response
              </button>
            </div>
          )}
          {canned.isLoading ? (
            <div role="status" style={{ display: 'grid', gap: 8 }} aria-label="Loading canned responses">
              {[0, 1].map((i) => <div key={i} className="calm-skel" style={{ height: 56 }} />)}
            </div>
          ) : canned.isError ? (
            <div role="alert" className="calm-panel calm-empty">
              <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn&apos;t load canned responses</p>
              <p style={{ margin: '6px 0 12px' }}>
                {canned.error instanceof Error ? canned.error.message : 'Something went wrong while fetching canned responses.'}
              </p>
              <button type="button" className="calm-btn" onClick={() => void canned.refetch()}>Retry</button>
            </div>
          ) : (canned.data?.length ?? 0) === 0 ? (
            <div className="calm-panel calm-empty">
              <Zap className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
              <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No canned responses yet</p>
              <p style={{ margin: '6px 0 12px' }}>Create reusable replies agents can insert into ticket comments.</p>
              {isStaff && (
                <button type="button" className="calm-btn primary" onClick={() => setShowCannedForm(true)}>
                  <Plus className="h-4 w-4" aria-hidden="true" /> New canned response
                </button>
              )}
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 10 }}>
              {canned.data?.map((c) => (
                <section key={c.id} aria-label={`Canned response: ${c.title}`} className="calm-panel" style={{ padding: '14px 16px' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                    <Zap className="h-4 w-4 shrink-0" aria-hidden="true" style={{ marginTop: 2, color: 'var(--calm-muted)' }} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--calm-ink)', margin: 0 }}>{c.title}</h3>
                      <p className="calm-kb-body calm-mut" style={{ WebkitLineClamp: 3 }}>{c.body}</p>
                    </div>
                    {isAdmin && (
                      confirmDelCanned === c.id ? (
                        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 12 }}>Delete {c.title}?</span>
                          <button
                            type="button" className="calm-btn danger" style={{ minHeight: 32, padding: '4px 10px' }}
                            disabled={delCanned.isPending}
                            onClick={() => delCanned.mutate(c.id)}
                          >
                            {delCanned.isPending ? 'Deleting…' : 'Confirm'}
                          </button>
                          <button type="button" className="calm-btn" style={{ minHeight: 32, padding: '4px 10px' }} disabled={delCanned.isPending} onClick={() => setConfirmDelCanned(null)}>
                            No
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button" className="calm-iconbtn" style={{ color: 'var(--calm-bad)' }}
                          aria-label={`Delete ${c.title}`} title="Delete"
                          disabled={delCanned.isPending}
                          onClick={() => setConfirmDelCanned(c.id)}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )
                    )}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {reading && (
        <CalmDrawer label={reading.title} onClose={() => setReading(null)} pending={delArticle.isPending}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <span className="calm-pill neutral">{formatEnum(reading.ticket_type)}</span>
            {reading.source_ticket_id && (
              <Link to={`/tickets?open=${reading.source_ticket_id}`} style={{ fontSize: 12, color: 'var(--calm-accent-deep)' }}>
                from ticket
              </Link>
            )}
          </div>
          <p className="calm-mut" style={{ fontSize: 12, marginTop: 10 }}>
            {reading.updated_by_name ?? '—'} · {formatDate(reading.updated_at)}
          </p>
          {delArticle.isError && (
            <div role="alert" className="calm-alert" style={{ marginTop: 12 }}>
              Couldn&apos;t delete article{delArticle.error instanceof Error ? ` — ${delArticle.error.message}` : ''}
              <button type="button" className="calm-btn" style={{ marginLeft: 10 }} onClick={() => delArticle.reset()}>Dismiss</button>
            </div>
          )}
          <div style={{ marginTop: 12, fontSize: 13.5, lineHeight: 1.6, color: 'var(--calm-body)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {reading.body}
          </div>
          {(isStaff || isAdmin) && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 20, alignItems: 'center' }}>
              {isStaff && (
                <button type="button" className="calm-btn" disabled={delArticle.isPending} onClick={() => openEdit(reading)}>
                  <Pencil className="h-4 w-4" aria-hidden="true" /> Edit article
                </button>
              )}
              {isAdmin && (confirmDelArticle === reading.id ? (
                <>
                  <span style={{ fontSize: 12 }}>Delete {reading.title}?</span>
                  <button
                    type="button" className="calm-btn danger" style={{ minHeight: 32, padding: '4px 10px' }}
                    disabled={delArticle.isPending}
                    onClick={() => delArticle.mutate(reading.id)}
                  >
                    {delArticle.isPending ? 'Deleting…' : 'Confirm'}
                  </button>
                  <button type="button" className="calm-btn" style={{ minHeight: 32, padding: '4px 10px' }} disabled={delArticle.isPending} onClick={() => setConfirmDelArticle(null)}>
                    No
                  </button>
                </>
              ) : (
                <button
                  type="button" className="calm-btn danger"
                  aria-label={`Delete ${reading.title}`}
                  disabled={delArticle.isPending}
                  onClick={() => setConfirmDelArticle(reading.id)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete article
                </button>
              ))}
            </div>
          )}
        </CalmDrawer>
      )}

      {(creating || editing) && (
        <ArticleForm
          key={editing ? editing.id : 'new'}
          article={editing}
          onClose={() => { setCreating(false); setEditing(null); }}
        />
      )}
      {showCannedForm && (
        <CannedForm onClose={() => setShowCannedForm(false)} />
      )}
    </div>
  );
}

function ArticleForm({ article, onClose }: { article: KbArticle | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(article?.title ?? '');
  const [body, setBody] = useState(article?.body ?? '');
  const [type, setType] = useState(article?.ticket_type ?? 'INCIDENT');
  const [errors, setErrors] = useState<{ title?: string; body?: string }>({});
  const mutation = useMutation({
    mutationFn: () =>
      article
        ? updateKbArticle(article.id, { title: title.trim(), body: body.trim(), ticket_type: type })
        : createKbArticle({ title: title.trim(), body: body.trim(), ticket_type: type }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['kb-articles'] });
      // Refresh the fetched off-page deep-link card so it shows saved values.
      if (article) qc.invalidateQueries({ queryKey: ['kb-article', article.id] });
      onClose();
    },
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: { title?: string; body?: string } = {};
    if (!title.trim()) next.title = 'Title is required';
    if (!body.trim()) next.body = 'Solution is required';
    setErrors(next);
    if (Object.keys(next).length > 0 || mutation.isPending) return;
    mutation.mutate();
  };

  const pending = mutation.isPending;

  return (
    <CalmModal label={article ? 'Edit article' : 'New article'} onClose={onClose} pending={pending}>
      <form onSubmit={submit} noValidate>
        <div style={{ display: 'grid', gap: 12 }}>
          <label className="calm-field">
            Ticket type
            <Select
              ariaLabel="Ticket type" value={type} onChange={setType} options={TYPE_OPTIONS}
              disabled={pending}
            />
          </label>
          <label className="calm-field" htmlFor="kb-article-title">
            Title <span aria-hidden="true" style={{ color: 'var(--calm-bad)' }}>*</span>
          </label>
          <input
            id="kb-article-title" name="article-title" className="calm-input" placeholder="Title"
            value={title} disabled={pending} aria-required="true"
            aria-invalid={Boolean(errors.title)} aria-describedby={errors.title ? 'kb-article-title-error' : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
          {errors.title && <span id="kb-article-title-error" role="alert" className="calm-fielderr">{errors.title}</span>}
          <label className="calm-field" htmlFor="kb-article-body">
            Solution <span aria-hidden="true" style={{ color: 'var(--calm-bad)' }}>*</span>
          </label>
          <textarea
            id="kb-article-body" name="article-body" className="calm-input" placeholder="Solution / steps…"
            value={body} disabled={pending} aria-required="true" style={{ minHeight: 128 }}
            aria-invalid={Boolean(errors.body)} aria-describedby={errors.body ? 'kb-article-body-error' : undefined}
            onChange={(e) => setBody(e.target.value)}
          />
          {errors.body && <span id="kb-article-body-error" role="alert" className="calm-fielderr">{errors.body}</span>}
          {mutation.isError && (
            <p role="alert" className="calm-fielderr">
              {mutation.error instanceof Error ? mutation.error.message : 'Something went wrong while saving the article.'}
            </p>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="calm-btn" disabled={pending} onClick={onClose}>Cancel</button>
            <button type="submit" className="calm-btn primary" disabled={pending}>
              {pending ? 'Saving…' : article ? 'Save changes' : 'Create article'}
            </button>
          </div>
        </div>
      </form>
    </CalmModal>
  );
}

function CannedForm({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [errors, setErrors] = useState<{ title?: string; body?: string }>({});
  const mutation = useMutation({
    mutationFn: () => createCanned({ title: title.trim(), body: body.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['kb-canned'] });
      onClose();
    },
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: { title?: string; body?: string } = {};
    if (!title.trim()) next.title = 'Title is required';
    if (!body.trim()) next.body = 'Body is required';
    setErrors(next);
    if (Object.keys(next).length > 0 || mutation.isPending) return;
    mutation.mutate();
  };

  const pending = mutation.isPending;

  return (
    <CalmModal label="New canned response" onClose={onClose} pending={pending}>
      <form onSubmit={submit} noValidate>
        <div style={{ display: 'grid', gap: 12 }}>
          <label className="calm-field" htmlFor="kb-canned-title">
            Title <span aria-hidden="true" style={{ color: 'var(--calm-bad)' }}>*</span>
          </label>
          <input
            id="kb-canned-title" name="canned-title" className="calm-input"
            placeholder="Title (e.g. Password reset steps)"
            value={title} disabled={pending} aria-required="true"
            aria-invalid={Boolean(errors.title)} aria-describedby={errors.title ? 'kb-canned-title-error' : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
          {errors.title && <span id="kb-canned-title-error" role="alert" className="calm-fielderr">{errors.title}</span>}
          <label className="calm-field" htmlFor="kb-canned-body">
            Body <span aria-hidden="true" style={{ color: 'var(--calm-bad)' }}>*</span>
          </label>
          <textarea
            id="kb-canned-body" name="canned-body" className="calm-input" placeholder="Template body…"
            value={body} disabled={pending} aria-required="true" style={{ minHeight: 96 }}
            aria-invalid={Boolean(errors.body)} aria-describedby={errors.body ? 'kb-canned-body-error' : undefined}
            onChange={(e) => setBody(e.target.value)}
          />
          {errors.body && <span id="kb-canned-body-error" role="alert" className="calm-fielderr">{errors.body}</span>}
          {mutation.isError && (
            <p role="alert" className="calm-fielderr">
              {mutation.error instanceof Error ? mutation.error.message : 'Something went wrong while saving the canned response.'}
            </p>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="calm-btn" disabled={pending} onClick={onClose}>Cancel</button>
            <button type="submit" className="calm-btn primary" disabled={pending}>
              {pending ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </form>
    </CalmModal>
  );
}
