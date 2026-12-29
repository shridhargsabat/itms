import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusAccount from './OpusAccount';
import * as api from '@/api/client';
import { setMotionMode } from '@/motion/testing';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  setMotionMode('off');
});

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, changePassword: vi.fn(), getRoles: vi.fn() };
});

beforeEach(() => {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-1', email: 'emp@itms.local', name: 'Emp Name', role: 'EMPLOYEE', department: 'IT' }),
  );
  vi.mocked(api.getRoles).mockResolvedValue([
    { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', is_system: true, active: true, user_count: 3 },
  ]);
});

function renderAccount() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><OpusAccount /></MemoryRouter>
    </QueryClientProvider>,
  );
}

function setInput(id: string, value: string) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing input #${id}`);
  fireEvent.change(el, { target: { value } });
}

describe('OpusAccount', () => {
  it('links to the full changelog from the What\'s new panel', () => {
    renderAccount();
    const link = screen.getByRole('link', { name: 'View full changelog' });
    expect(link.getAttribute('href')).toBe('/changelog');
  });

  it('shows the cached profile with the role display name and per-field errors with focus-first-invalid on empty submit', async () => {
    renderAccount();
    expect(screen.getByText('Emp Name')).toBeTruthy();
    expect(screen.getByText('emp@itms.local')).toBeTruthy();
    expect(await screen.findByText('Employee')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /^change password$/i }));
    expect(await screen.findByText('Current password is required')).toBeTruthy();
    expect(screen.getByText('New password is required')).toBeTruthy();
    expect(screen.getByText('Please confirm your new password.')).toBeTruthy();
    expect(api.changePassword).not.toHaveBeenCalled();
    expect(document.getElementById('opus-account-current')).toHaveFocus();
  });

  it('short new password shows the at-least-12 copy and focuses that field', async () => {
    renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    setInput('opus-account-current', 'oldpassword');
    setInput('opus-account-new', 'short');
    setInput('opus-account-confirm', 'short');
    fireEvent.click(screen.getByRole('button', { name: /^change password$/i }));
    expect(await screen.findByText('Password must be at least 12 characters.')).toBeTruthy();
    expect(document.getElementById('opus-account-new')).toHaveFocus();
    expect(api.changePassword).not.toHaveBeenCalled();
  });

  it('confirm mismatch is a live alert while typing', async () => {
    renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    setInput('opus-account-new', 'password1234');
    setInput('opus-account-confirm', 'password12');
    expect(await screen.findByText('Passwords do not match.')).toBeTruthy();
    expect(screen.getByText('Passwords do not match.').getAttribute('role')).toBe('alert');
  });

  it('valid submit calls changePassword with the glass payload, confirms inline, and clears fields', async () => {
    vi.mocked(api.changePassword).mockResolvedValue({ ok: true });
    renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    setInput('opus-account-current', 'oldpassword');
    setInput('opus-account-new', 'password1234');
    setInput('opus-account-confirm', 'password1234');
    fireEvent.click(screen.getByRole('button', { name: /^change password$/i }));
    await waitFor(() => expect(api.changePassword).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.changePassword).mock.calls[0][0]).toEqual({
      current_password: 'oldpassword',
      new_password: 'password1234',
    });
    expect(await screen.findByText('Password updated.')).toBeTruthy();
    // C9: the saved status carries the shared drawn tick beside the text.
    expect(screen.getByText('Password updated.').querySelector('svg[data-mo-check]')).not.toBeNull();
    expect((document.getElementById('opus-account-new') as HTMLInputElement).value).toBe('');
    expect((document.getElementById('opus-account-current') as HTMLInputElement).value).toBe('');
  });

  it('server 422 surfaces inline as role=alert inside the form', async () => {
    vi.mocked(api.changePassword).mockRejectedValue(new Error('Current password is incorrect'));
    renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    setInput('opus-account-current', 'wrong');
    setInput('opus-account-new', 'password1234');
    setInput('opus-account-confirm', 'password1234');
    fireEvent.click(screen.getByRole('button', { name: /^change password$/i }));
    const alert = await screen.findByText('Current password is incorrect');
    expect(alert.getAttribute('role')).toBe('alert');
  });

  it('inputs and eye toggles freeze while the save is pending', async () => {
    vi.mocked(api.changePassword).mockReturnValue(new Promise(() => {}));
    renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    setInput('opus-account-current', 'oldpassword');
    setInput('opus-account-new', 'password1234');
    setInput('opus-account-confirm', 'password1234');
    fireEvent.click(screen.getByRole('button', { name: /^change password$/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^changing/i })).toBeTruthy());
    expect((document.getElementById('opus-account-current') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('opus-account-new') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('opus-account-confirm') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Show new password' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Show current password' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Show confirmed password' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('eye toggle flips type without losing the value', async () => {
    renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    setInput('opus-account-new', 'password1234');
    fireEvent.click(screen.getByRole('button', { name: 'Show new password' }));
    const input = document.getElementById('opus-account-new') as HTMLInputElement;
    expect(input.type).toBe('text');
    expect(input.value).toBe('password1234');
  });
});

describe('OpusAccount motion (C9)', () => {
  it('full mode cascades header -> profile -> whats-new -> form (stagger indexes 0..3)', async () => {
    setMotionMode('full');
    const { container } = renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    const items = container.querySelectorAll('[data-mo-item]');
    expect(items.length).toBe(4);
    const indexes = [...items].map((el) => (el as HTMLElement).style.getPropertyValue('--mo-i'));
    expect(indexes).toEqual(['0', '1', '2', '3']);
  });

  it('reduced mode renders all panels statically with no stagger items', async () => {
    setMotionMode('reduced');
    const { container } = renderAccount();
    await screen.findByRole('button', { name: /^change password$/i });
    expect(container.querySelectorAll('[data-mo-item]').length).toBe(0);
    expect(screen.getByText('Emp Name')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View full changelog' })).toBeTruthy();
  });
});
