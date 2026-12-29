import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { forgotPassword, resetPassword } from '@/api/client';
import { errProps } from '@/components/FieldError';
import { Button } from '@/components/Button';
import { Reveal } from '@/motion';
import { AnimatedCheck } from './ui';

/**
 * Opus password flow — behaviour parity with views/PasswordFlow.tsx (via the
 * Calm port): /forgot-password always shows the check-your-inbox panel (no
 * account-existence leak); /reset-password?token=... sets a new password
 * (≥12 chars, single-use, 30 min). Submit-time inline validation with
 * focus-first-invalid, trimmed email, expired-link mapping, passwords
 * cleared on success/unmount, and the 1800ms redirect to /login.
 * Presentation is Opus only; the shared Button resolves via --t-* tokens.
 * Motion (C9): the card reveals via the shared Reveal (static in reduced/
 * off), and each success panel carries the shared drawn tick
 * (AnimatedCheck) alongside its text. Errors keep their role="alert".
 */
export default function OpusPasswordFlow() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [done, setDone] = useState(false);

  if (token) return <OpusResetForm token={token} onDone={() => setDone(true)} done={done} />;
  return <OpusForgotForm onDone={() => setDone(true)} done={done} />;
}

/** Pre-auth shell: card centred on the Opus peach/warm field (no OpusShell). */
function OpusAuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="op-root op-authshell">
      <div className="op-authwrap">{children}</div>
    </div>
  );
}

function OpusForgotForm({ onDone, done }: { onDone: () => void; done: boolean }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (e: string) => forgotPassword(e),
    onSuccess: onDone,
  });
  const pending = mutation.isPending;

  if (done) {
    return (
      <OpusAuthShell>
        <Reveal className="op-authcard op-authcenter">
          <AnimatedCheck />
          <p className="op-auth-title">Check your notifications</p>
          <p className="op-auth-sub">
            If an account exists for <span className="op-auth-emphasis">{email}</span>, a
            reset link is now in your in-app notifications (and will be emailed once SMTP is
            configured).
          </p>
          <Link to="/login" className="op-btn primary op-auth-cta">
            Back to sign in
          </Link>
        </Reveal>
      </OpusAuthShell>
    );
  }

  return (
    <OpusAuthShell>
      <Reveal className="op-authcard">
        <h1 className="op-auth-title">Reset your password</h1>
        <p className="op-auth-sub">
          Enter your ITMS email and we&apos;ll send you a reset link (valid 30 minutes).
        </p>
        <form
          className="op-authform"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const v = email.trim();
            if (!v) {
              setError('Email is required');
              document.getElementById('opus-forgot-email')?.focus();
              return;
            }
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
              setError('Enter a valid email address');
              document.getElementById('opus-forgot-email')?.focus();
              return;
            }
            setError('');
            mutation.mutate(v);
          }}
        >
          <label className="op-authfield" htmlFor="opus-forgot-email">
            <span>
              Email <span aria-hidden="true">*</span>
            </span>
            <input
              id="opus-forgot-email"
              name="email"
              type="email"
              autoComplete="email"
              aria-required="true"
              {...errProps('opus-forgot-email', error)}
              className="op-authinput"
              value={email}
              disabled={pending}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError('');
              }}
              placeholder="you@company.com"
              autoFocus
            />
            {error && (
              <span id="opus-forgot-email-error" role="alert" className="op-fielderr">
                {error}
              </span>
            )}
          </label>
          <Button type="submit" loading={pending} variant="primary" size="lg" fullWidth className="op-auth-submit">
            Send reset link
          </Button>
          {mutation.isError && (
            <p role="alert" className="op-fielderr">
              Something went wrong — please try again.
            </p>
          )}
        </form>
        <Link to="/login" className="op-auth-link">
          ← Back to sign in
        </Link>
      </Reveal>
    </OpusAuthShell>
  );
}

function OpusResetForm({ token, onDone, done }: { token: string; onDone: () => void; done: boolean }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [errors, setErrors] = useState<{ pw?: string; pw2?: string }>({});
  const navigate = useNavigate();
  // Wave 2-C: never leave the new password in memory — cleared on success
  // and on unmount.
  useEffect(() => () => { setPw(''); setPw2(''); }, []);
  const mutation = useMutation({
    mutationFn: (p: string) => resetPassword({ token, new_password: p }),
    onSuccess: () => {
      setPw('');
      setPw2('');
      onDone();
      setTimeout(() => navigate('/login'), 1800);
    },
    onError: (e: unknown) => {
      const msg = (e as { message?: string })?.message || 'Reset failed';
      setErr(msg.includes('expired') ? 'This reset link has expired or already been used.' : msg);
    },
  });
  const pending = mutation.isPending;

  if (done) {
    return (
      <OpusAuthShell>
        <Reveal className="op-authcard op-authcenter">
          <AnimatedCheck />
          <p className="op-auth-title">Password updated</p>
          <p className="op-auth-sub">Signing you in shortly…</p>
        </Reveal>
      </OpusAuthShell>
    );
  }

  return (
    <OpusAuthShell>
      <Reveal className="op-authcard">
        <h1 className="op-auth-title">Set a new password</h1>
        <p className="op-auth-sub">At least 12 characters. Link valid 30 minutes.</p>
        <form
          className="op-authform"
          onSubmit={(e) => {
            e.preventDefault();
            const errs: { pw?: string; pw2?: string } = {};
            if (!pw) {
              errs.pw = 'New password is required';
            } else if (pw.length < 12) {
              errs.pw = 'Password must be at least 12 characters.';
            }
            if (!pw2) {
              errs.pw2 = 'Please confirm your new password.';
            } else if (pw !== pw2) {
              errs.pw2 = 'Passwords do not match.';
            }
            setErrors(errs);
            if (errs.pw) {
              document.getElementById('opus-reset-pw')?.focus();
              return;
            }
            if (errs.pw2) {
              document.getElementById('opus-reset-pw2')?.focus();
              return;
            }
            setErr('');
            mutation.mutate(pw);
          }}
        >
          <label className="op-authfield" htmlFor="opus-reset-pw">
            <span>
              New password <span aria-hidden="true">*</span>
            </span>
            <input
              id="opus-reset-pw"
              name="new-password"
              type="password"
              autoComplete="new-password"
              aria-required="true"
              {...errProps('opus-reset-pw', errors.pw)}
              className="op-authinput"
              value={pw}
              disabled={pending}
              onChange={(e) => {
                setPw(e.target.value);
                if (errors.pw) setErrors((er) => ({ ...er, pw: undefined }));
              }}
              autoFocus
            />
            {errors.pw && (
              <span id="opus-reset-pw-error" role="alert" className="op-fielderr">
                {errors.pw}
              </span>
            )}
          </label>
          <label className="op-authfield" htmlFor="opus-reset-pw2">
            <span>
              Confirm new password <span aria-hidden="true">*</span>
            </span>
            <input
              id="opus-reset-pw2"
              name="new-password-confirm"
              type="password"
              autoComplete="new-password"
              aria-required="true"
              {...errProps('opus-reset-pw2', errors.pw2)}
              className="op-authinput"
              value={pw2}
              disabled={pending}
              onChange={(e) => {
                setPw2(e.target.value);
                if (errors.pw2) setErrors((er) => ({ ...er, pw2: undefined }));
              }}
            />
            {errors.pw2 && (
              <span id="opus-reset-pw2-error" role="alert" className="op-fielderr">
                {errors.pw2}
              </span>
            )}
          </label>
          {err && (
            <p role="alert" className="op-fielderr">
              {err}
            </p>
          )}
          <Button type="submit" loading={pending} variant="primary" size="lg" fullWidth className="op-auth-submit">
            Update password
          </Button>
        </form>
      </Reveal>
    </OpusAuthShell>
  );
}
