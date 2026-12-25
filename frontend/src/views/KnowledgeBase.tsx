import { useEffect } from 'react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, FileText, Plus, Search, Trash2, Zap } from 'lucide-react';
import {
  createCanned, createKbArticle, deleteCanned, deleteKbArticle, getKbArticle,
  listCanned, listKbArticles, updateKbArticle,
} from '@/api/client';
import { getCachedUser } from '@/api/client';
import { cn, formatDate, inputCls, labelCls } from '@/lib/utils';
import { formatEnum } from '@/lib/formatEnum';
import { useServerPagination } from '@/lib/usePagination';
import EmptyState from '@/components/EmptyState';
import FilterBar from '@/components/FilterBar';
import PageHeader from '@/components/PageHeader';
import PaginationFooter from '@/components/PaginationFooter';
import { Button } from '@/components/Button';
import { FieldError, errProps } from '@/components/FieldError';
import Select from '@/components/Select';
import type { KbArticle } from '@/api/types';
import { TICKET_TYPES } from '@/api/types';

// P1-7 (issue #48): lite knowledge base — articles by ticket type + canned
// responses. Guardrails: created_by/updated_by shown (single KB owner),
// capture-at-close via the ticket detail convert button.

const TYPES = TICKET_TYPES;

export default function KnowledgeBase() {
  const user = getCachedUser();
  const isStaff = user?.role !== 'EMPLOYEE';
  const isAdmin = user?.role === 'ADMIN';
  const qc = useQueryClient();
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'articles' | 'canned'>('articles');
  const [editing, setEditing] = useState<KbArticle | null>(null);
  const [creating, setCreating] = useState(false);
  const [showCannedForm, setShowCannedForm] = useState(false);
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');

  const { page, pageSize, setPage, setPageSize, reset, offset } = useServerPagination(20);

  const articles = useQuery({
    queryKey: ['kb-articles', typeFilter, search, page, pageSize],
    queryFn: () =>
      listKbArticles({ ticket_type: typeFilter, search: search || undefined, limit: pageSize, offset }),
  });
  // Any type filter or search change resets to page 1.
  useEffect(() => {
    reset();
  }, [typeFilter, search]);
  // R4-CT-06 (#325): ?open= deep link to an article off the current page —
  // fetch it directly (mirrors /tickets?open=) instead of silently no-oping.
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

  // R3-FE-11 (#261): deletes need an explicit confirm step + pending guard —
  // a single click (or double-click) must never fire a DELETE directly.
  const [confirmDelArticle, setConfirmDelArticle] = useState<string | null>(null);
  const [confirmDelCanned, setConfirmDelCanned] = useState<string | null>(null);

  const delArticle = useMutation({
    mutationFn: (id: string) => deleteKbArticle(id),
    onSuccess: (_data, id) => {
      setConfirmDelArticle(null);
      qc.invalidateQueries({ queryKey: ['kb-articles'] });
      // R4-CT-06 delta (#325): clear ?open= when the deleted article is the
      // open one and purge its fetched entry once the observer has moved
      // off it (removing it while still keyed would refetch into an error)
      // — no stale card, no error residue. Other ids purge immediately.
      qc.cancelQueries({ queryKey: ['kb-article', id] });
      if (id === openId) {
        setPendingPurge(id);
        const next = new URLSearchParams(params);
        next.delete('open');
        setParams(next, { replace: true });
      } else {
        qc.removeQueries({ queryKey: ['kb-article', id] });
      }
    },
  });
  // Purge deferred until ?open= no longer keys the deleted article.
  const [pendingPurge, setPendingPurge] = useState<string | null>(null);
  useEffect(() => {
    if (pendingPurge && openId !== pendingPurge) {
      qc.removeQueries({ queryKey: ['kb-article', pendingPurge] });
      setPendingPurge(null);
    }
  }, [openId, pendingPurge, qc]);
  const delCanned = useMutation({
    mutationFn: (id: string) => deleteCanned(id),
    onSuccess: () => { setConfirmDelCanned(null); qc.invalidateQueries({ queryKey: ['kb-canned'] }); },
  });

  // R4-CT-06 (#325): one card chrome for list rows and the fetched deep-link
  // target so the highlighted article looks identical wherever it renders.
  const articleCard = (a: KbArticle) => (
    <div key={a.id} className={cn(
      'kb-readable-panel rounded-xl border border-edge bg-surface p-4',
      a.id === openId && 'border-accent ring-1 ring-accent/30',
    )}>
      <div className="flex items-start gap-3">
        <FileText className="mt-0.5 h-4 w-4 shrink-0 text-secondary" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-elevated px-2 py-0.5 text-[10px] font-medium text-secondary">
              {formatEnum(a.ticket_type)}
            </span>
            {a.source_ticket_id && (
              <Link
                to={`/tickets?open=${a.source_ticket_id}`}
                className="text-[10px] text-accent hover:underline"
              >
                from ticket
              </Link>
            )}
            <h3 className="text-sm font-semibold text-primary">{a.title}</h3>
          </div>
          <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs text-muted">{a.body}</p>
          <p className="mt-2 text-[10px] text-muted">
            {a.updated_by_name ?? '—'} · {formatDate(a.updated_at)}
          </p>
        </div>
        {isStaff && (
          <Button type="button" onClick={() => setEditing(a)}
            variant="secondary" size="sm" className="border-edge px-2 py-1 text-[11px] text-accent">
            Edit
          </Button>
        )}
        {isAdmin && (confirmDelArticle === a.id ? (
          <span className="flex items-center gap-1.5">
            <Button type="button" variant="danger" size="sm" className="px-2 py-1 text-[11px]"
              disabled={delArticle.isPending}
              onClick={() => { if (!delArticle.isPending) delArticle.mutate(a.id); }}>
              {delArticle.isPending ? 'Deleting…' : 'Confirm'}
            </Button>
            <Button type="button" variant="ghost" size="sm" className="border border-edge px-2 py-1 text-[11px] text-secondary"
              disabled={delArticle.isPending}
              onClick={() => setConfirmDelArticle(null)}>
              Cancel
            </Button>
          </span>
        ) : (
          <Button type="button" aria-label={`Delete ${a.title}`} onClick={() => setConfirmDelArticle(a.id)}
            disabled={delArticle.isPending}
            variant="ghost" size="sm" className="border border-edge px-2 py-1 text-red-400 hover:bg-red-500/10">
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="glass-refined mx-auto max-w-6xl px-4 py-6">
      <PageHeader
        title="Knowledge Base"
        description="Solutions by ticket type · canned responses for agents"
        actions={
          isStaff ? (
            <Button
              type="button"
              onClick={() => setCreating(true)}
              variant="primary"
              leftIcon={<Plus className="h-4 w-4" />}
            >
              New article
            </Button>
          ) : undefined
        }
      />

      <FilterBar>
        {['ALL', ...TYPES].map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTypeFilter(t)}
            className={cn(
              'rounded-full border px-3 py-1 text-xs transition-colors',
              typeFilter === t
                ? 'border-edge2 bg-elevated font-medium text-primary'
                : 'border-edge text-secondary hover:text-primary',
            )}
          >
            {t === 'ALL' ? 'All types' : formatEnum(t)}
          </button>
        ))}
        {/* M9: search landmark — Enter submits (filter is live), no reload. */}
        <form role="search" onSubmit={(e) => e.preventDefault()} className="relative ml-auto">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input name="search"
            type="search"
            inputMode="search"
            aria-label="Search articles"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search articles…"
            className={cn(inputCls, 'w-56 pl-8')}
          />
        </form>
      </FilterBar>

      {/* R3-FE-11 (#261): delete failures surface inline — never a dead click. */}
      {delArticle.isError && (
        <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl glass-card liquid-glass-subcard px-4 py-3">
          <p className="text-sm text-secondary">
            <span className="font-medium text-primary">Couldn&apos;t delete article</span>
            {delArticle.error instanceof Error ? ` — ${delArticle.error.message}` : ''}.{' '}
            The article is unchanged.
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={() => delArticle.reset()}>
            Dismiss
          </Button>
        </div>
      )}
      {delCanned.isError && (
        <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl glass-card liquid-glass-subcard px-4 py-3">
          <p className="text-sm text-secondary">
            <span className="font-medium text-primary">Couldn&apos;t delete canned response</span>
            {delCanned.error instanceof Error ? ` — ${delCanned.error.message}` : ''}.{' '}
            Nothing was removed.
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={() => delCanned.reset()}>
            Dismiss
          </Button>
        </div>
      )}

      {tab === 'canned' && (
        <div className="mt-3 flex items-center gap-2">
          <Button type="button" onClick={() => setTab('articles')} variant="text" className="text-xs">
            ← Articles
          </Button>
          {isStaff && (
            <Button
              type="button"
              onClick={() => setShowCannedForm((v) => !v)}
              className="ml-auto border-edge px-2.5 py-1 text-xs text-accent"
              variant="secondary"
              size="sm"
              leftIcon={<Zap className="h-3.5 w-3.5" />}
            >
              {showCannedForm ? 'Close' : 'New canned response'}
            </Button>
          )}
        </div>
      )}

      {(creating || editing) && (
        <ArticleForm
          article={editing}
          onClose={() => { setCreating(false); setEditing(null); }}
        />
      )}
      {showCannedForm && <CannedForm onDone={() => setShowCannedForm(false)} />}

      <div className="mt-5">
        {tab === 'articles' ? (
          <div className="space-y-2">
            {articles.isLoading && <p className="text-sm text-muted">Loading…</p>}
            {/* #259: a failed fetch must not render as "No articles yet". */}
            {!articles.isLoading && articles.isError && (
              <div role="alert" className="rounded-xl glass-card liquid-glass-subcard px-6 py-10 text-center">
                <p className="text-sm font-semibold text-primary">Couldn&apos;t load articles</p>
                <p className="mt-1 text-xs text-muted">
                  {articles.error instanceof Error ? articles.error.message : 'Something went wrong while fetching articles.'}
                </p>
                <Button type="button" variant="secondary" size="sm" onClick={() => void articles.refetch()} className="mt-4">
                  Retry
                </Button>
              </div>
            )}
            {/* R4-CT-06 (#325): off-page deep-link target, fetched above. */}
            {openArticle && articleCard(openArticle)}
            {!openArticle && openId && !openOnPage && openArticleQuery.isPending && articles.data && (
              <p className="text-sm text-muted">Loading linked article…</p>
            )}
            {!openArticle && openId && !openOnPage && openArticleQuery.isError && (
              <p className="text-sm text-muted">Linked article could not be loaded.</p>
            )}
            {!articles.isLoading && !articles.isError && !openArticle && (articles.data?.items.length ?? 0) === 0 && (
              <EmptyState
                icon={BookOpen}
                title="No articles yet"
                description={
                  isStaff
                    ? 'Capture your first resolved ticket via “Convert to article”.'
                    : 'No solutions match this search. Try different keywords.'
                }
                action={
                  isStaff ? (
                    <Button
                      type="button"
                      onClick={() => setCreating(true)}
                      variant="primary"
                      leftIcon={<Plus className="h-4 w-4" />}
                    >
                      New article
                    </Button>
                  ) : undefined
                }
              />
            )}
            {articles.data?.items.map(articleCard)}
            {!articles.isLoading && (articles.data?.total ?? 0) > 0 && (
              <PaginationFooter
                variant="static"
                page={page}
                pageSize={pageSize}
                total={articles.data?.total}
                rowsLength={articles.data?.items.length ?? 0}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
              />
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {canned.isLoading && <p role="status" className="text-sm text-muted">Loading canned responses…</p>}
            {!canned.isLoading && canned.isError && (
              <div role="alert" className="rounded-xl glass-card liquid-glass-subcard px-6 py-10 text-center">
                <p className="text-sm font-semibold text-primary">Couldn&apos;t load canned responses</p>
                <p className="mt-1 text-xs text-muted">
                  {canned.error instanceof Error ? canned.error.message : 'Something went wrong while fetching canned responses.'}
                </p>
                <Button type="button" variant="secondary" size="sm" onClick={() => void canned.refetch()} className="mt-4">
                  Retry
                </Button>
              </div>
            )}
            {canned.data?.map((c) => (
              <div key={c.id} className="kb-readable-panel rounded-xl border border-edge bg-surface p-4">
                <div className="flex items-start gap-3">
                  <Zap className="mt-0.5 h-4 w-4 shrink-0 text-secondary" />
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold text-primary">{c.title}</h3>
                    <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs text-muted">{c.body}</p>
                  </div>
                  {isAdmin && (confirmDelCanned === c.id ? (
                    <span className="flex items-center gap-1.5">
                      <Button type="button" variant="danger" size="sm" className="px-2 py-1 text-[11px]"
                        disabled={delCanned.isPending}
                        onClick={() => { if (!delCanned.isPending) delCanned.mutate(c.id); }}>
                        {delCanned.isPending ? 'Deleting…' : 'Confirm'}
                      </Button>
                      <Button type="button" variant="ghost" size="sm" className="border border-edge px-2 py-1 text-[11px] text-secondary"
                        disabled={delCanned.isPending}
                        onClick={() => setConfirmDelCanned(null)}>
                        Cancel
                      </Button>
                    </span>
                  ) : (
                    <Button type="button" aria-label={`Delete canned response ${c.title}`} onClick={() => setConfirmDelCanned(c.id)}
                      disabled={delCanned.isPending}
                      variant="ghost" size="sm" className="border border-edge px-2 py-1 text-red-400 hover:bg-red-500/10">
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  ))}
                </div>
              </div>
            ))}
            {!canned.isLoading && !canned.isError && canned.data?.length === 0 && (
              <EmptyState
                icon={Zap}
                title="No canned responses yet"
                description="Create reusable replies agents can insert into ticket comments."
                action={
                  isStaff ? (
                    <Button
                      type="button"
                      onClick={() => setShowCannedForm(true)}
                      variant="primary"
                      leftIcon={<Plus className="h-4 w-4" />}
                    >
                      New canned response
                    </Button>
                  ) : undefined
                }
              />
            )}
          </div>
        )}
      </div>

      {tab === 'articles' && isStaff && (
        <Button
          type="button"
          onClick={() => setTab('canned')}
          variant="text"
          className="mt-6 text-xs"
          leftIcon={<Zap className="h-3.5 w-3.5" />}
        >
          Canned responses for agents →
        </Button>
      )}
    </div>
  );
}

function ArticleForm({ article, onClose }: { article: KbArticle | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(article?.title ?? '');
  const [body, setBody] = useState(article?.body ?? '');
  const [type, setType] = useState(article?.ticket_type ?? 'INCIDENT');
  // R3-FE-36 (#293): submit-time FieldErrors (FORM-02 pattern, mirroring the
  // calm/console/neu ArticleForms) instead of a silently disabled Save.
  const [errors, setErrors] = useState<{ title?: string; body?: string }>({});
  const mutation = useMutation({
    mutationFn: () =>
      article
        ? updateKbArticle(article.id, { title: title.trim(), body: body.trim(), ticket_type: type })
        : createKbArticle({ title: title.trim(), body: body.trim(), ticket_type: type }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['kb-articles'] });
      // R4-CT-06 delta (#325): refresh the fetched off-page deep-link card
      // so it shows the saved title/body instead of the stale copy.
      if (article) qc.invalidateQueries({ queryKey: ['kb-article', article.id] });
      onClose();
    },
  });

  const submit = () => {
    const next: { title?: string; body?: string } = {};
    if (!title.trim()) next.title = 'Title is required';
    if (!body.trim()) next.body = 'Solution is required';
    setErrors(next);
    if (Object.keys(next).length > 0 || mutation.isPending) return;
    mutation.mutate();
  };

  return (
    <div className="mt-4 kb-readable-panel rounded-xl border border-edge bg-surface p-4">
      <h2 className="text-sm font-bold text-primary">{article ? 'Edit article' : 'New article'}</h2>
      <div className="mt-3 space-y-3">
        <label className="flex flex-col gap-1">
          <span className={labelCls}>Ticket type</span>
          <Select
            className="w-48"
            value={type}
            onChange={setType}
            options={TYPES.map((t) => ({ value: t, label: formatEnum(t) }))}
          />
        </label>
        <div className="flex flex-col">
          <label htmlFor="kb-article-title" className={labelCls}>
            Title <span aria-hidden="true" className="text-red-400">*</span>
          </label>
          <input name="article-title"
            id="kb-article-title"
            className={inputCls}
            placeholder="Title"
            value={title}
            aria-required="true"
            {...errProps('kb-article-title', errors.title)}
            onChange={(e) => setTitle(e.target.value)}
          />
          <FieldError id="kb-article-title-error" error={errors.title} />
        </div>
        <div className="flex flex-col">
          <label htmlFor="kb-article-body" className={labelCls}>
            Solution <span aria-hidden="true" className="text-red-400">*</span>
          </label>
          <textarea name="article-body"
            id="kb-article-body"
            className={cn(inputCls, 'min-h-32 resize-y')}
            placeholder="Solution / steps…"
            value={body}
            aria-required="true"
            {...errProps('kb-article-body', errors.body)}
            onChange={(e) => setBody(e.target.value)}
          />
          <FieldError id="kb-article-body-error" error={errors.body} />
        </div>
        {mutation.isError && (
          <p role="alert" className="text-xs text-red-400">
            {mutation.error instanceof Error ? mutation.error.message : 'Something went wrong while saving the article.'}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose} variant="secondary" size="sm" className="border-edge text-muted">
            Cancel
          </Button>
          <Button
            type="button"
            disabled={mutation.isPending}
            loading={mutation.isPending}
            onClick={submit}
            variant="primary"
            size="sm"
          >
            {article ? 'Save changes' : 'Create article'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function CannedForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  // R3-FE-36 (#293): submit-time FieldErrors instead of a silently disabled Save.
  const [errors, setErrors] = useState<{ title?: string; body?: string }>({});
  const mutation = useMutation({
    mutationFn: () => createCanned({ title: title.trim(), body: body.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['kb-canned'] });
      setTitle(''); setBody(''); onDone();
    },
  });

  const submit = () => {
    const next: { title?: string; body?: string } = {};
    if (!title.trim()) next.title = 'Title is required';
    if (!body.trim()) next.body = 'Body is required';
    setErrors(next);
    if (Object.keys(next).length > 0 || mutation.isPending) return;
    mutation.mutate();
  };

  return (
    <div className="mt-4 kb-readable-panel rounded-xl border border-edge bg-surface p-4">
      <h2 className="text-sm font-bold text-primary">New canned response</h2>
      <div className="mt-3 space-y-3">
        <div className="flex flex-col">
          <label htmlFor="kb-canned-title" className={labelCls}>
            Title <span aria-hidden="true" className="text-red-400">*</span>
          </label>
          <input name="canned-title"
            id="kb-canned-title"
            className={inputCls}
            placeholder="Title (e.g. Password reset steps)"
            value={title}
            aria-required="true"
            {...errProps('kb-canned-title', errors.title)}
            onChange={(e) => setTitle(e.target.value)}
          />
          <FieldError id="kb-canned-title-error" error={errors.title} />
        </div>
        <div className="flex flex-col">
          <label htmlFor="kb-canned-body" className={labelCls}>
            Body <span aria-hidden="true" className="text-red-400">*</span>
          </label>
          <textarea name="canned-body"
            id="kb-canned-body"
            className={cn(inputCls, 'min-h-24 resize-y')}
            placeholder="Template body…"
            value={body}
            aria-required="true"
            {...errProps('kb-canned-body', errors.body)}
            onChange={(e) => setBody(e.target.value)}
          />
          <FieldError id="kb-canned-body-error" error={errors.body} />
        </div>
        {mutation.isError && (
          <p role="alert" className="text-xs text-red-400">
            {mutation.error instanceof Error ? mutation.error.message : 'Something went wrong while saving the canned response.'}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onDone} variant="secondary" size="sm" className="border-edge text-muted">
            Cancel
          </Button>
          <Button
            type="button"
            disabled={mutation.isPending}
            loading={mutation.isPending}
            onClick={submit}
            variant="primary"
            size="sm"
          >
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}
