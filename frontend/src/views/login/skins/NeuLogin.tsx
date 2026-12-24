import { useState } from 'react';
import { GoogleSsoButton } from '@/components/GoogleSsoButton';
import { Link } from 'react-router-dom';
import { CircleAlert, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/Button';
import { useLogin } from '../useLogin';

/**
 * Neu login skin (one-light-source neumorphic tokens: surface #e6e8eb,
 * ink #222a32, slate accent #2e3d4a, raised/pressed dual shadows; opaque —
 * no glass, gradients, or animated background). Functionality mirrors
 * ClarityLogin/LegacyLogin exactly via useLogin(): email/password + SSO
 * button when configured, forgot link, demo account, validation, error and
 * flash states. All auth behaviour comes from useLogin(); presentation only.
 * Pending freezes cover the inputs and the password eye toggle too.
 */
export default function NeuLogin() {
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
    <div className="neu-root neu-authshell neu-login">
      <div className="neu-authwrap">
        <p className="neu-login-wordmark">ITMS</p>

        <div className="neu-panel neu-authcard">
          <h1 className="neu-auth-title">Sign in to ITMS</h1>
          <p className="neu-auth-sub">
            Manage assets, tickets, and dependencies from one workspace.
          </p>

          {loginError && (
            <div role="alert" className="neu-alert neu-login-alert">
              <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              {loginError}
            </div>
          )}

          <form className="neu-authform" onSubmit={submit}>
            <label className="neu-field" htmlFor="neu-login-email">
              Email
              <input
                name="email"
                id="neu-login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                disabled={pending}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="neu-input"
              />
            </label>
            <label className="neu-field" htmlFor="neu-login-password">
              Password
              <span className="neu-login-pwwrap">
                <input
                  name="password"
                  id="neu-login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  disabled={pending}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="neu-input neu-login-pwinput"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  disabled={pending}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="neu-secret-eye"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </span>
            </label>
            <div className="neu-login-forgotrow">
              <Link to="/forgot-password" className="neu-auth-link neu-login-forgot">
                Forgot password?
              </Link>
            </div>
            <Button type="submit" fullWidth size="lg" loading={loginPending}>
              Sign in
            </Button>
          </form>

          {flash && (
            <p role="status" className="neu-notice">
              {flash}
            </p>
          )}

          {oauthEnabled && (
            <>
              <div className="neu-login-divider">
                <span className="neu-login-dividerline" />
                or
                <span className="neu-login-dividerline" />
              </div>
              <GoogleSsoButton />
            </>
          )}

          {demoEnabled && (
            <>
              <div className="neu-login-divider">
                <span className="neu-login-dividerline" />
                Demo
                <span className="neu-login-dividerline" />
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
