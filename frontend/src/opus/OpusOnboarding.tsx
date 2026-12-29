import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { CalendarCheck, Link2, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  addOnboardingTask,
  createOnboardingEvent,
  deleteOnboardingEvent,
  deleteOnboardingTask,
  getCachedUser,
  getLicenses,
  getOnboardingDetail,
  getOnboardingEvents,
  listAssets,
  updateOnboardingEvent,
  updateOnboardingTask,
} from '@/api/client';
import type {
  CreateTaskInput,
  OnboardingEvent,
  OnboardingEventType,
  OnboardingTask,
  OnboardingTaskCategory,
  UpdateOnboardingTaskResult,
} from '@/api/types';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { FieldError, errProps } from '@/components/FieldError';
import { OpusDrawer, OpusModal } from '@/opus/OpusDialog';
import { Badge, Choice, Find, OpusCheckbox, OpusEmptyState, OpusPagination, OpusToast, fmtDateGB, plural, useOpusToast } from '@/opus/ui';
import { GrowBar, celebrate } from '@/motion';
import { formatEnumSentence } from '@/lib/formatEnum';
import { useServerPagination } from '@/lib/usePagination';

/**
 * Opus People (F6, #452) — prototype "Joiners and leavers" over the real
 * onboarding API. Behaviour parity with glass/calm views/Onboarding.tsx:
 * ONBOARDING/OFFBOARDING tabs (?tab=) with server-total counts, two
 * parallel server queries, paginated event cards, detail drawer with
 * grouped checklist (Devices / Access / Records), task toggle/add/delete,
 * close/reopen, two-step event delete, create/edit modals with the
 * default checklists, and admin-only event controls (server is truth).
 *
 * Additions over glass (per card): server search + status filter in the
 * queryKeys, `?open=<event id>` deep-link consumption (B2 insights links),
 * and the B4 write-through `effects` surfaced as a toast — including
 * SKIPPED reasons — instead of being dropped. The grouped checklist
 * lives in the detail drawer: the list payload carries only totals, so
 * an inline prototype checklist would need one detail fetch per card.
 * Edit is mutually exclusive with Detail (never two stacked dialogs).
 */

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

const GROUPS: Array<{ label: string; cats: OnboardingTaskCategory[] }> = [
  { label: 'Devices', cats: ['ASSET'] },
  { label: 'Access', cats: ['LICENSE', 'ACCESS'] },
  { label: 'Records', cats: ['RETURN', 'DATA_WIPE', 'OTHER'] },
];

type StatusFilter = 'all' | 'OPEN' | 'CLOSED';

function errText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function daysFromToday(dateOnly: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const d = new Date(`${dateOnly}T00:00:00`);
  return Math.round((d.getTime() - today.getTime()) / 86_400_000);
}

function relativeDay(dateOnly: string): string {
  const n = daysFromToday(dateOnly);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  if (n > 1) return `in ${n} days`;
  return `${-n} days ago`;
}

function dateLine(ev: OnboardingEvent): string {
  if (!ev.start_date) return ev.event_type === 'OFFBOARDING' ? 'No last day set' : 'No start date';
  const past = daysFromToday(ev.start_date) < 0;
  const verb =
    ev.event_type === 'OFFBOARDING' ? (past ? 'Left' : 'Leaves') : past ? 'Started' : 'Starts';
  return `${verb} ${fmtDateGB(ev.start_date)}, ${relativeDay(ev.start_date)}`;
}

function doneText(ev: OnboardingEvent): string {
  if (ev.status === 'CLOSED' && ev.done_tasks < ev.total_tasks) {
    return `Closed early · ${ev.done_tasks}/${ev.total_tasks} tasks done`;
  }
  return `${ev.done_tasks} of ${ev.total_tasks} done`;
}

/**
 * Progress meter (C11): the shared GrowBar fill inside the opus meter
 * track, so the bar grows by transform per completed step (e.g. each
 * task tick in the drawer) instead of repainting a width. Same track
 * classes, role and label as the shared Meter it replaces here.
 * Reduced/off: GrowBar renders its final scale synchronously.
 */
function ProgressMeter({ done, total }: { done: number; total: number }) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const label = `${done} of ${total} steps done`;
  return (
    <span
      className={`op-meter${done > total ? ' over' : ''}`}
      role="img"
      aria-label={label}
      title={label}
      data-mo-progress=""
      data-mo-ratio={String(ratio)}
    >
      <GrowBar ratio={ratio} style={{ background: done > total ? 'var(--op-bad)' : 'var(--op-data)' }} />
    </span>
  );
}

/** B4 effects → one honest toast line (SKIPPED reasons verbatim). */
function effectsMessage(result: UpdateOnboardingTaskResult, title: string, done: boolean): string {
  const effects = result.effects ?? [];
  if (effects.length === 0) return done ? `Done: ${title}` : `Reopened: ${title}`;
  return effects.map((e) => e.detail).join(' · ');
}

export default function OpusOnboarding() {
  const qc = useQueryClient();
  const me = getCachedUser();
  const isAdmin = me?.role === 'ADMIN';
  const [params, setParams] = useSearchParams();
  const { toast, show: showToast, dismiss } = useOpusToast();

  const rawTab = params.get('tab');
  const tab: OnboardingEventType = rawTab === 'OFFBOARDING' ? 'OFFBOARDING' : 'ONBOARDING';
  const openParam = params.get('open');

  const [selectedId, setSelectedId] = useState<string | null>(openParam);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');

  const { page, pageSize, setPage, offset } = useServerPagination(20);
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput, setPage]);

  // Deep link: /onboarding?open=<id> (B2 insights/today) opens that event
  // regardless of which tab/page the list is showing.
  useEffect(() => {
    if (openParam) setSelectedId(openParam);
  }, [openParam]);

  const statusParam = statusFilter === 'all' ? undefined : statusFilter;
  const listParams = { search: search || undefined, status: statusParam, limit: pageSize, offset };
  const eventsOn = useQuery({
    queryKey: ['onboarding', 'ONBOARDING', page, pageSize, search, statusFilter],
    queryFn: () => getOnboardingEvents({ ...listParams, type: 'ONBOARDING' }),
  });
  const eventsOff = useQuery({
    queryKey: ['onboarding', 'OFFBOARDING', page, pageSize, search, statusFilter],
    queryFn: () => getOnboardingEvents({ ...listParams, type: 'OFFBOARDING' }),
  });
  const events = tab === 'OFFBOARDING' ? eventsOff : eventsOn;

  const detail = useQuery({
    queryKey: ['onboarding-detail', selectedId],
    queryFn: () => getOnboardingDetail(selectedId!),
    enabled: !!selectedId,
    retry: false,
  });

  const invalidateOnboarding = () => {
    void qc.invalidateQueries({ queryKey: ['onboarding-detail'] });
    void qc.invalidateQueries({ queryKey: ['onboarding'] });
    void qc.invalidateQueries({ queryKey: ['metrics'] });
  };

  const openEvent = (id: string) => {
    setSelectedId(id);
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set('open', id);
      return p;
    }, { replace: true });
  };

  const closeEventDetail = () => {
    setSelectedId(null);
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.delete('open');
      return p;
    }, { replace: true });
  };

  const setTab = (t: OnboardingEventType) => {
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set('tab', t);
      return p;
    }, { replace: true });
    setPage(1);
  };

  const toggleTask = useMutation({
    mutationFn: ({ task, done }: { task: OnboardingTask; done: boolean }) =>
      updateOnboardingTask(task.id, { status: done ? 'DONE' : 'PENDING' }),
    onSuccess: (result, vars) => {
      invalidateOnboarding();
      showToast(effectsMessage(result, vars.task.title, vars.done));
      // 100% celebration (C11): ticking the last pending step bursts.
      // celebrate() itself degrades to a static tick in reduced/off and
      // caps at 14 particles / 900ms in full; the toast above carries the
      // success in text regardless. Computed from the detail tasks in
      // scope (the toggled task now DONE, every other task already DONE).
      if (vars.done) {
        const tasks = detail.data?.tasks ?? [];
        const completes =
          tasks.length > 0 &&
          tasks.every((t) => t.id === vars.task.id || t.status === 'DONE');
        if (completes) celebrate({ kind: 'burst' });
      }
    },
  });

  const toggleEventStatus = useMutation({
    mutationFn: (ev: OnboardingEvent) =>
      updateOnboardingEvent(ev.id, { status: ev.status === 'OPEN' ? 'CLOSED' : 'OPEN' }),
    onSuccess: invalidateOnboarding,
  });

  const removeEvent = useMutation({
    mutationFn: deleteOnboardingEvent,
    onSuccess: () => {
      closeEventDetail();
      void qc.invalidateQueries({ queryKey: ['onboarding'] });
      void qc.invalidateQueries({ queryKey: ['metrics'] });
    },
  });

  const removeTask = useMutation({
    mutationFn: deleteOnboardingTask,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['onboarding-detail'] }),
  });

  const list = useMemo(() => events.data?.items ?? [], [events.data]);
  const total = events.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const onCount = eventsOn.data?.total ?? eventsOn.data?.items.length ?? 0;
  const offCount = eventsOff.data?.total ?? eventsOff.data?.items.length ?? 0;

  const listAlert =
    selectedId === null
      ? (toggleTask.isError ? toggleTask.error
        : removeTask.isError ? removeTask.error
        : toggleEventStatus.isError ? toggleEventStatus.error
        : removeEvent.isError ? removeEvent.error
        : null)
      : null;

  const newButton = isAdmin ? (
    <button type="button" className="op-btn primary" onClick={() => setCreating(true)}>
      <Plus className="h-5 w-5" aria-hidden="true" />
      New {tab === 'OFFBOARDING' ? 'leaver' : 'joiner'} event
    </button>
  ) : null;

  return (
    <div className="op-ppl">
      <div className="op-page-head">
        <div style={{ minWidth: 0 }}>
          <h1>Joiners and leavers</h1>
          <p>
            Ticking a device or access step updates the record straight away. —
            {tab === 'OFFBOARDING'
              ? ' Leaver checklist — recover assets, revoke access, flag data wipe.'
              : ' Joiner checklist — assign assets, create access.'}
          </p>
        </div>
        {newButton}
      </div>

      <div className="op-ppl-toolbar">
        <Choice<OnboardingEventType>
          label="Joiners and leavers"
          options={['ONBOARDING', 'OFFBOARDING']}
          optionLabels={{ ONBOARDING: 'Joiners', OFFBOARDING: 'Leavers' }}
          counts={{ ONBOARDING: onCount, OFFBOARDING: offCount }}
          value={tab}
          onChange={(t) => setTab(t)}
        />
        <Choice<StatusFilter>
          label="Event status"
          options={['all', 'OPEN', 'CLOSED']}
          optionLabels={{ all: 'All', OPEN: 'Open', CLOSED: 'Closed' }}
          value={statusFilter}
          onChange={(v) => {
            setStatusFilter(v);
            setPage(1);
          }}
        />
        <Find label="Find a person" value={searchInput} onChange={setSearchInput} />
      </div>

      {events.isLoading && (
        <p role="status" className="op-quiet">Loading…</p>
      )}

      {!events.isLoading && events.isError && (
        <div role="alert" className="op-ppl-panel">
          <p className="op-asset-panel-title">Couldn’t load onboarding events.</p>
          <p className="op-quiet">
            {errText(events.error, 'Something went wrong while fetching onboarding events.')}
          </p>
          <button type="button" className="op-btn" onClick={() => void events.refetch()}>Retry</button>
        </div>
      )}

      {!events.isLoading && !events.isError && list.length === 0 && (
        <>
          <OpusEmptyState
            icon={CalendarCheck}
            title={search || statusFilter !== 'all' ? 'No events match those filters' : tab === 'OFFBOARDING' ? 'No leaver events yet' : 'No joiner events yet'}
            description={search || statusFilter !== 'all' ? undefined : tab === 'OFFBOARDING' ? 'Create a leaver event to track asset recovery, access revocation, and data wipe.' : 'Create a joiner event to start tracking assets and access for a new hire.'}
            onClear={search || statusFilter !== 'all' ? () => { setSearch(''); setSearchInput(''); setStatusFilter('all'); setPage(1); } : undefined}
            action={isAdmin && !search && statusFilter === 'all' ? newButton : undefined}
          />
        </>
      )}

      <ul className="op-ppl-moves">
        {list.map((ev) => (
          <li key={ev.id} className="op-ppl-move">
            <div className="op-ppl-move-head">
              <div style={{ minWidth: 0 }}>
                <button
                  type="button"
                  className="op-text-btn op-ppl-name"
                  onClick={() => openEvent(ev.id)}
                  aria-label={`Open ${ev.person_name} ${ev.event_type.toLowerCase()} event`}
                >
                  {ev.person_name}
                </button>
                <p className="op-ppl-dateline">
                  {dateLine(ev)} · <span style={{ overflowWrap: 'anywhere' }}>{ev.person_email}</span>
                </p>
              </div>
              <span className="op-ppl-badges">
                <Badge v={ev.event_type} />
                <Badge v={ev.status} />
                {ev.overdue_tasks > 0 && ev.status === 'OPEN' && (
                  <Badge v="Overdue">{ev.overdue_tasks} overdue</Badge>
                )}
              </span>
            </div>
            <div className="op-ppl-meterrow">
              <ProgressMeter done={ev.done_tasks} total={ev.total_tasks} />
              <small>{doneText(ev)}</small>
            </div>
          </li>
        ))}
      </ul>

      <OpusPagination
        page={page}
        totalPages={pages}
        onPageChange={(p) => setPage(p)}
        summary={<>{plural(total, 'event')}</>}
      />

      {listAlert && (
        <p role="alert" className="op-dialog-error" style={{ marginTop: 12 }}>
          {errText(listAlert, 'Something went wrong. Please try again.')}
        </p>
      )}

      {creating && (
        <CreateEventModal
          type={tab}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void qc.invalidateQueries({ queryKey: ['onboarding'] });
            void qc.invalidateQueries({ queryKey: ['metrics'] });
          }}
        />
      )}

      {/* Mutex: Detail and Edit never mount together (stacked-dialog class). */}
      {selectedId && !editingEventId && (
        <EventDetailDrawer
          detail={detail.data}
          isLoading={detail.isLoading}
          isError={detail.isError}
          error={detail.error}
          onRetry={() => void detail.refetch()}
          isAdmin={isAdmin}
          onClose={closeEventDetail}
          onToggle={(a) => toggleTask.mutate(a)}
          togglePending={toggleTask.isPending}
          toggleError={toggleTask.isError ? toggleTask.error : null}
          onToggleEvent={(ev) => toggleEventStatus.mutate(ev)}
          toggleEventPending={toggleEventStatus.isPending}
          toggleEventError={toggleEventStatus.isError ? toggleEventStatus.error : null}
          onDeleteEvent={() => removeEvent.mutate(selectedId)}
          deleteEventPending={removeEvent.isPending}
          deleteEventError={removeEvent.isError ? removeEvent.error : null}
          onDeleteTask={(id) => removeTask.mutate(id)}
          deleteTaskPending={removeTask.isPending}
          deleteTaskError={removeTask.isError ? removeTask.error : null}
          onChanged={invalidateOnboarding}
          onToast={showToast}
          onEdit={() => setEditingEventId(selectedId)}
        />
      )}

      {editingEventId && detail.data?.event.id === editingEventId && (
        <EditEventModal
          event={detail.data.event}
          onClose={() => setEditingEventId(null)}
          onSaved={() => {
            setEditingEventId(null);
            invalidateOnboarding();
          }}
        />
      )}

      <OpusToast toast={toast} onDismiss={dismiss} />
    </div>
  );
}

function EventDetailDrawer(props: {
  detail?: { event: OnboardingEvent; tasks: OnboardingTask[] };
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  isAdmin: boolean;
  onClose: () => void;
  onToggle: (a: { task: OnboardingTask; done: boolean }) => void;
  togglePending: boolean;
  toggleError: unknown;
  onToggleEvent: (ev: OnboardingEvent) => void;
  toggleEventPending: boolean;
  toggleEventError: unknown;
  onDeleteEvent: () => void;
  deleteEventPending: boolean;
  deleteEventError: unknown;
  onDeleteTask: (taskId: string) => void;
  deleteTaskPending: boolean;
  deleteTaskError: unknown;
  onChanged: () => void;
  onToast: (msg: string) => void;
  onEdit: () => void;
}) {
  const { detail, isAdmin, onClose, onChanged, onToast, onEdit } = props;
  const [deleting, setDeleting] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCat, setNewCat] = useState<OnboardingTaskCategory>('OTHER');
  const [newAssetId, setNewAssetId] = useState('');
  const [newLicenseId, setNewLicenseId] = useState('');
  const [editingLinksId, setEditingLinksId] = useState<string | null>(null);
  const [editAssetId, setEditAssetId] = useState('');
  const [editLicenseId, setEditLicenseId] = useState('');

  // A2: optional asset/license links for a task. One fetch each for the
  // whole drawer (no per-row N+1); the same cached lists name the chips.
  const assetsQ = useQuery({
    queryKey: ['assets', 'onboarding-picker'],
    queryFn: () => listAssets({ limit: 500 }),
    enabled: !!detail,
  });
  const licensesQ = useQuery({
    queryKey: ['licenses', 'onboarding-picker'],
    queryFn: () => getLicenses({ limit: 500 }),
    enabled: !!detail,
  });
  const assets = useMemo(() => assetsQ.data?.items ?? [], [assetsQ.data]);
  const licenses = useMemo(() => licensesQ.data?.items ?? [], [licensesQ.data]);
  const assetOptions = useMemo(
    () => [
      { value: '', label: 'None' },
      ...assets.map((a) => ({ value: a.id, label: `${a.asset_tag} · ${a.name}` })),
    ],
    [assets],
  );
  const licenseOptions = useMemo(
    () => [
      { value: '', label: 'None' },
      ...licenses.map((l) => ({ value: l.id, label: `${l.name} · ${l.seats_used}/${l.seats_total} seats` })),
    ],
    [licenses],
  );

  const addTask = useMutation({
    mutationFn: (vars: { title: string; category: OnboardingTaskCategory; assetId: string; licenseId: string }) =>
      addOnboardingTask(detail!.event.id, {
        title: vars.title,
        category: vars.category,
        ...(vars.assetId ? { asset_id: vars.assetId } : {}),
        ...(vars.licenseId ? { license_id: vars.licenseId } : {}),
      }),
    onSuccess: (_result, vars) => {
      // Clear only if the input still holds what was submitted (#269).
      setNewTitle((cur) => (cur === vars.title ? '' : cur));
      setNewAssetId((cur) => (cur === vars.assetId ? '' : cur));
      setNewLicenseId((cur) => (cur === vars.licenseId ? '' : cur));
      onChanged();
    },
  });

  // A2 edit: PATCH both links every save — `null` clears server-side
  // (Option<Option<Uuid>>), a value sets it; omitting would leave it.
  const editLinks = useMutation({
    mutationFn: (vars: { taskId: string; assetId: string; licenseId: string }) =>
      updateOnboardingTask(vars.taskId, {
        asset_id: vars.assetId || null,
        license_id: vars.licenseId || null,
      }),
    onSuccess: (result) => {
      setEditingLinksId(null);
      onChanged();
      const effects = result.effects ?? [];
      if (effects.length > 0) onToast(effects.map((e) => e.detail).join(' · '));
    },
  });

  const anyPending =
    props.togglePending || props.toggleEventPending || props.deleteEventPending || props.deleteTaskPending ||
    addTask.isPending || editLinks.isPending;
  const alertError =
    props.toggleError ?? props.toggleEventError ?? props.deleteEventError ?? props.deleteTaskError ??
    (addTask.isError ? addTask.error : null) ??
    (editLinks.isError ? editLinks.error : null);

  const submitAdd = () => {
    if (!newTitle.trim() || anyPending) return;
    addTask.mutate({ title: newTitle, category: newCat, assetId: newAssetId, licenseId: newLicenseId });
  };

  const openEditLinks = (t: OnboardingTask) => {
    setEditingLinksId(t.id);
    setEditAssetId(t.asset_id ?? '');
    setEditLicenseId(t.license_id ?? '');
  };

  if (props.isLoading || !detail) {
    return (
      <OpusDrawer label="Event details" onClose={onClose} pending={false}>
        {props.isError ? (
          <div role="alert" className="op-ppl-panel">
            <p className="op-asset-panel-title">Couldn’t load this event.</p>
            <p className="op-quiet">{errText(props.error, 'Something went wrong while fetching this event.')}</p>
            <button type="button" className="op-btn" onClick={props.onRetry}>Retry</button>
          </div>
        ) : (
          <p className="op-quiet" role="status">Loading event…</p>
        )}
      </OpusDrawer>
    );
  }

  const ev = detail.event;
  const tasks = detail.tasks;

  return (
    <OpusDrawer
      label={ev.person_name}
      onClose={onClose}
      pending={anyPending}
      error={alertError ? errText(alertError, 'Something went wrong. Please try again.') : null}
    >
      <div className="op-ppl-detail">
        <div className="op-ppl-badges">
          <Badge v={ev.event_type} />
          <Badge v={ev.status} />
          {ev.overdue_tasks > 0 && ev.status === 'OPEN' && (
            <Badge v="Overdue">{ev.overdue_tasks} overdue</Badge>
          )}
        </div>
        <p className="op-ppl-dateline" style={{ margin: 0 }}>
          {ev.person_email} · {dateLine(ev)}
        </p>
        <div className="op-ppl-meterrow">
          <ProgressMeter done={ev.done_tasks} total={ev.total_tasks} />
          <small>{doneText(ev)}</small>
        </div>

        <div className="op-ppl-checklist">
          {tasks.length === 0 && <p className="op-quiet">No checklist tasks yet.</p>}
          {GROUPS.map((g) => {
            const groupTasks = tasks.filter((t) => g.cats.includes(t.category));
            if (groupTasks.length === 0) return null;
            return (
              <fieldset key={g.label} className="op-ppl-group">
                <legend>{g.label}</legend>
                {groupTasks.map((t) => {
                  const done = t.status === 'DONE';
                  const overdue = !done && !!t.due_date && daysFromToday(t.due_date) < 0;
                  const linkedAsset = assets.find((a) => a.id === t.asset_id);
                  const linkedLicense = licenses.find((l) => l.id === t.license_id);
                  return (
                    <div key={t.id} className="op-ppl-task">
                      <OpusCheckbox
                        checked={done}
                        disabled={anyPending || props.togglePending}
                        aria-label={done ? `Mark ${t.title} pending` : `Mark ${t.title} done`}
                        onChange={() => props.onToggle({ task: t, done: !done })}
                      />
                      <div className="op-ppl-task-main">
                        <span className="op-ppl-task-title">
                          <span style={{ textDecoration: done ? 'line-through' : undefined }}>{t.title}</span>
                          <span className="op-ppl-cat" title={t.category}>{formatEnumSentence(t.category)}</span>
                          {t.asset_tag && (
                            <span
                              className="op-ppl-chip"
                              title={linkedAsset ? `${linkedAsset.asset_tag} · ${linkedAsset.name}` : undefined}
                            >
                              {t.asset_tag}
                            </span>
                          )}
                          {t.license_id && (
                            <span
                              className="op-ppl-chip"
                              title={
                                linkedLicense
                                  ? `${linkedLicense.name} · ${linkedLicense.seats_used}/${linkedLicense.seats_total} seats`
                                  : `License ${t.license_id}`
                              }
                            >
                              License linked
                            </span>
                          )}
                        </span>
                        <span className="op-ppl-task-meta">
                          {t.due_date && (
                            <span className={overdue ? 'op-ppl-overdue' : undefined}>
                              Due {fmtDateGB(t.due_date)}{overdue && ' · OVERDUE'}
                            </span>
                          )}
                          {t.completed_at && <span>Done {fmtDateGB(t.completed_at)}</span>}
                          {t.note && <span style={{ overflowWrap: 'anywhere' }}>{t.note}</span>}
                        </span>
                        {isAdmin && editingLinksId === t.id && (
                          <div className="op-ppl-addrow">
                            <div className="op-ppl-linkfield">
                              <span>Asset (optional)</span>
                              <Select
                                value={editAssetId}
                                disabled={anyPending}
                                onChange={setEditAssetId}
                                options={assetOptions}
                                searchable
                                name="edit-task-asset-filter"
                                ariaLabel={`Asset for ${t.title}`}
                              />
                            </div>
                            <div className="op-ppl-linkfield">
                              <span>License (optional)</span>
                              <Select
                                value={editLicenseId}
                                disabled={anyPending}
                                onChange={setEditLicenseId}
                                options={licenseOptions}
                                searchable
                                name="edit-task-license-filter"
                                ariaLabel={`License for ${t.title}`}
                              />
                            </div>
                            <button
                              type="button"
                              className="op-btn primary"
                              disabled={anyPending}
                              onClick={() =>
                                editLinks.mutate({ taskId: t.id, assetId: editAssetId, licenseId: editLicenseId })
                              }
                            >
                              {editLinks.isPending ? 'Saving…' : 'Save links'}
                            </button>
                            <button
                              type="button"
                              className="op-btn"
                              disabled={anyPending}
                              onClick={() => setEditingLinksId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                      {isAdmin && (
                        <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
                          <button
                            type="button"
                            className="op-iconbtn"
                            disabled={anyPending}
                            onClick={() => (editingLinksId === t.id ? setEditingLinksId(null) : openEditLinks(t))}
                            aria-label={`Edit links for ${t.title}`}
                            title="Edit links"
                            aria-expanded={editingLinksId === t.id}
                          >
                            <Link2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="op-iconbtn"
                            disabled={anyPending || props.deleteTaskPending}
                            onClick={() => props.onDeleteTask(t.id)}
                            aria-label={`Delete task ${t.title}`}
                            title="Delete task"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </span>
                      )}
                    </div>
                  );
                })}
              </fieldset>
            );
          })}
        </div>

        {isAdmin && (
          <div className="op-ppl-addrow">
            <input
              name="new-task-title"
              className="op-asset-input"
              style={{ flex: '1 1 160px', minWidth: 0 }}
              value={newTitle}
              disabled={anyPending}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Add checklist item…"
              aria-label="New checklist item title"
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                submitAdd();
              }}
            />
            <Select
              value={newCat}
              disabled={anyPending}
              onChange={(v) => setNewCat(v as OnboardingTaskCategory)}
              options={CATS.map((c) => ({ value: c, label: formatEnumSentence(c) }))}
              ariaLabel="New checklist item category"
            />
            <div className="op-ppl-linkfield">
              <span>Asset (optional)</span>
              <Select
                value={newAssetId}
                disabled={anyPending}
                onChange={setNewAssetId}
                options={assetOptions}
                searchable
                name="new-task-asset-filter"
                ariaLabel="Asset for new task"
              />
            </div>
            <div className="op-ppl-linkfield">
              <span>License (optional)</span>
              <Select
                value={newLicenseId}
                disabled={anyPending}
                onChange={setNewLicenseId}
                options={licenseOptions}
                searchable
                name="new-task-license-filter"
                ariaLabel="License for new task"
              />
            </div>
            <button
              type="button"
              className="op-btn primary"
              disabled={!newTitle.trim() || anyPending}
              onClick={submitAdd}
            >
              {addTask.isPending ? 'Adding…' : 'Add'}
            </button>
          </div>
        )}

        <div className="op-dialog-actions" style={{ borderTop: '1px solid var(--op-line)', paddingTop: 12 }}>
          {isAdmin && (
            <>
              <button type="button" className="op-btn" disabled={anyPending} onClick={onEdit}>
                <Pencil className="h-4 w-4" aria-hidden="true" /> Edit
              </button>
              <button
                type="button"
                className="op-btn"
                disabled={anyPending || props.toggleEventPending}
                onClick={() => props.onToggleEvent(ev)}
              >
                {props.toggleEventPending ? 'Updating…' : ev.status === 'OPEN' ? 'Close event' : 'Reopen event'}
              </button>
              {deleting ? (
                <span className="op-ppl-delconfirm">
                  <span>Delete {ev.person_name.split(' ')[0]}’s event + all tasks?</span>
                  <button
                    type="button"
                    className="op-btn op-tkt-danger"
                    disabled={anyPending || props.deleteEventPending}
                    onClick={() => props.onDeleteEvent()}
                  >
                    {props.deleteEventPending ? 'Deleting…' : 'Yes, delete'}
                  </button>
                  <button type="button" className="op-btn" disabled={anyPending || props.deleteEventPending} onClick={() => setDeleting(false)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button type="button" className="op-btn" disabled={anyPending || props.deleteEventPending} onClick={() => setDeleting(true)}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete
                </button>
              )}
            </>
          )}
          <button type="button" className="op-btn primary" onClick={onClose} disabled={anyPending}>
            Done
          </button>
        </div>
      </div>
    </OpusDrawer>
  );
}

function CreateEventModal({ type, onClose, onCreated }: {
  type: OnboardingEventType;
  onClose: () => void;
  onCreated: () => void;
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
    if (e.name) { document.getElementById('op-ppl-name')?.focus(); return; }
    if (e.email) { document.getElementById('op-ppl-email')?.focus(); return; }
    create.mutate();
  };

  return (
    <OpusModal label={`New ${type === 'ONBOARDING' ? 'joiner' : 'leaver'} event`} onClose={onClose} pending={pending}>
      <div className="op-lic-form">
        <div className="op-lic-formgrid">
          <label className="op-field" htmlFor="op-ppl-name">
            <span>Full name *</span>
            <input
              id="op-ppl-name"
              name="full-name"
              value={name}
              disabled={pending}
              aria-required="true"
              {...errProps('op-ppl-name', errors.name)}
              onChange={(e) => { setName(e.target.value); if (errors.name) setErrors((er) => ({ ...er, name: undefined })); }}
              placeholder="e.g. Priya Sharma"
            />
            <FieldError id="op-ppl-name-error" error={errors.name} />
          </label>
          <label className="op-field" htmlFor="op-ppl-email">
            <span>Email *</span>
            <input
              id="op-ppl-email"
              name="email"
              value={email}
              disabled={pending}
              aria-required="true"
              {...errProps('op-ppl-email', errors.email)}
              onChange={(e) => { setEmail(e.target.value); if (errors.email) setErrors((er) => ({ ...er, email: undefined })); }}
              placeholder="e.g. priya@company.com"
            />
            <FieldError id="op-ppl-email-error" error={errors.email} />
          </label>
        </div>
        <label className="op-field">
          <span>{type === 'OFFBOARDING' ? 'Last day' : 'Start date'}</span>
          <DatePicker id="op-ppl-start-date" name="start-date" ariaLabel={type === 'OFFBOARDING' ? 'Last day' : 'Start date'} value={startDate} disabled={pending} onChange={setStartDate} />
        </label>

        <div className="op-ppl-checklist-editor">
          <div className="op-ppl-parthead">
            <span className="op-quiet" style={{ fontWeight: 600 }}>Checklist</span>
            <button
              type="button"
              disabled={pending}
              onClick={() => setTasks((ts) => [...ts, { title: '', category: 'OTHER' }])}
              className="op-btn compact"
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> Add row
            </button>
          </div>
          {tasks.map((t, i) => (
            <div key={i} className="op-ppl-taskrow">
              <input
                name="task-title"
                className="op-asset-input"
                style={{ flex: '1 1 160px', minWidth: 0 }}
                value={t.title}
                disabled={pending}
                onChange={(e) => setTask(i, { title: e.target.value })}
                placeholder="Task title"
                aria-label={`Task ${i + 1} title`}
              />
              <Select
                value={t.category ?? 'OTHER'}
                disabled={pending}
                onChange={(v) => setTask(i, { category: v as OnboardingTaskCategory })}
                options={CATS.map((c) => ({ value: c, label: formatEnumSentence(c) }))}
                ariaLabel={`Task ${i + 1} category`}
              />
              <button
                type="button"
                disabled={pending}
                onClick={() => setTasks((ts) => ts.filter((_, idx) => idx !== i))}
                className="op-iconbtn"
                aria-label={`Delete task ${i + 1}`}
                title="Delete task"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>

        {create.isError && (
          <p role="alert" className="op-dialog-error">
            {errText(create.error, 'Failed to create event. Please try again.')}
          </p>
        )}
        <div className="op-dialog-actions">
          <button type="button" className="op-btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button type="button" className="op-btn primary" onClick={submit} disabled={pending}>
            {pending ? 'Creating…' : 'Create event'}
          </button>
        </div>
      </div>
    </OpusModal>
  );
}

function EditEventModal({ event, onClose, onSaved }: {
  event: OnboardingEvent;
  onClose: () => void;
  onSaved: () => void;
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
    if (e.name) { document.getElementById('op-ppl-edit-name')?.focus(); return; }
    if (e.email) { document.getElementById('op-ppl-edit-email')?.focus(); return; }
    save.mutate();
  };

  return (
    <OpusModal label="Edit event" onClose={onClose} pending={pending}>
      <div className="op-lic-form">
        <label className="op-field" htmlFor="op-ppl-edit-name">
          <span>Full name *</span>
          <input
            id="op-ppl-edit-name"
            name="full-name"
            value={name}
            disabled={pending}
            aria-required="true"
            {...errProps('op-ppl-edit-name', errors.name)}
            onChange={(e) => { setName(e.target.value); if (errors.name) setErrors((er) => ({ ...er, name: undefined })); }}
          />
          <FieldError id="op-ppl-edit-name-error" error={errors.name} />
        </label>
        <label className="op-field" htmlFor="op-ppl-edit-email">
          <span>Email *</span>
          <input
            id="op-ppl-edit-email"
            name="email"
            value={email}
            disabled={pending}
            aria-required="true"
            {...errProps('op-ppl-edit-email', errors.email)}
            onChange={(e) => { setEmail(e.target.value); if (errors.email) setErrors((er) => ({ ...er, email: undefined })); }}
          />
          <FieldError id="op-ppl-edit-email-error" error={errors.email} />
        </label>
        <label className="op-field">
          <span>{event.event_type === 'OFFBOARDING' ? 'Last day' : 'Start date'}</span>
          <DatePicker id="op-ppl-edit-start-date" name="start-date" ariaLabel={event.event_type === 'OFFBOARDING' ? 'Last day' : 'Start date'} value={startDate} disabled={pending} onChange={setStartDate} />
        </label>
        {save.isError && (
          <p role="alert" className="op-dialog-error">
            {errText(save.error, 'Failed to save event. Please try again.')}
          </p>
        )}
        <div className="op-dialog-actions">
          <button type="button" className="op-btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button type="button" className="op-btn primary" onClick={submit} disabled={pending}>
            {pending ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </OpusModal>
  );
}
