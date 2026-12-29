import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { changePassword, getCachedUser, getRoles } from '@/api/client';
import { roleLabel } from '@/lib/roleLabel';
import { useWhatsNew } from '@/lib/whatsNew';
import { FieldError, errProps } from '@/components/FieldError';

/** Console Account — parity with glass views/Account.tsx: cached-user card +
 *  change-password form with the same validation, focus-first-invalid,
 *  live confirm mismatch, and success/error copy. Inputs and eye toggles
 *  freeze while the mutation is pending. */
export default function ConsoleAccount() {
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
    <div className="con-field">
      <label htmlFor={args.id}>{args.label} <span aria-hidden="true">*</span></label>
      <div style={{ position: 'relative' }}>
        <input
          id={args.id} name={args.name}
          type={args.show ? 'text' : 'password'}
          autoComplete={args.id === 'con-account-current' ? 'current-password' : 'new-password'}
          aria-required="true"
          {...errProps(args.id, args.error)}
          className="con-input" style={{ paddingRight: 44 }}
          value={args.value} disabled={pending}
          onChange={(e) => args.onChange(e.target.value)}
          autoFocus={args.id === 'con-account-current'}
        />
        <button
          type="button"
          aria-label={args.show ? `Hide ${args.eyeName}` : `Show ${args.eyeName}`}
          aria-pressed={args.show}
          disabled={pending}
          onClick={args.toggle}
          className="con-secret-eye"
        >
          {args.show ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
      {args.hint && <p className="con-mut" style={{ fontSize: 12, margin: 0 }}>{args.hint}</p>}
      <FieldError id={`${args.id}-error`} error={args.error} />
    </div>
  );

  return (
    <div style={{ maxWidth: 448, width: '100%', margin: '0 auto', minWidth: 0 }}>
      <div className="con-top">
        <div>
          <h1>Account</h1>
          <p>Update your sign-in password.</p>
        </div>
      </div>
      {user && (
        <section className="con-panel" aria-label="Profile" style={{ padding: 16, marginBottom: 16, minWidth: 0 }}>
          <p style={{ fontSize: 14, fontWeight: 650, margin: 0, overflowWrap: 'anywhere' }}>{user.name}</p>
          <p className="con-mut" style={{ marginTop: 2, fontSize: 12, overflowWrap: 'anywhere' }}>{user.email}</p>
          <p className="con-mut" style={{ marginTop: 2, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{roleLabel(user.role, roles.data)}</p>
        </section>
      )}
      <section className="con-panel" aria-label="What's new" style={{ padding: 16, marginBottom: 16, minWidth: 0 }}>
        <p style={{ fontSize: 14, fontWeight: 650, margin: 0 }}>What&apos;s new</p>
        <p className="con-mut" style={{ marginTop: 2, fontSize: 12 }}>build {whatsNewBuild}</p>
        <button type="button" className="con-btn" onClick={() => void openManual()} style={{ marginTop: 8 }}>
          What&apos;s new
        </button>
        <Link to="/changelog" className="con-btn" style={{ marginTop: 8, marginLeft: 8, display: 'inline-flex', alignItems: 'center' }}>
          View full changelog
        </Link>
      </section>
      <form
        className="con-panel"
        style={{ padding: 20, display: 'grid', gap: 16 }}
        noValidate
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
          if (errs.cur) { document.getElementById('con-account-current')?.focus(); return; }
          if (errs.pw) { document.getElementById('con-account-new')?.focus(); return; }
          if (errs.pw2) { document.getElementById('con-account-confirm')?.focus(); return; }
          setErr('');
          mutation.mutate();
        }}
      >
        {passwordField({
          id: 'con-account-current', label: 'Current password', name: 'current-password',
          value: cur, show: showCur, eyeName: 'current password', toggle: () => setShowCur((s) => !s), error: errors.cur,
          onChange: (v) => { setCur(v); clearError('cur'); },
        })}
        {passwordField({
          id: 'con-account-new', label: 'New password', name: 'new-password',
          value: pw, show: showPw, eyeName: 'new password', toggle: () => setShowPw((s) => !s), error: errors.pw,
          hint: 'At least 12 characters.',
          onChange: (v) => { setPw(v); clearError('pw'); },
        })}
        {passwordField({
          id: 'con-account-confirm', label: 'Confirm new password', name: 'new-password-confirm',
          value: pw2, show: showPw2, eyeName: 'confirmed password', toggle: () => setShowPw2((s) => !s), error: pw2Error,
          onChange: (v) => { setPw2(v); clearError('pw2'); },
        })}
        {err && <p role="alert" className="con-alert">{err}</p>}
        {ok && <p role="status" className="con-confirm-ok">Password updated.</p>}
        <button type="submit" className="con-btn primary" disabled={pending} style={{ justifyContent: 'center', minHeight: 40 }}>
          {pending ? 'Changing…' : 'Change password'}
        </button>
      </form>
    </div>
  );
}
