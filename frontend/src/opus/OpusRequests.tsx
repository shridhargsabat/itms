import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  CheckCircle2, ClipboardList, Clock, Plus, ShieldCheck, ThumbsDown, ThumbsUp, XCircle,
} from 'lucide-react';
import { formatDetailValue } from '@/lib/formatValue';
import { useServerPagination } from '@/lib/usePagination';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { FieldError, errProps } from '@/components/FieldError';
import {
  approveRequest, createRequest, getCachedUser, getCatalog, getMasters, getRequests, getRoles,
  rejectRequest, updateRequest,
} from '@/api/client';
import type {
  CatalogFormField, CatalogItem, RequestPriority, RequestStatus, ServiceRequest,
} from '@/api/types';
import { SUBJECT_MAX_LENGTH, formatDateOnly } from '@/lib/utils';
import { useOpenRequest } from '@/lib/useOpenRequest';
import { isStaffUser } from '@/lib/roleLabel';
import { OpusModal } from '@/opus/OpusDialog';
import { Badge, Choice, OpusEmptyState, OpusPagination, Who, plural } from '@/opus/ui';
import { staggerProps } from '@/motion';
import { AnimatedList } from '@/motion/AnimatedList';

/**
 * Opus Requests (F7, #453) — behaviour parity with glass/calm Requests:
 * mine/pending/all tabs (?tab=, server-filtered in queryKey, pending badge
 * from a limit:1 total query), ?open= deep-link pin via useOpenRequest,
 * glass status-action matrix only (no free status picker, no invented
 * reply thread), shared-mutation freeze with in-surface failure alert
 * (Retry re-fires the same variables), and the create dialog with dynamic
 * catalog form_fields (department Select from Masters, DatePicker dates,
 * 255-char subject cap, focus-first-invalid). Staff gating uses the tier
 * helper (custom staff-tier roles included), not a literal role check —
 * the server stays truth. OpusModal pending blocks dismiss during create.
 */

const PRIORITIES: RequestPriority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
type Tab = 'mine' | 'pending' | 'all';
type Action = 'approve' | 'reject' | 'cancel' | 'progress' | 'complete';

const STATUS_LABEL: Record<RequestStatus, string> = {
  SUBMITTED: 'Waiting approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};

function titleCase(v: string): string {
  return v.charAt(0) + v.slice(1).toLowerCase();
}

export default function OpusRequests() {
  const me = getCachedUser();
  const rolesQ = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const isAgent = isStaffUser(me, rolesQ.data);
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab') as Tab | null;
  const tab: Tab = rawTab === 'pending' || rawTab === 'all' || rawTab === 'mine'
    ? rawTab
    : (isAgent ? 'pending' : 'mine');
  const [creating, setCreating] = useState(false);
  const qc = useQueryClient();
  const { page, pageSize, setPage, offset } = useServerPagination(20);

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
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set('tab', t);
      return p;
    }, { replace: true });
    setPage(1);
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

  // Notification deep link ?open=<id> — pin the linked request above the
  // list (all tabs/pages); unknown/inaccessible → notice below.
  const deepLink = useOpenRequest();
  const pinnedRequest = deepLink.request && list.some((r) => r.id === deepLink.request!.id)
    ? null
    : deepLink.request;
  const total = requests.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  const tabOptions: Tab[] = isAgent ? ['mine', 'pending', 'all'] : ['mine'];
  const tabLabels: Partial<Record<Tab, string>> = {
    mine: 'My Requests',
    pending: 'Approvals',
    all: 'All Requests',
  };

  const invalidateRequests = () => {
    void qc.invalidateQueries({ queryKey: ['requests'] });
    void qc.invalidateQueries({ queryKey: ['requests-pending-count'] });
    void qc.invalidateQueries({ queryKey: ['metrics'] });
  };

  return (
    <div className="op-req">
      <div className="op-page-head">
        <div style={{ minWidth: 0 }}>
          <h1>Service Requests</h1>
          <p>Raise a structured IT request instead of a corridor / WhatsApp ask.</p>
        </div>
        <button type="button" className="op-btn primary" onClick={() => setCreating(true)}>
          <Plus className="h-5 w-5" aria-hidden="true" /> New request
        </button>
      </div>

      <div className="op-req-toolbar">
        <Choice<Tab>
          label="Request views"
          options={tabOptions}
          optionLabels={tabLabels}
          counts={isAgent && pendingCount > 0 ? { pending: pendingCount } : undefined}
          value={tab}
          onChange={setTab}
        />
      </div>

      {mutate.isError && (
        <div role="alert" className="op-req-alert">
          <p>
            Couldn&apos;t update that request{mutate.error instanceof Error ? ` — ${mutate.error.message}` : ''}.
            The request is unchanged.
          </p>
          <span className="op-req-alert-btns">
            {mutate.variables && (
              <button
                type="button"
                className="op-btn compact"
                onClick={() => mutate.mutate(mutate.variables!)}
              >
                Retry
              </button>
            )}
            <button type="button" className="op-btn compact" onClick={() => mutate.reset()}>Dismiss</button>
          </span>
        </div>
      )}

      {deepLink.openId && deepLink.isError && (
        <div role="alert" className="op-req-alert">
          <p style={{ flex: '1 1 auto' }}>
            <strong>Request not found.</strong> It may have been deleted, or the link is wrong.
          </p>
          <button type="button" className="op-btn compact" onClick={deepLink.dismiss}>Dismiss</button>
        </div>
      )}
      {pinnedRequest && (
        <div className="op-req-pinned" aria-label="Linked request">
          <div className="op-req-pinned-head">
            <h2>Linked request</h2>
            <button type="button" className="op-btn compact" onClick={deepLink.dismiss}>Dismiss</button>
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
        <div role="status" aria-label="Loading requests" className="op-req-skelbox">
          {[0, 1, 2].map((i) => <div key={i} className="op-req-skel" style={{ width: '75%' }} />)}
        </div>
      ) : requests.isError ? (
        <div role="alert" className="op-req-panel">
          <p className="op-asset-panel-title">Couldn&apos;t load requests</p>
          <p className="op-quiet">
            {requests.error instanceof Error ? requests.error.message : 'Something went wrong while fetching requests.'}
          </p>
          <button type="button" className="op-btn" onClick={() => void requests.refetch()}>Retry</button>
        </div>
      ) : list.length === 0 ? (
        // Audit #7: only My Requests gets the create CTA (centred via the
        // shared empty state). Approvals/All show no action — "New request"
        // is the wrong task in an approvals queue and duplicates the header
        // primary; each tab's copy says one thing once.
        <OpusEmptyState
          icon={tab === 'pending' ? ShieldCheck : ClipboardList}
          title={tab === 'pending' ? 'Nothing waiting for your approval' : tab === 'all' ? 'No requests yet' : 'No requests here yet'}
          description={tab === 'pending' ? 'New submissions will appear here.' : tab === 'all' ? 'Requests from the team will appear here.' : 'Raise your first structured request to get started.'}
          action={tab === 'mine' ? (
            <button type="button" className="op-btn primary" onClick={() => setCreating(true)}>
              <Plus className="h-5 w-5" aria-hidden="true" /> New request
            </button>
          ) : undefined}
        />
      ) : (
        <>
          {/* AnimatedList is the in-flow exit/cascade primitive (C11):
              approve/reject drops the card out of the Approvals queue on
              refetch and it leaves via its exit animation in place. The
              entrance cascade rides staggerProps on the card root (capped
              at 12; plain in reduced/off and past the cap). Nothing here
              moves focus — when the focused Approve button's card exits,
              focus falls back to <body> instead of being stolen. */}
          <AnimatedList
            as="div"
            className="op-req-list"
            items={list}
            getKey={(r) => r.id}
            renderItem={(r, i) => (
              <RequestCard
                r={r}
                staggerIndex={i}
                isAgent={isAgent}
                busy={mutate.isPending && mutate.variables?.id === r.id}
                frozen={mutate.isPending}
                onAction={(fn) => mutate.mutate({ id: r.id, fn })}
              />
            )}
          />
          <OpusPagination
            page={page}
            totalPages={pages}
            onPageChange={(p) => setPage(p)}
            summary={<>{plural(total, 'request')}</>}
          />
        </>
      )}

      {creating && (
        <CreateRequestModal
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            invalidateRequests();
          }}
        />
      )}
    </div>
  );
}

function RequestCard({
  r, isAgent, busy, frozen, onAction, staggerIndex,
}: {
  r: ServiceRequest; isAgent: boolean; busy: boolean; frozen: boolean;
  onAction: (fn: Action) => void;
  /** Entrance-cascade index from AnimatedList; omitted (pinned card) = plain. */
  staggerIndex?: number;
}) {
  const [confirmReject, setConfirmReject] = useState(false);
  const details = Object.entries(r.details || {}).filter(([, v]) => formatDetailValue(v) !== '');
  return (
    <article className="op-req-card" aria-label={`Request ${r.request_number}`} {...staggerProps(staggerIndex ?? -1)}>
      <div className="op-req-card-head">
        <span className="op-req-card-title">
          <span className="op-req-num">{r.request_number}</span>
          <span className="op-req-subject">{r.subject}</span>
          {r.catalog_name && <span className="op-req-catalog">{r.catalog_name}</span>}
        </span>
        <span className="op-req-badges">
          <Badge v={titleCase(r.priority)} />
          <Badge v={STATUS_LABEL[r.status]} />
        </span>
      </div>

      <div className="op-req-card-meta">
        <span className="op-req-who">
          {r.requester_name && <Who name={r.requester_name} />}
          {r.assignee_name && <span className="op-quiet">→ {r.assignee_name}</span>}
          {r.approved_by && r.status === 'APPROVED' && (
            <span className="op-req-approved">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" /> Approved by agent
            </span>
          )}
          <span>{formatDateOnly(r.created_at)}</span>
        </span>

        <span className="op-req-actions">
          {isAgent && r.status === 'SUBMITTED' && (
            <>
              <button type="button" className="op-btn primary" disabled={busy || frozen} onClick={() => onAction('approve')}>
                <ThumbsUp className="h-4 w-4" aria-hidden="true" /> {busy ? 'Working…' : 'Approve'}
              </button>
              {confirmReject ? (
                <>
                  <button type="button" className="op-btn op-tkt-danger" disabled={busy || frozen} onClick={() => onAction('reject')}>
                    Confirm reject
                  </button>
                  <button type="button" className="op-btn" disabled={busy || frozen} onClick={() => setConfirmReject(false)}>Cancel</button>
                </>
              ) : (
                <button type="button" className="op-btn" disabled={busy || frozen} onClick={() => setConfirmReject(true)}>
                  <ThumbsDown className="h-4 w-4" aria-hidden="true" /> Reject
                </button>
              )}
            </>
          )}
          {isAgent && r.status === 'APPROVED' && (
            <button type="button" className="op-btn" disabled={busy || frozen} onClick={() => onAction('progress')}>
              <Clock className="h-4 w-4" aria-hidden="true" /> {busy ? 'Working…' : 'Start work'}
            </button>
          )}
          {isAgent && r.status === 'IN_PROGRESS' && (
            <button type="button" className="op-btn primary" disabled={busy || frozen} onClick={() => onAction('complete')}>
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {busy ? 'Working…' : 'Complete'}
            </button>
          )}
          {!isAgent && (r.status === 'SUBMITTED' || r.status === 'APPROVED') && (
            <button type="button" className="op-btn" disabled={busy || frozen} onClick={() => onAction('cancel')}>
              <XCircle className="h-4 w-4" aria-hidden="true" /> {busy ? 'Working…' : 'Cancel'}
            </button>
          )}
        </span>
      </div>

      {details.length > 0 && (
        <div className="op-req-details">
          {details.map(([k, v]) => (
            <span key={k} className="op-req-detail-chip">
              <span style={{ fontWeight: 600, textTransform: 'capitalize' }}>{k.replace(/_/g, ' ')}:</span> {formatDetailValue(v)}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}

function CreateRequestModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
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
    // Re-selecting the current type keeps typed answers (glass #265).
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
      else if (subject.trim().length > SUBJECT_MAX_LENGTH) errs.subject = `Subject must be ${SUBJECT_MAX_LENGTH} characters or fewer`;
      for (const f of item.form_fields) {
        if (f.required && !(answers[f.key] || '').trim()) errs[`field:${f.key}`] = `${f.label} is required`;
      }
    }
    setErrors(errs);
    const order: [string, string][] = [
      ['catalog', 'opus-req-catalog'],
      ['subject', 'opus-req-subject'],
      ...(item?.form_fields.map((f): [string, string] => [`field:${f.key}`, `opus-req-field-${f.key}`]) ?? []),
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
    const fieldId = `opus-req-field-${f.key}`;
    const error = errors[`field:${f.key}`];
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
          id={fieldId} name={f.key} value={answers[f.key] ?? ''}
          aria-required={f.required || undefined}
          {...errProps(fieldId, error)}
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
        id={fieldId} name={f.key} value={answers[f.key] ?? ''}
        aria-required={f.required || undefined}
        {...errProps(fieldId, error)}
        disabled={create.isPending} placeholder={f.label} onChange={(e) => setAnswer(f.key, e.target.value)}
      />
    );
  };

  return (
    <OpusModal label="New request" onClose={onClose} pending={create.isPending}>
      <form aria-label="New service request" onSubmit={submit} className="op-req-form" noValidate>
        <label className="op-field" htmlFor="opus-req-catalog">
          <span>Request type *</span>
          <Select
            id="opus-req-catalog" ariaLabel="Request type" disabled={create.isPending || catalog.isLoading}
            value={catalogId} onChange={pickItem}
            options={items.map((i) => ({ value: i.id, label: `${i.name}${i.approval_required ? ' · needs approval' : ''}` }))}
            placeholder="Choose a request type…"
          />
          <FieldError id="opus-req-catalog-error" error={errors.catalog} />
        </label>

        {catalog.isLoading && <p className="op-quiet" style={{ fontSize: 13 }}>Loading request types…</p>}
        {catalog.isError && (
          <div role="alert" className="op-req-alert" style={{ margin: 0 }}>
            <p>
              Couldn&apos;t load request types
              {catalog.error instanceof Error ? ` — ${catalog.error.message}` : ''}.
            </p>
            <button type="button" className="op-btn compact" onClick={() => void catalog.refetch()}>Retry</button>
          </div>
        )}
        {!catalog.isLoading && !catalog.isError && items.length === 0 && (
          <div className="op-req-emptycatalog">
            <p style={{ fontWeight: 600, margin: 0 }}>No request types available</p>
            <p style={{ marginTop: 6, fontSize: 13 }}>
              The service catalog is empty right now. Ask an administrator to add a request type, then try again.
            </p>
          </div>
        )}

        {item && (
          <>
            <div className="op-req-info">
              {item.description}
              {item.approval_required && (
                <span className="op-req-approval-note">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" /> This request needs a one-click approval.
                </span>
              )}
            </div>

            <label className="op-field" htmlFor="opus-req-subject">
              <span>Subject *</span>
              <input
                id="opus-req-subject" name="subject" value={subject}
                maxLength={SUBJECT_MAX_LENGTH}
                aria-required="true"
                {...errProps('opus-req-subject', errors.subject)}
                disabled={create.isPending} placeholder="Short summary"
                onChange={(e) => { setSubject(e.target.value); setSubjectDirty(true); clearError('subject'); }}
              />
              <FieldError id="opus-req-subject-error" error={errors.subject} />
            </label>

            {item.form_fields.map((f) => (
              <label key={f.key} className="op-field" htmlFor={`opus-req-field-${f.key}`}>
                <span>{f.label} {f.required && '*'}</span>
                {fieldInput(f)}
                <FieldError id={`opus-req-field-${f.key}-error`} error={errors[`field:${f.key}`]} />
              </label>
            ))}

            <label className="op-field" htmlFor="opus-req-priority">
              <span>Priority</span>
              <Select
                id="opus-req-priority" ariaLabel="Priority" disabled={create.isPending}
                value={priority} onChange={(v) => setPriority(v as RequestPriority)}
                options={PRIORITIES.map((p) => ({ value: p, label: p }))}
              />
            </label>
          </>
        )}

        {create.isError && (
          <p role="alert" className="op-dialog-error">
            Failed to submit{create.error instanceof Error ? ` — ${create.error.message}` : '. Please try again.'}
          </p>
        )}
        <div className="op-dialog-actions">
          <button type="button" className="op-btn" disabled={create.isPending} onClick={onClose}>Cancel</button>
          <button type="submit" className="op-btn primary" disabled={create.isPending}>
            {create.isPending ? 'Submitting…' : 'Submit request'}
          </button>
        </div>
      </form>
    </OpusModal>
  );
}
