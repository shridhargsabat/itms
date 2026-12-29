import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { changePassword, getCachedUser, getRoles } from '@/api/client';
import { roleLabel } from '@/lib/roleLabel';
import { useWhatsNew } from '@/lib/whatsNew';
import { errProps } from '@/components/FieldError';
import { staggerProps } from '@/motion';
import { AnimatedCheck } from './ui';

/** Opus Account (F10, #456) — port of the fixed Calm account view + glass
 *  copy/validation: cached-user profile with the role DISPLAY NAME from
 *  /roles, 3-field change-password form with show/hide toggles, ≥12 +
 *  match validation, focus-first-invalid, and inline alert/status inside
 *  the form. Inputs AND eye toggles freeze while the mutation is pending
 *  (the glass eye buttons lacked `disabled` — that defect class must not
 *  return). Fields clear on success and on unmount.
 *
 * Decision (parity with Calm/Console/Neu and the F10 card): NO theme
 * picker here — theme selection lives in Settings → ThemeManager and
 * the shell ThemeToggle.
 *
 * Motion (C9): header -> profile -> What's new -> password form cascade
 * via the shared staggerProps binding (fixed indexes, ≤12 cap, static in
 * reduced/off); a saved password shows the shared drawn tick beside its
 * status text. */
export default function OpusAccount() {
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [showCur, setShowCur] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [showPw2, setShowPw2] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState(false);
  const [errors, setErrors] = useState<{ cur?: string; pw?: string; pw2?: string }>({});
  const user = getCachedUser();
  const { build: whatsNewBuild, openManual } = useWhatsNew({ userId: user?.id ?? null });
  const roles = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  useEffect(() => () => { setCur(''); setPw(''); setPw2(''); }, []);
  const mutation = useMutation({
    mutationFn: () => changePassword({ current_password: cur, new_password: pw }),
    onSuccess: () => {
      setOk(true);
      setCur(''); setPw(''); setPw2('');
      setTimeout(() => setOk(false), 4000);
    },
    onError: (e: unknown) => {
      setErr((e as { message?: string })?.message || 'Failed to change password');
      setTimeout(() => setErr(''), 5000);
    },
  });

  const pending = mutation.isPending;
  const pw2LiveMismatch = pw2.length > 0 && pw !== pw2 ? 'Passwords do not match.' : undefined;
  const pw2Error = errors.pw2 ?? pw2LiveMismatch;
  const clearError = (key: 'cur' | 'pw' | 'pw2') =>
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));

  const passwordField = (args: {
    id: string; label: string; name: string; value: string; show: boolean; eyeName: string;
    toggle: () => void; error?: string; hint?: string;
    onChange: (v: string) => void;
  }) => (
    <div className="op-acct-field">
      <label htmlFor={args.id}>{args.label} <span aria-hidden="true">*</span></label>
      <div className="op-acct-secretwrap">
        <input
          id={args.id} name={args.name}
          type={args.show ? 'text' : 'password'}
          autoComplete={args.id === 'opus-account-current' ? 'current-password' : 'new-password'}
          aria-required="true"
          {...errProps(args.id, args.error)}
          className="op-acct-input op-acct-secretinput"
          value={args.value} disabled={pending}
          onChange={(e) => args.onChange(e.target.value)}
          autoFocus={args.id === 'opus-account-current'}
        />
        <button
          type="button"
          aria-label={args.show ? `Hide ${args.eyeName}` : `Show ${args.eyeName}`}
          aria-pressed={args.show}
          disabled={pending}
          onClick={args.toggle}
          className="op-acct-eye"
        >
          {args.show ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}
        </button>
      </div>
      {args.hint && <p className="op-acct-hint">{args.hint}</p>}
      {args.error && (
        <p id={`${args.id}-error`} role="alert" className="op-acct-fielderr">
          {args.error}
        </p>
      )}
    </div>
  );

  return (
    <div className="op-acct">
      <div className="op-page-head" {...staggerProps(0)}>
        <div style={{ minWidth: 0 }}>
          <h1>Account</h1>
          <p>Update your sign-in password.</p>
        </div>
      </div>
      {user && (
        <section className="op-acct-panel" aria-label="Profile" {...staggerProps(1)}>
          <p className="op-acct-name">{user.name}</p>
          <p className="op-acct-email">{user.email}</p>
          <p className="op-acct-role">{roleLabel(user.role, roles.data)}</p>
        </section>
      )}
      <section className="op-acct-panel" aria-label="What's new" {...staggerProps(2)}>
        <p className="op-acct-name">What&apos;s new</p>
        <p className="op-acct-email">build {whatsNewBuild}</p>
        <button type="button" className="op-btn" onClick={() => void openManual()} style={{ marginTop: 8 }}>
          What&apos;s new
        </button>
        <Link to="/changelog" className="op-btn" style={{ marginTop: 8, marginLeft: 8 }}>
          View full changelog
        </Link>
      </section>
      <form
        className="op-acct-panel op-acct-form"
        noValidate
        {...staggerProps(3)}
        onSubmit={(e) => {
          e.preventDefault();
          const errs: { cur?: string; pw?: string; pw2?: string } = {};
          if (!cur) errs.cur = 'Current password is required';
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
          if (errs.cur) { document.getElementById('opus-account-current')?.focus(); return; }
          if (errs.pw) { document.getElementById('opus-account-new')?.focus(); return; }
          if (errs.pw2) { document.getElementById('opus-account-confirm')?.focus(); return; }
          setErr('');
          mutation.mutate();
        }}
      >
        {passwordField({
          id: 'opus-account-current', label: 'Current password', name: 'current-password',
          value: cur, show: showCur, eyeName: 'current password', toggle: () => setShowCur((s) => !s), error: errors.cur,
          onChange: (v) => { setCur(v); clearError('cur'); },
        })}
        {passwordField({
          id: 'opus-account-new', label: 'New password', name: 'new-password',
          value: pw, show: showPw, eyeName: 'new password', toggle: () => setShowPw((s) => !s), error: errors.pw,
          hint: 'At least 12 characters.',
          onChange: (v) => { setPw(v); clearError('pw'); },
        })}
        {passwordField({
          id: 'opus-account-confirm', label: 'Confirm new password', name: 'new-password-confirm',
          value: pw2, show: showPw2, eyeName: 'confirmed password', toggle: () => setShowPw2((s) => !s), error: pw2Error,
          onChange: (v) => { setPw2(v); clearError('pw2'); },
        })}
        {err && <p role="alert" className="op-acct-alert">{err}</p>}
        {ok && <p role="status" className="op-acct-saved"><AnimatedCheck /> Password updated.</p>}
        <button type="submit" className="op-btn primary" disabled={pending} style={{ justifyContent: 'center' }}>
          {pending ? 'Changing…' : 'Change password'}
        </button>
      </form>
    </div>
  );
}
