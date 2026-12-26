import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RolesManager from './RolesManager';
import * as api from '@/api/client';
import type { Role } from '@/api/types';

// RTL auto-cleanup is off in this repo — clean up explicitly.
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getRoles: vi.fn(),
    createRole: vi.fn(),
    updateRole: vi.fn(),
    deleteRole: vi.fn(),
  };
});

const ROLES: Role[] = [
  { code: 'ADMIN', name: 'Administrator', description: 'Built-in admin', tier: 'admin', is_system: true, active: true, user_count: 2 },
  { code: 'OPS_LEAD', name: 'Ops Lead', description: 'Ops staff', tier: 'staff', is_system: false, active: true, user_count: 3 },
  { code: 'AUDITOR', name: 'Auditor', description: '', tier: 'requester', is_system: false, active: false, user_count: 0 },
];

beforeEach(() => {
  vi.mocked(api.getRoles).mockResolvedValue(ROLES);
  vi.mocked(api.createRole).mockResolvedValue(ROLES[1]);
  vi.mocked(api.updateRole).mockResolvedValue(ROLES[1]);
  vi.mocked(api.deleteRole).mockResolvedValue(undefined);
});

function renderManager(props: { variant?: 'glass' | 'calm' | 'console' | 'neu'; readOnly?: boolean } = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RolesManager {...props} />
    </QueryClientProvider>,
  );
}

describe('RolesManager list', () => {
  it('renders roles with tier badges, user counts and built-in badge', async () => {
    renderManager();
    expect(await screen.findByText('OPS_LEAD')).toBeInTheDocument();
    expect(screen.getByText('Ops Lead')).toBeInTheDocument();
    expect(screen.getByLabelText('Tier: staff')).toHaveTextContent('staff');
    expect(screen.getByLabelText('Tier: admin')).toHaveTextContent('admin');
    expect(screen.getByLabelText('Built-in role')).toHaveTextContent('Built-in');
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getAllByText('Inactive').length).toBeGreaterThan(0);
  });

  it('built-in row has no delete button; custom row does', async () => {
    renderManager();
    await screen.findByText('OPS_LEAD');
    expect(screen.queryByRole('button', { name: 'Delete role ADMIN' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete role OPS_LEAD' })).toBeInTheDocument();
  });

  it('readOnly hides mutation buttons', async () => {
    renderManager({ readOnly: true });
    await screen.findByText('OPS_LEAD');
    expect(screen.queryByRole('button', { name: /new role/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit role/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete role/i })).not.toBeInTheDocument();
  });

  it('shows an error panel with Retry when loading fails', async () => {
    vi.mocked(api.getRoles).mockRejectedValueOnce(new Error('roles unavailable'));
    renderManager();
    expect(await screen.findByText(/couldn't load roles/i)).toBeInTheDocument();
    expect(screen.getByText(/roles unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('OPS_LEAD')).toBeInTheDocument();
  });
});

describe('RolesManager create/edit', () => {
  it('create posts the typed body (code uppercased) and closes', async () => {
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: /new role/i }));
    const code = screen.getByLabelText(/code/i);
    fireEvent.change(code, { target: { value: 'field_tech' } });
    expect((code as HTMLInputElement).value).toBe('FIELD_TECH');
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Field Tech' } });
    fireEvent.click(screen.getByRole('button', { name: /create role/i }));
    await waitFor(() => {
      expect(api.createRole).toHaveBeenCalledWith({
        code: 'FIELD_TECH',
        name: 'Field Tech',
        description: '',
        tier: 'requester',
      });
    });
  });

  it('edit sends PATCH with name/tier/active for a custom role', async () => {
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit role OPS_LEAD' }));
    const name = await screen.findByLabelText(/name/i);
    fireEvent.change(name, { target: { value: 'Operations Lead' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => {
      expect(api.updateRole).toHaveBeenCalledWith('OPS_LEAD', {
        name: 'Operations Lead',
        description: 'Ops staff',
        tier: 'staff',
        active: true,
      });
    });
  });

  it('built-in edit locks code and tier and shows the built-in note', async () => {
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit role ADMIN' }));
    expect(await screen.findByText(/built-in role/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/code/i)).toBeDisabled();
    expect(screen.getByRole('button', { name: /tier/i })).toBeDisabled();
  });

  it('surfaces a 409 message inline instead of swallowing it', async () => {
    vi.mocked(api.createRole).mockRejectedValueOnce(new Error('role already exists'));
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: /new role/i }));
    fireEvent.change(screen.getByLabelText(/code/i), { target: { value: 'OPS_LEAD' } });
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Dupe' } });
    fireEvent.click(screen.getByRole('button', { name: /create role/i }));
    expect(await screen.findByText('role already exists')).toBeInTheDocument();
  });
});

describe('RolesManager delete', () => {
  it('delete shows an in-app confirm, then calls DELETE — never window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete role OPS_LEAD' }));
    expect(screen.getByRole('alertdialog', { name: /delete role OPS_LEAD/i })).toBeInTheDocument();
    expect(api.deleteRole).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /confirm delete/i }));
    await waitFor(() => {
      expect(api.deleteRole).toHaveBeenCalledWith('OPS_LEAD');
      // TanStack v5 passes a second mutation-context arg to mutationFn.
      expect(vi.mocked(api.deleteRole).mock.calls[0][0]).toBe('OPS_LEAD');
    });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('surfaces the role-in-use 409 inline after confirming delete', async () => {
    vi.mocked(api.deleteRole).mockRejectedValueOnce(new Error('role is assigned to 3 users — reassign them first'));
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete role OPS_LEAD' }));
    fireEvent.click(screen.getByRole('button', { name: /confirm delete/i }));
    expect(await screen.findByText(/role is assigned to 3 users/)).toBeInTheDocument();
  });
});

describe('RolesManager neu variant', () => {
  it('renders neu table chrome (not glass) and opens the form in a NeuModal', async () => {
    renderManager({ variant: 'neu' });
    expect(await screen.findByText('OPS_LEAD')).toBeInTheDocument();

    const table = screen.getByText('OPS_LEAD').closest('table');
    expect(table).toHaveClass('neu-tbl');
    expect(table?.closest('.neu-tblwrap')).not.toBeNull();
    expect(table?.closest('.neu-tblscroll')).not.toBeNull();
    expect(screen.getByLabelText('Tier: staff')).toHaveClass('neu-pill', 'neutral');
    expect(document.querySelector('.liquid-glass-subcard')).toBeNull();
    expect(document.querySelector('.neu-skel')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /new role/i }));
    const dialog = await screen.findByRole('dialog', { name: 'New role' });
    expect(dialog).toHaveClass('neu-modal');
    expect(dialog.closest('.modal-panel')).toBeNull();
    expect(document.querySelector('.neu-modal')).not.toBeNull();
  });

  it('uses the neu alert chrome for a delete confirm', async () => {
    renderManager({ variant: 'neu' });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete role OPS_LEAD' }));
    const confirm = screen.getByRole('alertdialog', { name: /delete role OPS_LEAD/i });
    expect(confirm).toHaveClass('neu-alert');
  });
});
