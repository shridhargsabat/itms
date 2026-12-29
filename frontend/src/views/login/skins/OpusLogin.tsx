import { useState } from 'react';
import { GoogleSsoButton } from '@/components/GoogleSsoButton';
import { Link } from 'react-router-dom';
import { CircleAlert, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/Button';
import { staggerProps } from '@/motion';
import { useLogin } from '../useLogin';

/**
 * Opus login skin (F11, #457): warm peach field, aubergine ink, opaque
 * surface card — opus tokens only (opus.css under [data-family="opus"]).
 * Functionality mirrors CalmLogin exactly via useLogin(): email/password +
 * SSO button when configured, demo only when the server enables it, forgot
 * link, error and flash states. All auth behaviour comes from useLogin();
 * presentation only. Pending freezes cover inputs and the password eye.
 *
 * Motion (C9): wordmark -> card -> fields staged reveal via the shared
 * staggerProps binding (opacity floor 0.4, transform only). The entrance
 * never disables or covers inputs — the first field accepts typing while
 * it runs. A failed sign-in replays the shared `mo-pop` nudge on the alert
 * (full mode only in CSS; reduced/off render it statically). The submit
 * spinner is the shared Button's `loading` morph.
 */
export default function OpusLogin() {
  const {
    email,
    setEmail,
    password,
    setPassword,
    flash,
    oauthEnabled,
    demoEnabled,
    submit,
    onDemoClick,
    loginPending,
    loginError,
    demoPending,
  } = useLogin();
  const [showPassword, setShowPassword] = useState(false);
  const pending = loginPending || demoPending;

  return (
    <div className="op-root op-authshell op-login">
      <div className="op-authwrap">
        <p className="op-login-wordmark" {...staggerProps(0)}>ITMS</p>

        <div className="op-authcard" {...staggerProps(1)}>
          <h1 className="op-auth-title">Sign in to ITMS</h1>
          <p className="op-auth-sub">
            Manage assets, tickets, and dependencies from one workspace.
          </p>

          {loginError && (
            <div key={loginError} role="alert" className="op-alert op-login-alert mo-pop" data-mo-nudge="">
              <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              {loginError}
            </div>
          )}

          <form className="op-authform" onSubmit={submit}>
            <label className="op-authfield" htmlFor="opus-login-email" {...staggerProps(2)}>
              Email
              <input
                name="email"
                id="opus-login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                disabled={pending}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="op-authinput"
              />
            </label>
            <label className="op-authfield" htmlFor="opus-login-password" {...staggerProps(3)}>
              Password
              <span className="op-login-pwwrap">
                <input
                  name="password"
                  id="opus-login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  disabled={pending}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="op-authinput op-login-pwinput"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  disabled={pending}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="op-secret-eye"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </span>
            </label>
            <div className="op-login-forgotrow">
              <Link to="/forgot-password" className="op-auth-link op-login-forgot">
                Forgot password?
              </Link>
            </div>
            <Button type="submit" fullWidth size="lg" loading={loginPending} className="op-auth-submit">
              Sign in
            </Button>
          </form>

          {flash && (
            <p role="status" className="op-notice">
              {flash}
            </p>
          )}

          {oauthEnabled && (
            <>
              <div className="op-login-divider">
                <span className="op-login-dividerline" />
                or
                <span className="op-login-dividerline" />
              </div>
              <GoogleSsoButton className="op-login-google" />
            </>
          )}

          {demoEnabled && (
            <>
              <div className="op-login-divider">
                <span className="op-login-dividerline" />
                Demo
                <span className="op-login-dividerline" />
              </div>
              <Button
                variant="secondary"
                fullWidth
                size="lg"
                className="op-auth-submit"
                onClick={onDemoClick}
                loading={demoPending}
              >
                Use demo account
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
