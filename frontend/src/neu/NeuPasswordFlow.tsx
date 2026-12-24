import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { forgotPassword, resetPassword } from '@/api/client';
import { errProps } from '@/components/FieldError';
import { Button } from '@/components/Button';

/**
 * Neu password flow — behaviour parity with views/PasswordFlow.tsx:
 *  - /forgot-password: request a reset link (always "check your inbox")
 *  - /reset-password?token=...: set a new password (single-use, 30 min)
 * Same fields, submit-time inline validation with focus-first-invalid,
 * trimmed email, expired-link mapping, password cleared on success/unmount,
 * and the 1800ms redirect to /login. Presentation is neu only; the
 * shared Button primary resolves to the neu accent under data-family="neu".
 */
export default function NeuPasswordFlow() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [done, setDone] = useState(false);

  if (token) return <NeuResetForm token={token} onDone={() => setDone(true)} done={done} />;
  return <NeuForgotForm onDone={() => setDone(true)} done={done} />;
}

/** Pre-auth shell: ruled card centered on the neu surface background. */
function NeuAuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="neu-root neu-authshell">
      <div className="neu-authwrap">{children}</div>
    </div>
  );
}

function NeuForgotForm({ onDone, done }: { onDone: () => void; done: boolean }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (e: string) => forgotPassword(e),
    onSuccess: onDone,
  });
  const pending = mutation.isPending;

  if (done) {
    return (
      <NeuAuthShell>
        <div className="neu-panel neu-authcard neu-authcenter">
          <p className="neu-auth-title">Check your notifications</p>
          <p className="neu-auth-sub">
            If an account exists for <span className="neu-auth-emphasis">{email}</span>, a
            reset link is now in your in-app notifications (and will be emailed once SMTP is
            configured).
          </p>
          <Link to="/login" className="neu-btn primary neu-auth-cta">
            Back to sign in
          </Link>
        </div>
      </NeuAuthShell>
    );
  }

  return (
    <NeuAuthShell>
      <div className="neu-panel neu-authcard">
        <h1 className="neu-auth-title">Reset your password</h1>
        <p className="neu-auth-sub">
          Enter your ITMS email and we&apos;ll send you a reset link (valid 30 minutes).
        </p>
        <form
          className="neu-authform"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            // FORM-02: submit-time inline validation — never a silent no-op.
            const v = email.trim();
            if (!v) {
              setError('Email is required');
              document.getElementById('neu-forgot-email')?.focus();
              return;
            }
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
              setError('Enter a valid email address');
              document.getElementById('neu-forgot-email')?.focus();
              return;
            }
            setError('');
            mutation.mutate(v);
          }}
        >
          <label className="neu-field" htmlFor="neu-forgot-email">
            <span>
              Email <span aria-hidden="true">*</span>
            </span>
            <input
              id="neu-forgot-email"
              name="email"
              type="email"
              autoComplete="email"
              aria-required="true"
              {...errProps('neu-forgot-email', error)}
              className="neu-input"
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
              <span id="neu-forgot-email-error" role="alert" className="neu-fielderr">
                {error}
              </span>
            )}
          </label>
          <Button type="submit" loading={pending} variant="primary" size="lg" fullWidth>
            Send reset link
          </Button>
          {mutation.isError && (
            <p role="alert" className="neu-fielderr">
              Something went wrong — please try again.
            </p>
          )}
        </form>
        <Link to="/login" className="neu-auth-link">
          ← Back to sign in
        </Link>
      </div>
    </NeuAuthShell>
  );
}

function NeuResetForm({ token, onDone, done }: { token: string; onDone: () => void; done: boolean }) {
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
      <NeuAuthShell>
        <div className="neu-panel neu-authcard neu-authcenter">
          <p className="neu-auth-title">Password updated</p>
          <p className="neu-auth-sub">Signing you in shortly…</p>
        </div>
      </NeuAuthShell>
    );
  }

  return (
    <NeuAuthShell>
      <div className="neu-panel neu-authcard">
        <h1 className="neu-auth-title">Set a new password</h1>
        <p className="neu-auth-sub">At least 12 characters. Link valid 30 minutes.</p>
        <form
          className="neu-authform"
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
              document.getElementById('neu-reset-pw')?.focus();
              return;
            }
            if (errs.pw2) {
              document.getElementById('neu-reset-pw2')?.focus();
              return;
            }
            setErr('');
            mutation.mutate(pw);
          }}
        >
          <label className="neu-field" htmlFor="neu-reset-pw">
            <span>
              New password <span aria-hidden="true">*</span>
            </span>
            <input
              id="neu-reset-pw"
              name="new-password"
              type="password"
              autoComplete="new-password"
              aria-required="true"
              {...errProps('neu-reset-pw', errors.pw)}
              className="neu-input"
              value={pw}
              disabled={pending}
              onChange={(e) => {
                setPw(e.target.value);
                if (errors.pw) setErrors((er) => ({ ...er, pw: undefined }));
              }}
              autoFocus
            />
            {errors.pw && (
              <span id="neu-reset-pw-error" role="alert" className="neu-fielderr">
                {errors.pw}
              </span>
            )}
          </label>
          <label className="neu-field" htmlFor="neu-reset-pw2">
            <span>
              Confirm new password <span aria-hidden="true">*</span>
            </span>
            <input
              id="neu-reset-pw2"
              name="new-password-confirm"
              type="password"
              autoComplete="new-password"
              aria-required="true"
              {...errProps('neu-reset-pw2', errors.pw2)}
              className="neu-input"
              value={pw2}
              disabled={pending}
              onChange={(e) => {
                setPw2(e.target.value);
                if (errors.pw2) setErrors((er) => ({ ...er, pw2: undefined }));
              }}
            />
            {errors.pw2 && (
              <span id="neu-reset-pw2-error" role="alert" className="neu-fielderr">
                {errors.pw2}
              </span>
            )}
          </label>
          {err && (
            <p role="alert" className="neu-fielderr">
              {err}
            </p>
          )}
          <Button type="submit" loading={pending} variant="primary" size="lg" fullWidth>
            Update password
          </Button>
        </form>
      </div>
    </NeuAuthShell>
  );
}
