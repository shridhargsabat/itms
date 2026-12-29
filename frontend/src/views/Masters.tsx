import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ClipboardList, Database, MapPin, Pencil, Plus, Save, ShieldAlert, Trash2, UserPlus, Users } from 'lucide-react';
import { cn, inputCls, labelCls } from '@/lib/utils';
import { staggerProps } from '@/motion';
import { useServerPagination } from '@/lib/usePagination';
import { TABLE_SPEC } from '@/components/tableSpec';
import DataTable, { type Column } from '@/components/DataTable';
import EmptyState from '@/components/EmptyState';
import FilterBar from '@/components/FilterBar';
import MasterToolbar from '@/components/MasterToolbar';
import Modal from '@/components/Modal';
import PageHeader from '@/components/PageHeader';
import { AssetStatusBadge } from '@/components/TicketBadge';
import ScrollX from '@/components/ScrollX';
import { Button } from '@/components/Button';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { FieldError, errProps } from '@/components/FieldError';
import { getCachedUser, getRoles } from '@/api/client';
import RolesManager from '@/components/RolesManager';
import VendorCoverage from '@/components/VendorCoverage';
import {
  createMasterOption,
  createTemplate,
  createUser,
  createClaim,
  createVendor,
  createLocation,
  deleteMasterOption,
  deleteTemplate,
  deleteClaim,
  deleteVendor,
  deleteLocation,
  getMasters,
  listClaims,
  listLocationAssets,
  listLocations,
  listTemplates,
  listUsers,
  listVendors,
  updateMasterOption,
  updateTemplate,
  updateUser,
  updateVendor,
  updateLocation,
} from '@/api/client';
import type { LookupOption, LocationWithCount, MasterFamily, TicketTemplate, UserRecord, Vendor, VendorInput } from '@/api/types';
import { TICKET_TYPES } from '@/api/types';

const TABS: { id: MasterFamily | 'users' | 'roles' | 'templates' | 'vendors' | 'locations'; label: string }[] = [
  { id: 'users', label: 'Users' },
  { id: 'roles', label: 'Roles' },
  { id: 'vendors', label: 'Vendors' },
  { id: 'locations', label: 'Locations' },
  { id: 'department', label: 'Departments' },
  { id: 'asset_category', label: 'Asset Categories' },
  { id: 'ticket_type', label: 'Ticket Types' },
  { id: 'ticket_priority', label: 'Priorities' },
  { id: 'ticket_status', label: 'Statuses' },
  { id: 'templates', label: 'Ticket Templates' },
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ROLE_STYLE: Record<string, string> = {
  ADMIN: 'bg-accent/10 text-accent border-accent/30',
  AGENT: 'bg-blue-500/10 text-blue-400 border-blue-500/30',
  EMPLOYEE: 'bg-elevated/10 text-secondary border-edge2/30',
};

/** Shared per-tab load-failure panel (#276): a failed query must read as an
 *  error with Retry, never as an empty list. `compact` serves nested panes
 *  (vendor claims, location detail) where the full py-10 panel would swamp
 *  the surrounding card. */
function LoadError({
  title,
  error,
  onRetry,
  compact = false,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
  compact?: boolean;
}) {
  return (
    <div
      role="alert"
      className={cn(
        'rounded-xl glass-card liquid-glass-subcard text-center',
        compact ? 'px-4 py-6' : 'px-6 py-10',
      )}
    >
      <p className="text-sm font-semibold text-primary">{title}</p>
      <p className="mt-1 text-xs text-muted">
        {error instanceof Error ? error.message : 'Something went wrong while fetching this data.'}
      </p>
      <Button type="button" variant="secondary" size="sm" onClick={onRetry} className="mt-4">
        Retry
      </Button>
    </div>
  );
}

export default function Masters() {
  const me = getCachedUser();
  const [tab, setTab] = useState<MasterFamily | 'users' | 'roles' | 'templates' | 'vendors' | 'locations'>('users');
  const masters = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });

  if (me?.role !== 'ADMIN') {
    return (
      <EmptyState
        icon={ShieldAlert}
        title="Admins only"
        description="Only administrators can manage users and master data."
      />
    );
  }

  return (
    <div className="glass-refined space-y-5">
      <PageHeader
        title="Masters"
        description="Users and lookup data powering every dropdown."
      />

      <FilterBar>
        <ScrollX className="w-full pb-1">
          <div className="flex gap-2" role="tablist" aria-label="Master data">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                'flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-sm font-medium transition-colors',
                tab === t.id
                  ? 'bg-elevated text-primary'
                  : 'text-secondary hover:text-primary',
              )}
            >
              {t.id === 'users' ? <Users className="h-4 w-4" /> : <Database className="h-4 w-4" />}
              {t.label}
            </button>
          ))}
          </div>
        </ScrollX>
      </FilterBar>

      {tab === 'users' ? (
        <UsersTab />
      ) : tab === 'roles' ? (
        <RolesManager variant="glass" />
      ) : tab === 'vendors' ? (
        <VendorsTab />
      ) : tab === 'locations' ? (
        <LocationsTab />
      ) : tab === 'templates' ? (
        <TemplatesTab />
      ) : (
        <LookupTab
          family={tab}
          options={masters.data?.[tab] ?? []}
          loading={masters.isLoading}
          isError={masters.isError}
          error={masters.error}
          onRetry={() => masters.refetch()}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Users tab
// ---------------------------------------------------------------------------

function UsersTab() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<UserRecord | null>(null);
  const [form, setForm] = useState({ name: '', email: '', role: 'EMPLOYEE', department: 'IT', password: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; email?: string; password?: string }>({});
  const { page, pageSize, setPage, setPageSize, reset, offset } = useServerPagination(20);

  const search = params.get('search') ?? '';
  const role = params.get('role') ?? '';
  const department = params.get('department') ?? '';
  const sort = params.get('sort') ?? null;
  const order = (params.get('order') as 'asc' | 'desc' | null) ?? null;

  const users = useQuery({
    queryKey: ['users', { search, role, department }, page, pageSize, sort, order],
    queryFn: () =>
      listUsers({
        search: search || undefined,
        role: role || undefined,
        department: department || undefined,
        limit: pageSize,
        offset,
        sort: sort ?? undefined,
        order: order ?? undefined,
      }),
  });
  useEffect(() => {
    reset();
  }, [search, role, department, sort, order]);
  const masters = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const departments = masters.data?.department ?? [];
  const roles = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const roleList = roles.data ?? [];
  const activeRoles = roleList.filter((r) => r.active);
  const defaultRole =
    roleList.find((r) => r.code === 'EMPLOYEE' && r.active)?.code ??
    activeRoles[0]?.code ??
    'EMPLOYEE';
  const roleName = (code: string) => roleList.find((r) => r.code === code)?.name ?? code;

  const mutation = useMutation({
    mutationFn: (input: { id?: string; body: Record<string, unknown> }) =>
      input.id ? updateUser(input.id, input.body) : createUser(input.body as never),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
      setFormOpen(false);
      setEditing(null);
    },
    onError: (e: Error) => setFormError(e.message),
  });

  const openCreate = () => {
    setEditing(null);
    setForm({ name: '', email: '', role: defaultRole, department: departments[0]?.code ?? 'IT', password: '' });
    setFormError(null);
    setFieldErrors({});
    setFormOpen(true);
  };
  const openEdit = (u: UserRecord) => {
    setEditing(u);
    setForm({ name: u.name, email: u.email, role: u.role, department: u.department, password: '' });
    setFormError(null);
    setFieldErrors({});
    setFormOpen(true);
  };

  const toggleActive = (u: UserRecord) =>
    mutation.mutate({ id: u.id, body: { active: !u.active } });

  const columns: Column<UserRecord>[] = useMemo(
    () => [
      {
        key: 'name',
        header: 'Name',
        sortable: true,
        className: 'max-w-[150px]',
        render: (u) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-primary">{u.name}</p>
            <p className="truncate text-xs text-muted">{u.email}</p>
          </div>
        ),
      },
      {
        key: 'role',
        header: 'Role',
        sortable: true,
        className: 'w-[86px]',
        render: (u) => (
          <span className={cn('inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium', ROLE_STYLE[u.role] ?? ROLE_STYLE.EMPLOYEE)}>
            {roleName(u.role)}
          </span>
        ),
      },
      {
        key: 'department',
        header: 'Department',
        sortable: true,
        className: 'hidden sm:table-cell',
        render: (u) => <span className="text-secondary">{u.department}</span>,
      },
      {
        key: 'active',
        header: 'Status',
        className: 'hidden sm:table-cell',
        render: (u) => (
          <span className={cn('inline-flex items-center gap-1.5 text-xs', u.active ? 'text-emerald-400' : 'text-muted')}>
            <span className={cn('h-1.5 w-1.5 rounded-full', u.active ? 'bg-emerald-400' : 'bg-elevated2')} />
            {u.active ? 'Active' : 'Disabled'}
          </span>
        ),
      },
      {
        key: 'id',
        header: '',
        className: 'sticky right-0 w-28 border-l border-edge/60 bg-surface',
        render: (u) => (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              onClick={() => openEdit(u)}
              aria-label={`Edit ${u.name}`}
              variant="ghost"
              size="icon"
            >
              <Pencil className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              onClick={() => toggleActive(u)}
              disabled={u.email === 'admin@itms.local'}
              title={u.email === 'admin@itms.local' ? 'Seed admin cannot be disabled' : u.active ? 'Disable' : 'Enable'}
              variant="ghost"
              size="icon"
              className={cn(
                u.active
                  ? 'hover:bg-red-500/10 hover:text-red-400'
                  : 'text-muted hover:bg-emerald-500/10 hover:text-emerald-400',
                u.email === 'admin@itms.local' && 'cursor-not-allowed opacity-30',
              )}
            >
              {u.active ? <Trash2 className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
            </Button>
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [departments, roleList],
  );

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) {
      next.set(key, value);
    } else {
      next.delete(key);
    }
    setParams(next, { replace: true });
  };

  return (
    <div className="space-y-4">
      <MasterToolbar
        search={{
          value: search,
          onChange: (v) => updateParam('search', v),
          placeholder: 'Search name or email…',
          label: 'Search users',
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
            options: [
              { value: '', label: 'All Departments' },
              ...departments.filter((d) => d.active).map((d) => ({ value: d.code, label: d.label })),
            ],
          },
        ]}
        actions={
          <Button type="button" onClick={openCreate} variant="primary" leftIcon={<Plus className="h-4 w-4" />}>
            New User
          </Button>
        }
      />

      {users.isError ? (
        <LoadError title="Couldn't load users" error={users.error} onRetry={() => users.refetch()} />
      ) : (
      <DataTable<UserRecord>
        rows={users.data?.items ?? []}
        total={users.data?.total}
        loading={users.isLoading}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        sort={sort ? { key: sort, dir: order === 'desc' ? 'desc' : 'asc' } : null}
        onSortChange={(s) => {
          const next = new URLSearchParams(params);
          if (s) {
            next.set('sort', s.key);
            next.set('order', s.dir);
          } else {
            next.delete('sort');
            next.delete('order');
          }
          setParams(next, { replace: true });
        }}
        columns={columns}
        emptyMessage="No users match the filters."
        caption="Users"
      />
      )}

      {formOpen && (
        <Modal title={editing ? 'Edit User' : 'New User'} onClose={() => setFormOpen(false)}>
          <form
            className="glass-refined space-y-4"
            noValidate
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
              } else if (form.password && form.password.length < 12) {
                errs.password = 'Password must be at least 12 characters';
              }
              setFieldErrors(errs);
              const firstInvalid = (['name', 'email', 'password'] as const).find((k) => errs[k]);
              if (firstInvalid) {
                document.getElementById(`user-${firstInvalid}`)?.focus();
                return;
              }
              mutation.mutate({
                id: editing?.id,
                body: editing
                  ? {
                      name: form.name,
                      email: form.email,
                      role: form.role,
                      department: form.department,
                      ...(form.password ? { password: form.password } : {}),
                    }
                  : form,
              });
            }}
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={labelCls} htmlFor="user-name">Full name<span aria-hidden="true" className="text-red-400"> *</span></label>
                <input name="full-name"
                  id="user-name"
                  className={inputCls}
                  aria-required="true"
                  value={form.name}
                  onChange={(e) => {
                    setForm({ ...form, name: e.target.value });
                    if (fieldErrors.name) setFieldErrors((p) => ({ ...p, name: undefined }));
                  }}
                  {...errProps('user-name', fieldErrors.name)}
                />
                <FieldError id="user-name-error" error={fieldErrors.name} />
              </div>
              <div>
                <label className={labelCls} htmlFor="user-email">Email<span aria-hidden="true" className="text-red-400"> *</span></label>
                <input name="email"
                  id="user-email"
                  className={inputCls}
                  type="email"
                  aria-required="true"
                  value={form.email}
                  onChange={(e) => {
                    setForm({ ...form, email: e.target.value });
                    if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
                  }}
                  {...errProps('user-email', fieldErrors.email)}
                />
                <FieldError id="user-email-error" error={fieldErrors.email} />
              </div>
              <div>
                <label className={labelCls}>Role</label>
                <Select className="w-full" ariaLabel="Role" value={form.role} onChange={(v) => setForm({ ...form, role: v })} options={[
                  ...activeRoles.map((r) => ({ value: r.code, label: r.name || r.code })),
                  ...(form.role && !activeRoles.some((r) => r.code === form.role) ? [{ value: form.role, label: roleName(form.role) }] : []),
                ]} />
              </div>
              <div>
                <label className={labelCls}>Department</label>
                <Select
                  className="w-full"
                  value={form.department}
                  onChange={(v) => setForm({ ...form, department: v })}
                  options={departments.filter((d) => d.active).map((d) => ({ value: d.code, label: d.label }))}
                />
              </div>
            </div>
            <div>
              <label className={labelCls} htmlFor="user-password">
                {editing ? 'New password (leave blank to keep)' : 'Password'}
                {!editing && <span aria-hidden="true" className="text-red-400"> *</span>}
              </label>
              <input name="new-password"
                id="user-password"
                className={inputCls}
                type="password"
                aria-required={!editing}
                placeholder={editing ? 'Leave blank to keep current password' : 'At least 12 characters'}
                value={form.password}
                onChange={(e) => {
                  setForm({ ...form, password: e.target.value });
                  if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
                }}
                {...errProps('user-password', fieldErrors.password)}
              />
              <FieldError id="user-password-error" error={fieldErrors.password} />
            </div>
            {formError && <p className="text-xs text-red-400">{formError}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" onClick={() => setFormOpen(false)} variant="secondary" size="lg">
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={mutation.isPending}
                loading={mutation.isPending}
                variant="primary"
              >
                {editing ? 'Save changes' : 'Create user'}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lookup family tab (departments, categories, types, priorities, statuses)
// ---------------------------------------------------------------------------

const NEW_LABEL_PLACEHOLDERS: Record<MasterFamily, string> = {
  department: 'e.g. Finance',
  asset_category: 'e.g. Monitor',
  ticket_type: 'e.g. Access Request',
  ticket_priority: 'e.g. Blocker',
  ticket_status: 'e.g. Pending Vendor',
};

function LookupTab({
  family,
  options,
  loading,
  isError,
  error,
  onRetry,
}: {
  family: MasterFamily;
  options: LookupOption[];
  loading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, { label: string; sort_order: number }>>({});
  const [newRow, setNewRow] = useState({ code: '', label: '', sort_order: 0 });
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  useEffect(() => setSearch(''), [family]);
  const needle = search.trim().toLowerCase();
  const filtered = needle
    ? (options ?? []).filter((o) => o.label.toLowerCase().includes(needle) || o.code.toLowerCase().includes(needle))
    : (options ?? []);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['masters'] });

  const saveMut = useMutation({
    mutationFn: (o: { id: string; body: { label?: string; sort_order?: number; active?: boolean } }) => updateMasterOption(o.id, o.body),
    onSuccess: (_data, vars) => {
      invalidate();
      // R3-FE-21 (#272): clear only the saved row's draft — a label/sort_order
      // save must not wipe other rows' in-progress edits. The active-toggle
      // path sends no label, so its row draft is left untouched too.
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
    mutationFn: () =>
      createMasterOption({
        family,
        code: newRow.code.trim().toUpperCase(),
        label: newRow.label.trim(),
        sort_order: newRow.sort_order,
      }),
    onSuccess: () => {
      invalidate();
      setNewRow({ code: '', label: '', sort_order: 0 });
    },
  });
  const delMut = useMutation({
    mutationFn: (id: string) => deleteMasterOption(id),
    onSuccess: invalidate,
  });

  return (
    <div className="space-y-3">
      <MasterToolbar
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search label or code…',
          label: 'Search options',
        }}
      />
      {isError ? (
        <LoadError title="Couldn't load options" error={error} onRetry={onRetry} />
      ) : !loading && (options ?? []).length === 0 ? (
        <EmptyState
          icon={Database}
          title="No options yet"
          description="Add the first option below to populate this dropdown."
        />
      ) : !loading && needle && filtered.length === 0 ? (
        <EmptyState
          icon={Database}
          title="No options match your search."
          description="Try a different label or code."
          action={(
            <Button type="button" variant="secondary" size="sm" onClick={() => setSearch('')}>
              Clear search
            </Button>
          )}
        />
      ) : (
      <ScrollX className={TABLE_SPEC.shell} innerClassName={TABLE_SPEC.tableScroll}>
        <table className={cn(TABLE_SPEC.table, TABLE_SPEC.minWidth)}>
          <thead className={cn('border-b border-edge', TABLE_SPEC.head)}>
            <tr>
              <th className={TABLE_SPEC.th}>Label</th>
              <th className={TABLE_SPEC.th}>Code</th>
              <th className={cn(TABLE_SPEC.th, 'w-24')}>Order</th>
              <th className={cn(TABLE_SPEC.th, 'w-24')}>Active</th>
              <th className={cn(TABLE_SPEC.th, 'w-32')} />
            </tr>
          </thead>
          <tbody className={TABLE_SPEC.tbody}>
            {filtered.map((o, oi) => {
              const d = drafts[o.id] ?? { label: o.label, sort_order: o.sort_order };
              const dirty = d.label !== o.label || d.sort_order !== o.sort_order;
              return (
                <tr key={o.id} {...staggerProps(oi)}>
                  <td className={TABLE_SPEC.td}>
                    <input name="option-label"
                      className={cn(inputCls, 'h-9')}
                      value={d.label}
                      onChange={(e) => setDrafts((prev) => ({ ...prev, [o.id]: { ...d, label: e.target.value } }))}
                    />
                  </td>
                  <td className={cn(TABLE_SPEC.td, 'font-mono text-xs text-muted')}>{o.code}</td>
                  <td className={TABLE_SPEC.td}>
                    <input name="option-sort-order"
                      className={cn(inputCls, 'h-9 w-16')}
                      type="number"
                      value={d.sort_order}
                      onChange={(e) => setDrafts((prev) => ({ ...prev, [o.id]: { ...d, sort_order: Number(e.target.value) } }))}
                    />
                  </td>
                  <td className={TABLE_SPEC.td}>
                    <button
                      type="button"
                      onClick={() => saveMut.mutate({ id: o.id, body: { active: !o.active } })}
                      className={cn(
                        'relative h-6 w-11 rounded-full transition-colors',
                        o.active ? 'bg-emerald-500/80' : 'bg-elevated2',
                      )}
                      aria-label={o.active ? 'Deactivate' : 'Activate'}
                    >
                      <span
                        className={cn(
                          'absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all',
                          o.active ? 'left-[22px]' : 'left-0.5',
                        )}
                      />
                    </button>
                  </td>
                  <td className={TABLE_SPEC.td}>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        onClick={() => saveMut.mutate({ id: o.id, body: d })}
                        disabled={!dirty || saveMut.isPending}
                        variant="ghost"
                        className="gap-1 px-2.5 text-xs font-medium text-accent hover:bg-accent/10"
                        leftIcon={<Save className="h-3.5 w-3.5" />}
                      >
                        Save
                      </Button>
                      {confirmDelete === o.id ? (
                        <Button
                          type="button"
                          onClick={() => {
                            delMut.mutate(o.id);
                            setConfirmDelete(null);
                          }}
                          variant="ghost"
                          className="gap-1 bg-red-500/15 px-2.5 text-xs font-medium text-red-400 hover:bg-red-500/25"
                        >
                          Sure?
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          onClick={() => {
                            setConfirmDelete(o.id);
                            window.setTimeout(() => setConfirmDelete((c) => (c === o.id ? null : c)), 3000);
                          }}
                          aria-label={`Delete ${o.label}`}
                          variant="ghost"
                          size="icon"
                          className="text-muted hover:bg-red-500/10 hover:text-red-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollX>
      )}

      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-edge p-3">
        <div>
          <label className={labelCls}>New label</label>
          <input name="new-label" className={cn(inputCls, 'w-48')} placeholder={NEW_LABEL_PLACEHOLDERS[family]} value={newRow.label} onChange={(e) => setNewRow({ ...newRow, label: e.target.value })} />
        </div>
        <div>
          <label className={labelCls}>Code</label>
          <input name="new-code" className={cn(inputCls, 'w-40 font-mono')} value={newRow.code} onChange={(e) => setNewRow({ ...newRow, code: e.target.value })} placeholder="UPPER_SNAKE" />
        </div>
        <div>
          <label className={labelCls}>Order</label>
          <input name="new-sort-order" className={cn(inputCls, 'w-16')} type="number" value={newRow.sort_order} onChange={(e) => setNewRow({ ...newRow, sort_order: Number(e.target.value) })} />
        </div>
        <Button
          type="button"
          disabled={!newRow.label.trim() || !newRow.code.trim() || createMut.isPending}
          loading={createMut.isPending}
          onClick={() => createMut.mutate()}
          variant="primary"
          leftIcon={!createMut.isPending ? <Plus className="h-4 w-4" /> : undefined}
        >
          Add option
        </Button>
        {createMut.isError && <p className="w-full text-xs text-red-400">{(createMut.error as Error).message}</p>}
      </div>
    </div>
  );
}


function TemplatesTab() {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [tt, setTt] = useState('INCIDENT');
  const [prio, setPrio] = useState('MEDIUM');
  const [desc, setDesc] = useState('');
  const [editing, setEditing] = useState<TicketTemplate | null>(null);
  // R3-FE-37 (#293): submit-time FieldError for Name (mirrors the sibling
  // Users/Vendors forms) instead of a silently disabled submit button.
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState('');
  // Small master data — intentionally unpaginated (backend stays array-bodied).
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => listTemplates() });

  // R3-FE-22 (#273): capture the submitted name/description as mutation
  // variables; onSuccess clears a field only when it still holds the
  // submitted text, so typing done during the in-flight save survives.
  const create = useMutation({
    mutationFn: (vars: { name: string; ticket_type: string; priority: string; description: string }) =>
      createTemplate({ name: vars.name, ticket_type: vars.ticket_type, priority: vars.priority, description: vars.description }),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['templates'] });
      setName((prev) => (prev === vars.name ? '' : prev));
      setDesc((prev) => (prev === vars.description ? '' : prev));
    },
  });
  const save = useMutation({
    mutationFn: (vars: { name: string; ticket_type: string; priority: string; description: string; active?: boolean }) =>
      updateTemplate(editing!.id, { name: vars.name, ticket_type: vars.ticket_type, priority: vars.priority, description: vars.description, active: vars.active }),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['templates'] });
      setEditing(null);
      setName((prev) => (prev === vars.name ? '' : prev));
      setDesc((prev) => (prev === vars.description ? '' : prev));
    },
  });
  const del = useMutation({
    mutationFn: (id: string) => deleteTemplate(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }),
  });
  const toggle = useMutation({
    mutationFn: (t: TicketTemplate) => updateTemplate(t.id, { active: !t.active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }),
  });

  const startEdit = (t: TicketTemplate) => { setEditing(t); setName(t.name); setTt(t.ticket_type); setPrio(t.priority); setDesc(t.description); setNameError(undefined); };

  const submitTemplate = () => {
    if (!name.trim()) { setNameError('Name is required'); document.getElementById('template-name')?.focus(); return; }
    if (create.isPending || save.isPending) return;
    (editing ? save.mutate({ name, ticket_type: tt, priority: prio, description: desc, active: editing.active }) : create.mutate({ name, ticket_type: tt, priority: prio, description: desc }));
  };

  const needle = search.trim().toLowerCase();
  const filteredTemplates = needle
    ? (templates.data ?? []).filter((t) =>
        [t.name, t.ticket_type, t.priority, t.description].some((v) => v?.toLowerCase().includes(needle)))
    : (templates.data ?? []);

  return (
    <div className="space-y-4">
      <MasterToolbar
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search templates by name or type…',
          label: 'Search templates',
        }}
        actions={(
          <Button
            type="button"
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => {
              setEditing(null); setName(''); setDesc(''); setNameError(undefined);
              document.getElementById('template-name')?.focus();
            }}
          >
            New template
          </Button>
        )}
      />
      <div className="rounded-xl glass-card p-4">
        <h2 className="text-sm font-semibold text-primary">{editing ? 'Edit template' : 'New template'}</h2>
        <p className="mt-0.5 text-xs text-muted">Standard intakes — requesters pick these in the New Ticket form.</p>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <div className="md:col-span-2">
            <label className={labelCls} htmlFor="template-name">Name *</label>
            <input name="template-name" id="template-name" className={inputCls} value={name} aria-required="true"
              {...errProps('template-name', nameError)}
              onChange={(e) => { setName(e.target.value); if (nameError) setNameError(undefined); }} placeholder="New-hire setup" />
            <FieldError id="template-name-error" error={nameError} />
          </div>
          <div>
            <label className={labelCls}>Type</label>
            <Select className="w-full" value={tt} onChange={(v) => setTt(v as string)}
              options={TICKET_TYPES.map((x) => ({ value: x, label: x.replace('_', ' ') }))} />
          </div>
          <div>
            <label className={labelCls}>Priority</label>
            <Select className="w-full" value={prio} onChange={(v) => setPrio(v as string)}
              options={['LOW', 'MEDIUM', 'HIGH', 'URGENT'].map((x) => ({ value: x, label: x }))} />
          </div>
        </div>
        <div className="mt-3">
          <label className={labelCls}>Prefill description</label>
          <textarea name="template-description" className={cn(inputCls, 'min-h-20 resize-y')} value={desc} onChange={(e) => setDesc(e.target.value)}
            placeholder="Steps/details the requester should provide…" />
        </div>
        <div className="mt-3 flex gap-2">
          <Button
            type="button"
            disabled={create.isPending || save.isPending}
            loading={create.isPending || save.isPending}
            onClick={submitTemplate}
            variant="primary"
            size="sm"
            leftIcon={!(create.isPending || save.isPending) ? <Save className="h-3.5 w-3.5" /> : undefined}
          >
            {editing ? 'Save changes' : 'Create template'}
          </Button>
          {editing && (
            <Button type="button" onClick={() => { setEditing(null); setName(''); setDesc(''); setNameError(undefined); }}
              variant="secondary" size="sm" className="border-edge text-muted">Cancel</Button>
          )}
        </div>
      </div>

      <div className="space-y-2">
        {templates.isError && (
          <LoadError title="Couldn't load templates" error={templates.error} onRetry={() => templates.refetch()} />
        )}
        {!templates.isError && (templates.data?.length ?? 0) > 0 && needle && filteredTemplates.length === 0 && (
          <EmptyState
            icon={ClipboardList}
            title="No templates match your search."
            description="Try a different name or type."
            action={(
              <Button type="button" variant="secondary" size="sm" onClick={() => setSearch('')}>
                Clear search
              </Button>
            )}
          />
        )}
        {filteredTemplates.map((t) => (
          <div key={t.id} className={cn('rounded-xl glass-card p-3.5', !t.active && 'opacity-60')}>
            <div className="flex flex-wrap items-center gap-2">
              <ClipboardList className="h-4 w-4 text-secondary" />
              <span className="text-sm font-semibold text-primary">{t.name}</span>
              <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-medium text-accent">{t.ticket_type}</span>
              <span className="rounded-full bg-elevated px-2 py-0.5 text-[10px] text-muted">{t.priority}</span>
              {!t.active && <span className="text-[10px] text-muted">inactive</span>}
              <div className="ml-auto flex items-center gap-1.5">
                <Button type="button" onClick={() => toggle.mutate(t)}
                  variant="secondary" size="sm" className="border-edge px-2 py-1 text-[11px]">
                  {t.active ? 'Deactivate' : 'Activate'}
                </Button>
                <Button type="button" onClick={() => startEdit(t)}
                  variant="ghost" size="sm" className="border border-edge px-2 py-1 text-accent">
                  <Pencil className="h-3 w-3" />
                </Button>
                <Button type="button" onClick={() => del.mutate(t.id)}
                  variant="ghost" size="sm" className="border border-edge px-2 py-1 text-red-400 hover:bg-red-500/10">
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
            </div>
            {t.description && <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-xs text-muted">{t.description}</p>}
            <p className="mt-1 text-[10px] text-muted">by {t.created_by_name ?? '—'}</p>
          </div>
        ))}
        {!templates.isError && templates.data?.length === 0 && (
          <EmptyState
            icon={ClipboardList}
            title="No templates yet"
            description="Create a template above to give requesters a guided starting point."
          />
        )}
      </div>
    </div>
  );
}

// ── Phase 2 (#39): Vendor master tab ────────────────────────────────────────

// Empty strings from the form must become null — the backend rejects "" for
// Option<NaiveDate> (422) and stores blank text otherwise.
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

function VendorsTab() {
  const qc = useQueryClient();
  const me = getCachedUser();
  const isAdmin = me?.role === 'ADMIN';
  // Small master data — intentionally unpaginated (backend stays array-bodied).
  const vendors = useQuery({ queryKey: ['vendors'], queryFn: () => listVendors() });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Vendor | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [coverageId, setCoverageId] = useState<string | null>(null);
  const [form, setForm] = useState<VendorInput>({ name: '', contact_name: '', contact_email: '', contact_phone: '', support_link: '', amc_expiry: '' });
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; contact_email?: string }>({});
  const [search, setSearch] = useState('');

  const save = useMutation({
    mutationFn: (v: { id?: string; input: VendorInput }) =>
      v.id ? updateVendor(v.id, normalizeVendor(v.input)) : createVendor(normalizeVendor(v.input)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['vendors'] });
      setOpen(false);
      setEditing(null);
      setForm({ name: '', contact_name: '', contact_email: '', contact_phone: '', support_link: '', amc_expiry: '' });
    },
    onError: (e: Error) => setError(e.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteVendor(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vendors'] }),
  });

  const amcBadge = (v: Vendor) => {
    if (!v.amc_expiry) return null;
    const days = Math.round((new Date(v.amc_expiry).getTime() - Date.now()) / 86400000);
    const cls = days < 0 ? 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30'
      : days <= 60 ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30'
      : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30';
    return <span className={`rounded-md border px-1.5 py-0.5 text-[11px] ${cls}`}>{days < 0 ? `AMC expired ${-days}d ago` : `AMC ${days}d`}</span>;
  };

  const startEdit = (v: Vendor) => {
    setEditing(v);
    setForm({ name: v.name, contact_name: v.contact_name ?? '', contact_email: v.contact_email ?? '', contact_phone: v.contact_phone ?? '', support_link: v.support_link ?? '', amc_expiry: v.amc_expiry ?? '' });
    setError('');
    setFieldErrors({});
    setOpen(true);
  };

  const needle = search.trim().toLowerCase();
  const filteredVendors = needle
    ? (vendors.data ?? []).filter((v) =>
        [v.name, v.contact_name, v.contact_email].some((f) => f?.toLowerCase().includes(needle)))
    : (vendors.data ?? []);

  return (
    <div className="space-y-4">
      <MasterToolbar
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search vendor, contact or email…',
          label: 'Search vendors',
        }}
        actions={(
          <Button onClick={() => { setEditing(null); setForm({ name: '', contact_name: '', contact_email: '', contact_phone: '', support_link: '', amc_expiry: '' }); setError(''); setFieldErrors({}); setOpen(true); }}
            variant="primary" size="sm" leftIcon={<Plus className="h-4 w-4" />}>
            Add vendor
          </Button>
        )}
      />
      <p className="text-xs text-muted">Vendor records + AMC dates — asset detail shows the vendor and its claim/repair log</p>

      <div className="space-y-2">
        {vendors.isError && (
          <LoadError title="Couldn't load vendors" error={vendors.error} onRetry={() => vendors.refetch()} />
        )}
        {!vendors.isLoading && !vendors.isError && (vendors.data?.length ?? 0) > 0 && needle && filteredVendors.length === 0 && (
          <EmptyState
            icon={Database}
            title="No vendors match your search."
            description="Try a different vendor, contact or email."
            action={(
              <Button type="button" variant="secondary" size="sm" onClick={() => setSearch('')}>
                Clear search
              </Button>
            )}
          />
        )}
        {filteredVendors.map((v) => (
          <div key={v.id} className="rounded-xl glass-card">
            <div className="flex flex-wrap items-center justify-between gap-3 p-3">
              <button className="min-w-0 basis-full text-left sm:flex-1 sm:basis-auto" onClick={() => setExpanded(expanded === v.id ? null : v.id)}>
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">{v.name}</span>
                  {amcBadge(v)}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-muted">
                  {[v.contact_name, v.contact_email, v.contact_phone].filter(Boolean).join(' · ') || 'no contact info'}
                </div>
              </button>
              <div className="flex w-full items-center justify-end gap-1 sm:w-auto">
                <Button onClick={() => setCoverageId(coverageId === v.id ? null : v.id)} variant="text" size="sm" className="shrink-0 px-1.5 text-[11px]" aria-expanded={coverageId === v.id} aria-label={`Coverage for ${v.name}`} title="Coverage">Coverage</Button>
                <Button onClick={() => startEdit(v)} variant="ghost" size="icon" className="p-2 text-muted hover:text-accent" title="Edit"><Pencil className="h-4 w-4" /></Button>
                {isAdmin && (
                  <DeleteButton onConfirm={() => remove.mutate(v.id)} label={v.name} />
                )}
              </div>
            </div>
            {coverageId === v.id && <VendorCoverage vendorId={v.id} variant="glass" />}
            {expanded === v.id && <VendorClaims vendorId={v.id} />}
          </div>
        ))}
        {!vendors.isLoading && !vendors.isError && (vendors.data?.length ?? 0) === 0 && (
          <EmptyState
            icon={Database}
            title="No vendors yet"
            description="Add your first vendor to track AMC dates and claim history."
          />
        )}
      </div>

      {open && (
        <Modal title={editing ? 'Edit vendor' : 'Add vendor'} onClose={() => setOpen(false)}>
          <form
            className="glass-refined space-y-3"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setError('');
              const errs: { name?: string; contact_email?: string } = {};
              if (!form.name.trim()) errs.name = 'Name is required';
              const contactEmail = (form.contact_email ?? '').trim();
              if (contactEmail && !EMAIL_RE.test(contactEmail)) errs.contact_email = 'Enter a valid email address';
              setFieldErrors(errs);
              if (errs.name) {
                document.getElementById('vendor-name')?.focus();
                return;
              }
              if (errs.contact_email) {
                document.getElementById('vendor-contact-email')?.focus();
                return;
              }
              save.mutate(editing ? { id: editing.id, input: form } : { input: form });
            }}
          >
            <div>
              <label className={labelCls} htmlFor="vendor-name">Name<span aria-hidden="true" className="text-red-400"> *</span></label>
              <input name="vendor-name"
                id="vendor-name"
                aria-required="true"
                value={form.name}
                onChange={(e) => {
                  setForm({ ...form, name: e.target.value });
                  if (fieldErrors.name) setFieldErrors((p) => ({ ...p, name: undefined }));
                }}
                className={inputCls}
                {...errProps('vendor-name', fieldErrors.name)}
              />
              <FieldError id="vendor-name-error" error={fieldErrors.name} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Contact name</label>
                <input name="contact-name" value={form.contact_name ?? ''} onChange={(e) => setForm({ ...form, contact_name: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls} htmlFor="vendor-contact-email">Contact email</label>
                <input name="contact-email"
                  id="vendor-contact-email"
                  type="email"
                  value={form.contact_email ?? ''}
                  onChange={(e) => {
                    setForm({ ...form, contact_email: e.target.value });
                    if (fieldErrors.contact_email) setFieldErrors((p) => ({ ...p, contact_email: undefined }));
                  }}
                  className={inputCls}
                  {...errProps('vendor-contact-email', fieldErrors.contact_email)}
                />
                <FieldError id="vendor-contact-email-error" error={fieldErrors.contact_email} />
              </div>
              <div>
                <label className={labelCls}>Contact phone</label>
                <input name="contact-phone" value={form.contact_phone ?? ''} onChange={(e) => setForm({ ...form, contact_phone: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Support link</label>
                <input name="support-link" value={form.support_link ?? ''} onChange={(e) => setForm({ ...form, support_link: e.target.value })} className={inputCls} />
              </div>
            </div>
            <div>
              <label className={labelCls}>AMC / renewal date</label>
              <DatePicker name="amc-expiry" ariaLabel="AMC / renewal date" value={form.amc_expiry ?? ''} onChange={(v) => setForm({ ...form, amc_expiry: v })} />
            </div>
            {error && <p className="text-xs text-red-400">{error}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" onClick={() => setOpen(false)} variant="secondary" size="sm">Cancel</Button>
              <Button type="submit" loading={save.isPending} variant="primary" size="sm">
                Save
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function VendorClaims({ vendorId }: { vendorId: string }) {
  const qc = useQueryClient();
  // Per-vendor claims — bounded small list, intentionally unpaginated.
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
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['claims', vendorId] });
      setAdding(false); setIssue(''); setOutcome(''); setReplacement(false); setIssueError('');
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteClaim(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['claims', vendorId] }),
  });

  return (
    <div className="border-t border-edge px-4 py-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-medium text-secondary">Claim / repair log</span>
        <Button onClick={() => setAdding(!adding)} variant="text" className="text-[11px]">{adding ? 'Cancel' : '+ Add claim'}</Button>
      </div>
      {adding && (
        <form className="mb-3 space-y-2 rounded-lg glass-dense p-3" noValidate onSubmit={(e) => {
          e.preventDefault();
          if (!issue.trim()) {
            setIssueError('Issue is required');
            document.getElementById('claim-issue')?.focus();
            return;
          }
          add.mutate();
        }}>
          <div>
            <textarea name="issue" id="claim-issue" aria-label="Issue" placeholder="Issue / fault (e.g. 'Power port dead — sent for RMA')" value={issue} onChange={(e) => { setIssue(e.target.value); if (issueError) setIssueError(''); }} className={cn(inputCls, 'min-h-[56px] resize-y')} rows={2} {...errProps('claim-issue', issueError || undefined)} />
            <FieldError id="claim-issue-error" error={issueError} />
          </div>
          <input name="outcome" placeholder="Outcome (optional — e.g. 'Motherboard replaced')" value={outcome} onChange={(e) => setOutcome(e.target.value)} className={inputCls} />
          <label className="flex items-center gap-2 text-xs text-secondary">
            <input name="replacement-unit" type="checkbox" checked={replacement} onChange={(e) => setReplacement(e.target.checked)} className="accent-accent" /> Replacement unit provided
          </label>
          {add.isError && (
            <p role="alert" className="text-xs text-red-400">{add.error instanceof Error ? add.error.message : 'Something went wrong while saving the claim.'}</p>
          )}
          <Button type="submit" loading={add.isPending} variant="primary" size="sm">{add.isPending ? 'Saving…' : 'Log claim'}</Button>
        </form>
      )}
      <div className="space-y-1.5">
        {claims.isError && (
          <LoadError title="Couldn't load claims" error={claims.error} onRetry={() => claims.refetch()} compact />
        )}
        {claims.data?.map((c) => (
          <div key={c.id} className="flex items-start justify-between gap-3 rounded-lg glass-dense px-3 py-2">
            <div className="min-w-0">
              <div className="text-xs">{c.issue}</div>
              <div className="mt-0.5 text-[11px] text-muted">
                {[c.asset_tag ?? c.asset_name, c.ticket_number, c.outcome].filter(Boolean).join(' · ') || '—'}
                {c.replacement && ' · replacement'}
              </div>
            </div>
            <Button onClick={() => remove.mutate(c.id)} variant="ghost" size="icon" className="shrink-0 p-1 text-muted hover:text-red-400" title="Delete claim"><Trash2 className="h-3.5 w-3.5" /></Button>
          </div>
        ))}
        {!claims.isError && (claims.data?.length ?? 0) === 0 && <p className="text-[11px] text-muted">No claims logged yet.</p>}
      </div>
    </div>
  );
}


// App-native two-step delete (no window.confirm — #77).
function DeleteButton({ onConfirm, label }: { onConfirm: () => void; label: string }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <Button onClick={() => setConfirming(true)} variant="text" className="ml-3 text-xs text-rose-400">Delete</Button>
    );
  }
  return (
    <span className="ml-3 inline-flex items-center gap-1.5 text-[11px]">
      <span className="text-muted">Delete “{label}”?</span>
      <Button onClick={() => { setConfirming(false); onConfirm(); }} variant="text" className="font-semibold text-rose-400">Yes</Button>
      <Button onClick={() => setConfirming(false)} variant="text">No</Button>
    </span>
  );
}

// ── #40 Locations tab ───────────────────────────────────────────────────────

interface LocationForm {
  site: string;
  building: string;
  floor: string;
  room: string;
}

const EMPTY_LOCATION: LocationForm = { site: '', building: '', floor: '', room: '' };

function fmtLocation(l: { site: string; building: string; floor: string; room: string }): string {
  return [l.site, l.building, l.floor, l.room].filter(Boolean).join(' / ');
}

function LocationsTab() {
  const [search, setSearch] = useState('');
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
    mutationFn: (v: { id?: string; input: LocationForm }) =>
      v.id ? updateLocation(v.id, v.input) : createLocation(v.input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['locations'] });
      setOpen(false);
      setEditing(null);
      setForm(EMPTY_LOCATION);
    },
    onError: (e: Error) => setError(e.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteLocation(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['locations'] });
      if (detail?.id) setDetail(null);
    },
    onError: (e: Error) => setError(e.message),
  });

  const rows = locations.data ?? [];
  return (
    <div className="space-y-3">
      <MasterToolbar
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search site / building / floor / room…',
          label: 'Search locations',
        }}
        actions={(
          <Button
            onClick={() => { setEditing(null); setForm(EMPTY_LOCATION); setError(''); setOpen(true); }}
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-4 w-4" />}
          >
            Add location
          </Button>
        )}
      />

      {/* #275: while the save modal is open its scrim covers this tab-level
          banner — the save error renders inside the modal (below) instead. */}
      {error && !open && <p role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-300">{error}</p>}

      {locations.isError ? (
        <LoadError title="Couldn't load locations" error={locations.error} onRetry={() => locations.refetch()} />
      ) : !locations.isLoading && rows.length === 0 && search.trim() ? (
        <EmptyState
          icon={MapPin}
          title="No locations match your search."
          description="Try a different site, building, floor or room."
          action={(
            <Button type="button" variant="secondary" size="sm" onClick={() => setSearch('')}>
              Clear search
            </Button>
          )}
        />
      ) : !locations.isLoading && rows.length === 0 ? (
        <EmptyState
          icon={MapPin}
          title="No locations yet"
          description="Add your first site, building, floor, or room to start tracking where assets live."
        />
      ) : (
      <ScrollX className={TABLE_SPEC.shell} innerClassName={cn(TABLE_SPEC.tableScroll, 'overflow-x-auto')}>
        <table className={cn(TABLE_SPEC.table, TABLE_SPEC.minWidth)}>
          <thead className={cn('border-b border-edge', TABLE_SPEC.head)}>
            <tr>
              <th className={TABLE_SPEC.th}>Location path</th>
              <th className={cn(TABLE_SPEC.th, 'text-right')}>Assets</th>
              <th className={cn(TABLE_SPEC.th, 'text-right')}>Actions</th>
            </tr>
          </thead>
          <tbody className={TABLE_SPEC.tbody}>
            {rows.map((l) => (
              <tr key={l.id} className="hover:bg-elevated">
                <td className={TABLE_SPEC.td}>
                  <button className="text-left hover:text-accent" onClick={() => setDetail(l)}>
                    {fmtLocation(l) || '—'}
                  </button>
                </td>
                <td className={cn(TABLE_SPEC.td, 'text-right tabular-nums text-secondary')}>{l.asset_count}</td>
                <td className={cn(TABLE_SPEC.td, 'text-right')}>
                  <Button
                    type="button"
                    onClick={() => { setEditing(l); setForm({ site: l.site, building: l.building, floor: l.floor, room: l.room }); setError(''); setOpen(true); }}
                    aria-label={`Edit ${fmtLocation(l) || 'location'}`}
                    title="Edit"
                    variant="ghost"
                    size="icon"
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <DeleteButton onConfirm={() => remove.mutate(l.id)} label={fmtLocation(l)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollX>
      )}

      {open && (
        <Modal title={editing ? 'Edit location' : 'Add location'} onClose={() => setOpen(false)}>
          <div className="glass-refined space-y-3 p-4">
            {/* #275: save failure surfaces inside its own modal, above the
                scrim level, as an accessible alert. */}
            {save.isError && (
              <p role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-300">
                {save.error instanceof Error ? save.error.message : error || 'Couldn’t save this location. Please try again.'}
              </p>
            )}
            {(['site', 'building', 'floor', 'room'] as const).map((k) => (
              <label key={k} className="block">
                <span className={labelCls}>{k}</span>
                <input name={k}
                  value={form[k]}
                  onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))}
                  placeholder={`e.g. ${k === 'site' ? 'Main Plant' : k === 'building' ? 'Factory A' : k === 'floor' ? 'Floor 2' : 'Server Room'}`}
                  autoFocus={k === 'site'}
                  className={inputCls}
                />
              </label>
            ))}
            <div className="flex justify-end gap-2 pt-2">
              <Button onClick={() => setOpen(false)} variant="secondary" size="sm">Cancel</Button>
              <Button
                onClick={() => save.mutate(editing ? { id: editing.id, input: form } : { input: form })}
                disabled={save.isPending || !form.site && !form.building && !form.floor && !form.room}
                loading={save.isPending}
                variant="primary"
                size="sm"
              >
                {editing ? 'Save' : 'Create'}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {detail && (
        <Modal title={fmtLocation(detail) || 'Location'} onClose={() => setDetail(null)}>
          <div className="glass-refined space-y-3 p-4">
            <p className="text-xs text-secondary">{detail.asset_count} asset{detail.asset_count === 1 ? '' : 's'} at this location</p>
            <div className="max-h-80 space-y-1 overflow-y-auto">
              {detailAssets.isError && (
                <LoadError title="Couldn't load location assets" error={detailAssets.error} onRetry={() => detailAssets.refetch()} compact />
              )}
              {detailAssets.data?.map((a) => (
                <div key={a.id} className="flex items-center justify-between rounded-lg glass-dense px-3 py-2 text-xs">
                  <span className="font-mono">{a.asset_tag}</span>
                  <span className="truncate px-2 text-secondary">{a.name}</span>
                  <AssetStatusBadge status={a.status} />
                </div>
              ))}
              {detailAssets.isLoading && <p className="text-xs text-muted">Loading…</p>}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
