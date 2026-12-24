import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { forgotPassword, resetPassword } from '@/api/client';
import { errProps } from '@/components/FieldError';
import { Button } from '@/components/Button';

/**
 * Console password flow — behaviour parity with views/PasswordFlow.tsx +
 * the Calm counterpart:
 *  - /forgot-password: request a reset link (always "check your inbox")
 *  - /reset-password?token=...: set a new password (single-use, 30 min)
 * Same fields, submit-time inline validation with focus-first-invalid,
 * trimmed email, expired-link mapping, password cleared on success/unmount,
 * pending freeze on every field, and the 1800ms redirect to /login. The
 * shared Button primary resolves to the console amber under
 * data-family="console".
 */
export default function ConsolePasswordFlow() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [done, setDone] = useState(false);

  if (token) return <ConsoleResetForm token={token} onDone={() => setDone(true)} done={done} />;
  return <ConsoleForgotForm onDone={() => setDone(true)} done={done} />;
}

/** Pre-auth shell: dark panel card centered on the console background. */
function ConsoleAuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="con-root con-authshell">
      <div className="con-authwrap">{children}</div>
    </div>
  );
}

function ConsoleForgotForm({ onDone, done }: { onDone: () => void; done: boolean }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (e: string) => forgotPassword(e),
    onSuccess: onDone,
  });
  const pending = mutation.isPending;

  if (done) {
    return (
      <ConsoleAuthShell>
        <div className="con-panel con-authcard con-authcenter">
          <p className="con-auth-title">Check your notifications</p>
          <p className="con-auth-sub">
            If an account exists for <span className="con-auth-emphasis">{email}</span>, a
            reset link is now in your in-app notifications (and will be emailed once SMTP is
            configured).
          </p>
          <Link to="/login" className="con-btn primary con-auth-cta">
            Back to sign in
          </Link>
        </div>
      </ConsoleAuthShell>
    );
  }

  return (
    <ConsoleAuthShell>
      <div className="con-panel con-authcard">
        <h1 className="con-auth-title">Reset your password</h1>
        <p className="con-auth-sub">
          Enter your ITMS email and we&apos;ll send you a reset link (valid 30 minutes).
        </p>
        <form
          className="con-authform"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            // FORM-02: submit-time inline validation — never a silent no-op.
            const v = email.trim();
            if (!v) {
              setError('Email is required');
              document.getElementById('con-forgot-email')?.focus();
              return;
            }
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
              setError('Enter a valid email address');
              document.getElementById('con-forgot-email')?.focus();
              return;
            }
            setError('');
            mutation.mutate(v);
          }}
        >
          <label className="con-field" htmlFor="con-forgot-email">
            <span>
              Email <span aria-hidden="true">*</span>
            </span>
            <input
              id="con-forgot-email"
              name="email"
              type="email"
              autoComplete="email"
              aria-required="true"
              {...errProps('con-forgot-email', error)}
              className="con-input"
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
              <span id="con-forgot-email-error" role="alert" className="con-fielderr">
                {error}
              </span>
            )}
          </label>
          <Button type="submit" loading={pending} variant="primary" size="lg" fullWidth>
            Send reset link
          </Button>
          {mutation.isError && (
            <p role="alert" className="con-fielderr">
              Something went wrong — please try again.
            </p>
          )}
        </form>
        <Link to="/login" className="con-auth-link">
          ← Back to sign in
        </Link>
      </div>
    </ConsoleAuthShell>
  );
}

function ConsoleResetForm({ token, onDone, done }: { token: string; onDone: () => void; done: boolean }) {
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
      <ConsoleAuthShell>
        <div className="con-panel con-authcard con-authcenter">
          <p className="con-auth-title">Password updated</p>
          <p className="con-auth-sub">Signing you in shortly…</p>
        </div>
      </ConsoleAuthShell>
    );
  }

  return (
    <ConsoleAuthShell>
      <div className="con-panel con-authcard">
        <h1 className="con-auth-title">Set a new password</h1>
        <p className="con-auth-sub">At least 12 characters. Link valid 30 minutes.</p>
        <form
          className="con-authform"
          onSubmit={(e) => {
            e.preventDefault();
            // FORM-02: submit-time inline validation with focus-first-invalid.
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
              document.getElementById('con-reset-pw')?.focus();
              return;
            }
            if (errs.pw2) {
              document.getElementById('con-reset-pw2')?.focus();
              return;
            }
            setErr('');
            mutation.mutate(pw);
          }}
        >
          <label className="con-field" htmlFor="con-reset-pw">
            <span>
              New password <span aria-hidden="true">*</span>
            </span>
            <input
              id="con-reset-pw"
              name="new-password"
              type="password"
              autoComplete="new-password"
              aria-required="true"
              {...errProps('con-reset-pw', errors.pw)}
              className="con-input"
              value={pw}
              disabled={pending}
              onChange={(e) => {
                setPw(e.target.value);
                if (errors.pw) setErrors((er) => ({ ...er, pw: undefined }));
              }}
              autoFocus
            />
            {errors.pw && (
              <span id="con-reset-pw-error" role="alert" className="con-fielderr">
                {errors.pw}
              </span>
            )}
          </label>
          <label className="con-field" htmlFor="con-reset-pw2">
            <span>
              Confirm new password <span aria-hidden="true">*</span>
            </span>
            <input
              id="con-reset-pw2"
              name="new-password-confirm"
              type="password"
              autoComplete="new-password"
              aria-required="true"
              {...errProps('con-reset-pw2', errors.pw2)}
              className="con-input"
              value={pw2}
              disabled={pending}
              onChange={(e) => {
                setPw2(e.target.value);
                if (errors.pw2) setErrors((er) => ({ ...er, pw2: undefined }));
              }}
            />
            {errors.pw2 && (
              <span id="con-reset-pw2-error" role="alert" className="con-fielderr">
                {errors.pw2}
              </span>
            )}
          </label>
          {err && (
            <p role="alert" className="con-fielderr">
              {err}
            </p>
          )}
          <Button type="submit" loading={pending} variant="primary" size="lg" fullWidth>
            Update password
          </Button>
        </form>
      </div>
    </ConsoleAuthShell>
  );
}
