import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { cn, inputCls, labelCls } from '@/lib/utils';
import { Button } from '@/components/Button';
import Select from '@/components/Select';
import Modal from '@/components/Modal';
import { CalmModal } from '@/calm/CalmDialog';
import { ConsoleModal } from '@/console/ConsoleDialog';
import { NeuModal } from '@/neu/NeuDialog';
import { OpusModal } from '@/opus/OpusDialog';
import { createRole, deleteRole, getRoles, updateRole } from '@/api/client';
import MasterToolbar from '@/components/MasterToolbar';
import type { Role, RoleTier } from '@/api/types';

/**
 * Shared role master (GET/POST/PATCH/DELETE /api/v1/roles) for every design
 * family — Masters renders this in glass, Calm, Console, Neu and Opus instead of
 * triplicating the UI. `variant` only swaps the shell classes / dialog
 * primitive; the form, validation and contract are identical everywhere.
 * Mutations are admin-only server-side (`require_admin`); Masters itself is
 * admin-gated, and `readOnly` exists for any non-admin embedding.
 */
export type RolesManagerVariant = 'glass' | 'calm' | 'console' | 'neu' | 'opus';

const TIER_HELP: Record<RoleTier, string> = {
  admin: 'Full access — can manage users, roles and all master data.',
  staff: 'Can work tickets and assets, but cannot manage users or roles.',
  requester: 'Can raise and track their own requests; no staff tools.',
};

const TIER_OPTIONS: { value: RoleTier; label: string }[] = [
  { value: 'admin', label: 'Admin' },
  { value: 'staff', label: 'Staff' },
  { value: 'requester', label: 'Requester' },
];

const CODE_RE = /^[A-Z][A-Z0-9_]{1,29}$/;

const VARIANT_CLS: Record<
  RolesManagerVariant,
  { wrap: string; table: string; th: string; td: string; pill: string; alert: string; err: string }
> = {
  glass: {
    wrap: 'rounded-xl glass-card liquid-glass-subcard',
    table: 'w-full text-sm',
    th: 'px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-secondary',
    td: 'px-3 py-2 align-top',
    pill: 'inline-block whitespace-nowrap rounded-full border border-edge2/40 bg-elevated/10 px-2 py-0.5 text-[11px] font-medium text-secondary',
    alert: 'rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-400',
    err: 'mt-1 text-xs text-red-700 dark:text-red-400',
  },
  calm: {
    wrap: 'overflow-x-auto',
    table: 'calm-tbl',
    th: '',
    td: '',
    pill: 'calm-pill neutral',
    alert: 'calm-alert',
    err: 'calm-fielderr',
  },
  console: {
    wrap: 'overflow-x-auto',
    table: 'con-tbl',
    th: '',
    td: '',
    pill: 'con-pill neutral',
    alert: 'con-alert',
    err: 'con-fielderr',
  },
  neu: {
    wrap: 'neu-tblwrap',
    table: 'neu-tbl',
    th: '',
    td: '',
    pill: 'neu-pill neutral',
    alert: 'neu-alert',
    err: 'neu-fielderr',
  },
  opus: {
    wrap: 'op-mst-tblwrap',
    table: 'op-mst-tbl',
    th: '',
    td: '',
    pill: 'op-mst-pill neutral',
    alert: 'op-mst-alert',
    err: 'op-mst-fielderr',
  },
};

function RoleDialog({
  variant,
  title,
  pending,
  onClose,
  children,
}: {
  variant: RolesManagerVariant;
  title: string;
  pending: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  if (variant === 'calm') {
    return (
      <CalmModal label={title} onClose={onClose} pending={pending}>
        {children}
      </CalmModal>
    );
  }
  if (variant === 'console') {
    return (
      <ConsoleModal label={title} onClose={onClose} pending={pending}>
        {children}
      </ConsoleModal>
    );
  }
  if (variant === 'neu') {
    return (
      <NeuModal label={title} onClose={onClose} pending={pending}>
        {children}
      </NeuModal>
    );
  }
  if (variant === 'opus') {
    return (
      <OpusModal label={title} onClose={onClose} pending={pending}>
        {children}
      </OpusModal>
    );
  }
  return (
    <Modal title={title} onClose={onClose} preventClose={pending}>
      {children}
    </Modal>
  );
}

interface RoleForm {
  code: string;
  name: string;
  description: string;
  tier: RoleTier;
  active: boolean;
}

const EMPTY_FORM: RoleForm = { code: '', name: '', description: '', tier: 'requester', active: true };

export default function RolesManager({
  variant = 'glass',
  readOnly = false,
}: {
  variant?: RolesManagerVariant;
  readOnly?: boolean;
}) {
  const qc = useQueryClient();
  const cls = VARIANT_CLS[variant];
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Role | null>(null);
  const [form, setForm] = useState<RoleForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ code?: string; name?: string }>({});
  const [confirmDelete, setConfirmDelete] = useState<Role | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const roles = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const roleList = roles.data ?? [];

  const saveMutation = useMutation({
    mutationFn: () =>
      editing
        ? updateRole(editing.code, {
            name: form.name.trim(),
            description: form.description.trim(),
            // Built-in roles keep their tier/active server-side too; omitting
            // them here keeps the payload honest about what the UI allows.
            ...(editing.is_system ? {} : { tier: form.tier, active: form.active }),
          })
        : createRole({
            code: form.code.trim().toUpperCase(),
            name: form.name.trim(),
            description: form.description.trim(),
            tier: form.tier,
          }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['roles'] });
      setFormOpen(false);
      setEditing(null);
      setFormError(null);
    },
    onError: (e: Error) => setFormError(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (code: string) => deleteRole(code),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['roles'] });
      setConfirmDelete(null);
      setDeleteError(null);
    },
    onError: (e: Error) => {
      // Surface the backend 409 (built-in / role in use) inline — never swallow it.
      setDeleteError(e.message);
      setConfirmDelete(null);
    },
  });

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFieldErrors({});
    setFormOpen(true);
  };
  const openEdit = (r: Role) => {
    setEditing(r);
    setForm({
      code: r.code,
      name: r.name,
      description: r.description ?? '',
      tier: r.tier,
      active: r.active,
    });
    setFormError(null);
    setFieldErrors({});
    setFormOpen(true);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const errs: { code?: string; name?: string } = {};
    if (!editing && !CODE_RE.test(form.code.trim().toUpperCase())) {
      errs.code = 'Code must be UPPER_SNAKE, 2–30 chars, starting with a letter';
    }
    if (!form.name.trim()) errs.name = 'Name is required';
    setFieldErrors(errs);
    if (errs.code || errs.name) {
      document.getElementById(errs.code ? 'role-code' : 'role-name')?.focus();
      return;
    }
    saveMutation.mutate();
  };

  const saving = saveMutation.isPending;

  const needle = search.trim().toLowerCase();
  const filteredRoles = needle
    ? roleList.filter((r) =>
        [r.code, r.name, r.description, r.tier].some((f) => f?.toLowerCase().includes(needle)))
    : roleList;

  return (
    <div className="space-y-4">
      <MasterToolbar
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search roles by code or name…',
          label: 'Search roles',
        }}
        actions={
          !readOnly ? (
            <Button type="button" variant="primary" size="sm" onClick={openCreate} leftIcon={<Plus className="h-4 w-4" />}>
              New role
            </Button>
          ) : undefined
        }
      />
      <p className="text-sm text-secondary">
        Roles and what each tier can do. Changes apply to the next request from every user with that role.
      </p>

      {deleteError && (
        <div role="alert" className={cls.alert}>
          {deleteError}
        </div>
      )}

      {confirmDelete && (
        <div role="alertdialog" aria-label={`Delete role ${confirmDelete.code}?`} className={cn(cls.alert, 'space-y-2')}>
          <p>
            Delete role <strong>{confirmDelete.code}</strong> ({confirmDelete.name})? This cannot be undone.
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="danger"
              size="sm"
              loading={deleteMutation.isPending}
              disabled={deleteMutation.isPending}
              onClick={() => {
                setDeleteError(null);
                deleteMutation.mutate(confirmDelete.code);
              }}
            >
              Confirm delete
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={deleteMutation.isPending}
              onClick={() => setConfirmDelete(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {roles.isLoading ? (
        <div role="status" aria-label="Loading roles" className="space-y-2 py-6">
          <span className="sr-only">Loading roles…</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-8 animate-pulse rounded-lg bg-elevated/60" aria-hidden="true" />
          ))}
        </div>
      ) : roles.isError ? (
        <div role="alert" className={cn(cls.alert, 'text-center')}>
          <p className="font-semibold">Couldn't load roles</p>
          <p className="mt-1 text-xs">{roles.error instanceof Error ? roles.error.message : 'Something went wrong while fetching roles.'}</p>
          <Button type="button" variant="secondary" size="sm" className="mt-4" onClick={() => void roles.refetch()}>
            Retry
          </Button>
        </div>
      ) : roleList.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-sm font-medium text-primary">No roles yet</p>
          <p className="mt-1 text-xs text-muted">Create the first role to control who can do what.</p>
          {!readOnly && (
            <Button type="button" variant="primary" size="sm" className="mt-4" onClick={openCreate} leftIcon={<Plus className="h-4 w-4" />}>
              New role
            </Button>
          )}
        </div>
      ) : needle && filteredRoles.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-sm font-medium text-primary">No roles match your search.</p>
          <p className="mt-1 text-xs text-muted">Try a different code or name.</p>
          <Button type="button" variant="secondary" size="sm" className="mt-4" onClick={() => setSearch('')}>
            Clear search
          </Button>
        </div>
      ) : (
        <div className={cls.wrap}>
          <div className={variant === 'neu' ? 'neu-tblscroll' : 'overflow-x-auto'}>
          <table className={cls.table}>
            <thead>
              <tr>
                <th scope="col" className={cls.th}>Code</th>
                <th scope="col" className={cls.th}>Name</th>
                <th scope="col" className={cn(cls.th, variant === 'glass' && 'hidden sm:table-cell')}>Tier</th>
                <th scope="col" className={cn(cls.th, variant === 'glass' && 'hidden md:table-cell')}>Description</th>
                <th scope="col" className={cn(cls.th, variant === 'glass' && 'hidden md:table-cell')}>Users</th>
                <th scope="col" className={cn(cls.th, variant === 'glass' && 'hidden sm:table-cell')}>Status</th>
                {!readOnly && <th scope="col" className={cls.th}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {filteredRoles.map((r) => (
                <tr key={r.code}>
                  <td className={cn(cls.td, 'font-medium text-primary')}>
                    {r.code}
                    {r.is_system && (
                      <span className={cn(cls.pill, 'ml-2 max-sm:ml-0 max-sm:mt-0.5 max-sm:block max-sm:w-fit')} aria-label="Built-in role">
                        Built-in
                      </span>
                    )}
                  </td>
                  <td className={cn(cls.td, 'text-primary')}>{r.name}</td>
                  <td className={cn(cls.td, variant === 'glass' && 'hidden sm:table-cell')}>
                    <span className={cls.pill} aria-label={`Tier: ${r.tier}`}>
                      {r.tier}
                    </span>
                  </td>
                  <td className={cn(cls.td, variant === 'glass' && 'hidden md:table-cell', 'text-secondary')}>{r.description || '—'}</td>
                  <td className={cn(cls.td, variant === 'glass' && 'hidden md:table-cell', 'text-secondary')}>{r.user_count}</td>
                  <td className={cn(cls.td, variant === 'glass' && 'hidden sm:table-cell')}>
                    <span className={cn('inline-flex items-center gap-1.5 text-xs', r.active ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted')}>
                      <span className={cn('h-1.5 w-1.5 rounded-full', r.active ? 'bg-emerald-500' : 'bg-elevated2')} aria-hidden="true" />
                      {r.active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  {!readOnly && (
                    <td className={cls.td}>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit role ${r.code}`}
                          title={`Edit ${r.code}`}
                          onClick={() => openEdit(r)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        {!r.is_system && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`Delete role ${r.code}`}
                            title={`Delete ${r.code}`}
                            disabled={deleteMutation.isPending}
                            onClick={() => {
                              setDeleteError(null);
                              setConfirmDelete(r);
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {formOpen && (
        <RoleDialog
          variant={variant}
          title={editing ? `Edit role ${editing.code}` : 'New role'}
          pending={saving}
          onClose={() => {
            setFormOpen(false);
            setEditing(null);
          }}
        >
          <form className="space-y-4" noValidate onSubmit={onSubmit}>
            {editing?.is_system && (
              <p className={cn(cls.alert, 'text-xs')}>
                Built-in role — the code, tier and active state cannot be changed.
              </p>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={labelCls} htmlFor="role-code">
                  Code{!editing && <span aria-hidden="true" className="text-red-400"> *</span>}
                </label>
                <input
                  id="role-code"
                  name="role-code"
                  className={inputCls}
                  value={form.code}
                  disabled={!!editing || saving}
                  aria-invalid={fieldErrors.code ? true : undefined}
                  aria-describedby={fieldErrors.code ? 'role-code-error' : undefined}
                  onChange={(e) =>
                    setForm({ ...form, code: e.target.value.toUpperCase() })
                  }
                />
                {fieldErrors.code && (
                  <p id="role-code-error" role="alert" className={cls.err}>
                    {fieldErrors.code}
                  </p>
                )}
                {!editing && <p className="mt-1 text-xs text-muted">UPPER_SNAKE, 2–30 characters, starts with a letter.</p>}
              </div>
              <div>
                <label className={labelCls} htmlFor="role-name">
                  Name<span aria-hidden="true" className="text-red-400"> *</span>
                </label>
                <input
                  id="role-name"
                  name="role-name"
                  className={inputCls}
                  value={form.name}
                  disabled={saving}
                  aria-required="true"
                  aria-invalid={fieldErrors.name ? true : undefined}
                  aria-describedby={fieldErrors.name ? 'role-name-error' : undefined}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
                {fieldErrors.name && (
                  <p id="role-name-error" role="alert" className={cls.err}>
                    {fieldErrors.name}
                  </p>
                )}
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls} htmlFor="role-description">
                  Description
                </label>
                <input
                  id="role-description"
                  name="role-description"
                  className={inputCls}
                  value={form.description}
                  disabled={saving}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
              </div>
              <div>
                <label className={labelCls} id="role-tier-label">
                  Tier
                </label>
                <Select
                  ariaLabel="Tier"
                  className="w-full"
                  value={form.tier}
                  disabled={!!editing?.is_system || saving}
                  onChange={(v) => setForm({ ...form, tier: v as RoleTier })}
                  options={TIER_OPTIONS}
                />
                <p className="mt-1 text-xs text-muted">{TIER_HELP[form.tier]}</p>
              </div>
              {editing && !editing.is_system && (
                <div>
                  <span className={labelCls} id="role-active-label">
                    Active
                  </span>
                  <label className="flex h-10 items-center gap-2 text-sm text-primary">
                    <input
                      type="checkbox"
                      name="role-active"
                      checked={form.active}
                      disabled={saving}
                      onChange={(e) => setForm({ ...form, active: e.target.checked })}
                    />
                    Active — users can be assigned this role
                  </label>
                </div>
              )}
            </div>
            {formError && (
              <p role="alert" className={cls.err}>
                {formError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" disabled={saving} onClick={() => setFormOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={saving} disabled={saving}>
                {editing ? 'Save changes' : 'Create role'}
              </Button>
            </div>
          </form>
        </RoleDialog>
      )}
    </div>
  );
}
