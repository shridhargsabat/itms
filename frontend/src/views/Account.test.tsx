import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Account from './Account';
import * as api from '@/api/client';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    changePassword: vi.fn(),
    getRoles: vi.fn(),
  };
});

beforeEach(() => {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-1', email: 'emp@itms.local', name: 'Emp', role: 'EMPLOYEE', department: 'IT' }),
  );
  vi.mocked(api.getRoles).mockResolvedValue([
    { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
    { code: 'AGENT', name: 'IT Support Engineer', description: '', tier: 'staff', is_system: true, active: true, user_count: 2 },
    { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', is_system: true, active: true, user_count: 3 },
  ]);
});

function setRoleUser(role: string) {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-1', email: 'agent@itms.local', name: 'Agent', role, department: 'IT' }),
  );
}

function renderAccount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><Account /></MemoryRouter>
    </QueryClientProvider>,
  );
}

function setInput(id: string, value: string) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing input #${id}`);
  fireEvent.change(el, { target: { value } });
}

describe('Account role display name', () => {
  it('links to the full changelog from the What\'s new card', () => {
    renderAccount();
    const link = screen.getByRole('link', { name: 'View full changelog' });
    expect(link.getAttribute('href')).toBe('/changelog');
  });

  it('shows the API role name (IT Support Engineer) for an AGENT user, not the raw code', async () => {
    setRoleUser('AGENT');
    renderAccount();
    expect(await screen.findByText('IT Support Engineer')).toBeInTheDocument();
    expect(screen.queryByText('AGENT')).not.toBeInTheDocument();
  });

  it('falls back to the built-in label while the roles query is still loading', () => {
    vi.mocked(api.getRoles).mockImplementation(() => new Promise(() => {}));
    setRoleUser('AGENT');
    renderAccount();
    expect(screen.getByText('IT Support Engineer')).toBeInTheDocument();
    expect(screen.queryByText('AGENT')).not.toBeInTheDocument();
  });
});

describe('Account submit validation (FORM-02)', () => {
  it('empty submit shows per-field inline errors, blocks changePassword, and focuses the first field', async () => {
    renderAccount();
    fireEvent.click(await screen.findByRole('button', { name: /^change password$/i }));

    expect(await screen.findByText('Current password is required')).toHaveRole('alert');
    expect(screen.getByText('New password is required')).toBeInTheDocument();
    expect(screen.getByText('Please confirm your new password.')).toBeInTheDocument();
    expect(api.changePassword).not.toHaveBeenCalled();
    expect(document.getElementById('account-current')).toHaveFocus();
  });

  it('short new password shows a length error and focuses the new-password field', async () => {
    renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    setInput('account-current', 'oldpassword');
    setInput('account-new', 'short');
    setInput('account-confirm', 'short');
    fireEvent.click(screen.getByRole('button', { name: /^change password$/i }));

    expect(await screen.findByText('Password must be at least 12 characters.')).toBeInTheDocument();
    expect(api.changePassword).not.toHaveBeenCalled();
    expect(document.getElementById('account-new')).toHaveFocus();
  });

  it('confirm mismatch renders as a live FieldError alert while typing', async () => {
    renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    setInput('account-new', 'password1234');
    setInput('account-confirm', 'password12');

    expect(await screen.findByText('Passwords do not match.')).toHaveRole('alert');
    expect(api.changePassword).not.toHaveBeenCalled();
  });

  it('valid submit sends current and new passwords via changePassword', async () => {
    vi.mocked(api.changePassword).mockResolvedValue({ ok: true });
    renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    setInput('account-current', 'oldpassword');
    setInput('account-new', 'password1234');
    setInput('account-confirm', 'password1234');
    fireEvent.click(screen.getByRole('button', { name: /^change password$/i }));

    await waitFor(() => expect(api.changePassword).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.changePassword).mock.calls[0][0]).toEqual({
      current_password: 'oldpassword',
      new_password: 'password1234',
    });
  });
});
