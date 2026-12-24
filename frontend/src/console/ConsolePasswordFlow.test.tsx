import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ConsolePasswordFlow from './ConsolePasswordFlow';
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
    forgotPassword: vi.fn(),
    resetPassword: vi.fn(),
  };
});

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <ConsolePasswordFlow />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ConsolePasswordFlow forgot-password (glass parity)', () => {
  it('renders the dark console card with a labelled email field and back link', async () => {
    const { container } = renderAt('/forgot-password');
    expect(screen.getByRole('heading', { name: 'Reset your password' })).toBeInTheDocument();
    expect(await screen.findByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to sign in/i })).toHaveAttribute('href', '/login');
    expect(container.querySelector('.con-panel.con-authcard')).not.toBeNull();
    expect(container.querySelector('.glass-card')).toBeNull();
  });

  it('empty submit shows an inline alert, focuses the field, and never calls the API', async () => {
    renderAt('/forgot-password');
    fireEvent.click(await screen.findByRole('button', { name: /send reset link/i }));

    expect(await screen.findByText('Email is required')).toHaveRole('alert');
    expect(api.forgotPassword).not.toHaveBeenCalled();
    expect(document.getElementById('con-forgot-email')).toHaveFocus();
    expect(screen.getByLabelText(/email/i)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/email/i)).toHaveAttribute('aria-describedby', 'con-forgot-email-error');
  });

  it('invalid email shows a format error', async () => {
    renderAt('/forgot-password');
    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'not-an-email' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(api.forgotPassword).not.toHaveBeenCalled();
  });

  it('valid submit sends the trimmed email and freezes inputs while pending', async () => {
    vi.mocked(api.forgotPassword).mockReturnValue(new Promise(() => {}));
    renderAt('/forgot-password');
    const input = await screen.findByLabelText(/email/i);
    fireEvent.change(input, { target: { value: '  priya@example.com ' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    await waitFor(() => expect(api.forgotPassword).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.forgotPassword).mock.calls[0][0]).toBe('priya@example.com');
    // Pending freeze: the field (and submit, via Button loading) lock.
    expect(input).toBeDisabled();
    expect(screen.getByRole('button', { name: /send reset link/i })).toBeDisabled();
  });

  it('success swaps to the check-your-notifications panel naming the email', async () => {
    vi.mocked(api.forgotPassword).mockResolvedValue({ ok: true });
    renderAt('/forgot-password');
    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'priya@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByText('Check your notifications')).toBeInTheDocument();
    expect(screen.getByText('priya@example.com')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to sign in/i })).toHaveAttribute('href', '/login');
  });

  it('a failed request renders an inline role="alert", not a dialog', async () => {
    vi.mocked(api.forgotPassword).mockRejectedValue(new Error('network down'));
    renderAt('/forgot-password');
    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'priya@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByText('Something went wrong — please try again.')).toHaveRole('alert');
    expect(screen.queryByRole('button', { name: /send reset link/i })).toBeInTheDocument();
  });
});

describe('ConsolePasswordFlow reset-password (glass parity)', () => {
  it('empty submit shows per-field errors and focuses the first field', async () => {
    renderAt('/reset-password?token=tok123');
    fireEvent.click(await screen.findByRole('button', { name: /update password/i }));

    expect(await screen.findByText('New password is required')).toHaveRole('alert');
    expect(screen.getByText('Please confirm your new password.')).toBeInTheDocument();
    expect(api.resetPassword).not.toHaveBeenCalled();
    expect(document.getElementById('con-reset-pw')).toHaveFocus();
  });

  it('short and mismatched passwords show inline errors', async () => {
    renderAt('/reset-password?token=tok123');
    fireEvent.change(await screen.findByLabelText(/^new password/i), { target: { value: 'short' } });
    fireEvent.change(screen.getByLabelText(/confirm new password/i), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByText('Password must be at least 12 characters.')).toBeInTheDocument();
    expect(api.resetPassword).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/^new password/i), { target: { value: 'password1234' } });
    fireEvent.change(screen.getByLabelText(/confirm new password/i), { target: { value: 'password1245' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByText('Passwords do not match.')).toBeInTheDocument();
    expect(api.resetPassword).not.toHaveBeenCalled();
  });

  it('valid submit sends token and new password, then shows the updated panel', async () => {
    vi.mocked(api.resetPassword).mockResolvedValue({ ok: true });
    renderAt('/reset-password?token=tok123');
    fireEvent.change(await screen.findByLabelText(/^new password/i), { target: { value: 'password1234' } });
    fireEvent.change(screen.getByLabelText(/confirm new password/i), { target: { value: 'password1234' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));

    await waitFor(() => expect(api.resetPassword).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.resetPassword).mock.calls[0][0]).toEqual({
      token: 'tok123',
      new_password: 'password1234',
    });
    expect(await screen.findByText('Password updated')).toBeInTheDocument();
    expect(screen.getByText('Signing you in shortly…')).toBeInTheDocument();
  });

  it('an expired token surfaces the friendly expired-link alert', async () => {
    vi.mocked(api.resetPassword).mockRejectedValue(new Error('token expired'));
    renderAt('/reset-password?token=tok123');
    fireEvent.change(await screen.findByLabelText(/^new password/i), { target: { value: 'password1234' } });
    fireEvent.change(screen.getByLabelText(/confirm new password/i), { target: { value: 'password1234' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));

    expect(await screen.findByText('This reset link has expired or already been used.')).toHaveRole('alert');
  });

  it('freezes both password fields while the reset is pending', async () => {
    vi.mocked(api.resetPassword).mockReturnValue(new Promise(() => {}));
    renderAt('/reset-password?token=tok123');
    const pw = await screen.findByLabelText(/^new password/i);
    const pw2 = screen.getByLabelText(/confirm new password/i);
    fireEvent.change(pw, { target: { value: 'password1234' } });
    fireEvent.change(pw2, { target: { value: 'password1234' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));

    await waitFor(() => expect(api.resetPassword).toHaveBeenCalledTimes(1));
    expect(pw).toBeDisabled();
    expect(pw2).toBeDisabled();
    expect(screen.getByRole('button', { name: /update password/i })).toBeDisabled();
  });
});
