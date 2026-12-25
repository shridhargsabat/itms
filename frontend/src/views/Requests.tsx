import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
  Inbox,
  LoaderCircle,
  Plus,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  XCircle,
} from 'lucide-react';
import { SUBJECT_MAX_LENGTH, cn, inputCls, labelCls } from '@/lib/utils';
import { useOpenRequest } from '@/lib/useOpenRequest';
import { formatDetailValue } from '@/lib/formatValue';
import { useServerPagination } from '@/lib/usePagination';
import EmptyState from '@/components/EmptyState';
import FilterBar from '@/components/FilterBar';
import Modal from '@/components/Modal';
import PageHeader from '@/components/PageHeader';
import PaginationFooter from '@/components/PaginationFooter';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { Button } from '@/components/Button';
import { FieldError, errProps } from '@/components/FieldError';
import { getCachedUser } from '@/api/client';
import {
  approveRequest,
  createRequest,
  getCatalog,
  getMasters,
  getRequests,
  rejectRequest,
  updateRequest,
} from '@/api/client';
import type {
  CatalogFormField,
  CatalogItem,
  RequestPriority,
  RequestStatus,
  ServiceRequest,
} from '@/api/types';

const STATUS_STYLE: Record<RequestStatus, string> = {
  SUBMITTED: 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30',
  APPROVED: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  REJECTED: 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30',
  IN_PROGRESS: 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/30',
  COMPLETED: 'bg-elevated/10 text-secondary border-edge2/30',
  CANCELLED: 'bg-elevated/10 text-muted border-edge2/30',
};

const PRIORITY_STYLE: Record<RequestPriority, string> = {
  LOW: 'text-secondary',
  MEDIUM: 'text-blue-700 dark:text-blue-400',
  HIGH: 'text-amber-700 dark:text-amber-400',
  URGENT: 'text-red-700 dark:text-red-400',
};

const PRIORITIES: RequestPriority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

type Tab = 'mine' | 'pending' | 'all';

export default function Requests() {
  const me = getCachedUser();
  const isAgent = me?.role === 'ADMIN' || me?.role === 'AGENT';
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab | null) ?? (isAgent ? 'pending' : 'mine');
  const [creating, setCreating] = useState(false);
  const qc = useQueryClient();

  const { page, pageSize, setPage, setPageSize, reset, offset } = useServerPagination(20);

  const requests = useQuery({
    queryKey: ['requests', tab, page, pageSize],
    queryFn: () => {
      if (tab === 'mine') return getRequests({ mine: true, limit: pageSize, offset });
      if (tab === 'pending') return getRequests({ pending: true, limit: pageSize, offset });
      return getRequests({ limit: pageSize, offset });
    },
  });

  // Approval badge must not depend on the current page — one row is enough
  // to read X-Total-Count for the filtered pending queue.
  const pendingQ = useQuery({
    queryKey: ['requests-pending-count'],
    queryFn: () => getRequests({ pending: true, limit: 1 }),
  });
  const pendingCount = pendingQ.data?.total ?? 0;

  const setTab = (t: Tab) => {
    const p = new URLSearchParams(params);
    p.set('tab', t);
    setParams(p, { replace: true });
    reset();
  };

  const mutate = useMutation({
    mutationFn: ({ id, fn }: { id: string; fn: 'approve' | 'reject' | 'cancel' | 'progress' | 'complete' }) => {
      if (fn === 'approve') return approveRequest(id);
      if (fn === 'reject') return rejectRequest(id);
      if (fn === 'cancel') return updateRequest(id, { status: 'CANCELLED' });
      if (fn === 'progress') return updateRequest(id, { status: 'IN_PROGRESS' });
      return updateRequest(id, { status: 'COMPLETED' });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['requests'] });
      // GL-CT-02 (#348): Dashboard metrics live under the metrics key, not the dead dashboard key.
      qc.invalidateQueries({ queryKey: ['metrics'] });
    },
  });

  // R3-FE-13 (#263): guard every card action on the shared mutation's
  // pending state so a double-click (or a click on a second card while one
  // action is in flight) can never double-fire.
  const runAction = (id: string, fn: 'approve' | 'reject' | 'cancel' | 'progress' | 'complete') => {
    if (mutate.isPending) return;
    mutate.mutate({ id, fn });
  };

  const list = useMemo(() => requests.data?.items ?? [], [requests.data]);

  // #287: notification deep link ?open=<id> — resolve the single request and
  // pin it above the list (all tabs/pages); unknown/inaccessible → calm notice.
  const deepLink = useOpenRequest();
  const pinnedRequest = deepLink.request && list.some((r) => r.id === deepLink.request!.id)
    ? null
    : deepLink.request;

  const tabs: { id: Tab; label: string; badge?: number }[] = [
    { id: 'mine', label: 'My Requests' },
    ...(isAgent ? [{ id: 'pending' as Tab, label: 'Approvals', badge: pendingCount }] : []),
    ...(isAgent ? [{ id: 'all' as Tab, label: 'All Requests' }] : []),
  ];

  return (
    <div className="glass-refined flex flex-col gap-4">
      <PageHeader
        title="Service Requests"
        description="Raise a structured IT request instead of a corridor / WhatsApp ask."
        actions={
          <Button
            onClick={() => setCreating(true)}
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
          >
            New Request
          </Button>
        }
      />

      {/* tabs */}
      <FilterBar>
        <div role="tablist" aria-label="Request views" className="flex flex-1 flex-wrap items-center gap-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                'flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition',
                tab === t.id ? 'bg-elevated text-primary' : 'text-secondary hover:text-primary',
              )}
            >
              {t.label}
              {t.badge != null && t.badge > 0 && (
                <span className="rounded-full bg-red-500/90 px-1.5 py-0.5 text-[10px] font-bold text-white">
                  {t.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </FilterBar>

      {/* #287: ?open= deep-link resolution — pinned card or calm notice */}
      {deepLink.openId && deepLink.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl glass-card liquid-glass-subcard px-4 py-3">
          <p className="text-sm text-secondary">
            <span className="font-medium text-primary">Request not found.</span>{' '}
            It may have been deleted, or the link is wrong.
          </p>
          <Button type="button" variant="secondary" size="sm" onClick={deepLink.dismiss}>
            Dismiss
          </Button>
        </div>
      )}
      {/* R3-FE-14 (#264): a failed approve/reject/status action must never
          fail silently — inline alert with Retry (re-fires the same
          variables) and Dismiss. */}
      {mutate.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl glass-card liquid-glass-subcard px-4 py-3">
          <p className="text-sm text-secondary">
            <span className="font-medium text-primary">Couldn&apos;t update that request</span>
            {mutate.error instanceof Error ? ` — ${mutate.error.message}` : ''}.{' '}
            The request is unchanged.
          </p>
          <div className="flex items-center gap-2">
            {mutate.variables && (
              <Button type="button" variant="secondary" size="sm" disabled={mutate.isPending} onClick={() => mutate.mutate(mutate.variables!)}>
                Retry
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => mutate.reset()}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
      {pinnedRequest && (
        <div className="flex flex-col gap-2" aria-label="Linked request">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Linked request</h2>
            <Button type="button" variant="ghost" size="sm" onClick={deepLink.dismiss}>
              Dismiss
            </Button>
          </div>
          <RequestCard
            r={pinnedRequest}
            isAgent={isAgent}
            busy={mutate.isPending && mutate.variables?.id === pinnedRequest.id}
            actionPending={mutate.isPending}
            onAction={(fn) => runAction(pinnedRequest.id, fn)}
          />
        </div>
      )}

      {/* list */}
      <div className="flex flex-col gap-3">
        {requests.isLoading && (
          <div className="flex justify-center py-10">
            <LoaderCircle className="h-6 w-6 animate-spin text-muted" />
          </div>
        )}
        {/* #262: a failed fetch must not render as an empty (all-clear)
            approvals queue — error + Retry, empty only on success. */}
        {!requests.isLoading && requests.isError && (
          <div role="alert" className="rounded-xl glass-card liquid-glass-subcard px-6 py-10 text-center">
            <p className="text-sm font-semibold text-primary">Couldn&apos;t load requests</p>
            <p className="mt-1 text-xs text-muted">
              {requests.error instanceof Error ? requests.error.message : 'Something went wrong while fetching requests.'}
            </p>
            <Button type="button" variant="secondary" size="sm" onClick={() => void requests.refetch()} className="mt-4">
              Retry
            </Button>
          </div>
        )}
        {!requests.isLoading && !requests.isError && list.length === 0 && (
          <EmptyState
            icon={Inbox}
            title={tab === 'pending' ? 'No pending approvals' : 'No requests here yet'}
            description={
              tab === 'pending'
                ? 'No requests are waiting for approval. New submissions will appear here.'
                : 'Raise your first structured request to get started.'
            }
            action={
              <Button
                onClick={() => setCreating(true)}
                variant="primary"
                leftIcon={<Plus className="h-4 w-4" />}
              >
                New Request
              </Button>
            }
          />
        )}
        {list.map((r) => (
          <RequestCard
            key={r.id}
            r={r}
            isAgent={isAgent}
            busy={mutate.isPending && mutate.variables?.id === r.id}
            actionPending={mutate.isPending}
            onAction={(fn) => runAction(r.id, fn)}
          />
        ))}
      </div>

      {!requests.isLoading && (requests.data?.total ?? 0) > 0 && (
        <PaginationFooter
          variant="static"
          page={page}
          pageSize={pageSize}
          total={requests.data?.total}
          rowsLength={list.length}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      )}

      {creating && (
        <CreateRequestModal
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            qc.invalidateQueries({ queryKey: ['requests'] });
            // GL-CT-02 (#348): Dashboard metrics live under the metrics key, not the dead dashboard key.
            qc.invalidateQueries({ queryKey: ['metrics'] });
          }}
        />
      )}
    </div>
  );
}

function RequestCard({
  r,
  isAgent,
  busy,
  actionPending,
  onAction,
}: {
  r: ServiceRequest;
  isAgent: boolean;
  // R3-FE-13 (#263): busy = this card's action is in flight; actionPending
  // freezes every card's actions while the shared mutation runs.
  busy: boolean;
  actionPending: boolean;
  onAction: (fn: 'approve' | 'reject' | 'cancel' | 'progress' | 'complete') => void;
}) {
  const [confirmReject, setConfirmReject] = useState(false);
  return (
    <div className="flex flex-col gap-2 rounded-xl glass-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[10px] text-muted">{r.request_number}</span>
          <span className="text-sm font-medium">{r.subject}</span>
          <span
            className={cn(
              'rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide',
              'bg-accent/10 text-accent border-accent/30',
            )}
          >
            {r.catalog_name}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className={cn('text-xs font-semibold', PRIORITY_STYLE[r.priority])}>{r.priority}</span>
          <span className={cn('rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide', STATUS_STYLE[r.status])}>
            {r.status.replace('_', ' ')}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          {r.requester_name && <span>{r.requester_name}</span>}
          {r.assignee_name && <span>→ {r.assignee_name}</span>}
          {r.approved_by && r.status === 'APPROVED' && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <ShieldCheck className="h-3 w-3" /> Approved by {r.approved_by ? 'agent' : 'system'}
            </span>
          )}
          <span>{new Date(r.created_at).toLocaleDateString()}</span>
        </div>

        <div className="flex items-center gap-1.5">
          {isAgent && r.status === 'SUBMITTED' && (
            <>
              <button
                onClick={() => onAction('approve')}
                disabled={busy || actionPending}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ThumbsUp className="h-3.5 w-3.5" /> {busy ? 'Working…' : 'Approve'}
              </button>
              {confirmReject ? (
                <>
                  <button
                    onClick={() => onAction('reject')}
                    disabled={busy || actionPending}
                    className="rounded-lg bg-red-500 px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy ? 'Working…' : 'Confirm reject'}
                  </button>
                  <button
                    onClick={() => setConfirmReject(false)}
                    disabled={busy || actionPending}
                    className="rounded-lg border border-edge px-2.5 py-1.5 text-[11px] text-secondary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  onClick={() => setConfirmReject(true)}
                  disabled={busy || actionPending}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 px-2.5 py-1.5 text-[11px] font-medium text-red-400 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ThumbsDown className="h-3.5 w-3.5" /> Reject
                </button>
              )}
            </>
          )}
          {isAgent && r.status === 'APPROVED' && (
            <button
              onClick={() => onAction('progress')}
              disabled={busy || actionPending}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Clock className="h-3.5 w-3.5" /> {busy ? 'Working…' : 'Start work'}
            </button>
          )}
          {isAgent && r.status === 'IN_PROGRESS' && (
            <button
              onClick={() => onAction('complete')}
              disabled={busy || actionPending}
              className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1.5 text-[11px] font-semibold text-on-accent hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> {busy ? 'Working…' : 'Complete'}
            </button>
          )}
          {!isAgent && (r.status === 'SUBMITTED' || r.status === 'APPROVED') && (
            <button
              onClick={() => onAction('cancel')}
              disabled={busy || actionPending}
              className="inline-flex items-center gap-1 rounded-lg border border-edge px-2.5 py-1.5 text-[11px] text-muted hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-50"
            >
              <XCircle className="h-3.5 w-3.5" /> {busy ? 'Working…' : 'Cancel'}
            </button>
          )}
        </div>
      </div>

      {/* answers */}
      {Object.keys(r.details || {}).length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1.5 border-t border-edge pt-2">
          {Object.entries(r.details as Record<string, unknown>)
            .filter(([, v]) => formatDetailValue(v) !== '')
            .map(([k, v]) => (
              <span key={k} className="max-w-full rounded-md bg-elevated px-2 py-1 text-[10px] text-secondary [overflow-wrap:anywhere]">
                <span className="font-medium capitalize">{k.replace(/_/g, ' ')}:</span> {formatDetailValue(v)}
              </span>
            ))}
        </div>
      )}
    </div>
  );
}

// ── Create request modal ────────────────────────────────────────────────────

function CreateRequestModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [catalogId, setCatalogId] = useState<string>('');
  const [subject, setSubject] = useState('');
  const [subjectDirty, setSubjectDirty] = useState(false);
  const [priority, setPriority] = useState<RequestPriority>('MEDIUM');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // FORM-02: submit-time inline errors keyed by 'catalog' | 'subject' | `field:${key}`.
  const [errors, setErrors] = useState<Record<string, string>>({});

  const catalog = useQuery({ queryKey: ['catalog'], queryFn: getCatalog, staleTime: 60_000 });
  const masters = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const departments = masters.data?.department ?? [];
  const items = useMemo(() => catalog.data ?? [], [catalog.data]);
  const item: CatalogItem | undefined = items.find((i) => i.id === catalogId);

  const create = useMutation({
    mutationFn: () =>
      createRequest({
        catalog_item_id: catalogId,
        subject: subject.trim(),
        priority,
        details: answers,
      }),
    onSuccess: onCreated,
  });

  const clearError = (key: string) =>
    setErrors((e) => {
      if (!(key in e)) return e;
      const next = { ...e };
      delete next[key];
      return next;
    });

  const pickItem = (id: string) => {
    // R3-FE-15 (#265): re-selecting the already-chosen type must not wipe
    // answers the user has already typed for it.
    if (id === catalogId) return;
    setCatalogId(id);
    setErrors({});
    const it = items.find((i) => i.id === id);
    if (it) {
      setAnswers(Object.fromEntries(it.form_fields.map((f) => [f.key, ''])));
      // FORM-05: default subject from item name until the user edits it
      // manually; after that the typed subject is preserved across switches.
      if (!subjectDirty) setSubject(it.name);
    }
  };

  // FORM-02: submit-time inline validation replaces disabled-button-only
  // gating — an empty/invalid submit shows FieldErrors and focuses the
  // first invalid field, never silent.
  const submit = () => {
    const e: Record<string, string> = {};
    if (!catalogId) e.catalog = 'Request type is required';
    if (item) {
      if (!subject.trim()) e.subject = 'Subject is required';
      // R3-FE-38 (#293): VARCHAR(255) — cap client-side instead of a 500.
      else if (subject.trim().length > SUBJECT_MAX_LENGTH) e.subject = `Subject must be ${SUBJECT_MAX_LENGTH} characters or fewer`;
      for (const f of item.form_fields) {
        if (f.required && !(answers[f.key] || '').trim()) {
          e[`field:${f.key}`] = `${f.label} is required`;
        }
      }
    }
    setErrors(e);
    const order: [string, string][] = [
      ['catalog', 'req-catalog'],
      ['subject', 'req-subject'],
      ...(item?.form_fields.map((f): [string, string] => [`field:${f.key}`, `req-field-${f.key}`]) ?? []),
    ];
    for (const [key, id] of order) {
      if (e[key]) {
        document.getElementById(id)?.focus();
        return;
      }
    }
    create.mutate();
  };

  const setAnswer = (key: string, v: string) => {
    setAnswers((a) => ({ ...a, [key]: v }));
    clearError(`field:${key}`);
  };

  const fieldInput = (f: CatalogFormField) => {
    const fieldId = `req-field-${f.key}`;
    const error = errors[`field:${f.key}`];
    // FORM-06: the `department` key (migration 0007 NEW_LAPTOP seed) renders
    // a Masters-backed Select instead of free text.
    if (f.key === 'department') {
      return (
        <Select
          id={fieldId}
          value={answers[f.key] ?? ''}
          onChange={(v) => setAnswer(f.key, v)}
          options={
            departments.length > 0
              ? departments.map((d) => ({ value: d.code, label: d.label }))
              : (f.options ?? []).map((o) => ({ value: o, label: o }))
          }
          placeholder={f.required ? 'Select…' : 'Optional'}
        />
      );
    }
    if (f.type === 'textarea') {
      return (
        <textarea name={f.key}
          id={fieldId}
          className={cn(inputCls, 'min-h-[72px]')}
          value={answers[f.key] ?? ''}
          aria-required={f.required || undefined}
          {...errProps(fieldId, error)}
          onChange={(e) => setAnswer(f.key, e.target.value)}
        />
      );
    }
    if (f.type === 'select') {
      return (
        <Select
          id={fieldId}
          value={answers[f.key] ?? ''}
          onChange={(v) => setAnswer(f.key, v)}
          options={(f.options ?? []).map((o) => ({ value: o, label: o }))}
          placeholder={f.required ? 'Select…' : 'Optional'}
        />
      );
    }
    if (f.type === 'date') {
      return (
        <DatePicker name={f.key}
          id={fieldId}
          ariaLabel={f.label}
          required={Boolean(f.required)}
          value={answers[f.key] ?? ''}
          onChange={(v) => setAnswer(f.key, v)}
        />
      );
    }
    return (
      <input name={f.key}
        id={fieldId}
        className={inputCls}
        value={answers[f.key] ?? ''}
        aria-required={f.required || undefined}
        {...errProps(fieldId, error)}
        onChange={(e) => setAnswer(f.key, e.target.value)}
        placeholder={f.label}
      />
    );
  };

  return (
    <Modal onClose={onClose} title="New Service Request">
      {/* M8: real form — Enter in any field submits, and the wave-B field
          names serialize on submit. */}
      <form
        aria-label="New service request"
        className="glass-refined flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor="req-catalog" className="flex flex-col gap-1" aria-required="true">
          <span className={labelCls}>
            Request type <span aria-hidden="true" className="text-red-400">*</span>
          </span>
          <Select
            id="req-catalog"
            value={catalogId}
            onChange={pickItem}
            options={items.map((i) => ({ value: i.id, label: `${i.name}${i.approval_required ? ' · needs approval' : ''}` }))}
            placeholder="Choose a request type…"
          />
          <FieldError id="req-catalog-error" error={errors.catalog} />
        </label>

        {item && (
          <>
            <div className="rounded-lg glass-dense p-3 text-[11px] text-secondary">
              {item.description}
              {item.approval_required && (
                <span className="mt-1 flex items-center gap-1 rounded-md bg-amber-500/10 px-2 py-1 text-amber-700 dark:text-amber-300">
                  <ShieldCheck className="h-3 w-3" /> This request needs a one-click approval.
                </span>
              )}
            </div>

            <label htmlFor="req-subject" className="flex flex-col gap-1">
              <span className={labelCls}>
                Subject <span aria-hidden="true" className="text-red-400">*</span>
              </span>
              <input name="subject"
                id="req-subject"
                maxLength={SUBJECT_MAX_LENGTH}
                className={inputCls}
                value={subject}
                aria-required="true"
                {...errProps('req-subject', errors.subject)}
                onChange={(e) => {
                  setSubject(e.target.value);
                  setSubjectDirty(true);
                  clearError('subject');
                }}
                placeholder="Short summary"
              />
              <FieldError id="req-subject-error" error={errors.subject} />
            </label>

            {item.form_fields.map((f) => (
              <label key={f.key} htmlFor={`req-field-${f.key}`} className="flex flex-col gap-1">
                <span className={labelCls}>
                  {f.label} {f.required && <span className="text-red-400">*</span>}
                </span>
                {fieldInput(f)}
                <FieldError id={`req-field-${f.key}-error`} error={errors[`field:${f.key}`]} />
              </label>
            ))}

            <label htmlFor="req-priority" className="flex flex-col gap-1">
              <span className={labelCls}>Priority</span>
              <Select
                id="req-priority"
                value={priority}
                onChange={(v) => setPriority(v as RequestPriority)}
                options={PRIORITIES.map((p) => ({ value: p, label: p }))}
              />
            </label>
          </>
        )}

        {create.isError && <p role="alert" className="text-xs text-red-400">Failed to submit. Please try again.</p>}
        <div className="sticky bottom-0 -mx-5 -mb-4 flex justify-end gap-2 border-t border-edge bg-surface px-5 py-3">
          <Button type="button" onClick={onClose} variant="secondary">Cancel</Button>
          <Button
            type="submit"
            disabled={create.isPending}
            loading={create.isPending}
            variant="primary"
          >
            Submit Request
          </Button>
        </div>
      </form>
    </Modal>
  );
}
