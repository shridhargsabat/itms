import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowDownCircle, ArrowUpCircle, CheckCircle2, ClipboardList, Pencil, Plus, Trash2,
} from 'lucide-react';
import { cn, formatDateOnly } from '@/lib/utils';
import { useServerPagination } from '@/lib/usePagination';
import PaginationFooter from '@/components/PaginationFooter';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { FieldError, errProps } from '@/components/FieldError';
import { getCachedUser } from '@/api/client';
import {
  addOnboardingTask, createOnboardingEvent, deleteOnboardingEvent, deleteOnboardingTask,
  getOnboardingDetail, getOnboardingEvents, updateOnboardingEvent, updateOnboardingTask,
} from '@/api/client';
import type {
  CreateTaskInput, OnboardingEvent, OnboardingEventType, OnboardingTask, OnboardingTaskCategory,
} from '@/api/types';
import { CalmModal } from './CalmDialog';

const CATS: OnboardingTaskCategory[] = ['ASSET', 'LICENSE', 'ACCESS', 'RETURN', 'DATA_WIPE', 'OTHER'];

const DEFAULT_ONBOARDING: CreateTaskInput[] = [
  { title: 'Assign laptop/desktop from stock', category: 'ASSET' },
  { title: 'Create / verify email account', category: 'ACCESS' },
  { title: 'Grant shared drive & app access', category: 'ACCESS' },
  { title: 'Issue ID card & desk setup', category: 'OTHER' },
];

const DEFAULT_OFFBOARDING: CreateTaskInput[] = [
  { title: 'Collect company assets', category: 'RETURN' },
  { title: 'Revoke email & app access', category: 'ACCESS' },
  { title: 'Data wipe on returned devices', category: 'DATA_WIPE' },
  { title: 'Exit clearance sign-off', category: 'OTHER' },
];

function Progress({ ev }: { ev: OnboardingEvent }) {
  const pct = ev.total_tasks > 0 ? Math.round((ev.done_tasks / ev.total_tasks) * 100) : 0;
  const closedEarly = ev.status === 'CLOSED' && ev.done_tasks < ev.total_tasks;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span className="calm-bar" style={{ width: 96, flexShrink: 0 }} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${ev.done_tasks} of ${ev.total_tasks} tasks done`}>
        <i style={{ width: `${pct}%` }} />
      </span>
      <span className="calm-mut" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
        {closedEarly ? `Closed early · ${ev.done_tasks}/${ev.total_tasks} tasks done` : `${ev.done_tasks}/${ev.total_tasks}`}
      </span>
    </span>
  );
}

/** Calm Onboarding — parity with glass views/Onboarding.tsx: ONBOARDING /
 *  OFFBOARDING tabs (?tab=), per-tab paginated event cards, admin-only
 *  create/edit/delete event, detail modal with task toggle/add/delete and
 *  close/reopen. Task toggles, add-task, and event actions surface failures
 *  inline. Modals are CalmModal (pending blocks dismissal). */
export default function CalmOnboarding() {
  const me = getCachedUser();
  const isAdmin = me?.role === 'ADMIN';
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as OnboardingEventType | null) ?? 'ONBOARDING';
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const qc = useQueryClient();

  const { page, pageSize, setPage, setPageSize, reset, offset } = useServerPagination(20);

  const eventsOn = useQuery({
    queryKey: ['onboarding', 'ONBOARDING', page, pageSize],
    queryFn: () => getOnboardingEvents({ type: 'ONBOARDING', limit: pageSize, offset }),
  });
  const eventsOff = useQuery({
    queryKey: ['onboarding', 'OFFBOARDING', page, pageSize],
    queryFn: () => getOnboardingEvents({ type: 'OFFBOARDING', limit: pageSize, offset }),
  });
  const events = tab === 'OFFBOARDING' ? eventsOff : eventsOn;

  const detail = useQuery({
    queryKey: ['onboarding-detail', selectedId],
    queryFn: () => getOnboardingDetail(selectedId!),
    enabled: !!selectedId,
  });

  const setTab = (t: OnboardingEventType) => {
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set('tab', t);
      return p;
    }, { replace: true });
    reset();
  };

  const invalidateOnboarding = () => {
    qc.invalidateQueries({ queryKey: ['onboarding-detail'] });
    qc.invalidateQueries({ queryKey: ['onboarding'] });
    qc.invalidateQueries({ queryKey: ['metrics'] });
  };

  const doneMutation = useMutation({
    mutationFn: ({ task, done }: { task: OnboardingTask; done: boolean }) =>
      updateOnboardingTask(task.id, { status: done ? 'DONE' : 'PENDING' }),
    onSuccess: invalidateOnboarding,
  });

  const closeEvent = useMutation({
    mutationFn: (ev: OnboardingEvent) =>
      updateOnboardingEvent(ev.id, { status: ev.status === 'OPEN' ? 'CLOSED' : 'OPEN' }),
    onSuccess: invalidateOnboarding,
  });

  const removeEvent = useMutation({
    mutationFn: deleteOnboardingEvent,
    onSuccess: () => {
      setSelectedId(null);
      qc.invalidateQueries({ queryKey: ['onboarding'] });
    },
  });

  const removeTask = useMutation({
    mutationFn: deleteOnboardingTask,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['onboarding-detail'] }),
  });

  const list = useMemo(() => events.data?.items ?? [], [events.data]);
  // R3-FE-39 (#293): tab badges show the server TOTAL per type, not the
  // current page's items.length (which capped at pageSize and jumped as
  // the shared offset moved). Total is offset-independent.
  const onCount = eventsOn.data?.total ?? eventsOn.data?.items.length ?? 0;
  const offCount = eventsOff.data?.total ?? eventsOff.data?.items.length ?? 0;

  const invalidTab = tab !== 'ONBOARDING' && tab !== 'OFFBOARDING';

  return (
    <div style={{ minWidth: 0 }}>
      <div className="calm-top">
        <div style={{ minWidth: 0 }}>
          <h1>Onboarding / Offboarding</h1>
          <p>{tab === 'OFFBOARDING' ? 'Leaver checklist — recover assets, revoke access, flag data wipe.' : 'Joiner checklist — assign assets, create access.'}</p>
        </div>
        {isAdmin && (
          <button type="button" className="calm-btn primary" style={{ marginLeft: 'auto' }} onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New {tab === 'OFFBOARDING' ? 'Leaver' : 'Joiner'} Event
          </button>
        )}
      </div>

      <div className="calm-tabs" role="tablist" aria-label="Onboarding views" style={{ marginBottom: 16 }}>
        {(['ONBOARDING', 'OFFBOARDING'] as const).map((t) => {
          const active = !invalidTab && tab === t;
          const count = t === 'ONBOARDING' ? onCount : offCount;
          return (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={active}
              className={cn('calm-chip', active && 'on')}
              onClick={() => setTab(t)}
              style={{ flex: '1 1 140px' }}
            >
              {t === 'ONBOARDING' ? <ArrowUpCircle className="h-4 w-4" aria-hidden="true" /> : <ArrowDownCircle className="h-4 w-4" aria-hidden="true" />}
              {t === 'ONBOARDING' ? 'Onboarding' : 'Offboarding'}
              <span data-testid="tab-badge" className={cn('calm-pill', active ? 'ok' : 'neutral')}>{count}</span>
            </button>
          );
        })}
      </div>

      {events.isLoading && (
        <div data-testid="onboarding-skeleton" style={{ display: 'grid', gap: 12 }} aria-label="Loading onboarding events">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="calm-panel" style={{ padding: 16, display: 'grid', gap: 8 }}>
              <div className="calm-skel" style={{ maxWidth: 140 }} />
              <div className="calm-skel" style={{ maxWidth: 220 }} />
            </div>
          ))}
        </div>
      )}

      {!events.isLoading && events.isError && (
        <div role="alert" className="calm-panel calm-empty">
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn’t load onboarding events.</p>
          <p style={{ margin: '6px 0 12px' }}>{events.error instanceof Error ? events.error.message : 'Something went wrong while fetching onboarding events.'}</p>
          <button type="button" className="calm-btn" onClick={() => void events.refetch()}>Retry</button>
        </div>
      )}

      {!events.isLoading && !events.isError && list.length === 0 && (
        <div className="calm-panel calm-empty">
          <ClipboardList className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>{tab === 'OFFBOARDING' ? 'No leaver events yet' : 'No joiner events yet'}</p>
          <p style={{ margin: '6px auto 14px', maxWidth: 420 }}>
            {tab === 'OFFBOARDING'
              ? 'Create a leaver event to track asset recovery, access revocation, and data wipe.'
              : 'Create a joiner event to start tracking assets and access for a new hire.'}
          </p>
          {isAdmin && (
            <button type="button" className="calm-btn primary" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              New {tab === 'OFFBOARDING' ? 'Leaver' : 'Joiner'} Event
            </button>
          )}
        </div>
      )}

      <div style={{ display: 'grid', gap: 12 }}>
        {list.map((ev) => (
          <button
            key={ev.id}
            type="button"
            data-testid="onboarding-card"
            className="calm-card"
            onClick={() => setSelectedId(ev.id)}
            aria-label={`Open ${ev.person_name} ${ev.event_type.toLowerCase()} event`}
          >
            <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span className={cn('calm-pill', ev.event_type === 'ONBOARDING' ? 'ok' : 'risk')} style={{ textTransform: 'uppercase' }}>{ev.event_type}</span>
                <span style={{ fontWeight: 600, color: 'var(--calm-ink)', overflowWrap: 'anywhere' }}>{ev.person_name}</span>
                <span className="calm-mut calm-hideable-email" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{ev.person_email}</span>
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {ev.overdue_tasks > 0 && ev.status === 'OPEN' && (
                  <span className="calm-pill bad" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" /> {ev.overdue_tasks} overdue
                  </span>
                )}
                <span className={cn('calm-pill', ev.status === 'OPEN' ? 'ok' : 'neutral')} style={{ textTransform: 'uppercase' }}>{ev.status}</span>
              </span>
            </span>
            <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
              <Progress ev={ev} />
              <span className="calm-mut" style={{ fontSize: 12 }}>
                {ev.event_type === 'OFFBOARDING'
                  ? (ev.start_date ? `Last day ${formatDateOnly(ev.start_date)}` : 'No last day set')
                  : (ev.start_date ? `Start date ${formatDateOnly(ev.start_date)}` : 'No start date')}
              </span>
            </span>
          </button>
        ))}
      </div>

      {!events.isLoading && (events.data?.total ?? 0) > 0 && (
        <PaginationFooter
          variant="static"
          page={page}
          pageSize={pageSize}
          total={events.data?.total}
          rowsLength={list.length}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      )}

      {(doneMutation.isError || removeTask.isError || closeEvent.isError || removeEvent.isError) && selectedId === null && (
        <p role="alert" className="calm-alert" style={{ marginTop: 12 }}>
          {(doneMutation.error ?? removeTask.error ?? closeEvent.error ?? removeEvent.error) instanceof Error
            ? ((doneMutation.error ?? removeTask.error ?? closeEvent.error ?? removeEvent.error) as Error).message
            : 'Something went wrong. Please try again.'}
        </p>
      )}

      {creating && (
        <CreateEventModal
          type={tab === 'OFFBOARDING' ? 'OFFBOARDING' : 'ONBOARDING'}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            qc.invalidateQueries({ queryKey: ['onboarding'] });
            qc.invalidateQueries({ queryKey: ['metrics'] });
          }}
        />
      )}

      {/* Mutex (P2-C gate): Detail and Edit never mount together — two stacked
          CalmModals put the lower dialog's focusables in the upper trap's tab
          order and let Escape kill both. Opening Edit unmounts Detail (its id
          stays in selectedId); closing/saving Edit remounts Detail. */}
      {selectedId && !editingEventId && (
        <EventDetailModal
          detail={detail.data}
          isLoading={detail.isLoading}
          isError={detail.isError}
          error={detail.error}
          onRetry={() => void detail.refetch()}
          isAdmin={isAdmin}
          onClose={() => setSelectedId(null)}
          onToggle={(a) => doneMutation.mutate(a)}
          togglePending={doneMutation.isPending}
          toggleError={doneMutation.isError ? doneMutation.error : null}
          onToggleEvent={(ev) => closeEvent.mutate(ev)}
          toggleEventPending={closeEvent.isPending}
          toggleEventError={closeEvent.isError ? closeEvent.error : null}
          onDeleteEvent={() => removeEvent.mutate(selectedId)}
          deleteEventPending={removeEvent.isPending}
          deleteEventError={removeEvent.isError ? removeEvent.error : null}
          onDeleteTask={(id) => removeTask.mutate(id)}
          deleteTaskPending={removeTask.isPending}
          deleteTaskError={removeTask.isError ? removeTask.error : null}
          onChanged={invalidateOnboarding}
          onEdit={() => setEditingEventId(selectedId)}
        />
      )}

      {editingEventId && detail.data && (
        <EditEventModal
          event={detail.data.event}
          onClose={() => setEditingEventId(null)}
          onSaved={() => {
            setEditingEventId(null);
            invalidateOnboarding();
          }}
        />
      )}
    </div>
  );
}

function errText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function CreateEventModal({ type, onClose, onCreated }: {
  type: OnboardingEventType; onClose: () => void; onCreated: () => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [startDate, setStartDate] = useState('');
  const [errors, setErrors] = useState<{ name?: string; email?: string }>({});
  const [tasks, setTasks] = useState<CreateTaskInput[]>(
    type === 'ONBOARDING' ? [...DEFAULT_ONBOARDING] : [...DEFAULT_OFFBOARDING],
  );

  const create = useMutation({
    mutationFn: () =>
      createOnboardingEvent({
        event_type: type,
        person_name: name,
        person_email: email,
        start_date: startDate || null,
        tasks: tasks.filter((t) => t.title.trim()),
      }),
    onSuccess: onCreated,
  });
  const pending = create.isPending;

  const setTask = (i: number, patch: Partial<CreateTaskInput>) =>
    setTasks((ts) => ts.map((t, idx) => (idx === i ? { ...t, ...patch } : t)));

  const submit = () => {
    const e: { name?: string; email?: string } = {};
    if (!name.trim()) e.name = 'Full name is required';
    if (!email.trim()) {
      e.email = 'Email is required';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      e.email = 'Enter a valid email address';
    }
    setErrors(e);
    if (e.name) { document.getElementById('calm-onboard-name')?.focus(); return; }
    if (e.email) { document.getElementById('calm-onboard-email')?.focus(); return; }
    create.mutate();
  };

  return (
    <CalmModal label={`New ${type === 'ONBOARDING' ? 'Joiner' : 'Leaver'} Event`} onClose={onClose} pending={pending}>
      <div style={{ display: 'grid', gap: 16 }}>
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%,220px), 1fr))' }}>
          <div className="calm-field">
            <label htmlFor="calm-onboard-name">Full name <span aria-hidden="true">*</span></label>
            <input
              id="calm-onboard-name" name="full-name" className="calm-input"
              value={name} disabled={pending} aria-required="true"
              {...errProps('calm-onboard-name', errors.name)}
              onChange={(e) => { setName(e.target.value); if (errors.name) setErrors((er) => ({ ...er, name: undefined })); }}
              placeholder="e.g. Priya Sharma"
            />
            <FieldError id="calm-onboard-name-error" error={errors.name} />
          </div>
          <div className="calm-field">
            <label htmlFor="calm-onboard-email">Email <span aria-hidden="true">*</span></label>
            <input
              id="calm-onboard-email" name="email" className="calm-input"
              value={email} disabled={pending} aria-required="true"
              {...errProps('calm-onboard-email', errors.email)}
              onChange={(e) => { setEmail(e.target.value); if (errors.email) setErrors((er) => ({ ...er, email: undefined })); }}
              placeholder="e.g. priya@company.com"
            />
            <FieldError id="calm-onboard-email-error" error={errors.email} />
          </div>
        </div>
        <div className="calm-field">
          <label htmlFor="calm-onboard-start-date">Start date</label>
          <DatePicker id="calm-onboard-start-date" name="start-date" ariaLabel="Start date" value={startDate} disabled={pending} onChange={setStartDate} />
        </div>

        <div style={{ display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--calm-muted)' }}>Checklist</span>
            <button
              type="button" disabled={pending}
              onClick={() => setTasks((ts) => [...ts, { title: '', category: 'OTHER' }])}
              className="calm-btn" style={{ minHeight: 32, padding: '4px 10px', fontSize: 12 }}
            >
              <Plus className="h-3 w-3" aria-hidden="true" /> Add row
            </button>
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            {tasks.map((t, i) => (
              <div key={i} className="calm-task-row">
                <input
                  name="task-title" className="calm-input" style={{ flex: '1 1 140px', minWidth: 0 }}
                  value={t.title} disabled={pending}
                  onChange={(e) => setTask(i, { title: e.target.value })}
                  placeholder="Task title"
                  aria-label={`Task ${i + 1} title`}
                />
                <Select
                  value={t.category ?? 'OTHER'} disabled={pending}
                  onChange={(v) => setTask(i, { category: v as OnboardingTaskCategory })}
                  options={CATS.map((c) => ({ value: c, label: c.replace('_', ' ') }))}
                  className="calm-task-cat"
                  ariaLabel={`Task ${i + 1} category`}
                />
                <button
                  type="button" disabled={pending}
                  onClick={() => setTasks((ts) => ts.filter((_, idx) => idx !== i))}
                  className="calm-iconbtn" aria-label={`Delete task ${i + 1}`} title="Delete task"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {create.isError && (
          <p role="alert" className="calm-alert">{errText(create.error, 'Failed to create event. Please try again.')}</p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="calm-btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button type="button" className="calm-btn primary" onClick={submit} disabled={pending}>
            {pending ? 'Creating…' : 'Create Event'}
          </button>
        </div>
      </div>
    </CalmModal>
  );
}

function EventDetailModal(props: {
  detail?: { event: OnboardingEvent; tasks: OnboardingTask[] };
  isLoading: boolean; isError: boolean; error: unknown; onRetry: () => void;
  isAdmin: boolean; onClose: () => void;
  onToggle: (a: { task: OnboardingTask; done: boolean }) => void;
  togglePending: boolean; toggleError: unknown;
  onToggleEvent: (ev: OnboardingEvent) => void;
  toggleEventPending: boolean; toggleEventError: unknown;
  onDeleteEvent: () => void; deleteEventPending: boolean; deleteEventError: unknown;
  onDeleteTask: (taskId: string) => void; deleteTaskPending: boolean; deleteTaskError: unknown;
  onChanged: () => void; onEdit: () => void;
}) {
  const { detail, isAdmin, onClose, onChanged, onEdit } = props;
  const [deleting, setDeleting] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCat, setNewCat] = useState<OnboardingTaskCategory>('OTHER');

  const addTask = useMutation({
    mutationFn: () => addOnboardingTask(detail!.event.id, { title: newTitle, category: newCat }),
    onSuccess: () => { setNewTitle(''); onChanged(); },
  });

  const anyPending = props.togglePending || props.toggleEventPending || props.deleteEventPending || props.deleteTaskPending || addTask.isPending;
  const alertError = props.toggleError ?? props.toggleEventError ?? props.deleteEventError ?? props.deleteTaskError ?? (addTask.isError ? addTask.error : null);

  if (props.isLoading || !detail) {
    return (
      <CalmModal label="Event details" onClose={onClose} pending={false}>
        {props.isError ? (
          <div role="alert" className="calm-panel calm-empty">
            <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn’t load this event.</p>
            <p style={{ margin: '6px 0 12px' }}>{errText(props.error, 'Something went wrong while fetching this event.')}</p>
            <button type="button" className="calm-btn" onClick={props.onRetry}>Retry</button>
          </div>
        ) : (
          <p className="calm-empty" role="status">Loading event…</p>
        )}
      </CalmModal>
    );
  }

  const ev = detail.event;
  const tasks = detail.tasks;

  return (
    <CalmModal label={ev.person_name} onClose={onClose} pending={anyPending}>
      <div style={{ display: 'grid', gap: 16 }}>
        {alertError && (
          <p role="alert" className="calm-alert">{errText(alertError, 'Something went wrong. Please try again.')}</p>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span className={cn('calm-pill', ev.event_type === 'ONBOARDING' ? 'ok' : 'risk')} style={{ textTransform: 'uppercase' }}>{ev.event_type}</span>
          <span style={{ fontSize: 13, overflowWrap: 'anywhere', minWidth: 0 }}>{ev.person_email}</span>
          <span className={cn('calm-pill', ev.status === 'OPEN' ? 'ok' : 'neutral')} style={{ textTransform: 'uppercase' }}>{ev.status}</span>
          {ev.overdue_tasks > 0 && ev.status === 'OPEN' && (
            <span className="calm-pill bad" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <AlertTriangle className="h-3 w-3" aria-hidden="true" /> {ev.overdue_tasks} overdue
            </span>
          )}
        </div>

        <div style={{ display: 'grid', gap: 8 }}>
          {tasks.length === 0 && (
            <p className="calm-empty" style={{ border: '1px dashed var(--calm-line)', borderRadius: 8, fontSize: 12 }}>No checklist tasks yet.</p>
          )}
          {tasks.map((t) => {
            const overdue = t.status === 'PENDING' && !!t.due_date && t.due_date < new Date().toISOString().slice(0, 10);
            const done = t.status === 'DONE';
            return (
              <div key={t.id} className="calm-task-item" style={{ opacity: done ? 0.8 : undefined }}>
                <button
                  type="button"
                  disabled={props.togglePending || props.deleteTaskPending}
                  onClick={() => props.onToggle({ task: t, done: !done })}
                  className="calm-iconbtn"
                  style={{ color: done ? 'var(--calm-accent)' : undefined, flexShrink: 0 }}
                  title={done ? 'Mark pending' : 'Mark done'}
                  aria-label={done ? `Mark ${t.title} pending` : `Mark ${t.title} done`}
                  aria-pressed={done}
                >
                  {done ? <CheckCircle2 className="h-5 w-5" aria-hidden="true" /> : <span className="calm-task-circle" aria-hidden="true" />}
                </button>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 14, fontWeight: 550, textDecoration: done ? 'line-through' : undefined, overflowWrap: 'anywhere' }}>{t.title}</span>
                    <span className={cn('calm-pill', t.category === 'DATA_WIPE' ? 'bad' : t.category === 'RETURN' ? 'risk' : 'neutral')} style={{ textTransform: 'uppercase', fontSize: 10 }}>{t.category}</span>
                    {t.asset_tag && <span className="calm-mono calm-detail-chip calm-pill neutral">{t.asset_tag}</span>}
                  </div>
                  <div className="calm-mut" style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: '2px 12px', fontSize: 11 }}>
                    {t.due_date && (
                      <span style={{ color: overdue ? 'var(--calm-bad)' : undefined, fontWeight: overdue ? 650 : undefined }}>
                        Due {formatDateOnly(t.due_date)}{overdue && ' · OVERDUE'}
                      </span>
                    )}
                    {t.completed_at && <span>Done {new Date(t.completed_at).toLocaleDateString()}</span>}
                    {t.note && <span style={{ overflowWrap: 'anywhere' }}>{t.note}</span>}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={props.deleteTaskPending || props.togglePending}
                  onClick={() => props.onDeleteTask(t.id)}
                  className="calm-iconbtn" style={{ flexShrink: 0 }}
                  title="Delete task" aria-label={`Delete task ${t.title}`}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="calm-task-row">
          <input
            name="new-task-title" className="calm-input" style={{ flex: '1 1 140px', minWidth: 0 }}
            value={newTitle} disabled={addTask.isPending}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Add checklist item…"
            aria-label="New checklist item title"
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (newTitle.trim() && !addTask.isPending) addTask.mutate();
            }}
          />
          <Select
            value={newCat} disabled={addTask.isPending}
            onChange={(v) => setNewCat(v as OnboardingTaskCategory)}
            options={CATS.map((c) => ({ value: c, label: c.replace('_', ' ') }))}
            className="calm-task-cat"
            ariaLabel="New checklist item category"
          />
          <button
            type="button"
            onClick={() => { if (newTitle.trim()) addTask.mutate(); }}
            disabled={!newTitle.trim() || addTask.isPending}
            className="calm-btn primary" style={{ flexShrink: 0 }}
          >
            {addTask.isPending ? 'Adding…' : 'Add'}
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, borderTop: '1px solid var(--calm-line)', paddingTop: 12 }}>
          {isAdmin && (
            <>
              <button type="button" className="calm-btn" disabled={anyPending} onClick={onEdit}>
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit
              </button>
              <button type="button" className="calm-btn" disabled={props.toggleEventPending} onClick={() => props.onToggleEvent(ev)}>
                {props.toggleEventPending ? 'Updating…' : ev.status === 'OPEN' ? 'Close event' : 'Reopen event'}
              </button>
              {deleting ? (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 11 }}>Delete {ev.person_name.split(' ')[0]}’s event + all tasks?</span>
                  <button type="button" className="calm-btn danger" disabled={props.deleteEventPending} onClick={() => { props.onDeleteEvent(); }} style={{ minHeight: 32, fontSize: 11 }}>
                    {props.deleteEventPending ? 'Deleting…' : 'Yes, delete'}
                  </button>
                  <button type="button" className="calm-btn" disabled={props.deleteEventPending} onClick={() => setDeleting(false)} style={{ minHeight: 32, fontSize: 11 }}>Cancel</button>
                </span>
              ) : (
                <button type="button" className="calm-btn danger" disabled={props.deleteEventPending} onClick={() => setDeleting(true)}>
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
                </button>
              )}
            </>
          )}
          <button type="button" className="calm-btn primary" onClick={onClose} disabled={anyPending}>Done</button>
        </div>
      </div>
    </CalmModal>
  );
}

function EditEventModal({ event, onClose, onSaved }: {
  event: OnboardingEvent; onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState(event.person_name);
  const [email, setEmail] = useState(event.person_email);
  const [startDate, setStartDate] = useState(event.start_date ?? '');
  const [errors, setErrors] = useState<{ name?: string; email?: string }>({});

  const save = useMutation({
    mutationFn: () =>
      updateOnboardingEvent(event.id, {
        person_name: name.trim() || undefined,
        person_email: email.trim() || undefined,
        start_date: startDate || null,
      }),
    onSuccess: onSaved,
  });
  const pending = save.isPending;

  const submit = () => {
    const e: { name?: string; email?: string } = {};
    if (!name.trim()) e.name = 'Full name is required';
    if (!email.trim()) {
      e.email = 'Email is required';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      e.email = 'Enter a valid email address';
    }
    setErrors(e);
    if (e.name) { document.getElementById('calm-edit-event-name')?.focus(); return; }
    if (e.email) { document.getElementById('calm-edit-event-email')?.focus(); return; }
    save.mutate();
  };

  return (
    <CalmModal label="Edit event" onClose={onClose} pending={pending}>
      <div style={{ display: 'grid', gap: 16 }}>
        <div className="calm-field">
          <label htmlFor="calm-edit-event-name">Full name <span aria-hidden="true">*</span></label>
          <input
            id="calm-edit-event-name" name="full-name" className="calm-input"
            value={name} disabled={pending} aria-required="true"
            {...errProps('calm-edit-event-name', errors.name)}
            onChange={(e) => { setName(e.target.value); if (errors.name) setErrors((er) => ({ ...er, name: undefined })); }}
          />
          <FieldError id="calm-edit-event-name-error" error={errors.name} />
        </div>
        <div className="calm-field">
          <label htmlFor="calm-edit-event-email">Email <span aria-hidden="true">*</span></label>
          <input
            id="calm-edit-event-email" name="email" className="calm-input"
            value={email} disabled={pending} aria-required="true"
            {...errProps('calm-edit-event-email', errors.email)}
            onChange={(e) => { setEmail(e.target.value); if (errors.email) setErrors((er) => ({ ...er, email: undefined })); }}
          />
          <FieldError id="calm-edit-event-email-error" error={errors.email} />
        </div>
        <div className="calm-field">
          <label htmlFor="calm-edit-event-start-date">Start date</label>
          <DatePicker id="calm-edit-event-start-date" name="start-date" ariaLabel="Start date" value={startDate} disabled={pending} onChange={setStartDate} />
        </div>
        {save.isError && (
          <p role="alert" className="calm-alert">{errText(save.error, 'Failed to save event. Please try again.')}</p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="calm-btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button type="button" className="calm-btn primary" onClick={submit} disabled={pending}>
            {pending ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </CalmModal>
  );
}
