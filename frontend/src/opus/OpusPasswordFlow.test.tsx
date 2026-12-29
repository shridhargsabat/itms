import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OpusPasswordFlow from './OpusPasswordFlow';
import * as api from '@/api/client';
import { setMotionMode } from '@/motion/testing';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  setMotionMode('off');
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
        <OpusPasswordFlow />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('OpusPasswordFlow forgot-password (glass parity)', () => {
  it('renders the Opus auth card with a labelled email field and back link', async () => {
    const { container } = renderAt('/forgot-password');
    expect(screen.getByRole('heading', { name: 'Reset your password' })).toBeInTheDocument();
    expect(await screen.findByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to sign in/i })).toHaveAttribute('href', '/login');
    expect(container.querySelector('.op-authcard')).not.toBeNull();
    expect(container.querySelector('.glass-card')).toBeNull();
  });

  it('empty submit shows an inline alert, focuses the field, and never calls the API', async () => {
    renderAt('/forgot-password');
    fireEvent.click(await screen.findByRole('button', { name: /send reset link/i }));

    expect(await screen.findByText('Email is required')).toHaveRole('alert');
    expect(api.forgotPassword).not.toHaveBeenCalled();
    expect(document.getElementById('opus-forgot-email')).toHaveFocus();
    expect(screen.getByLabelText(/email/i)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/email/i)).toHaveAttribute('aria-describedby', 'opus-forgot-email-error');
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
    expect(input).toBeDisabled();
    expect(screen.getByRole('button', { name: /send reset link/i })).toBeDisabled();
  });

  it('success swaps to the check-your-notifications panel naming the email (no existence leak)', async () => {
    vi.mocked(api.forgotPassword).mockResolvedValue({ ok: true });
    renderAt('/forgot-password');
    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'priya@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByText('Check your notifications')).toBeInTheDocument();
    // C9: success carries the shared drawn tick beside the text.
    expect(document.querySelector('svg[data-mo-check]')).not.toBeNull();
    expect(screen.getByText('priya@example.com')).toBeInTheDocument();
    expect(screen.getByText(/If an account exists for/)).toBeInTheDocument();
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

describe('OpusPasswordFlow reset-password (glass parity)', () => {
  it('empty submit shows per-field errors and focuses the first field', async () => {
    renderAt('/reset-password?token=tok123');
    fireEvent.click(await screen.findByRole('button', { name: /update password/i }));

    expect(await screen.findByText('New password is required')).toHaveRole('alert');
    expect(screen.getByText('Please confirm your new password.')).toBeInTheDocument();
    expect(api.resetPassword).not.toHaveBeenCalled();
    expect(document.getElementById('opus-reset-pw')).toHaveFocus();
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
    // C9: success carries the shared drawn tick beside the text.
    expect(document.querySelector('svg[data-mo-check]')).not.toBeNull();
    expect(screen.getByText('Signing you in shortly…')).toBeInTheDocument();
  });

  it('redirects to /login after 1800ms on success', async () => {
    vi.mocked(api.resetPassword).mockResolvedValue({ ok: true });
    vi.useFakeTimers();
    try {
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={['/reset-password?token=tok123']}>
            <Routes>
              <Route path="/reset-password" element={<OpusPasswordFlow />} />
              <Route path="/login" element={<div>loginpage</div>} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      fireEvent.change(screen.getByLabelText(/^new password/i), { target: { value: 'password1234' } });
      fireEvent.change(screen.getByLabelText(/confirm new password/i), { target: { value: 'password1234' } });
      fireEvent.click(screen.getByRole('button', { name: /update password/i }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('Password updated')).toBeInTheDocument();
      expect(screen.queryByText('loginpage')).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1800);
      });
      expect(screen.getByText('loginpage')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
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

describe('OpusPasswordFlow motion (C9)', () => {
  it('reduced mode renders the card statically (data-mo-state=static) with all fields present', async () => {
    setMotionMode('reduced');
    const { container } = renderAt('/forgot-password');
    expect(await screen.findByLabelText(/email/i)).toBeInTheDocument();
    const reveal = container.querySelector('[data-mo-reveal]');
    expect(reveal).not.toBeNull();
    expect(reveal).toHaveAttribute('data-mo-state', 'static');
    expect(screen.getByRole('heading', { name: 'Reset your password' })).toBeInTheDocument();
  });

  it('full mode marks the card reveal pending until the shared observer fires', async () => {
    setMotionMode('full');
    // Never-firing observer: the card sits at the fade floor, still in the
    // DOM with its fields findable (content never depends on the animation).
    const OriginalIO = window.IntersectionObserver;
    window.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    } as unknown as typeof IntersectionObserver;
    try {
      const { container } = renderAt('/reset-password?token=tok123');
      expect(await screen.findByLabelText(/^new password/i)).toBeInTheDocument();
      const reveal = container.querySelector('[data-mo-reveal]');
      expect(reveal).not.toBeNull();
      expect(reveal!).toHaveAttribute('data-mo-state', 'pending');
      expect(reveal!.className).toContain('op-authcard');
    } finally {
      window.IntersectionObserver = OriginalIO;
    }
  });
});
