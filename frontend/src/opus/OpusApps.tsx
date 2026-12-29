import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, LayoutGrid, Plus, Trash2 } from 'lucide-react';
import {
  createApp,
  deleteApp,
  getCachedUser,
  getRoles,
  listApps,
  listUsers,
  updateApp,
} from '@/api/client';
import type { AppRisk, AppStatus, DiscoveredApp, UpdateAppInput } from '@/api/types';
import Select from '@/components/Select';
import { FieldError, errProps } from '@/components/FieldError';
import { isStaffUser } from '@/lib/roleLabel';
import { OpusDrawer, OpusModal } from '@/opus/OpusDialog';
import { Badge, Choice, Find, OpusCheckbox, OpusEmptyState, OpusToast, useOpusToast } from '@/opus/ui';
import { staggerProps } from '@/motion';
import { AnimatedList } from '@/motion/AnimatedList';
import { money } from '@/opus/money';

/**
 * Opus Apps register (F6, #452) — prototype "Apps people started using"
 * over the B1 discovered-apps API (`/api/v1/apps`). Mounted only behind
 * the opus-only `/apps` gate (OpusAppsGate.tsx): other families redirect
 * to `/`, there is no glass fallback and no RouteKey (see the F6 brief's
 * pinned route approach; the ANALYTICS precedent without a registry key).
 *
 * The list endpoint is staff-tier, so the nav entry and this view gate on
 * the tier helper (`isStaffUser`); an employee landing here directly gets
 * an in-surface staff panel, never a blank/403-crash page. Sections are
 * server-filtered per status (NEW/IN_REVIEW undecided, APPROVED/BLOCKED
 * decided) so counts stay truthful past one page. Owner names come from
 * the users list join — the API carries only owner_id.
 */

const RISKS: AppRisk[] = ['HIGH', 'MEDIUM', 'LOW'];

const riskLabel = (r: AppRisk) => (r === 'HIGH' ? 'High' : r === 'MEDIUM' ? 'Medium' : 'Low');
const statusLabel = (s: AppStatus) =>
  s === 'NEW' ? 'New' : s === 'IN_REVIEW' ? 'In review' : s === 'APPROVED' ? 'Approved' : 'Blocked';

function peopleLine(a: DiscoveredApp): string {
  const who = `${a.users_count} ${a.users_count === 1 ? 'person uses' : 'people use'} it`;
  const cost = a.monthly_cost > 0 ? `${money(a.monthly_cost)} a month` : 'free';
  return `${who}, ${cost}.`;
}

function errText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

type SectionFilter = 'all' | 'undecided' | 'APPROVED' | 'BLOCKED';

export default function OpusApps() {
  const qc = useQueryClient();
  const user = getCachedUser();
  const isAdmin = user?.role === 'ADMIN';
  const { toast, show: showToast, dismiss } = useOpusToast();

  const rolesQ = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const staff = isStaffUser(user, rolesQ.data);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<SectionFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const showUndecidedEnabled = filter === 'all' || filter === 'undecided';
  const newQ = useQuery({
    queryKey: ['apps', 'NEW', search],
    queryFn: () => listApps({ status: 'NEW', search: search || undefined, limit: 100 }),
    enabled: staff && showUndecidedEnabled,
  });
  const reviewQ = useQuery({
    queryKey: ['apps', 'IN_REVIEW', search],
    queryFn: () => listApps({ status: 'IN_REVIEW', search: search || undefined, limit: 100 }),
    enabled: staff && showUndecidedEnabled,
  });
  const approvedQ = useQuery({
    queryKey: ['apps', 'APPROVED', search],
    queryFn: () => listApps({ status: 'APPROVED', search: search || undefined, limit: 100 }),
    enabled: staff && (filter === 'all' || filter === 'APPROVED'),
  });
  const blockedQ = useQuery({
    queryKey: ['apps', 'BLOCKED', search],
    queryFn: () => listApps({ status: 'BLOCKED', search: search || undefined, limit: 100 }),
    enabled: staff && (filter === 'all' || filter === 'BLOCKED'),
  });

  const usersQ = useQuery({
    queryKey: ['users', 'apps-owners'],
    queryFn: () => listUsers({ limit: 200 }),
    enabled: staff,
  });
  const ownerName = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of usersQ.data?.items ?? []) map.set(u.id, u.name);
    return (id: string | null) => (id ? (map.get(id) ?? null) : null);
  }, [usersQ.data]);
  const ownerOptions = useMemo(
    () => [
      { value: '', label: 'No owner yet' },
      ...(usersQ.data?.items ?? []).map((u) => ({ value: u.id, label: u.name })),
    ],
    [usersQ.data],
  );

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['apps'] });

  const statusM = useMutation({
    mutationFn: ({ app, status }: { app: DiscoveredApp; status: AppStatus }) =>
      updateApp(app.id, { status }),
    onSuccess: (_data, vars) => {
      invalidate();
      setActionError(null);
      showToast(`${vars.app.name}: ${statusLabel(vars.status).toLowerCase()}`);
    },
    onError: (err, vars) => {
      setActionError(
        `Couldn’t update ${vars.app.name} — ${errText(err, 'Something went wrong')}. The app is unchanged.`,
      );
    },
  });

  const deleteM = useMutation({
    mutationFn: deleteApp,
    onSuccess: (_data, id) => {
      const name = allApps.find((a) => a.id === id)?.name ?? 'App';
      invalidate();
      setSelectedId(null);
      showToast(`${name} deleted`);
    },
    onError: (err) => setActionError(`Couldn’t delete that app — ${errText(err, 'Something went wrong')}. Nothing was removed.`),
  });

  const allApps = useMemo(
    () => [
      ...(newQ.data?.items ?? []),
      ...(reviewQ.data?.items ?? []),
      ...(approvedQ.data?.items ?? []),
      ...(blockedQ.data?.items ?? []),
    ],
    [newQ.data, reviewQ.data, approvedQ.data, blockedQ.data],
  );
  const undecided = [...(newQ.data?.items ?? []), ...(reviewQ.data?.items ?? [])].filter(
    (a) => a.status === 'NEW' || a.status === 'IN_REVIEW',
  );
  // Filter by status defensively: a query disabled by the active filter
  // still returns its cached rows, so the approved/blocked sections must
  // never render whatever happens to be cached under the other status.
  const approvedRows = (approvedQ.data?.items ?? []).filter((a) => a.status === 'APPROVED');
  const blockedRows = (blockedQ.data?.items ?? []).filter((a) => a.status === 'BLOCKED');
  const decidedForFilter =
    filter === 'APPROVED' ? approvedRows : filter === 'BLOCKED' ? blockedRows : [...approvedRows, ...blockedRows];
  const undecidedCount = (newQ.data?.total ?? 0) + (reviewQ.data?.total ?? 0);
  const anyFailedTotal = [newQ, reviewQ, approvedQ, blockedQ].some((q) => q.data && q.data.total > 100);

  const selected = selectedId ? (allApps.find((a) => a.id === selectedId) ?? null) : null;
  const editing = editingId ? (allApps.find((a) => a.id === editingId) ?? null) : null;

  const loading =
    (newQ.isLoading && (filter === 'all' || filter === 'undecided')) ||
    (reviewQ.isLoading && (filter === 'all' || filter === 'undecided')) ||
    (approvedQ.isLoading && (filter === 'all' || filter === 'APPROVED')) ||
    (blockedQ.isLoading && (filter === 'all' || filter === 'BLOCKED'));
  const loadError = newQ.error ?? reviewQ.error ?? approvedQ.error ?? blockedQ.error ?? null;
  const showUndecided = filter === 'all' || filter === 'undecided';
  const showDecided = filter === 'all' || filter === 'APPROVED' || filter === 'BLOCKED';
  // Empty is judged on the rows the active filter would actually render —
  // cached rows from queries the filter disabled must not suppress it.
  const hasVisibleRows =
    (showUndecided && undecided.length > 0) || (showDecided && decidedForFilter.length > 0);
  const isEmpty = !loading && !loadError && !hasVisibleRows;
  const emptyTitle = search
    ? 'No apps match that search'
    : filter === 'undecided'
      ? 'No apps need a decision right now'
      : filter === 'APPROVED'
        ? 'No approved apps yet'
        : filter === 'BLOCKED'
          ? 'No blocked apps yet'
          : 'No apps in the register yet';
  const emptyLine = !search && filter === 'all' ? 'Add one people have started using.' : undefined;

  const setStatus = (app: DiscoveredApp, status: AppStatus) => {
    if (statusM.isPending) return;
    setActionError(null);
    statusM.mutate({ app, status });
  };

  const renderActions = (a: DiscoveredApp) => (
    <div className="op-apps-actions" role="group" aria-label={`Decide ${a.name}`}>
      {a.status !== 'APPROVED' && (
        <button
          type="button"
          className="op-btn primary"
          disabled={statusM.isPending}
          onClick={() => setStatus(a, 'APPROVED')}
        >
          Approve
        </button>
      )}
      {a.status !== 'IN_REVIEW' && (
        <button
          type="button"
          className="op-btn"
          disabled={statusM.isPending}
          onClick={() => setStatus(a, 'IN_REVIEW')}
        >
          Review
        </button>
      )}
      {a.status !== 'BLOCKED' && (
        <button
          type="button"
          className="op-btn"
          disabled={statusM.isPending}
          onClick={() => setStatus(a, 'BLOCKED')}
        >
          Block
        </button>
      )}
    </div>
  );

  if (!staff && !rolesQ.isLoading) {
    return (
      <div className="op-apps">
        <div className="op-page-head">
          <div style={{ minWidth: 0 }}>
            <h1>Apps people started using</h1>
            <p>Found in expense claims and sign-ins.</p>
          </div>
        </div>
        <div className="op-asset-panel">
          <p className="op-asset-panel-title">This register is for IT staff</p>
          <p className="op-quiet" style={{ margin: 0, maxWidth: 520 }}>
            IT support engineers and admins maintain the apps register. If you found a new app
            people are using, ask IT to add it here.
          </p>
        </div>
      </div>
    );
  }

  if (!staff) {
    return (
      <div className="op-apps">
        <p role="status" className="op-quiet">Loading…</p>
      </div>
    );
  }

  return (
    <div className="op-apps">
      <div className="op-page-head">
        <div style={{ minWidth: 0 }}>
          <h1>Apps people started using</h1>
          <p>
            {undecidedCount > 0
              ? `${undecidedCount} ${undecidedCount === 1 ? 'needs' : 'need'} a decision.`
              : 'Every app has a decision.'}{' '}
            Found in expense claims and sign-ins.
          </p>
        </div>
        <button type="button" className="op-btn primary" onClick={() => setCreating(true)}>
          <Plus className="h-5 w-5" aria-hidden="true" /> Add app
        </button>
      </div>

      <div className="op-apps-toolbar">
        <Choice<SectionFilter>
          label="Apps filter"
          options={['all', 'undecided', 'APPROVED', 'BLOCKED']}
          optionLabels={{ all: 'All', undecided: 'Needs decision', APPROVED: 'Approved', BLOCKED: 'Blocked' }}
          value={filter}
          onChange={setFilter}
        />
        <Find label="Find an app" value={searchInput} onChange={setSearchInput} />
      </div>

      {actionError && !selected && (
        <div role="alert" className="op-ppl-panel op-apps-alert">
          <span>{actionError}</span>
          <button type="button" className="op-btn" onClick={() => setActionError(null)}>Dismiss</button>
        </div>
      )}

      {loading && <p role="status" className="op-quiet">Loading…</p>}

      {!loading && loadError && (
        <div role="alert" className="op-ppl-panel">
          <p className="op-asset-panel-title">Couldn’t load apps.</p>
          <p className="op-quiet">{errText(loadError, 'Something went wrong while fetching apps.')}</p>
          <button
            type="button"
            className="op-btn"
            onClick={() => { void newQ.refetch(); void reviewQ.refetch(); void approvedQ.refetch(); void blockedQ.refetch(); }}
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !loadError && isEmpty && (
        <OpusEmptyState icon={LayoutGrid} title={emptyTitle} description={emptyLine} onClear={search ? () => { setSearch(''); setSearchInput(''); } : undefined} />
      )}

      {!loading && !loadError && showUndecided && undecided.length > 0 && (
        // AnimatedList (C11): deciding an app drops it from this list on
        // refetch and it leaves via the in-flow exit in place; the same
        // row enters the Decided list below. AnimatedList owns the <li>
        // wrapper, so renderItem returns the row body (div.op-apps-row).
        // Nothing moves focus — the clicked Decide button unmounts with
        // the row and focus falls back to <body>, never stolen.
        <AnimatedList
          as="ul"
          className="op-apps-decide"
          items={undecided}
          getKey={(a) => a.id}
          renderItem={(a, i) => (
            <div className="op-apps-row" {...staggerProps(i)}>
              <div className="op-apps-main">
                <button
                  type="button"
                  className="op-text-btn op-apps-name"
                  onClick={() => setSelectedId(a.id)}
                  aria-label={`Open ${a.name} details`}
                >
                  {a.name}
                </button>
                <p className="op-apps-purpose">
                  {a.purpose ? `${a.purpose}. ` : ''}{peopleLine(a)}{a.uses_ai ? ' Uses AI.' : ''}
                </p>
                <p className="op-apps-riskline">
                  <Badge v={riskLabel(a.risk)} />
                  {a.risk_note && <span>{a.risk_note}</span>}
                  <Badge v={statusLabel(a.status)} />
                </p>
              </div>
              {renderActions(a)}
            </div>
          )}
        />
      )}

      {!loading && !loadError && showDecided && decidedForFilter.length > 0 && (
        <section
          className="op-apps-group"
          aria-label={filter === 'APPROVED' ? 'Approved apps' : filter === 'BLOCKED' ? 'Blocked apps' : 'Decided apps'}
        >
          <h2>{filter === 'APPROVED' ? 'Approved' : filter === 'BLOCKED' ? 'Blocked' : 'Decided'}</h2>
          <AnimatedList
            as="ul"
            className="op-apps-decided"
            items={decidedForFilter}
            getKey={(a) => a.id}
            renderItem={(a, i) => (
              <div className="op-apps-decidedrow" {...staggerProps(i)}>
                <button
                  type="button"
                  className="op-text-btn op-apps-decidedmain"
                  onClick={() => setSelectedId(a.id)}
                  aria-label={`Open ${a.name} details`}
                >
                  <b>{a.name}</b>
                  {a.purpose && <small>{a.purpose}</small>}
                </button>
                <Badge v={statusLabel(a.status)} />
                <ArrowRight className="h-5 w-5 op-quiet" aria-hidden="true" />
              </div>
            )}
          />
        </section>
      )}

      {anyFailedTotal && (
        <p className="op-quiet" role="status">Showing the first 100 apps in a section — narrow the search to see more.</p>
      )}

      {/* Mutex: the drawer and the edit form never mount together. */}
      {selected && !editing && (
        <AppDetailDrawer
          app={selected}
          ownerName={ownerName(selected.owner_id)}
          isAdmin={isAdmin}
          pending={statusM.isPending || deleteM.isPending}
          error={actionError}
          onDismissError={() => setActionError(null)}
          onClose={() => { setSelectedId(null); setActionError(null); }}
          onSetStatus={(s) => setStatus(selected, s)}
          onEdit={() => setEditingId(selected.id)}
          onDelete={() => deleteM.mutate(selected.id)}
          deletePending={deleteM.isPending}
        />
      )}

      {editing && (
        <AppFormModal
          app={editing}
          ownerOptions={ownerOptions}
          onClose={() => setEditingId(null)}
          onSaved={() => { setEditingId(null); invalidate(); }}
        />
      )}

      {creating && (
        <AppFormModal
          ownerOptions={ownerOptions}
          onClose={() => setCreating(false)}
          onSaved={(name) => { setCreating(false); invalidate(); showToast(`${name} added`); }}
        />
      )}

      <OpusToast toast={toast} onDismiss={dismiss} />
    </div>
  );
}

function AppDetailDrawer(props: {
  app: DiscoveredApp;
  ownerName: string | null;
  isAdmin: boolean;
  pending: boolean;
  error: string | null;
  onDismissError: () => void;
  onClose: () => void;
  onSetStatus: (s: AppStatus) => void;
  onEdit: () => void;
  onDelete: () => void;
  deletePending: boolean;
}) {
  const { app } = props;
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const facts: Array<[string, string]> = [
    ['Found through', app.source || '—'],
    ['People using it', String(app.users_count)],
    ['Monthly spend', app.monthly_cost > 0 ? money(app.monthly_cost) : 'Free'],
    ['Risk', riskLabel(app.risk)],
    ['Owner', props.ownerName ?? 'No owner yet'],
    ['Uses AI', app.uses_ai ? 'Yes' : 'No'],
  ];

  return (
    <OpusDrawer
      label={app.name}
      onClose={props.onClose}
      pending={props.pending}
      error={props.error}
    >
      <div className="op-apps-detail">
        <div className="op-ppl-badges">
          <Badge v={statusLabel(app.status)} />
          <Badge v={riskLabel(app.risk)} />
          {app.uses_ai && <span className="op-quiet">AI app</span>}
        </div>
        <p className="op-apps-purpose" style={{ margin: 0 }}>
          {app.purpose || 'No purpose recorded.'}
          {app.risk_note ? ` ${app.risk_note}` : ''}
        </p>

        <div className="op-apps-actions" role="group" aria-label={`Decide ${app.name}`}>
          {app.status !== 'APPROVED' && (
            <button type="button" className="op-btn primary" disabled={props.pending} onClick={() => props.onSetStatus('APPROVED')}>Approve</button>
          )}
          {app.status !== 'IN_REVIEW' && (
            <button type="button" className="op-btn" disabled={props.pending} onClick={() => props.onSetStatus('IN_REVIEW')}>Review</button>
          )}
          {app.status !== 'BLOCKED' && (
            <button type="button" className="op-btn" disabled={props.pending} onClick={() => props.onSetStatus('BLOCKED')}>Block</button>
          )}
        </div>

        <dl className="facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>

        <div className="op-dialog-actions" style={{ borderTop: '1px solid var(--op-line)', paddingTop: 12 }}>
          {props.isAdmin && confirmingDelete ? (
            <span className="op-ppl-delconfirm">
              <span>Delete {app.name} from the register?</span>
              <button type="button" className="op-btn op-tkt-danger" disabled={props.pending} onClick={props.onDelete}>
                {props.deletePending ? 'Deleting…' : 'Yes, delete'}
              </button>
              <button type="button" className="op-btn" disabled={props.pending} onClick={() => setConfirmingDelete(false)}>Cancel</button>
            </span>
          ) : (
            <>
              {props.isAdmin && (
                <button type="button" className="op-btn" disabled={props.pending} onClick={() => setConfirmingDelete(true)}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete
                </button>
              )}
              <button type="button" className="op-btn" disabled={props.pending} onClick={props.onEdit}>Edit</button>
              <button type="button" className="op-btn primary" disabled={props.pending} onClick={props.onClose}>Done</button>
            </>
          )}
        </div>
      </div>
    </OpusDrawer>
  );
}

function AppFormModal(props: {
  app?: DiscoveredApp;
  ownerOptions: Array<{ value: string; label: string }>;
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const editing = props.app;
  const fid = editing ? 'edit' : 'new';
  const [name, setName] = useState(editing?.name ?? '');
  const [purpose, setPurpose] = useState(editing?.purpose ?? '');
  const [source, setSource] = useState(editing?.source ?? '');
  const [usersCount, setUsersCount] = useState(String(editing?.users_count ?? 0));
  const [monthlyCost, setMonthlyCost] = useState(String(editing?.monthly_cost ?? 0));
  const [risk, setRisk] = useState<AppRisk>(editing?.risk ?? 'MEDIUM');
  const [riskNote, setRiskNote] = useState(editing?.risk_note ?? '');
  const [usesAi, setUsesAi] = useState(editing?.uses_ai ?? false);
  const [ownerId, setOwnerId] = useState(editing?.owner_id ?? '');
  const [errors, setErrors] = useState<{ name?: string; users?: string; cost?: string }>({});
  const [serverErr, setServerErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const patch: UpdateAppInput = {
        name: name.trim(),
        purpose: purpose.trim(),
        source: source.trim() || undefined,
        users_count: Number(usersCount) || 0,
        monthly_cost: Number(monthlyCost) || 0,
        risk,
        risk_note: riskNote.trim(),
        uses_ai: usesAi,
        owner_id: ownerId || null,
      };
      return editing
        ? updateApp(editing.id, patch)
        : createApp({ ...patch, name: name.trim(), status: 'NEW' });
    },
    onSuccess: (saved) => props.onSaved(saved.name),
    onError: (e) => setServerErr(errText(e, 'Failed to save app. Please try again.')),
  });
  const pending = save.isPending;

  const submit = () => {
    const e: typeof errors = {};
    if (!name.trim()) e.name = 'Name is required';
    const users = Number(usersCount);
    if (usersCount.trim() === '' || !Number.isInteger(users) || users < 0) {
      e.users = 'Users count must be 0 or more';
    }
    const cost = Number(monthlyCost);
    if (monthlyCost.trim() === '' || !Number.isFinite(cost) || cost < 0) {
      e.cost = 'Monthly cost must be 0 or more';
    }
    setErrors(e);
    if (e.name) { document.getElementById(`op-app-${fid}-name`)?.focus(); return; }
    if (e.users) { document.getElementById(`op-app-${fid}-users`)?.focus(); return; }
    if (e.cost) { document.getElementById(`op-app-${fid}-cost`)?.focus(); return; }
    setServerErr(null);
    save.mutate();
  };

  return (
    <OpusModal label={editing ? `Edit ${editing.name}` : 'Add app'} onClose={props.onClose} pending={pending} error={serverErr}>
      <div className="op-lic-form">
        <label className="op-field" htmlFor={`op-app-${fid}-name`}>
          <span>App name *</span>
          <input
            id={`op-app-${fid}-name`}
            name="app-name"
            value={name}
            disabled={pending}
            aria-required="true"
            {...errProps(`op-app-${fid}-name`, errors.name)}
            onChange={(e) => { setName(e.target.value); if (errors.name) setErrors((er) => ({ ...er, name: undefined })); }}
            placeholder="e.g. Notion"
          />
          <FieldError id={`op-app-${fid}-name-error`} error={errors.name} />
        </label>

        <label className="op-field">
          <span>Purpose</span>
          <textarea
            name="app-purpose"
            value={purpose}
            disabled={pending}
            rows={3}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder="What is it used for?"
            aria-label="Purpose"
          />
        </label>

        <div className="op-lic-formgrid">
          <label className="op-field" htmlFor={`op-app-${fid}-users`}>
            <span>People using it</span>
            <input
              id={`op-app-${fid}-users`}
              name="users-count"
              type="number"
              min={0}
              value={usersCount}
              disabled={pending}
              {...errProps(`op-app-${fid}-users`, errors.users)}
              onChange={(e) => { setUsersCount(e.target.value); if (errors.users) setErrors((er) => ({ ...er, users: undefined })); }}
            />
            <FieldError id={`op-app-${fid}-users-error`} error={errors.users} />
          </label>
          <label className="op-field" htmlFor={`op-app-${fid}-cost`}>
            <span>Monthly cost (₹)</span>
            <input
              id={`op-app-${fid}-cost`}
              name="monthly-cost"
              type="number"
              min={0}
              step="0.01"
              value={monthlyCost}
              disabled={pending}
              {...errProps(`op-app-${fid}-cost`, errors.cost)}
              onChange={(e) => { setMonthlyCost(e.target.value); if (errors.cost) setErrors((er) => ({ ...er, cost: undefined })); }}
            />
            <FieldError id={`op-app-${fid}-cost-error`} error={errors.cost} />
          </label>
        </div>

        <div className="op-lic-formgrid">
          <label className="op-field">
            <span>Risk</span>
            <Select
              ariaLabel="Risk"
              value={risk}
              disabled={pending}
              onChange={(v) => setRisk(v as AppRisk)}
              options={RISKS.map((r) => ({ value: r, label: riskLabel(r) }))}
            />
          </label>
          <label className="op-field">
            <span>Owner</span>
            <Select
              ariaLabel="Owner"
              value={ownerId}
              disabled={pending}
              onChange={setOwnerId}
              options={props.ownerOptions}
            />
          </label>
        </div>

        <div className="op-lic-formgrid">
          <label className="op-field">
            <span>Found through</span>
            <input
              name="app-source"
              value={source}
              disabled={pending}
              onChange={(e) => setSource(e.target.value)}
              placeholder="Expense claims, sign-ins…"
            />
          </label>
          <label className="op-apps-ai">
            <OpusCheckbox
              checked={usesAi}
              disabled={pending}
              onChange={(e) => setUsesAi(e.target.checked)}
            />
            <span>Uses AI</span>
          </label>
        </div>

        <label className="op-field">
          <span>Risk note</span>
          <textarea
            name="risk-note"
            value={riskNote}
            disabled={pending}
            rows={2}
            onChange={(e) => setRiskNote(e.target.value)}
            placeholder="Anything IT should know before trusting it"
            aria-label="Risk note"
          />
        </label>

        <div className="op-dialog-actions">
          <button type="button" className="op-btn" onClick={props.onClose} disabled={pending}>Cancel</button>
          <button type="button" className="op-btn primary" onClick={submit} disabled={pending}>
            {pending ? 'Saving…' : editing ? 'Save changes' : 'Add app'}
          </button>
        </div>
      </div>
    </OpusModal>
  );
}
