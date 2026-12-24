import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleAlert, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/Button';
import { useLogin } from '../useLogin';

/**
 * Calm login skin (dir-a tokens: paper #F7F7F5, ink #171A1C, deep teal
 * #0F6B5C, hairline #E4E5DF, Inter; 8px controls / 10px panels; flat — no
 * glass, gradients, or animated background). Functionality mirrors
 * ClarityLogin/LegacyLogin exactly via useLogin(): email/password + SSO
 * button when configured, forgot link, demo account, validation, error and
 * flash states. All auth behaviour comes from useLogin(); presentation only.
 * Pending freezes cover the inputs and the password eye toggle too.
 */
export default function CalmLogin() {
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
    <div className="calm-root calm-authshell calm-login">
      <div className="calm-authwrap">
        <p className="calm-login-wordmark">ITMS</p>

        <div className="calm-panel calm-authcard">
          <h1 className="calm-auth-title">Sign in to ITMS</h1>
          <p className="calm-auth-sub">
            Manage assets, tickets, and dependencies from one workspace.
          </p>

          {loginError && (
            <div role="alert" className="calm-alert calm-login-alert">
              <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              {loginError}
            </div>
          )}

          <form className="calm-authform" onSubmit={submit}>
            <label className="calm-field" htmlFor="calm-login-email">
              Email
              <input
                name="email"
                id="calm-login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                disabled={pending}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="calm-input"
              />
            </label>
            <label className="calm-field" htmlFor="calm-login-password">
              Password
              <span className="calm-login-pwwrap">
                <input
                  name="password"
                  id="calm-login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  disabled={pending}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="calm-input calm-login-pwinput"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  disabled={pending}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="calm-secret-eye"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </span>
            </label>
            <div className="calm-login-forgotrow">
              <Link to="/forgot-password" className="calm-auth-link calm-login-forgot">
                Forgot password?
              </Link>
            </div>
            <Button type="submit" fullWidth size="lg" loading={loginPending}>
              Sign in
            </Button>
          </form>

          {flash && (
            <p role="status" className="calm-notice">
              {flash}
            </p>
          )}

          {oauthEnabled && (
            <>
              <div className="calm-login-divider">
                <span className="calm-login-dividerline" />
                or
                <span className="calm-login-dividerline" />
              </div>
              <a href="/api/v1/auth/oauth/start" className="calm-btn calm-login-sso">
                Continue with Google
              </a>
            </>
          )}

          {demoEnabled && (
            <>
              <div className="calm-login-divider">
                <span className="calm-login-dividerline" />
                Demo
                <span className="calm-login-dividerline" />
              </div>
              <Button
                variant="secondary"
                fullWidth
                size="lg"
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
