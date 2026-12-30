import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Building, CircleDot, ClipboardList, Database, Flag, Layers, MapPin, Pencil, Plus, Save, ShieldAlert, ShieldCheck, Ticket, Trash2, Truck, UserPlus, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatEnumSentence } from '@/lib/formatEnum';
import { useServerPagination } from '@/lib/usePagination';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { FieldError, errProps } from '@/components/FieldError';
import {
  createClaim, createLocation, createMasterOption, createTemplate, createUser, createVendor,
  deleteClaim, deleteLocation, deleteMasterOption, deleteTemplate, deleteVendor,
  getCachedUser, getMasters, getRoles, listClaims, listLocationAssets, listLocations, listTemplates,
  listUsers, listVendors, updateLocation, updateMasterOption, updateTemplate, updateUser, updateVendor,
} from '@/api/client';
import RolesManager from '@/components/RolesManager';
import MasterToolbar from '@/components/MasterToolbar';
import { Button } from '@/components/Button';
import VendorCoverage from '@/components/VendorCoverage';
import type {
  LocationWithCount, LookupOption, MasterFamily, TicketTemplate, UserRecord, Vendor, VendorInput,
} from '@/api/types';
import { TICKET_TYPES } from '@/api/types';
import { OpusDrawer, OpusModal } from './OpusDialog';
import { navEdgeFades } from './OpusShell';
import { Badge, OpusCheckbox, OpusPagination, plural } from './ui';
import { Collapsible, staggerProps, useMotionMode, useSlidingIndicator, type MotionMode } from '@/motion';
import { AnimatedList } from '@/motion/AnimatedList';

/** Opus Masters (F9b, #455 part 2) — full parity with glass views/Masters.tsx:
 *  Users, Roles, Vendors (+claims/coverage), Locations, the 5 lookup families,
 *  and Ticket Templates, re-skinned on opus primitives. Behaviour base is the
 *  FIXED CalmMasters (pending freezes, in-surface alerts, two-step toggle,
 *  debounced search) plus Neu's pending superset on confirm No/triggers.
 *  Admin gate keeps the glass literal `role !== 'ADMIN'` (pre-existing in every
 *  family; server tier checks remain truth) but the masters query is disabled
 *  for gated-out users so no tab query fires. No native select/date/confirm. */

// Audit #8: every tab carries its own outline icon (was: one Database glyph
// repeated on 9 of 10 tabs). The 8px icon/label gap lives on
// `.op-mst-tabs button` in opus.css — the base `.op-choice button` is gapless.
const TABS: { id: MasterFamily | 'users' | 'roles' | 'templates' | 'vendors' | 'locations'; label: string; icon: LucideIcon }[] = [
  { id: 'users', label: 'Users', icon: Users },
  { id: 'roles', label: 'Roles', icon: ShieldCheck },
  { id: 'vendors', label: 'Vendors', icon: Truck },
  { id: 'locations', label: 'Locations', icon: MapPin },
  { id: 'department', label: 'Departments', icon: Building },
  { id: 'asset_category', label: 'Asset Categories', icon: Layers },
  { id: 'ticket_type', label: 'Ticket Types', icon: Ticket },
  { id: 'ticket_priority', label: 'Priorities', icon: Flag },
  { id: 'ticket_status', label: 'Statuses', icon: CircleDot },
  { id: 'templates', label: 'Ticket Templates', icon: ClipboardList },
];
type TabId = (typeof TABS)[number]['id'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function LoadError({ title, error, onRetry, compact = false }: { title: string; error: unknown; onRetry: () => void; compact?: boolean }) {
  return (
    <div role="alert" className="op-mst-panel op-mst-empty" style={{ padding: compact ? '20px 16px' : undefined }}>
      <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>{title}</p>
      <p style={{ margin: '6px 0 12px' }}>{error instanceof Error ? error.message : 'Something went wrong while fetching this data.'}</p>
      <button type="button" className="op-btn" onClick={onRetry}>Retry</button>
    </div>
  );
}

function AdminOnly() {
  return (
    <div className="op-mst-panel op-mst-empty">
      <ShieldAlert className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
      <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>Admins only</p>
      <p style={{ marginTop: 6 }}>Only administrators can manage users and master data.</p>
    </div>
  );
}

/**
 * Masters tab strip with the gliding pill (C11). Its own component so the
 * indicator hook mounts together with the tablist. The selected tab's own
 * background is the reduced/off fallback (the opus-motion pill binding
 * only transparentizes aria-pressed, so the aria-selected tab
 * transparentizes inline in full mode only).
 */
function MastersTabs({ tab, motionMode, onSelect }: { tab: TabId; motionMode: MotionMode; onSelect: (t: TabId) => void }) {
  const tabsRef = useRef<HTMLDivElement | null>(null);
  useSlidingIndicator(tabsRef, tab);
  // R20/D21: on phone the strip is a sideways scroller (opus.css ≤640px);
  // fade only the overflowing edge(s) with the shared nav idiom. A
  // non-overflowing strip (desktop wrap) fades neither edge.
  const [fades, setFades] = useState({ left: false, right: false });
  const updateFades = useCallback(() => {
    const el = tabsRef.current;
    if (!el) return;
    const next = navEdgeFades(el.scrollLeft, el.clientWidth, el.scrollWidth);
    setFades((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);
  useEffect(() => {
    const el = tabsRef.current;
    updateFades();
    if (!el) return;
    el.addEventListener('scroll', updateFades, { passive: true });
    window.addEventListener('resize', updateFades);
    return () => {
      el.removeEventListener('scroll', updateFades);
      window.removeEventListener('resize', updateFades);
    };
  }, [updateFades]);
  // Keep the selected tab in view inside the phone scroller (a deep-linked
  // or keyboard-selected tab can sit past the right edge); only when the
  // strip actually overflows, so the desktop wrap layout is untouched.
  useEffect(() => {
    const el = tabsRef.current;
    const btn = el?.querySelector<HTMLElement>(`[data-mo-key="${tab}"]`);
    if (!el || !btn || el.scrollWidth <= el.clientWidth + 1) return;
    if (typeof btn.scrollIntoView === 'function') {
      try {
        btn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      } catch {
        /* jsdom has no layout scrolling — the scroll listener refreshes fades in real browsers */
      }
    }
    updateFades();
  }, [tab, updateFades]);
  return (
    <div
      ref={tabsRef}
      className={`op-choice op-mst-tabs${fades.left ? ' op-mst-fade-left' : ''}${fades.right ? ' op-mst-fade-right' : ''}`}
      role="tablist" aria-label="Master data" style={{ marginBottom: 16 }}
    >
      <span className="mo-indicator op-choice-pill" data-mo-indicator="" aria-hidden="true" />
      {TABS.map((t) => {
        const Icon = t.icon;
        return (
          <button
            key={t.id} type="button" role="tab" aria-selected={tab === t.id}
            data-mo-key={t.id}
            style={motionMode === 'full' && tab === t.id ? { background: 'transparent' } : undefined}
            onClick={() => onSelect(t.id)}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

export default function OpusMasters() {
  const motionMode = useMotionMode();
  const me = getCachedUser();
  const isAdmin = me?.role === 'ADMIN';
  const [tab, setTab] = useState<TabId>('users');
  // Gate short-circuits BEFORE any tab query fires: the shell masters query
  // is disabled for non-admins (and no tab renders, so no tab query runs).
  const masters = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000, enabled: isAdmin });

  if (!isAdmin) {
    return (
      <div>
        <div className="op-page-head"><div><h1>Masters</h1><p>Users and lookup data powering every dropdown.</p></div></div>
        <AdminOnly />
      </div>
    );
  }

  return (
    <div>
      <div className="op-page-head">
        <div><h1>Masters</h1><p>Users and lookup data powering every dropdown.</p></div>
      </div>
      <MastersTabs tab={tab} motionMode={motionMode} onSelect={setTab} />

      {tab === 'users' ? <UsersTab /> : tab === 'roles' ? <RolesManager variant="opus" /> : tab === 'vendors' ? <VendorsTab /> : tab === 'locations' ? <LocationsTab />
        : tab === 'templates' ? <TemplatesTab /> : (
          <LookupTab
            family={tab} options={masters.data?.[tab] ?? []} loading={masters.isLoading}
            isError={masters.isError} error={masters.error} onRetry={() => void masters.refetch()}
          />
        )}
    </div>
  );
}

// ---------------------------------------------------------------- Users

function UsersTab() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<UserRecord | null>(null);
  const [form, setForm] = useState({ name: '', email: '', role: 'EMPLOYEE', department: 'IT', password: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; email?: string; password?: string }>({});
  const [confirmToggle, setConfirmToggle] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const { page, pageSize, setPage, reset, offset } = useServerPagination(20);

  const search = params.get('search') ?? '';
  const role = params.get('role') ?? '';
  const department = params.get('department') ?? '';
  const sort = params.get('sort') ?? null;
  const order = (params.get('order') as 'asc' | 'desc' | null) ?? null;

  // Debounce search ~300ms into the URL param (functional setParams, same
  // approved pattern as CalmAssets) so typing doesn't fire a query per keystroke.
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

  const users = useQuery({
    queryKey: ['users', { search, role, department }, page, pageSize, sort, order],
    queryFn: () => listUsers({
      search: search || undefined, role: role || undefined, department: department || undefined,
      limit: pageSize, offset, sort: sort ?? undefined, order: order ?? undefined,
    }),
  });
  useEffect(() => { reset(); }, [search, role, department, sort, order]); // eslint-disable-line react-hooks/exhaustive-deps

  const masters = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const departments = masters.data?.department ?? [];
  const activeDepts = useMemo(() => departments.filter((d) => d.active), [departments]);
  const roles = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const roleList = roles.data ?? [];
  const activeRoles = roleList.filter((r) => r.active);
  const defaultRole =
    roleList.find((r) => r.code === 'EMPLOYEE' && r.active)?.code ?? activeRoles[0]?.code ?? 'EMPLOYEE';
  const roleName = (code: string) => roleList.find((r) => r.code === code)?.name ?? code;

  const mutation = useMutation({
    mutationFn: (input: { id?: string; body: Record<string, unknown> }) =>
      input.id ? updateUser(input.id, input.body) : createUser(input.body as never),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['users'] }); setFormOpen(false); setEditing(null); setConfirmToggle(null); },
    onError: (e: Error) => setFormError(e.message),
  });

  const openCreate = () => {
    setEditing(null);
    setForm({ name: '', email: '', role: defaultRole, department: departments[0]?.code ?? 'IT', password: '' });
    setFormError(null); setFieldErrors({}); setFormOpen(true);
  };
  const openEdit = (u: UserRecord) => {
    setEditing(u);
    setForm({ name: u.name, email: u.email, role: u.role, department: u.department, password: '' });
    setFormError(null); setFieldErrors({}); setFormOpen(true);
  };
  const toggleActive = (u: UserRecord) => {
    setToggleError(null);
    mutation.mutate(
      { id: u.id, body: { active: !u.active } },
      { onError: (e: Error) => { setToggleError(e.message); setConfirmToggle(null); } },
    );
  };

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };

  const toggleSort = (key: string) => {
    const next = new URLSearchParams(params);
    if (sort === key) {
      if (order === 'asc') next.set('order', 'desc');
      else { next.delete('sort'); next.delete('order'); }
    } else { next.set('sort', key); next.set('order', 'asc'); }
    setParams(next, { replace: true });
  };
  const sortTh = (key: string, label: string) => (
    <th scope="col" aria-sort={sort === key ? (order === 'desc' ? 'descending' : 'ascending') : undefined}>
      <button type="button" className="op-mst-sortbtn" onClick={() => toggleSort(key)} aria-label={`Sort by ${label}`}>
        {label}{sort === key ? (order === 'desc' ? ' ↓' : ' ↑') : ''}
      </button>
    </th>
  );

  const rows = users.data?.items ?? [];
  const total = users.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div>
      <MasterToolbar
        className="mb-3.5"
        search={{
          value: searchInput,
          onChange: setSearchInput,
          placeholder: 'Search name or email…',
          label: 'Search users',
          icon: true,
        }}
        filters={[
          {
            value: role,
            onChange: (v) => updateParam('role', v),
            ariaLabel: 'Filter by role',
            minWidth: '130px',
            options: [
              { value: '', label: 'All Roles' },
              ...roleList.map((r) => ({ value: r.code, label: r.name || r.code })),
              ...(role && !roleList.some((r) => r.code === role) ? [{ value: role, label: role }] : []),
            ],
          },
          {
            value: department,
            onChange: (v) => updateParam('department', v),
            ariaLabel: 'Filter by department',
            minWidth: '150px',
            options: [{ value: '', label: 'All Departments' }, ...activeDepts.map((d) => ({ value: d.code, label: d.label }))],
          },
        ]}
        actions={(
          <Button type="button" variant="primary" className="op-mst-cta" leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />} onClick={openCreate}>
            New User
          </Button>
        )}
      />

      {toggleError && <div role="alert" className="op-mst-alert">{toggleError}</div>}
      {users.isError ? (
        <LoadError title="Couldn't load users" error={users.error} onRetry={() => void users.refetch()} />
      ) : !users.isLoading && rows.length === 0 ? (
        <div className="op-mst-panel op-mst-empty">
          <Users className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>No users</p>
          <p style={{ marginTop: 6 }}>No users match the filters.</p>
        </div>
      ) : (
        <>
        <div className="op-mst-tblwrap">
          <div className="op-mst-tblscroll">
            <table className="op-mst-tbl" style={{ minWidth: 640 }}>
              <caption className="sr-only">Users</caption>
              <thead><tr>{sortTh('name', 'Name')}{sortTh('role', 'Role')}{sortTh('department', 'Department')}<th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
              <tbody>
                {users.isLoading && [0, 1, 2].map((i) => <tr key={i}><td colSpan={5}><div className="op-mst-skel" style={{ width: '60%' }} /></td></tr>)}
                {rows.map((u, i) => {
                  const seedAdmin = u.email === 'admin@itms.local';
                  const confirming = confirmToggle === u.id;
                  return (
                    <tr key={u.id} {...staggerProps(i)}>
                      <td>
                        <span style={{ fontWeight: 550, color: 'var(--op-ink)' }}>{u.name}</span>
                        <span className="op-quiet" style={{ display: 'block', fontSize: 12 }}>{u.email}</span>
                      </td>
                      <td><Badge v={roleName(u.role)} tone="neutral" /></td>
                      <td>{u.department}</td>
                      <td>
                        <Badge v={u.active ? 'Active' : 'Disabled'} />
                      </td>
                      <td>
                        <span style={{ display: 'inline-flex', gap: 4 }} onClick={(e) => e.stopPropagation()}>
                          <button type="button" className="op-iconbtn" aria-label={`Edit ${u.name}`} title="Edit" disabled={mutation.isPending} onClick={() => openEdit(u)}>
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </button>
                          {confirming ? (
                            <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                              <span style={{ fontSize: 12 }}>{u.active ? 'Disable?' : 'Enable?'}</span>
                              <button type="button" className="op-btn danger compact" disabled={mutation.isPending} onClick={() => toggleActive(u)}>
                                {mutation.isPending ? 'Saving…' : 'Confirm'}
                              </button>
                              <button type="button" className="op-btn compact" disabled={mutation.isPending} onClick={() => setConfirmToggle(null)}>No</button>
                            </span>
                          ) : (
                            <button
                              type="button" className="op-iconbtn"
                              aria-label={`${u.active ? 'Disable' : 'Enable'} ${u.name}`}
                              title={seedAdmin ? 'Seed admin cannot be disabled' : u.active ? 'Disable' : 'Enable'}
                              disabled={seedAdmin || mutation.isPending}
                              onClick={() => setConfirmToggle(u.id)}
                            >
                              {u.active ? <Trash2 className="h-4 w-4" aria-hidden="true" /> : <UserPlus className="h-4 w-4" aria-hidden="true" />}
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <OpusPagination
          page={page}
          totalPages={pages}
          onPageChange={(p) => setPage(p)}
          summary={<>{plural(total, 'user')}</>}
        />
        </>
      )}

      {formOpen && (
        <OpusModal label={editing ? 'Edit User' : 'New User'} onClose={() => setFormOpen(false)} pending={mutation.isPending} error={formError}>
          <form
            style={{ display: 'grid', gap: 14 }} noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setFormError(null);
              const errs: { name?: string; email?: string; password?: string } = {};
              if (!form.name.trim()) errs.name = 'Full name is required';
              if (!form.email.trim()) errs.email = 'Email is required';
              else if (!EMAIL_RE.test(form.email.trim())) errs.email = 'Enter a valid email address';
              if (!editing) {
                if (!form.password) errs.password = 'Password is required';
                else if (form.password.length < 12) errs.password = 'Password must be at least 12 characters';
              } else if (form.password && form.password.length < 12) errs.password = 'Password must be at least 12 characters';
              setFieldErrors(errs);
              const first = (['name', 'email', 'password'] as const).find((k) => errs[k]);
              if (first) { document.getElementById(`opus-user-${first}`)?.focus(); return; }
              mutation.mutate({
                id: editing?.id,
                body: editing
                  ? { name: form.name, email: form.email, role: form.role, department: form.department, ...(form.password ? { password: form.password } : {}) }
                  : form,
              });
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
              <label className="op-mst-field" htmlFor="opus-user-name">
                Full name *
                <input id="opus-user-name" name="full-name" className="op-mst-input" aria-required="true"
                  value={form.name} disabled={mutation.isPending}
                  onChange={(e) => { setForm({ ...form, name: e.target.value }); if (fieldErrors.name) setFieldErrors((p) => ({ ...p, name: undefined })); }}
                  {...errProps('opus-user-name', fieldErrors.name)} />
                <FieldError id="opus-user-name-error" error={fieldErrors.name} />
              </label>
              <label className="op-mst-field" htmlFor="opus-user-email">
                Email *
                <input id="opus-user-email" name="email" type="email" className="op-mst-input" aria-required="true"
                  value={form.email} disabled={mutation.isPending}
                  onChange={(e) => { setForm({ ...form, email: e.target.value }); if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined })); }}
                  {...errProps('opus-user-email', fieldErrors.email)} />
                <FieldError id="opus-user-email-error" error={fieldErrors.email} />
              </label>
              <span className="op-mst-field">Role
                <Select ariaLabel="Role" value={form.role} disabled={mutation.isPending} onChange={(v) => setForm({ ...form, role: v })}
                  options={[
                    ...activeRoles.map((r) => ({ value: r.code, label: r.name || r.code })),
                    ...(form.role && !activeRoles.some((r) => r.code === form.role) ? [{ value: form.role, label: roleName(form.role) }] : []),
                  ]} />
              </span>
              <span className="op-mst-field">Department
                <Select ariaLabel="Department" value={form.department} disabled={mutation.isPending} onChange={(v) => setForm({ ...form, department: v })}
                  options={activeDepts.map((d) => ({ value: d.code, label: d.label }))} />
              </span>
            </div>
            <label className="op-mst-field" htmlFor="opus-user-password">
              {editing ? 'New password (leave blank to keep)' : 'Password *'}
              <input id="opus-user-password" name="new-password" type="password" className="op-mst-input"
                aria-required={!editing}
                placeholder={editing ? 'Leave blank to keep current password' : 'At least 12 characters'}
                value={form.password} disabled={mutation.isPending}
                onChange={(e) => { setForm({ ...form, password: e.target.value }); if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined })); }}
                {...errProps('opus-user-password', fieldErrors.password)} />
              <FieldError id="opus-user-password-error" error={fieldErrors.password} />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="op-btn" disabled={mutation.isPending} onClick={() => setFormOpen(false)}>Cancel</button>
              <button type="submit" className="op-btn primary" disabled={mutation.isPending}>
                {mutation.isPending ? 'Saving…' : editing ? 'Save changes' : 'Create user'}
              </button>
            </div>
          </form>
        </OpusModal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Lookup families

const NEW_LABEL_PLACEHOLDERS: Record<MasterFamily, string> = {
  department: 'e.g. Finance', asset_category: 'e.g. Monitor', ticket_type: 'e.g. Access Request',
  ticket_priority: 'e.g. Blocker', ticket_status: 'e.g. Pending Vendor',
};

function LookupTab({ family, options, loading, isError, error, onRetry }: {
  family: MasterFamily; options: LookupOption[]; loading: boolean; isError: boolean; error: unknown; onRetry: () => void;
}) {
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, { label: string; sort_order: number }>>({});
  const [newRow, setNewRow] = useState({ code: '', label: '', sort_order: 0 });
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const confirmTimer = useRef<number | null>(null);
  useEffect(() => () => { if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current); }, []);
  const [search, setSearch] = useState('');
  useEffect(() => setSearch(''), [family]);
  const invalidate = () => void qc.invalidateQueries({ queryKey: ['masters'] });

  const saveMut = useMutation({
    mutationFn: (o: { id: string; body: { label?: string; sort_order?: number; active?: boolean } }) => updateMasterOption(o.id, o.body),
    onSuccess: (_data, vars) => {
      invalidate();
      // R3-FE-21 (#272): clear only the saved row's draft (label/sort_order
      // saves); the active-toggle path leaves its row draft untouched.
      if ('label' in vars.body || 'sort_order' in vars.body) {
        setDrafts((prev) => {
          if (!(vars.id in prev)) return prev;
          const next = { ...prev };
          delete next[vars.id];
          return next;
        });
      }
    },
  });
  const createMut = useMutation({
    mutationFn: () => createMasterOption({ family, code: newRow.code.trim().toUpperCase(), label: newRow.label.trim(), sort_order: newRow.sort_order }),
    onSuccess: () => { invalidate(); setNewRow({ code: '', label: '', sort_order: 0 }); },
  });
  const delMut = useMutation({ mutationFn: (id: string) => deleteMasterOption(id), onSuccess: invalidate });
  const pending = saveMut.isPending || createMut.isPending || delMut.isPending;
  const needle = search.trim().toLowerCase();
  const filtered = needle
    ? options.filter((o) => o.label.toLowerCase().includes(needle) || o.code.toLowerCase().includes(needle))
    : options;

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <MasterToolbar
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search label or code…',
          label: 'Search options',
          icon: true,
        }}
      />
      {(saveMut.isError || delMut.isError) && (
        <div role="alert" className="op-mst-alert">
          Couldn&apos;t save option{(saveMut.error ?? delMut.error) instanceof Error ? ` — ${(saveMut.error ?? delMut.error as Error).message}` : ''}
        </div>
      )}
      {isError ? (
        <LoadError title="Couldn't load options" error={error} onRetry={onRetry} />
      ) : !loading && options.length === 0 ? (
        <div className="op-mst-panel op-mst-empty">
          <Database className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>No options yet</p>
          <p style={{ marginTop: 6 }}>Add the first option below to populate this dropdown.</p>
        </div>
      ) : !loading && needle && filtered.length === 0 ? (
        <div className="op-mst-panel op-mst-empty">
          <Database className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>No options match your search.</p>
          <p style={{ marginTop: 6 }}>Try a different label or code.</p>
          <div style={{ marginTop: 12 }}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setSearch('')}>Clear search</Button>
          </div>
        </div>
      ) : (
        <div className="op-mst-tblwrap">
          <div className="op-mst-tblscroll">
            <table className="op-mst-tbl" style={{ minWidth: 620 }}>
              <caption className="sr-only">{family} options</caption>
              <thead><tr>
                <th scope="col">Label</th><th scope="col">Code</th><th scope="col">Order</th><th scope="col">Active</th><th scope="col">Actions</th>
              </tr></thead>
              <tbody>
                {loading && <tr><td colSpan={5}><div className="op-mst-skel" style={{ width: '60%' }} /></td></tr>}
                {filtered.map((o, i) => {
                  const d = drafts[o.id] ?? { label: o.label, sort_order: o.sort_order };
                  const dirty = d.label !== o.label || d.sort_order !== o.sort_order;
                  return (
                    <tr key={o.id} {...staggerProps(i)}>
                      <td>
                        <label className="sr-only" htmlFor={`opus-lookup-label-${o.id}`}>Label for {o.code}</label>
                        <input id={`opus-lookup-label-${o.id}`} name="option-label" className="op-mst-input" style={{ minWidth: 140 }}
                          value={d.label} disabled={pending}
                          onChange={(e) => setDrafts((prev) => ({ ...prev, [o.id]: { ...d, label: e.target.value } }))} />
                      </td>
                      <td><span className="op-mst-tag">{o.code}</span></td>
                      <td>
                        <label className="sr-only" htmlFor={`opus-lookup-order-${o.id}`}>Sort order for {o.code}</label>
                        <input id={`opus-lookup-order-${o.id}`} name="option-sort-order" className="op-mst-input" type="number"
                          value={d.sort_order} disabled={pending} style={{ width: 72 }}
                          onChange={(e) => setDrafts((prev) => ({ ...prev, [o.id]: { ...d, sort_order: Number(e.target.value) } }))} />
                      </td>
                      <td>
                        <button type="button" role="switch" aria-checked={o.active}
                          aria-label={o.active ? 'Deactivate' : 'Activate'} disabled={pending}
                          className="op-mst-switchwrap"
                          onClick={() => saveMut.mutate({ id: o.id, body: { active: !o.active } })}>
                          <span className={cn('op-mst-switch', o.active && 'on')} aria-hidden="true"><span className="op-mst-switch-knob" /></span>
                        </button>
                      </td>
                      <td>
                        <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                          <button type="button" className="op-btn compact"
                            disabled={!dirty || pending} onClick={() => saveMut.mutate({ id: o.id, body: d })}>
                            <Save className="h-3.5 w-3.5" aria-hidden="true" /> Save
                          </button>
                          {confirmDelete === o.id ? (
                            <>
                              <button type="button" className="op-btn danger compact" disabled={pending}
                                onClick={() => { if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current); delMut.mutate(o.id); setConfirmDelete(null); }}>Sure?</button>
                              <button type="button" className="op-btn compact" disabled={pending} onClick={() => setConfirmDelete(null)}>No</button>
                            </>
                          ) : (
                            <button type="button" className="op-iconbtn" aria-label={`Delete ${o.label}`} title="Delete" disabled={pending}
                              onClick={() => { setConfirmDelete(o.id); if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current); confirmTimer.current = window.setTimeout(() => setConfirmDelete((c) => (c === o.id ? null : c)), 3000); }}>
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <form
        className="op-mst-panel"
        style={{ padding: 14, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', borderStyle: 'dashed' }}
        onSubmit={(e) => { e.preventDefault(); if (newRow.label.trim() && newRow.code.trim() && !pending) createMut.mutate(); }}
      >
        <label className="op-mst-field" htmlFor="opus-new-label">New label
          <input id="opus-new-label" name="new-label" className="op-mst-input" style={{ width: 200 }}
            placeholder={NEW_LABEL_PLACEHOLDERS[family]} value={newRow.label} disabled={pending}
            onChange={(e) => setNewRow({ ...newRow, label: e.target.value })} />
        </label>
        <label className="op-mst-field" htmlFor="opus-new-code">Code
          <input id="opus-new-code" name="new-code" className="op-mst-input op-mst-mono" style={{ width: 160 }}
            value={newRow.code} disabled={pending} placeholder="UPPER_SNAKE"
            onChange={(e) => setNewRow({ ...newRow, code: e.target.value })} />
        </label>
        <label className="op-mst-field" htmlFor="opus-new-order">Order
          <input id="opus-new-order" name="new-sort-order" className="op-mst-input" type="number" style={{ width: 80 }}
            value={newRow.sort_order} disabled={pending}
            onChange={(e) => setNewRow({ ...newRow, sort_order: Number(e.target.value) })} />
        </label>
        <button type="submit" className="op-btn primary" disabled={!newRow.label.trim() || !newRow.code.trim() || pending}>
          <Plus className="h-4 w-4" aria-hidden="true" /> {createMut.isPending ? 'Adding…' : 'Add option'}
        </button>
        {createMut.isError && <p role="alert" className="op-mst-fielderr" style={{ width: '100%' }}>{(createMut.error as Error).message}</p>}
      </form>
    </div>
  );
}

// ---------------------------------------------------------------- Templates

function TemplatesTab() {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [tt, setTt] = useState('INCIDENT');
  const [prio, setPrio] = useState('MEDIUM');
  const [desc, setDesc] = useState('');
  const [editing, setEditing] = useState<TicketTemplate | null>(null);
  // R3-FE-37 (#293): submit-time FieldError for Name instead of a silently
  // disabled submit button (mirrors the glass TemplatesTab fix).
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState('');
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => listTemplates() });

  // R3-FE-22 (#273, glass parity): capture submitted name/description as
  // mutation variables; onSuccess clears a field only when it still holds
  // the submitted text, so typing done during the in-flight save survives.
  const create = useMutation({
    mutationFn: (vars: { name: string; ticket_type: string; priority: string; description: string }) =>
      createTemplate({ name: vars.name, ticket_type: vars.ticket_type, priority: vars.priority, description: vars.description }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ['templates'] });
      setName((prev) => (prev === vars.name ? '' : prev));
      setDesc((prev) => (prev === vars.description ? '' : prev));
    },
  });
  const save = useMutation({
    mutationFn: (vars: { name: string; ticket_type: string; priority: string; description: string; active?: boolean }) =>
      updateTemplate(editing!.id, { name: vars.name, ticket_type: vars.ticket_type, priority: vars.priority, description: vars.description, active: vars.active }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ['templates'] });
      setEditing(null);
      setName((prev) => (prev === vars.name ? '' : prev));
      setDesc((prev) => (prev === vars.description ? '' : prev));
    },
  });
  const del = useMutation({ mutationFn: (id: string) => deleteTemplate(id), onSuccess: () => void qc.invalidateQueries({ queryKey: ['templates'] }) });
  const toggle = useMutation({
    mutationFn: (t: TicketTemplate) => updateTemplate(t.id, { active: !t.active }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['templates'] }),
  });
  const pending = create.isPending || save.isPending;
  const startEdit = (t: TicketTemplate) => { setEditing(t); setName(t.name); setTt(t.ticket_type); setPrio(t.priority); setDesc(t.description); setNameError(undefined); };
  const resetForm = () => { setEditing(null); setName(''); setDesc(''); setTt('INCIDENT'); setPrio('MEDIUM'); setNameError(undefined); };
  const needle = search.trim().toLowerCase();
  const filteredTemplates = needle
    ? (templates.data ?? []).filter((t) =>
        [t.name, t.ticket_type, t.priority, t.description].some((v) => v?.toLowerCase().includes(needle)))
    : (templates.data ?? []);

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <MasterToolbar
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search templates by name or type…',
          label: 'Search templates',
          icon: true,
        }}
        actions={(
          <Button type="button" variant="primary" className="op-mst-cta" leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />} onClick={() => { resetForm(); document.getElementById('opus-template-name')?.focus(); }}>
            New template
          </Button>
        )}
      />
      <form className="op-mst-panel" style={{ padding: 16 }} noValidate
        onSubmit={(e) => { e.preventDefault(); if (pending) return; if (!name.trim()) { setNameError('Name is required'); document.getElementById('opus-template-name')?.focus(); return; } (editing ? save.mutate({ name, ticket_type: tt, priority: prio, description: desc, active: editing.active }) : create.mutate({ name, ticket_type: tt, priority: prio, description: desc })); }}>
        <h2 style={{ fontSize: 14, fontWeight: 650 }}>{editing ? 'Edit template' : 'New template'}</h2>
        <p className="op-quiet" style={{ fontSize: 12, marginTop: 2 }}>Standard intakes — requesters pick these in the New Ticket form.</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginTop: 12 }}>
          <label className="op-mst-field" htmlFor="opus-template-name">Name *
            <input id="opus-template-name" name="template-name" className="op-mst-input" value={name} disabled={pending}
              aria-required="true" aria-invalid={Boolean(nameError)} aria-describedby={nameError ? 'opus-template-name-error' : undefined}
              onChange={(e) => { setName(e.target.value); if (nameError) setNameError(undefined); }} placeholder="New-hire setup" />
            {nameError && <span id="opus-template-name-error" role="alert" className="op-mst-fielderr">{nameError}</span>}
          </label>
          <span className="op-mst-field">Type
            <Select ariaLabel="Template type" value={tt} disabled={pending} onChange={(v) => setTt(v)}
              options={TICKET_TYPES.map((x) => ({ value: x, label: formatEnumSentence(x) }))} />
          </span>
          <span className="op-mst-field">Priority
            <Select ariaLabel="Template priority" value={prio} disabled={pending} onChange={(v) => setPrio(v)}
              options={['LOW', 'MEDIUM', 'HIGH', 'URGENT'].map((x) => ({ value: x, label: formatEnumSentence(x) }))} />
          </span>
        </div>
        <label className="op-mst-field" htmlFor="opus-template-desc" style={{ marginTop: 12 }}>Prefill description
          <textarea id="opus-template-desc" name="template-description" className="op-mst-input" value={desc} disabled={pending}
            onChange={(e) => setDesc(e.target.value)} placeholder="Steps/details the requester should provide…" />
        </label>
        {(create.isError || save.isError) && <p role="alert" className="op-mst-fielderr" style={{ marginTop: 8 }}>{((create.error ?? save.error) as Error).message}</p>}
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button type="submit" className="op-btn primary" disabled={pending}>
            {pending ? 'Saving…' : editing ? 'Save changes' : 'Create template'}
          </button>
          {editing && <button type="button" className="op-btn" disabled={pending} onClick={resetForm}>Cancel</button>}
        </div>
      </form>

      {templates.isError ? (
        <LoadError title="Couldn't load templates" error={templates.error} onRetry={() => void templates.refetch()} />
      ) : templates.isLoading ? (
        <div className="op-mst-panel" style={{ padding: 16 }}><div className="op-mst-skel" style={{ height: 48 }} /></div>
      ) : templates.data?.length === 0 ? (
        <div className="op-mst-panel op-mst-empty">
          <ClipboardList className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>No templates yet</p>
          <p style={{ marginTop: 6 }}>Create a template above to give requesters a guided starting point.</p>
        </div>
      ) : needle && filteredTemplates.length === 0 ? (
        <div className="op-mst-panel op-mst-empty">
          <ClipboardList className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>No templates match your search.</p>
          <p style={{ marginTop: 6 }}>Try a different name or type.</p>
          <div style={{ marginTop: 12 }}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setSearch('')}>Clear search</Button>
          </div>
        </div>
      ) : (
        // AnimatedList (C11): inline add/remove with in-flow exit — a
        // created template enters, a deleted one leaves in place. Nothing
        // moves focus when a row exits (fallback is <body>).
        <AnimatedList
          as="div"
          style={{ display: 'grid', gap: 10 }}
          items={filteredTemplates}
          getKey={(t) => t.id}
          renderItem={(t, i) => (
            <div className="op-mst-panel" {...staggerProps(i)} style={{ padding: '12px 14px', opacity: t.active ? 1 : 0.6 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <ClipboardList className="h-4 w-4" aria-hidden="true" />
                <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--op-ink)' }}>{t.name}</span>
                <Badge v={t.ticket_type} />
                <Badge v={t.priority} />
                {!t.active && <span className="op-quiet" style={{ fontSize: 11 }}>inactive</span>}
                <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                  <button type="button" className="op-btn compact" disabled={toggle.isPending}
                    onClick={() => toggle.mutate(t)}>{t.active ? 'Deactivate' : 'Activate'}</button>
                  <button type="button" className="op-iconbtn" aria-label={`Edit ${t.name}`} title="Edit" disabled={pending} onClick={() => startEdit(t)}>
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button type="button" className="op-iconbtn" aria-label={`Delete ${t.name}`} title="Delete" disabled={del.isPending} onClick={() => del.mutate(t.id)}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </span>
              </div>
              {t.description && <p className="op-quiet" style={{ marginTop: 6, fontSize: 12, whiteSpace: 'pre-wrap' }}>{t.description}</p>}
              <p className="op-quiet" style={{ marginTop: 4, fontSize: 10 }}>by {t.created_by_name ?? '—'}</p>
            </div>
          )}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Vendors

function normalizeVendor(f: VendorInput): VendorInput {
  return {
    name: f.name,
    contact_name: f.contact_name?.trim() ? f.contact_name.trim() : null,
    contact_email: f.contact_email?.trim() ? f.contact_email.trim() : null,
    contact_phone: f.contact_phone?.trim() ? f.contact_phone.trim() : null,
    support_link: f.support_link?.trim() ? f.support_link.trim() : null,
    amc_expiry: f.amc_expiry || null,
  };
}

function VendorClaims({ vendorId }: { vendorId: string }) {
  const qc = useQueryClient();
  const claims = useQuery({ queryKey: ['claims', vendorId], queryFn: () => listClaims({ vendor_id: vendorId }) });
  const [adding, setAdding] = useState(false);
  const [issue, setIssue] = useState('');
  const [outcome, setOutcome] = useState('');
  const [replacement, setReplacement] = useState(false);
  // #274 (R3-FE-23): submit-time FieldError instead of the native `required`
  // bubble — one validation mode for the whole form, focused on submit.
  const [issueError, setIssueError] = useState('');
  const add = useMutation({
    mutationFn: () => createClaim({ vendor_id: vendorId, issue: issue.trim(), outcome: outcome || null, replacement }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['claims', vendorId] }); setAdding(false); setIssue(''); setOutcome(''); setReplacement(false); setIssueError(''); },
  });
  const remove = useMutation({ mutationFn: (id: string) => deleteClaim(id), onSuccess: () => void qc.invalidateQueries({ queryKey: ['claims', vendorId] }) });

  return (
    <div style={{ borderTop: '1px solid var(--op-line)', padding: '12px 16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <span style={{ fontSize: 11, fontWeight: 650 }}>Claim / repair log</span>
        <button type="button" className="op-btn compact" onClick={() => setAdding(!adding)}>
          {adding ? 'Cancel' : '+ Add claim'}
        </button>
      </div>
      {adding && (
        <form style={{ display: 'grid', gap: 8, marginBottom: 12 }} noValidate onSubmit={(e) => {
          e.preventDefault();
          if (!issue.trim()) {
            setIssueError('Issue is required');
            document.getElementById('opus-claim-issue')?.focus();
            return;
          }
          add.mutate();
        }}>
          <label className="op-mst-field">Issue
            <textarea name="issue" id="opus-claim-issue" className="op-mst-input" rows={2} value={issue} disabled={add.isPending}
              onChange={(e) => { setIssue(e.target.value); if (issueError) setIssueError(''); }} placeholder="Issue / fault (e.g. 'Power port dead — sent for RMA')" {...errProps('opus-claim-issue', issueError || undefined)} />
            <FieldError id="opus-claim-issue-error" error={issueError} />
          </label>
          <label className="op-mst-field">Outcome (optional)
            <input name="outcome" className="op-mst-input" value={outcome} disabled={add.isPending}
              onChange={(e) => setOutcome(e.target.value)} placeholder="e.g. 'Motherboard replaced'" />
          </label>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
            <OpusCheckbox name="replacement-unit" checked={replacement} disabled={add.isPending}
              onChange={(e) => setReplacement(e.target.checked)} /> Replacement unit provided
          </label>
          {add.isError && <p role="alert" className="op-mst-fielderr">{(add.error as Error).message}</p>}
          <span><button type="submit" className="op-btn primary" disabled={add.isPending}>
            {add.isPending ? 'Saving…' : 'Log claim'}</button></span>
        </form>
      )}
      {claims.isError ? (
        <LoadError title="Couldn't load claims" error={claims.error} onRetry={() => void claims.refetch()} compact />
      ) : claims.isLoading ? (
        <div className="op-mst-skel" style={{ height: 28 }} />
      ) : claims.data?.length === 0 ? (
        <p className="op-quiet" style={{ fontSize: 11 }}>No claims logged yet.</p>
      ) : (
        <AnimatedList
          as="div"
          style={{ display: 'grid', gap: 6 }}
          items={claims.data ?? []}
          getKey={(c) => c.id}
          renderItem={(c, i) => (
            <div className="op-mst-claimrow" {...staggerProps(i)}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12 }}>{c.issue}</div>
                <div className="op-quiet" style={{ fontSize: 11, marginTop: 2 }}>
                  {[c.asset_tag ?? c.asset_name, c.ticket_number, c.outcome].filter(Boolean).join(' · ') || '—'}{c.replacement ? ' · replacement' : ''}
                </div>
              </div>
              <button type="button" className="op-iconbtn" style={{ flexShrink: 0 }} aria-label="Delete claim" title="Delete claim"
                disabled={remove.isPending} onClick={() => remove.mutate(c.id)}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        />
      )}
    </div>
  );
}

function ConfirmDelete({ label, pending, onConfirm }: { label: string; pending: boolean; onConfirm: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <button type="button" className="op-btn danger compact" disabled={pending} onClick={() => setConfirming(true)}>
        Delete
      </button>
    );
  }
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 11 }}>
      <span className="op-quiet">Delete “{label}”?</span>
      <button type="button" className="op-btn danger compact" disabled={pending}
        onClick={() => { setConfirming(false); onConfirm(); }}>Yes</button>
      <button type="button" className="op-btn compact" disabled={pending} onClick={() => setConfirming(false)}>No</button>
    </span>
  );
}

function VendorsTab() {
  const qc = useQueryClient();
  const me = getCachedUser();
  const isAdmin = me?.role === 'ADMIN';
  const vendors = useQuery({ queryKey: ['vendors'], queryFn: () => listVendors() });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Vendor | null>(null);
  // Accordion (C11): ONE panel expands at a time across all vendors —
  // `openPanel` is the single `<vendorId>:<kind>` key; claims and coverage
  // can never be open together. `mountedPanel` retains the last-opened
  // panel's content so closing animates via Collapsible instead of
  // unmounting instantly, while only ever mounting one vendor's queries.
  const [openPanel, setOpenPanel] = useState<string | null>(null);
  const [mountedPanel, setMountedPanel] = useState<string | null>(null);
  const togglePanel = (key: string) => {
    setMountedPanel(key);
    setOpenPanel((cur) => (cur === key ? null : key));
  };
  const [form, setForm] = useState<VendorInput>({ name: '', contact_name: '', contact_email: '', contact_phone: '', support_link: '', amc_expiry: '' });
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; contact_email?: string }>({});
  const [search, setSearch] = useState('');

  const save = useMutation({
    mutationFn: (v: { id?: string; input: VendorInput }) => (v.id ? updateVendor(v.id, normalizeVendor(v.input)) : createVendor(normalizeVendor(v.input))),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['vendors'] }); setOpen(false); setEditing(null);
      setForm({ name: '', contact_name: '', contact_email: '', contact_phone: '', support_link: '', amc_expiry: '' });
    },
    onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({ mutationFn: (id: string) => deleteVendor(id), onSuccess: () => void qc.invalidateQueries({ queryKey: ['vendors'] }) });

  const amcBadge = (v: Vendor) => {
    if (!v.amc_expiry) return null;
    const days = Math.round((new Date(v.amc_expiry).getTime() - Date.now()) / 86400000);
    const tone = days < 0 ? 'danger' : days <= 60 ? 'warning' : 'success';
    return <Badge tone={tone}>{days < 0 ? `AMC expired ${plural(-days, 'day')} ago` : `AMC ${plural(days, 'day')}`}</Badge>;
  };
  const startEdit = (v: Vendor) => {
    setEditing(v);
    setForm({ name: v.name, contact_name: v.contact_name ?? '', contact_email: v.contact_email ?? '', contact_phone: v.contact_phone ?? '', support_link: v.support_link ?? '', amc_expiry: v.amc_expiry ?? '' });
    setError(''); setFieldErrors({}); setOpen(true);
  };
  const openCreate = () => {
    setEditing(null); setForm({ name: '', contact_name: '', contact_email: '', contact_phone: '', support_link: '', amc_expiry: '' });
    setError(''); setFieldErrors({}); setOpen(true);
  };
  const needle = search.trim().toLowerCase();
  const filteredVendors = needle
    ? (vendors.data ?? []).filter((v) =>
        [v.name, v.contact_name, v.contact_email].some((f) => f?.toLowerCase().includes(needle)))
    : (vendors.data ?? []);

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <MasterToolbar
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search vendor, contact or email…',
          label: 'Search vendors',
          icon: true,
        }}
        actions={(
          <Button type="button" variant="primary" size="sm" className="op-mst-cta" leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />} onClick={openCreate}>
            Add vendor
          </Button>
        )}
      />
      <p className="op-quiet" style={{ fontSize: 12 }}>Vendor records + AMC dates — asset detail shows the vendor and its claim/repair log</p>
      {vendors.isError ? (
        <LoadError title="Couldn't load vendors" error={vendors.error} onRetry={() => void vendors.refetch()} />
      ) : vendors.isLoading ? (
        <div className="op-mst-panel" style={{ padding: 16 }}><div className="op-mst-skel" style={{ height: 48 }} /></div>
      ) : vendors.data?.length === 0 ? (
        <div className="op-mst-panel op-mst-empty">
          <Database className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>No vendors yet</p>
          <p style={{ marginTop: 6 }}>Add your first vendor to track AMC dates and claim history.</p>
        </div>
      ) : needle && filteredVendors.length === 0 ? (
        <div className="op-mst-panel op-mst-empty">
          <Database className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>No vendors match your search.</p>
          <p style={{ marginTop: 6 }}>Try a different vendor, contact or email.</p>
          <div style={{ marginTop: 12 }}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setSearch('')}>Clear search</Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 10 }}>
          {filteredVendors.map((v) => (
            <div key={v.id} className="op-mst-panel">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 12 }}>
                <button type="button" style={{ minWidth: 0, flex: 1, textAlign: 'left', background: 'none', border: 0, font: 'inherit', cursor: 'pointer' }}
                  aria-expanded={openPanel === `${v.id}:claims`} aria-label={`${v.name} ${openPanel === `${v.id}:claims` ? 'claims' : 'details'}`}
                  onClick={() => togglePanel(`${v.id}:claims`)}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--op-ink)' }}>{v.name}</span>
                    {amcBadge(v)}
                  </span>
                  <span className="op-quiet" style={{ display: 'block', marginTop: 2, fontSize: 11 }}>
                    {[v.contact_name, v.contact_email, v.contact_phone].filter(Boolean).join(' · ') || 'no contact info'}
                  </span>
                </button>
                <span style={{ display: 'flex', flexShrink: 0, alignItems: 'center', gap: 4 }}>
                  <button type="button" className="op-btn compact"
                    aria-expanded={openPanel === `${v.id}:coverage`} aria-label={`Coverage for ${v.name}`}
                    onClick={() => togglePanel(`${v.id}:coverage`)}>Coverage</button>
                  <button type="button" className="op-iconbtn" aria-label={`Edit ${v.name}`} title="Edit" onClick={() => startEdit(v)}>
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                  </button>
                  {isAdmin && <ConfirmDelete label={v.name} pending={remove.isPending} onConfirm={() => remove.mutate(v.id)} />}
                </span>
              </div>
              <Collapsible open={openPanel === `${v.id}:coverage`} id={`opus-vendor-coverage-${v.id}`}>
                {mountedPanel === `${v.id}:coverage` && <VendorCoverage vendorId={v.id} variant="opus" />}
              </Collapsible>
              <Collapsible open={openPanel === `${v.id}:claims`} id={`opus-vendor-claims-${v.id}`}>
                {mountedPanel === `${v.id}:claims` && <VendorClaims vendorId={v.id} />}
              </Collapsible>
            </div>
          ))}
        </div>
      )}

      {open && (
        <OpusModal label={editing ? 'Edit vendor' : 'Add vendor'} onClose={() => setOpen(false)} pending={save.isPending} error={error || null}>
          <form style={{ display: 'grid', gap: 12 }} noValidate
            onSubmit={(e) => {
              e.preventDefault(); setError('');
              const errs: { name?: string; contact_email?: string } = {};
              if (!form.name.trim()) errs.name = 'Name is required';
              const contactEmail = (form.contact_email ?? '').trim();
              if (contactEmail && !EMAIL_RE.test(contactEmail)) errs.contact_email = 'Enter a valid email address';
              setFieldErrors(errs);
              if (errs.name) { document.getElementById('opus-vendor-name')?.focus(); return; }
              if (errs.contact_email) { document.getElementById('opus-vendor-contact-email')?.focus(); return; }
              save.mutate(editing ? { id: editing.id, input: form } : { input: form });
            }}>
            <label className="op-mst-field" htmlFor="opus-vendor-name">Name *
              <input id="opus-vendor-name" name="vendor-name" className="op-mst-input" aria-required="true"
                value={form.name} disabled={save.isPending}
                onChange={(e) => { setForm({ ...form, name: e.target.value }); if (fieldErrors.name) setFieldErrors((p) => ({ ...p, name: undefined })); }}
                {...errProps('opus-vendor-name', fieldErrors.name)} />
              <FieldError id="opus-vendor-name-error" error={fieldErrors.name} />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
              <label className="op-mst-field">Contact name
                <input name="contact-name" className="op-mst-input" value={form.contact_name ?? ''} disabled={save.isPending}
                  onChange={(e) => setForm({ ...form, contact_name: e.target.value })} />
              </label>
              <label className="op-mst-field" htmlFor="opus-vendor-contact-email">Contact email
                <input id="opus-vendor-contact-email" name="contact-email" type="email" className="op-mst-input"
                  value={form.contact_email ?? ''} disabled={save.isPending}
                  onChange={(e) => { setForm({ ...form, contact_email: e.target.value }); if (fieldErrors.contact_email) setFieldErrors((p) => ({ ...p, contact_email: undefined })); }}
                  {...errProps('opus-vendor-contact-email', fieldErrors.contact_email)} />
                <FieldError id="opus-vendor-contact-email-error" error={fieldErrors.contact_email} />
              </label>
              <label className="op-mst-field">Contact phone
                <input name="contact-phone" className="op-mst-input" value={form.contact_phone ?? ''} disabled={save.isPending}
                  onChange={(e) => setForm({ ...form, contact_phone: e.target.value })} />
              </label>
              <label className="op-mst-field">Support link
                <input name="support-link" className="op-mst-input" value={form.support_link ?? ''} disabled={save.isPending}
                  onChange={(e) => setForm({ ...form, support_link: e.target.value })} />
              </label>
            </div>
            <label className="op-mst-field">AMC / renewal date
              <DatePicker name="amc-expiry" ariaLabel="AMC / renewal date" value={form.amc_expiry ?? ''} disabled={save.isPending}
                onChange={(v) => setForm({ ...form, amc_expiry: v })} />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="op-btn" disabled={save.isPending} onClick={() => setOpen(false)}>Cancel</button>
              <button type="submit" className="op-btn primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </OpusModal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Locations

interface LocationForm { site: string; building: string; floor: string; room: string }
const EMPTY_LOCATION: LocationForm = { site: '', building: '', floor: '', room: '' };
function fmtLocation(l: { site: string; building: string; floor: string; room: string }): string {
  return [l.site, l.building, l.floor, l.room].filter(Boolean).join(' / ');
}

function LocationsTab() {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(searchInput), 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<LocationWithCount | null>(null);
  const [form, setForm] = useState<LocationForm>(EMPTY_LOCATION);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<LocationWithCount | null>(null);

  const qc = useQueryClient();
  const locations = useQuery({ queryKey: ['locations', search], queryFn: () => listLocations(search || undefined) });
  const detailAssets = useQuery({
    queryKey: ['location-assets', detail?.id],
    queryFn: () => (detail ? listLocationAssets(detail.id) : Promise.resolve([])),
    enabled: !!detail,
  });
  const save = useMutation({
    mutationFn: (v: { id?: string; input: LocationForm }) => (v.id ? updateLocation(v.id, v.input) : createLocation(v.input)),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['locations'] }); setOpen(false); setEditing(null); setForm(EMPTY_LOCATION); },
    onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteLocation(id),
    onSuccess: (_data, id) => { void qc.invalidateQueries({ queryKey: ['locations'] }); if (detail?.id === id) setDetail(null); },
    onError: (e: Error) => setError(e.message),
  });
  const rows = locations.data ?? [];

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <MasterToolbar
        search={{
          value: searchInput,
          onChange: setSearchInput,
          placeholder: 'Search site / building / floor / room…',
          label: 'Search locations',
          icon: true,
        }}
        actions={(
          <Button type="button" variant="primary" className="op-mst-cta" leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
            onClick={() => { setEditing(null); setForm(EMPTY_LOCATION); setError(''); setOpen(true); }}>
            Add location
          </Button>
        )}
      />

      {error && !open && <p role="alert" className="op-mst-alert">{error}</p>}

      {locations.isError ? (
        <LoadError title="Couldn't load locations" error={locations.error} onRetry={() => void locations.refetch()} />
      ) : !locations.isLoading && rows.length === 0 && search.trim() ? (
        <div className="op-mst-panel op-mst-empty">
          <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>No locations match your search.</p>
          <p style={{ marginTop: 6 }}>Try a different site, building, floor or room.</p>
          <div style={{ marginTop: 12 }}>
            <Button type="button" variant="secondary" size="sm" onClick={() => { setSearchInput(''); setSearch(''); }}>Clear search</Button>
          </div>
        </div>
      ) : !locations.isLoading && rows.length === 0 ? (
        <div className="op-mst-panel op-mst-empty">
          <p style={{ fontWeight: 600, color: 'var(--op-ink)' }}>No locations yet</p>
          <p style={{ marginTop: 6 }}>Add your first site, building, floor, or room to start tracking where assets live.</p>
        </div>
      ) : (
        <div className="op-mst-tblwrap">
          <div className="op-mst-tblscroll">
            <table className="op-mst-tbl" style={{ minWidth: 520 }}>
              <caption className="sr-only">Locations</caption>
              <thead><tr><th scope="col">Location path</th><th scope="col">Assets</th><th scope="col">Actions</th></tr></thead>
              <tbody>
                {locations.isLoading && <tr><td colSpan={3}><div className="op-mst-skel" style={{ width: '60%' }} /></td></tr>}
                {rows.map((l, i) => (
                  <tr
                    key={l.id} tabIndex={0} data-opus-row {...staggerProps(i)}
                    onClick={() => setDetail(l)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetail(l); }
                    }}
                  >
                    <td><span style={{ color: 'var(--op-accent)', fontWeight: 600 }}>{fmtLocation(l) || '—'}</span></td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>{l.asset_count}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                        <button type="button" className="op-iconbtn" aria-label={`Edit ${fmtLocation(l) || 'location'}`} title="Edit"
                          onClick={() => { setDetail(null); setEditing(l); setForm({ site: l.site, building: l.building, floor: l.floor, room: l.room }); setError(''); setOpen(true); }}>
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <ConfirmDelete label={fmtLocation(l)} pending={remove.isPending} onConfirm={() => remove.mutate(l.id)} />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {open && (
        <OpusModal label={editing ? 'Edit location' : 'Add location'} onClose={() => setOpen(false)} pending={save.isPending}>
          <div style={{ display: 'grid', gap: 12 }}>
            {(['site', 'building', 'floor', 'room'] as const).map((k) => (
              <label key={k} className="op-mst-field" htmlFor={`opus-location-${k}`}>{k}
                <input id={`opus-location-${k}`} name={k} className="op-mst-input" value={form[k]} disabled={save.isPending}
                  onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))}
                  placeholder={`e.g. ${k === 'site' ? 'Main Plant' : k === 'building' ? 'Factory A' : k === 'floor' ? 'Floor 2' : 'Server Room'}`} />
              </label>
            ))}
            {save.isError && <p role="alert" className="op-mst-fielderr">{(save.error as Error).message}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="op-btn" disabled={save.isPending} onClick={() => setOpen(false)}>Cancel</button>
              <button type="button" className="op-btn primary"
                disabled={save.isPending || (!form.site && !form.building && !form.floor && !form.room)}
                onClick={() => save.mutate(editing ? { id: editing.id, input: form } : { input: form })}>
                {save.isPending ? 'Saving…' : editing ? 'Save' : 'Create'}
              </button>
            </div>
          </div>
        </OpusModal>
      )}

      {detail && (
        <OpusDrawer label={fmtLocation(detail) || 'Location'} onClose={() => setDetail(null)}>
          <div style={{ display: 'grid', gap: 12 }}>
            <p style={{ fontSize: 12 }}>{detail.asset_count} asset{detail.asset_count === 1 ? '' : 's'} at this location</p>
            <div style={{ display: 'grid', gap: 4, maxHeight: 320, overflowY: 'auto' }}>
              {detailAssets.isError ? (
                <LoadError title="Couldn't load location assets" error={detailAssets.error} onRetry={() => void detailAssets.refetch()} compact />
              ) : detailAssets.isLoading ? (
                <p className="op-quiet" style={{ fontSize: 12 }}>Loading…</p>
              ) : detailAssets.data?.length === 0 ? (
                <p className="op-quiet" style={{ fontSize: 12 }}>No assets at this location.</p>
              ) : detailAssets.data?.map((a) => (
                <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 10, background: 'var(--op-tint)', borderRadius: 8, padding: '8px 12px', fontSize: 12, minWidth: 0 }}>
                  <span className="op-mst-tag">{a.asset_tag}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.name}</span>
                  <span style={{ marginLeft: 'auto' }}><Badge v={a.status} /></span>
                </div>
              ))}
            </div>
          </div>
        </OpusDrawer>
      )}
    </div>
  );
}
