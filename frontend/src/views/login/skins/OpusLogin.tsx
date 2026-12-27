import { useState } from 'react';
import { GoogleSsoButton } from '@/components/GoogleSsoButton';
import { Link } from 'react-router-dom';
import { CircleAlert, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/Button';
import { useLogin } from '../useLogin';

/**
 * Opus login skin (F11, #457): warm peach field, aubergine ink, opaque
 * surface card — opus tokens only (opus.css under [data-family="opus"]).
 * Functionality mirrors CalmLogin exactly via useLogin(): email/password +
 * SSO button when configured, demo only when the server enables it, forgot
 * link, error and flash states. All auth behaviour comes from useLogin();
 * presentation only. Pending freezes cover inputs and the password eye.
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
        <p className="op-login-wordmark">ITMS</p>

        <div className="op-authcard">
          <h1 className="op-auth-title">Sign in to ITMS</h1>
          <p className="op-auth-sub">
            Manage assets, tickets, and dependencies from one workspace.
          </p>

          {loginError && (
            <div role="alert" className="op-alert op-login-alert">
              <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              {loginError}
            </div>
          )}

          <form className="op-authform" onSubmit={submit}>
            <label className="op-authfield" htmlFor="opus-login-email">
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
            <label className="op-authfield" htmlFor="opus-login-password">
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
