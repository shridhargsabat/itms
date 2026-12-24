import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { forgotPassword, resetPassword } from '@/api/client';
import { errProps } from '@/components/FieldError';
import { Button } from '@/components/Button';

/**
 * Calm password flow — behaviour parity with views/PasswordFlow.tsx:
 *  - /forgot-password: request a reset link (always "check your inbox")
 *  - /reset-password?token=...: set a new password (single-use, 30 min)
 * Same fields, submit-time inline validation with focus-first-invalid,
 * trimmed email, expired-link mapping, password cleared on success/unmount,
 * and the 1800ms redirect to /login. Presentation is Calm-paper only; the
 * shared Button primary resolves to the Calm teal under data-family="calm".
 */
export default function CalmPasswordFlow() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [done, setDone] = useState(false);

  if (token) return <CalmResetForm token={token} onDone={() => setDone(true)} done={done} />;
  return <CalmForgotForm onDone={() => setDone(true)} done={done} />;
}

/** Pre-auth Paper shell: ruled card centered on the Calm paper background. */
function CalmAuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="calm-root calm-authshell">
      <div className="calm-authwrap">{children}</div>
    </div>
  );
}

function CalmForgotForm({ onDone, done }: { onDone: () => void; done: boolean }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (e: string) => forgotPassword(e),
    onSuccess: onDone,
  });
  const pending = mutation.isPending;

  if (done) {
    return (
      <CalmAuthShell>
        <div className="calm-panel calm-authcard calm-authcenter">
          <p className="calm-auth-title">Check your notifications</p>
          <p className="calm-auth-sub">
            If an account exists for <span className="calm-auth-emphasis">{email}</span>, a
            reset link is now in your in-app notifications (and will be emailed once SMTP is
            configured).
          </p>
          <Link to="/login" className="calm-btn primary calm-auth-cta">
            Back to sign in
          </Link>
        </div>
      </CalmAuthShell>
    );
  }

  return (
    <CalmAuthShell>
      <div className="calm-panel calm-authcard">
        <h1 className="calm-auth-title">Reset your password</h1>
        <p className="calm-auth-sub">
          Enter your ITMS email and we&apos;ll send you a reset link (valid 30 minutes).
        </p>
        <form
          className="calm-authform"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            // FORM-02: submit-time inline validation — never a silent no-op.
            const v = email.trim();
            if (!v) {
              setError('Email is required');
              document.getElementById('calm-forgot-email')?.focus();
              return;
            }
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
              setError('Enter a valid email address');
              document.getElementById('calm-forgot-email')?.focus();
              return;
            }
            setError('');
            mutation.mutate(v);
          }}
        >
          <label className="calm-field" htmlFor="calm-forgot-email">
            <span>
              Email <span aria-hidden="true">*</span>
            </span>
            <input
              id="calm-forgot-email"
              name="email"
              type="email"
              autoComplete="email"
              aria-required="true"
              {...errProps('calm-forgot-email', error)}
              className="calm-input"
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
              <span id="calm-forgot-email-error" role="alert" className="calm-fielderr">
                {error}
              </span>
            )}
          </label>
          <Button type="submit" loading={pending} variant="primary" size="lg" fullWidth>
            Send reset link
          </Button>
          {mutation.isError && (
            <p role="alert" className="calm-fielderr">
              Something went wrong — please try again.
            </p>
          )}
        </form>
        <Link to="/login" className="calm-auth-link">
          ← Back to sign in
        </Link>
      </div>
    </CalmAuthShell>
  );
}

function CalmResetForm({ token, onDone, done }: { token: string; onDone: () => void; done: boolean }) {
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
      <CalmAuthShell>
        <div className="calm-panel calm-authcard calm-authcenter">
          <p className="calm-auth-title">Password updated</p>
          <p className="calm-auth-sub">Signing you in shortly…</p>
        </div>
      </CalmAuthShell>
    );
  }

  return (
    <CalmAuthShell>
      <div className="calm-panel calm-authcard">
        <h1 className="calm-auth-title">Set a new password</h1>
        <p className="calm-auth-sub">At least 12 characters. Link valid 30 minutes.</p>
        <form
          className="calm-authform"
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
              document.getElementById('calm-reset-pw')?.focus();
              return;
            }
            if (errs.pw2) {
              document.getElementById('calm-reset-pw2')?.focus();
              return;
            }
            setErr('');
            mutation.mutate(pw);
          }}
        >
          <label className="calm-field" htmlFor="calm-reset-pw">
            <span>
              New password <span aria-hidden="true">*</span>
            </span>
            <input
              id="calm-reset-pw"
              name="new-password"
              type="password"
              autoComplete="new-password"
              aria-required="true"
              {...errProps('calm-reset-pw', errors.pw)}
              className="calm-input"
              value={pw}
              disabled={pending}
              onChange={(e) => {
                setPw(e.target.value);
                if (errors.pw) setErrors((er) => ({ ...er, pw: undefined }));
              }}
              autoFocus
            />
            {errors.pw && (
              <span id="calm-reset-pw-error" role="alert" className="calm-fielderr">
                {errors.pw}
              </span>
            )}
          </label>
          <label className="calm-field" htmlFor="calm-reset-pw2">
            <span>
              Confirm new password <span aria-hidden="true">*</span>
            </span>
            <input
              id="calm-reset-pw2"
              name="new-password-confirm"
              type="password"
              autoComplete="new-password"
              aria-required="true"
              {...errProps('calm-reset-pw2', errors.pw2)}
              className="calm-input"
              value={pw2}
              disabled={pending}
              onChange={(e) => {
                setPw2(e.target.value);
                if (errors.pw2) setErrors((er) => ({ ...er, pw2: undefined }));
              }}
            />
            {errors.pw2 && (
              <span id="calm-reset-pw2-error" role="alert" className="calm-fielderr">
                {errors.pw2}
              </span>
            )}
          </label>
          {err && (
            <p role="alert" className="calm-fielderr">
              {err}
            </p>
          )}
          <Button type="submit" loading={pending} variant="primary" size="lg" fullWidth>
            Update password
          </Button>
        </form>
      </div>
    </CalmAuthShell>
  );
}
