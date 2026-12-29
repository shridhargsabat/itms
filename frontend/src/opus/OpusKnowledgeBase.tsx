import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, MessagesSquare, Pencil, Plus, Trash2, Zap } from 'lucide-react';
import {
  createCanned, createKbArticle, deleteCanned, deleteKbArticle, getCachedUser, getKbArticle,
  getRoles, listCanned, listKbArticles, updateKbArticle,
} from '@/api/client';
import type { KbArticle } from '@/api/types';
import { TICKET_TYPES } from '@/api/types';
import { formatDate } from '@/lib/utils';
import { formatEnum } from '@/lib/formatEnum';
import { useServerPagination } from '@/lib/usePagination';
import Select from '@/components/Select';
import AiWriteAssist from '@/components/AiWriteAssist';
import { FieldError, errProps } from '@/components/FieldError';
import { isStaffUser } from '@/lib/roleLabel';
import { OpusDrawer, OpusModal } from '@/opus/OpusDialog';
import { Badge, Choice, Find, OpusEmptyState, OpusPagination } from '@/opus/ui';
import { Reveal, staggerProps } from '@/motion';

/**
 * Opus Knowledge Base (F7, #453) — search-first hero over CalmKnowledgeBase
 * behaviour parity: articles server-filtered by ticket_type + debounced
 * ~300ms ?search= (functional setParams preserving ?open=), ?open=
 * off-page fetch gated on the list settling with the deferred-purge delete
 * dance copied verbatim, canned-responses tab, staff create/edit and
 * admin-only two-step delete with in-surface alerts. Reader = OpusDrawer,
 * forms = OpusModal, mutually exclusive (opening Edit closes the reader);
 * exactly one delete Confirm/No set renders at a time. No helpful-% is
 * shown — the backend has no such field (prototype-only).
 * Motion (C10): hero `Reveal`, article/canned cards cascade via shared
 * `staggerProps` (≤12), tab Choice pill glides via the shared
 * `useSlidingIndicator` (opus/ui Choice), reader is the shared OpusDrawer
 * overlay (enter/exit via C2 primitives).
 */
const TYPE_OPTIONS = TICKET_TYPES.map((t) => ({ value: t, label: formatEnum(t) }));

type TypeFilter = 'ALL' | (typeof TICKET_TYPES)[number];
type KbTab = 'articles' | 'canned';

export default function OpusKnowledgeBase() {
  const user = getCachedUser();
  const rolesQ = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const isStaff = isStaffUser(user, rolesQ.data);
  const adminRole = rolesQ.data?.find((r) => r.code === user?.role);
  const isAdmin = adminRole ? adminRole.tier === 'admin' : user?.role === 'ADMIN';
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const search = params.get('search') ?? '';

  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL');
  const [tab, setTab] = useState<KbTab>('articles');
  const [editing, setEditing] = useState<KbArticle | null>(null);
  const [creating, setCreating] = useState(false);
  const [showCannedForm, setShowCannedForm] = useState(false);
  const [reading, setReading] = useState<KbArticle | null>(null);
  const [confirmDelArticle, setConfirmDelArticle] = useState<string | null>(null);
  const [confirmDelCanned, setConfirmDelCanned] = useState<string | null>(null);

  // Debounced search: input is local, the debounced value lands in the URL
  // param with a functional update so ?open= survives typing.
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
  useEffect(() => { setPage(1); }, [typeFilter, search, setPage]);

  // ?open= deep link to an article off the current page — fetch directly.
  // Gated on the list having settled so an on-page target never triggers it.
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

  const clearFilters = () => {
    setTypeFilter('ALL');
    setSearchInput('');
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('search');
      return next;
    }, { replace: true });
    setPage(1);
  };

  const articleActions = (a: KbArticle) => {
    if (confirmDelArticle === a.id) {
      // Mutex: when this article's reader drawer is open it owns the only
      // Confirm/No pair — suppress the card pair so exactly one exists.
      if (reading?.id === a.id) return null;
      return (
        <span className="op-kb-delconfirm">
          <span>Delete {a.title}?</span>
          <button
            type="button"
            className="op-btn op-tkt-danger"
            disabled={delArticle.isPending}
            onClick={() => delArticle.mutate(a.id)}
          >
            {delArticle.isPending ? 'Deleting…' : 'Confirm'}
          </button>
          <button
            type="button"
            className="op-btn"
            disabled={delArticle.isPending}
            onClick={() => setConfirmDelArticle(null)}
          >
            No
          </button>
        </span>
      );
    }
    return (
      <span className="op-kb-iconactions">
        {isStaff && (
          <button
            type="button" className="op-iconbtn" aria-label={`Edit ${a.title}`} title="Edit"
            disabled={delArticle.isPending}
            onClick={() => openEdit(a)}
          >
            <Pencil className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
        {isAdmin && (
          <button
            type="button" className="op-iconbtn op-kb-delbtn" aria-label={`Delete ${a.title}`} title="Delete"
            disabled={delArticle.isPending}
            onClick={() => setConfirmDelArticle(a.id)}
          >
            <Trash2 className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
      </span>
    );
  };

  const pages = Math.max(1, Math.ceil((articles.data?.total ?? 0) / pageSize));
  const filtersActive = typeFilter !== 'ALL' || search !== '' || searchInput !== '';

  return (
    <div className="op-kb">
      <div className="op-page-head">
        <div style={{ minWidth: 0 }}>
          <h1>Knowledge Base</h1>
          <p>Solutions by ticket type · canned responses for agents</p>
        </div>
        {isStaff && (
          <button type="button" className="op-btn primary" onClick={() => setCreating(true)}>
            <Plus className="h-5 w-5" aria-hidden="true" /> New article
          </button>
        )}
      </div>

      {tab === 'articles' && (
        <Reveal as="section" className="op-kb-hero">
          <h2>What do you need help with?</h2>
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
          >
            <Find label="Search articles" value={searchInput} onChange={setSearchInput} />
          </form>
          <Choice<TypeFilter>
            label="Ticket type filter"
            options={['ALL', ...TICKET_TYPES]}
            optionLabels={{ ALL: 'All types', ...Object.fromEntries(TYPE_OPTIONS.map((o) => [o.value, o.label])) }}
            value={typeFilter}
            onChange={setTypeFilter}
          />
        </Reveal>
      )}

      {isStaff && (
        <div className="op-kb-tabs">
          <Choice<KbTab>
            label="Knowledge base views"
            options={['articles', 'canned']}
            optionLabels={{ articles: 'Articles', canned: 'Canned responses' }}
            value={tab}
            onChange={setTab}
          />
        </div>
      )}

      {tab === 'articles' ? (
        <>
          {/* While the reader drawer is open the delete error renders inside
              it (visible); this list alert covers card-initiated deletes. */}
          {delArticle.isError && !reading && (
            <div role="alert" className="op-kb-alert">
              <p>
                Couldn&apos;t delete article{delArticle.error instanceof Error ? ` — ${delArticle.error.message}` : ''}.
                The article is unchanged.
              </p>
              <button type="button" className="op-btn compact" onClick={() => delArticle.reset()}>Dismiss</button>
            </div>
          )}

          {articles.isError ? (
            <div role="alert" className="op-kb-panel">
              <p className="op-asset-panel-title">Couldn&apos;t load articles</p>
              <p className="op-quiet">
                {articles.error instanceof Error ? articles.error.message : 'Something went wrong while fetching articles.'}
              </p>
              <button type="button" className="op-btn" onClick={() => void articles.refetch()}>Retry</button>
            </div>
          ) : (
            <>
              {openArticle && (
                <section
                  aria-label={`Article: ${openArticle.title}`}
                  className="op-kb-card op-kb-card-open"
                >
                  <div className="op-kb-card-head">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="op-kb-card-tags">
                        <Badge v={formatEnum(openArticle.ticket_type)} />
                        {openArticle.source_ticket_id && (
                          <Link to={`/tickets?open=${openArticle.source_ticket_id}`} className="op-kb-sourcelink">
                            from ticket
                          </Link>
                        )}
                        <h3 className="op-kb-card-title">{openArticle.title}</h3>
                      </div>
                      <p className="op-kb-body">{openArticle.body}</p>
                      <p className="op-quiet op-kb-meta">
                        {openArticle.updated_by_name ?? '—'} · {formatDate(openArticle.updated_at)}
                      </p>
                    </div>
                    <span onClick={(e) => e.stopPropagation()}>{articleActions(openArticle)}</span>
                  </div>
                </section>
              )}
              {!openArticle && openId && !openOnPage && openArticleQuery.isPending && articles.data && (
                <p className="op-quiet" style={{ fontSize: 13, marginBottom: 12 }}>Loading linked article…</p>
              )}
              {!openArticle && openId && !openOnPage && openArticleQuery.isError && (
                <p className="op-quiet" style={{ fontSize: 13, marginBottom: 12 }}>Linked article could not be loaded.</p>
              )}

              {!articles.isLoading && !openArticle && (articles.data?.items.length ?? 0) === 0 ? (
                <div className="op-kb-panel">
                  <OpusEmptyState
                    compact
                    icon={BookOpen}
                    title="No articles yet"
                    description={isStaff ? 'Capture your first resolved ticket via “Convert to article”.' : 'No solutions match this search. Try different keywords.'}
                    onClear={filtersActive ? clearFilters : undefined}
                    action={
                      isStaff ? (
                        <button type="button" className="op-btn primary" onClick={() => setCreating(true)}>
                          <Plus className="h-5 w-5" aria-hidden="true" /> New article
                        </button>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <>
                  <div className="op-kb-cards" aria-label="Knowledge base articles">
                    {articles.isLoading && [0, 1, 2].map((i) => (
                      <div key={i} className="op-kb-skel" style={{ width: '60%' }} />
                    ))}
                    {articles.data?.items.map((a, i) => (
                      <article
                        key={a.id}
                        {...staggerProps(i)}
                        tabIndex={0}
                        className={`op-kb-card${a.id === openId ? ' op-kb-card-sel' : ''}`}
                        aria-selected={a.id === openId || undefined}
                        onClick={() => setReading(a)}
                        onKeyDown={(e) => {
                          // Card keys only act on the card itself: keydown from
                          // an inner Edit/Delete button bubbles here, and
                          // preventDefault() would cancel that button's
                          // activation and open the reader instead.
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setReading(a); }
                        }}
                      >
                        <div className="op-kb-card-head">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="op-kb-card-tags">
                              <Badge v={formatEnum(a.ticket_type)} />
                              {a.source_ticket_id && (
                                <Link
                                  to={`/tickets?open=${a.source_ticket_id}`}
                                  className="op-kb-sourcelink"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  from ticket
                                </Link>
                              )}
                            </div>
                            <h3 className="op-kb-card-title">{a.title}</h3>
                            <p className="op-kb-body op-kb-preview">{a.body}</p>
                            <p className="op-quiet op-kb-meta">
                              {a.updated_by_name ?? '—'} · {formatDate(a.updated_at)}
                            </p>
                          </div>
                          {(isStaff || isAdmin) && (
                            <span onClick={(e) => e.stopPropagation()}>{articleActions(a)}</span>
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                  {!articles.isLoading && (
                    <OpusPagination
                      page={page}
                      totalPages={pages}
                      onPageChange={(p) => setPage(p)}
                      summary={<>{articles.data?.total} articles</>}
                    />
                  )}
                </>
              )}
            </>
          )}
        </>
      ) : (
        <div>
          {delCanned.isError && (
            <div role="alert" className="op-kb-alert">
              <p>
                Couldn&apos;t delete canned response{delCanned.error instanceof Error ? ` — ${delCanned.error.message}` : ''}.
                Nothing was removed.
              </p>
              <button type="button" className="op-btn compact" onClick={() => delCanned.reset()}>Dismiss</button>
            </div>
          )}
          {isStaff && !showCannedForm && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
              <button type="button" className="op-btn" onClick={() => setShowCannedForm(true)}>
                <Zap className="h-4 w-4" aria-hidden="true" /> New canned response
              </button>
            </div>
          )}
          {canned.isLoading ? (
            <div role="status" aria-label="Loading canned responses" className="op-req-skelbox">
              {[0, 1].map((i) => <div key={i} className="op-kb-skel" style={{ height: 56 }} />)}
            </div>
          ) : canned.isError ? (
            <div role="alert" className="op-kb-panel">
              <p className="op-asset-panel-title">Couldn&apos;t load canned responses</p>
              <p className="op-quiet">
                {canned.error instanceof Error ? canned.error.message : 'Something went wrong while fetching canned responses.'}
              </p>
              <button type="button" className="op-btn" onClick={() => void canned.refetch()}>Retry</button>
            </div>
          ) : (canned.data?.length ?? 0) === 0 ? (
            <div className="op-kb-panel">
              <OpusEmptyState
                compact
                icon={MessagesSquare}
                title="No canned responses yet"
                description="Create reusable replies agents can insert into ticket comments."
                action={
                  isStaff ? (
                    <button type="button" className="op-btn primary" onClick={() => setShowCannedForm(true)}>
                      <Plus className="h-5 w-5" aria-hidden="true" /> New canned response
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="op-kb-cards">
              {canned.data?.map((c, i) => (
                <section key={c.id} {...staggerProps(i)} aria-label={`Canned response: ${c.title}`} className="op-kb-card">
                  <div className="op-kb-card-head">
                    <Zap className="h-5 w-5 shrink-0 op-kb-zap" aria-hidden="true" />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <h3 className="op-kb-card-title">{c.title}</h3>
                      <p className="op-kb-body op-kb-preview">{c.body}</p>
                    </div>
                    {isAdmin && (
                      confirmDelCanned === c.id ? (
                        <span className="op-kb-delconfirm">
                          <span>Delete {c.title}?</span>
                          <button
                            type="button" className="op-btn op-tkt-danger"
                            disabled={delCanned.isPending}
                            onClick={() => delCanned.mutate(c.id)}
                          >
                            {delCanned.isPending ? 'Deleting…' : 'Confirm'}
                          </button>
                          <button type="button" className="op-btn" disabled={delCanned.isPending} onClick={() => setConfirmDelCanned(null)}>
                            No
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button" className="op-iconbtn op-kb-delbtn"
                          aria-label={`Delete ${c.title}`} title="Delete"
                          disabled={delCanned.isPending}
                          onClick={() => setConfirmDelCanned(c.id)}
                        >
                          <Trash2 className="h-5 w-5" aria-hidden="true" />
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
        <OpusDrawer label={reading.title} onClose={() => setReading(null)} pending={delArticle.isPending}>
          <div className="op-kb-reader">
            <div className="op-kb-card-tags">
              <Badge v={formatEnum(reading.ticket_type)} />
              {reading.source_ticket_id && (
                <Link to={`/tickets?open=${reading.source_ticket_id}`} className="op-kb-sourcelink">
                  from ticket
                </Link>
              )}
            </div>
            <p className="op-quiet op-kb-meta">
              {reading.updated_by_name ?? '—'} · {formatDate(reading.updated_at)}
            </p>
            {delArticle.isError && (
              <div role="alert" className="op-kb-alert">
                <p>
                  Couldn&apos;t delete article{delArticle.error instanceof Error ? ` — ${delArticle.error.message}` : ''}.
                  The article is unchanged.
                </p>
                <button type="button" className="op-btn compact" onClick={() => delArticle.reset()}>Dismiss</button>
              </div>
            )}
            <div className="op-kb-body op-kb-reader-body">{reading.body}</div>
            {(isStaff || isAdmin) && (
              <div className="op-kb-reader-actions">
                {isStaff && (
                  <button type="button" className="op-btn" disabled={delArticle.isPending} onClick={() => openEdit(reading)}>
                    <Pencil className="h-4 w-4" aria-hidden="true" /> Edit article
                  </button>
                )}
                {isAdmin && (confirmDelArticle === reading.id ? (
                  <>
                    <span>Delete {reading.title}?</span>
                    <button
                      type="button" className="op-btn op-tkt-danger"
                      disabled={delArticle.isPending}
                      onClick={() => delArticle.mutate(reading.id)}
                    >
                      {delArticle.isPending ? 'Deleting…' : 'Confirm'}
                    </button>
                    <button type="button" className="op-btn" disabled={delArticle.isPending} onClick={() => setConfirmDelArticle(null)}>
                      No
                    </button>
                  </>
                ) : (
                  <button
                    type="button" className="op-btn op-tkt-danger"
                    aria-label={`Delete ${reading.title}`}
                    disabled={delArticle.isPending}
                    onClick={() => setConfirmDelArticle(reading.id)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete article
                  </button>
                ))}
              </div>
            )}
          </div>
        </OpusDrawer>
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
    <OpusModal label={article ? 'Edit article' : 'New article'} onClose={onClose} pending={pending}>
      <form onSubmit={submit} noValidate className="op-req-form">
        <label className="op-field">
          <span>Ticket type</span>
          <Select
            ariaLabel="Ticket type" value={type} onChange={setType} options={TYPE_OPTIONS}
            disabled={pending}
          />
        </label>
        <label className="op-field" htmlFor="opus-kb-article-title">
          <span>Title *</span>
          <input
            id="opus-kb-article-title" name="article-title" placeholder="Title"
            value={title} disabled={pending} aria-required="true"
            {...errProps('opus-kb-article-title', errors.title)}
            onChange={(e) => setTitle(e.target.value)}
          />
          <FieldError id="opus-kb-article-title-error" error={errors.title} />
        </label>
        <label className="op-field" htmlFor="opus-kb-article-body">
          <span>Solution *</span>
          <textarea
            id="opus-kb-article-body" name="article-body" placeholder="Solution / steps…"
            value={body} disabled={pending} aria-required="true" style={{ minHeight: 128 }}
            {...errProps('opus-kb-article-body', errors.body)}
            onChange={(e) => setBody(e.target.value)}
          />
          <FieldError id="opus-kb-article-body-error" error={errors.body} />
        </label>
        <AiWriteAssist
          value={body}
          onApply={(suggestion) => {
            setBody(suggestion);
            setErrors((e) => ({ ...e, body: undefined }));
          }}
          field="kb_body"
          textareaId="opus-kb-article-body"
          disabled={pending}
        />
        {mutation.isError && (
          <p role="alert" className="op-dialog-error">
            {mutation.error instanceof Error ? mutation.error.message : 'Something went wrong while saving the article.'}
          </p>
        )}
        <div className="op-dialog-actions">
          <button type="button" className="op-btn" disabled={pending} onClick={onClose}>Cancel</button>
          <button type="submit" className="op-btn primary" disabled={pending}>
            {pending ? 'Saving…' : article ? 'Save changes' : 'Create article'}
          </button>
        </div>
      </form>
    </OpusModal>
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
    <OpusModal label="New canned response" onClose={onClose} pending={pending}>
      <form onSubmit={submit} noValidate className="op-req-form">
        <label className="op-field" htmlFor="opus-kb-canned-title">
          <span>Title *</span>
          <input
            id="opus-kb-canned-title" name="canned-title"
            placeholder="Title (e.g. Password reset steps)"
            value={title} disabled={pending} aria-required="true"
            {...errProps('opus-kb-canned-title', errors.title)}
            onChange={(e) => setTitle(e.target.value)}
          />
          <FieldError id="opus-kb-canned-title-error" error={errors.title} />
        </label>
        <label className="op-field" htmlFor="opus-kb-canned-body">
          <span>Body *</span>
          <textarea
            id="opus-kb-canned-body" name="canned-body" placeholder="Template body…"
            value={body} disabled={pending} aria-required="true" style={{ minHeight: 96 }}
            {...errProps('opus-kb-canned-body', errors.body)}
            onChange={(e) => setBody(e.target.value)}
          />
          <FieldError id="opus-kb-canned-body-error" error={errors.body} />
        </label>
        <AiWriteAssist
          value={body}
          onApply={(suggestion) => {
            setBody(suggestion);
            setErrors((e) => ({ ...e, body: undefined }));
          }}
          field="kb_body"
          textareaId="opus-kb-canned-body"
          disabled={pending}
        />
        {mutation.isError && (
          <p role="alert" className="op-dialog-error">
            {mutation.error instanceof Error ? mutation.error.message : 'Something went wrong while saving the canned response.'}
          </p>
        )}
        <div className="op-dialog-actions">
          <button type="button" className="op-btn" disabled={pending} onClick={onClose}>Cancel</button>
          <button type="submit" className="op-btn primary" disabled={pending}>
            {pending ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </OpusModal>
  );
}
