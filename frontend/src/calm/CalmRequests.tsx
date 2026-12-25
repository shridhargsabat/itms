import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  CheckCircle2, Clock, Inbox, Plus, ShieldCheck, ThumbsDown, ThumbsUp, XCircle,
} from 'lucide-react';
import { formatDetailValue } from '@/lib/formatValue';
import { useServerPagination } from '@/lib/usePagination';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { getCachedUser } from '@/api/client';
import {
  approveRequest, createRequest, getCatalog, getMasters, getRequests, rejectRequest, updateRequest,
} from '@/api/client';
import type {
  CatalogFormField, CatalogItem, RequestPriority, RequestStatus, ServiceRequest,
} from '@/api/types';
import { SUBJECT_MAX_LENGTH, formatDateOnly } from '@/lib/utils';
import { useOpenRequest } from '@/lib/useOpenRequest';
import { CalmModal } from './CalmDialog';

const STATUS_PILL: Record<RequestStatus, string> = {
  SUBMITTED: 'risk', APPROVED: 'ok', REJECTED: 'bad', IN_PROGRESS: 'risk', COMPLETED: 'neutral', CANCELLED: 'neutral',
};
const PRIORITIES: RequestPriority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
type Tab = 'mine' | 'pending' | 'all';
type Action = 'approve' | 'reject' | 'cancel' | 'progress' | 'complete';

export default function CalmRequests() {
  const me = getCachedUser();
  const isAgent = me?.role === 'ADMIN' || me?.role === 'AGENT';
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab') as Tab | null;
  const tab: Tab = rawTab === 'pending' || rawTab === 'all' || rawTab === 'mine'
    ? rawTab
    : (isAgent ? 'pending' : 'mine');
  const [creating, setCreating] = useState(false);
  const qc = useQueryClient();
  const { page, pageSize, setPage, reset, offset } = useServerPagination(20);

  const requests = useQuery({
    queryKey: ['requests', tab, page, pageSize],
    queryFn: () => {
      if (tab === 'mine') return getRequests({ mine: true, limit: pageSize, offset });
      if (tab === 'pending') return getRequests({ pending: true, limit: pageSize, offset });
      return getRequests({ limit: pageSize, offset });
    },
  });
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
    mutationFn: ({ id, fn }: { id: string; fn: Action }) => {
      if (fn === 'approve') return approveRequest(id);
      if (fn === 'reject') return rejectRequest(id);
      if (fn === 'cancel') return updateRequest(id, { status: 'CANCELLED' });
      if (fn === 'progress') return updateRequest(id, { status: 'IN_PROGRESS' });
      return updateRequest(id, { status: 'COMPLETED' });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['requests'] });
      void qc.invalidateQueries({ queryKey: ['requests-pending-count'] });
      void qc.invalidateQueries({ queryKey: ['metrics'] });
    },
  });

  const list = requests.data?.items ?? [];

  // #287: notification deep link ?open=<id> — pin the linked request above
  // the list (all tabs/pages); unknown/inaccessible → calm notice below.
  const deepLink = useOpenRequest();
  const pinnedRequest = deepLink.request && list.some((r) => r.id === deepLink.request!.id)
    ? null
    : deepLink.request;
  const total = requests.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  const tabs: { id: Tab; label: string; badge?: number }[] = [
    { id: 'mine', label: 'My Requests' },
    ...(isAgent ? [{ id: 'pending' as Tab, label: 'Approvals', badge: pendingCount }] : []),
    ...(isAgent ? [{ id: 'all' as Tab, label: 'All Requests' }] : []),
  ];

  return (
    <div>
      <div className="calm-top">
        <div>
          <h1>Service Requests</h1>
          <p>Raise a structured IT request instead of a corridor / WhatsApp ask.</p>
        </div>
        <span style={{ marginLeft: 'auto' }}>
          <button type="button" className="calm-btn primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" /> New Request
          </button>
        </span>
      </div>

      <div className="calm-tabs" role="group" aria-label="Request views" style={{ marginBottom: 14 }}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`calm-chip${tab === t.id ? ' on' : ''}`}
            aria-pressed={tab === t.id}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.badge != null && t.badge > 0 && <span className="calm-pill bad" style={{ marginLeft: 6 }}>{t.badge}</span>}
          </button>
        ))}
      </div>

      {mutate.isError && (
        <div role="alert" className="calm-alert" style={{ marginBottom: 12 }}>
          Couldn&apos;t update that request{mutate.error instanceof Error ? ` — ${mutate.error.message}` : ''}.{' '}
          <button type="button" className="calm-btn" style={{ minHeight: 32 }} onClick={() => mutate.reset()}>Dismiss</button>
        </div>
      )}

      {/* #287: ?open= deep-link resolution — pinned card or calm notice */}
      {deepLink.openId && deepLink.isError && (
        <div role="alert" className="calm-alert" style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <span style={{ flex: '1 1 auto' }}>
            <strong>Request not found.</strong> It may have been deleted, or the link is wrong.
          </span>
          <button type="button" className="calm-btn" style={{ minHeight: 32 }} onClick={deepLink.dismiss}>Dismiss</button>
        </div>
      )}
      {pinnedRequest && (
        <div style={{ display: 'grid', gap: 8, marginBottom: 14 }} aria-label="Linked request">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 style={{ fontSize: 11, fontWeight: 650, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--calm-muted)', margin: 0 }}>Linked request</h2>
            <button type="button" className="calm-btn" style={{ minHeight: 32 }} onClick={deepLink.dismiss}>Dismiss</button>
          </div>
          <RequestCard
            r={pinnedRequest}
            isAgent={isAgent}
            busy={mutate.isPending && mutate.variables?.id === pinnedRequest.id}
            frozen={mutate.isPending}
            onAction={(fn) => mutate.mutate({ id: pinnedRequest.id, fn })}
          />
        </div>
      )}

      {requests.isLoading ? (
        <div style={{ display: 'grid', gap: 10 }} aria-label="Loading requests">
          {[0, 1, 2].map((i) => <div key={i} className="calm-skel" style={{ width: '75%' }} />)}
        </div>
      ) : requests.isError ? (
        <div role="alert" className="calm-panel calm-empty">
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn&apos;t load requests</p>
          <p style={{ margin: '6px 0 12px' }}>
            {requests.error instanceof Error ? requests.error.message : 'Something went wrong while fetching requests.'}
          </p>
          <button type="button" className="calm-btn" onClick={() => void requests.refetch()}>Retry</button>
        </div>
      ) : list.length === 0 ? (
        <div className="calm-panel calm-empty">
          <Inbox className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>
            {tab === 'pending' ? 'No pending approvals' : 'No requests here yet'}
          </p>
          <p style={{ margin: '6px 0 12px' }}>
            {tab === 'pending'
              ? 'No requests are waiting for approval. New submissions will appear here.'
              : 'Raise your first structured request to get started.'}
          </p>
          <button type="button" className="calm-btn primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" /> New Request
          </button>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
          {list.map((r) => (
            <RequestCard
              key={r.id}
              r={r}
              isAgent={isAgent}
              busy={mutate.isPending && mutate.variables?.id === r.id}
              frozen={mutate.isPending}
              onAction={(fn) => mutate.mutate({ id: r.id, fn })}
            />
          ))}
          <div className="calm-pager" style={{ border: '1px solid var(--calm-line)', borderRadius: 'var(--calm-radius-panel)' }}>
            <span>{total.toLocaleString()} requests · page {page} of {pages}</span>
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
              <button type="button" className="calm-pgb" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
              <button type="button" className="calm-pgb" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
            </span>
          </div>
        </div>
      )}

      {creating && (
        <CalmCreateRequest
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void qc.invalidateQueries({ queryKey: ['requests'] });
            void qc.invalidateQueries({ queryKey: ['requests-pending-count'] });
            void qc.invalidateQueries({ queryKey: ['metrics'] });
          }}
        />
      )}
    </div>
  );
}

function RequestCard({
  r, isAgent, busy, frozen, onAction,
}: {
  r: ServiceRequest; isAgent: boolean; busy: boolean; frozen: boolean;
  onAction: (fn: Action) => void;
}) {
  const [confirmReject, setConfirmReject] = useState(false);
  const details = Object.entries(r.details || {}).filter(([, v]) => formatDetailValue(v) !== '');
  return (
    <article className="calm-panel" style={{ padding: '14px 16px', minWidth: 0, maxWidth: '100%' }} aria-label={`Request ${r.request_number}`}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
          <span className="calm-mono calm-mut">{r.request_number}</span>
          <span style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>{r.subject}</span>
          {r.catalog_name && <span className="calm-pill ok">{r.catalog_name}</span>}
        </span>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className="calm-pill neutral">{r.priority}</span>
          <span className={`calm-pill ${STATUS_PILL[r.status]}`}>{r.status.replace(/_/g, ' ')}</span>
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
        <span className="calm-mut" style={{ fontSize: 12.5, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {r.requester_name && <span>{r.requester_name}</span>}
          {r.assignee_name && <span>→ {r.assignee_name}</span>}
          {r.approved_by && r.status === 'APPROVED' && (
            <span style={{ color: 'var(--calm-accent-deep)', display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> Approved by agent
            </span>
          )}
          <span>{formatDateOnly(r.created_at)}</span>
        </span>

        <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {isAgent && r.status === 'SUBMITTED' && (
            <>
              <button type="button" className="calm-btn primary" style={{ minHeight: 32, padding: '4px 10px' }} disabled={busy || frozen} onClick={() => onAction('approve')}>
                <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" /> {busy ? 'Working…' : 'Approve'}
              </button>
              {confirmReject ? (
                <>
                  <button type="button" className="calm-btn danger" style={{ minHeight: 32, padding: '4px 10px' }} disabled={busy || frozen} onClick={() => onAction('reject')}>
                    Confirm reject
                  </button>
                  <button type="button" className="calm-btn" style={{ minHeight: 32, padding: '4px 10px' }} onClick={() => setConfirmReject(false)}>Cancel</button>
                </>
              ) : (
                <button type="button" className="calm-btn danger" style={{ minHeight: 32, padding: '4px 10px' }} disabled={busy || frozen} onClick={() => setConfirmReject(true)}>
                  <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" /> Reject
                </button>
              )}
            </>
          )}
          {isAgent && r.status === 'APPROVED' && (
            <button type="button" className="calm-btn" style={{ minHeight: 32, padding: '4px 10px' }} disabled={busy || frozen} onClick={() => onAction('progress')}>
              <Clock className="h-3.5 w-3.5" aria-hidden="true" /> {busy ? 'Working…' : 'Start work'}
            </button>
          )}
          {isAgent && r.status === 'IN_PROGRESS' && (
            <button type="button" className="calm-btn primary" style={{ minHeight: 32, padding: '4px 10px' }} disabled={busy || frozen} onClick={() => onAction('complete')}>
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> {busy ? 'Working…' : 'Complete'}
            </button>
          )}
          {!isAgent && (r.status === 'SUBMITTED' || r.status === 'APPROVED') && (
            <button type="button" className="calm-btn" style={{ minHeight: 32, padding: '4px 10px' }} disabled={busy || frozen} onClick={() => onAction('cancel')}>
              <XCircle className="h-3.5 w-3.5" aria-hidden="true" /> {busy ? 'Working…' : 'Cancel'}
            </button>
          )}
        </span>
      </div>

      {details.length > 0 && (
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--calm-line-soft)', display: 'flex', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
          {details.map(([k, v]) => (
            <span key={k} className="calm-pill neutral calm-detail-chip">
              <span style={{ fontWeight: 600, textTransform: 'capitalize' }}>{k.replace(/_/g, ' ')}:</span> {formatDetailValue(v)}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}

function CalmCreateRequest({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [catalogId, setCatalogId] = useState('');
  const [subject, setSubject] = useState('');
  const [subjectDirty, setSubjectDirty] = useState(false);
  const [priority, setPriority] = useState<RequestPriority>('MEDIUM');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const catalog = useQuery({ queryKey: ['catalog'], queryFn: getCatalog, staleTime: 60_000 });
  const masters = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const departments = masters.data?.department ?? [];
  const items = useMemo(() => catalog.data ?? [], [catalog.data]);
  const item: CatalogItem | undefined = items.find((i) => i.id === catalogId);

  const create = useMutation({
    mutationFn: () =>
      createRequest({ catalog_item_id: catalogId, subject: subject.trim(), priority, details: answers }),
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
    // R3-FE-15 (#265): re-selecting the current type keeps typed answers.
    if (id === catalogId) return;
    setCatalogId(id);
    setErrors({});
    const it = items.find((i) => i.id === id);
    if (it) {
      setAnswers(Object.fromEntries(it.form_fields.map((f) => [f.key, ''])));
      if (!subjectDirty) setSubject(it.name);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!catalogId) errs.catalog = 'Request type is required';
    if (item) {
      if (!subject.trim()) errs.subject = 'Subject is required';
      // R3-FE-38 (#293): VARCHAR(255) — cap client-side instead of a 500.
      else if (subject.trim().length > SUBJECT_MAX_LENGTH) errs.subject = `Subject must be ${SUBJECT_MAX_LENGTH} characters or fewer`;
      for (const f of item.form_fields) {
        if (f.required && !(answers[f.key] || '').trim()) errs[`field:${f.key}`] = `${f.label} is required`;
      }
    }
    setErrors(errs);
    const order: [string, string][] = [
      ['catalog', 'calm-req-catalog'],
      ['subject', 'calm-req-subject'],
      ...(item?.form_fields.map((f): [string, string] => [`field:${f.key}`, `calm-req-field-${f.key}`]) ?? []),
    ];
    for (const [key, id] of order) {
      if (errs[key]) { document.getElementById(id)?.focus(); return; }
    }
    create.mutate();
  };

  const setAnswer = (key: string, v: string) => {
    setAnswers((a) => ({ ...a, [key]: v }));
    clearError(`field:${key}`);
  };

  const fieldInput = (f: CatalogFormField) => {
    const fieldId = `calm-req-field-${f.key}`;
    const error = errors[`field:${f.key}`];
    const errDesc = error ? `${fieldId}-error` : undefined;
    if (f.key === 'department') {
      return (
        <Select
          id={fieldId} ariaLabel={f.label} disabled={create.isPending}
          value={answers[f.key] ?? ''} onChange={(v) => setAnswer(f.key, v)}
          options={departments.length > 0
            ? departments.map((d) => ({ value: d.code, label: d.label }))
            : (f.options ?? []).map((o) => ({ value: o, label: o }))}
          placeholder={f.required ? 'Select…' : 'Optional'}
        />
      );
    }
    if (f.type === 'textarea') {
      return (
        <textarea
          id={fieldId} name={f.key} className="calm-input" value={answers[f.key] ?? ''}
          aria-required={f.required || undefined} aria-invalid={Boolean(error)} aria-describedby={errDesc}
          disabled={create.isPending} onChange={(e) => setAnswer(f.key, e.target.value)}
        />
      );
    }
    if (f.type === 'select') {
      return (
        <Select
          id={fieldId} ariaLabel={f.label} disabled={create.isPending}
          value={answers[f.key] ?? ''} onChange={(v) => setAnswer(f.key, v)}
          options={(f.options ?? []).map((o) => ({ value: o, label: o }))}
          placeholder={f.required ? 'Select…' : 'Optional'}
        />
      );
    }
    if (f.type === 'date') {
      return (
        <DatePicker
          id={fieldId} name={f.key} ariaLabel={f.label} required={Boolean(f.required)} value={answers[f.key] ?? ''}
          disabled={create.isPending} onChange={(v) => setAnswer(f.key, v)}
        />
      );
    }
    return (
      <input
        id={fieldId} name={f.key} className="calm-input" value={answers[f.key] ?? ''}
        aria-required={f.required || undefined} aria-invalid={Boolean(error)} aria-describedby={errDesc}
        disabled={create.isPending} placeholder={f.label} onChange={(e) => setAnswer(f.key, e.target.value)}
      />
    );
  };

  return (
    <CalmModal label="New Service Request" onClose={onClose} pending={create.isPending}>
      <form aria-label="New service request" onSubmit={submit} style={{ display: 'grid', gap: 14 }} noValidate>
        <label className="calm-field" htmlFor="calm-req-catalog">
          Request type *
          <Select
            id="calm-req-catalog" ariaLabel="Request type" disabled={create.isPending || catalog.isLoading}
            value={catalogId} onChange={pickItem}
            options={items.map((i) => ({ value: i.id, label: `${i.name}${i.approval_required ? ' · needs approval' : ''}` }))}
            placeholder="Choose a request type…"
          />
          {errors.catalog && <span id="calm-req-catalog-error" role="alert" className="calm-fielderr">{errors.catalog}</span>}
        </label>

        {catalog.isLoading && <p className="calm-mut" style={{ fontSize: 13 }}>Loading request types…</p>}
        {catalog.isError && (
          <div role="alert" className="calm-alert">
            Couldn&apos;t load request types
            {catalog.error instanceof Error ? ` — ${catalog.error.message}` : ''}.{' '}
            <button type="button" className="calm-btn" style={{ minHeight: 32 }} onClick={() => void catalog.refetch()}>Retry</button>
          </div>
        )}
        {!catalog.isLoading && !catalog.isError && items.length === 0 && (
          <div className="calm-panel calm-empty" style={{ padding: '20px 16px' }}>
            <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No request types available</p>
            <p style={{ marginTop: 6, fontSize: 13 }}>
              The service catalog is empty right now. Ask an administrator to add a request type, then try again.
            </p>
          </div>
        )}

        {item && (
          <>
            <div className="calm-panel" style={{ padding: '10px 12px', fontSize: 12.5, color: 'var(--calm-body)' }}>
              {item.description}
              {item.approval_required && (
                <span style={{ marginTop: 6, display: 'flex', gap: 6, alignItems: 'center', color: 'var(--calm-warn)', fontWeight: 600 }}>
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" /> This request needs a one-click approval.
                </span>
              )}
            </div>

            <label className="calm-field" htmlFor="calm-req-subject">
              Subject *
              <input
                id="calm-req-subject" name="subject" className="calm-input" value={subject}
                maxLength={SUBJECT_MAX_LENGTH}
                aria-required="true" aria-invalid={Boolean(errors.subject)}
                aria-describedby={errors.subject ? 'calm-req-subject-error' : undefined}
                disabled={create.isPending} placeholder="Short summary"
                onChange={(e) => { setSubject(e.target.value); setSubjectDirty(true); clearError('subject'); }}
              />
              {errors.subject && <span id="calm-req-subject-error" role="alert" className="calm-fielderr">{errors.subject}</span>}
            </label>

            {item.form_fields.map((f) => (
              <label key={f.key} className="calm-field" htmlFor={`calm-req-field-${f.key}`}>
                {f.label} {f.required && '*'}
                {fieldInput(f)}
                {errors[`field:${f.key}`] && (
                  <span id={`calm-req-field-${f.key}-error`} role="alert" className="calm-fielderr">
                    {errors[`field:${f.key}`]}
                  </span>
                )}
              </label>
            ))}

            <label className="calm-field" htmlFor="calm-req-priority">
              Priority
              <Select
                id="calm-req-priority" ariaLabel="Priority" disabled={create.isPending}
                value={priority} onChange={(v) => setPriority(v as RequestPriority)}
                options={PRIORITIES.map((p) => ({ value: p, label: p }))}
              />
            </label>
          </>
        )}

        {create.isError && (
          <p role="alert" className="calm-fielderr">
            Failed to submit{create.error instanceof Error ? ` — ${create.error.message}` : '. Please try again.'}
          </p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="calm-btn" disabled={create.isPending} onClick={onClose}>Cancel</button>
          <button type="submit" className="calm-btn primary" disabled={create.isPending}>
            {create.isPending ? 'Submitting…' : 'Submit Request'}
          </button>
        </div>
      </form>
    </CalmModal>
  );
}
