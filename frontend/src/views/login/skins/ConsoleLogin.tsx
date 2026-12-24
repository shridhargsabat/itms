import { useState } from 'react';
import { GoogleSsoButton } from '@/components/GoogleSsoButton';
import { Link } from 'react-router-dom';
import { CircleAlert, LoaderCircle } from 'lucide-react';
import { useLogin } from '../useLogin';

/**
 * Console login skin (console theme): dark ops-console centered card ported
 * from mockup 002-dark-console. Near-black `#09090b`, emerald `#10b981`
 * primary, JetBrains Mono micro-labels via `font-mono2`, status line, grid
 * texture. All auth behavior comes from useLogin() — this file is
 * presentation only.
 *
 * Intentional non-token colors (no var(--t-*) exists for these; task-14 sweep):
 * grid texture (rgba(255,255,255,.025)), on-accent ink (#04120c), Google G
 * brand fills (legacy verbatim). Accent glow + dot halo are token-driven
 * (var(--t-accent), pinned by the sweep test).
 */
export default function ConsoleLogin() {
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

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-base p-6 font-body text-primary antialiased">
      {/* grid texture */}
      <div
        aria-hidden
        className="absolute inset-0"
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,.025) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.025) 1px, transparent 1px)',
          backgroundSize: '44px 44px',
          maskImage:
            'radial-gradient(ellipse 70% 60% at 50% 45%, black 30%, transparent 75%)',
          WebkitMaskImage:
            'radial-gradient(ellipse 70% 60% at 50% 45%, black 30%, transparent 75%)',
        }}
      />
      {/* emerald glow */}
      <div
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-[8%] h-[300px] w-[560px] max-w-[90vw] -translate-x-1/2"
        style={{
          background:
            'radial-gradient(ellipse, color-mix(in srgb, var(--t-accent) 9%, transparent), transparent 70%)',
        }}
      />

      <div className="relative z-[1] w-full max-w-[360px]">
        <p className="mb-[22px] flex items-center justify-center gap-2 font-mono2 text-[11.5px] text-muted">
          <span
            aria-hidden
            className="h-[7px] w-[7px] animate-pulse rounded-full bg-accent shadow-[0_0_8px_var(--t-accent)]"
          />
          all systems operational · eu-west
        </p>

        <div className="rounded-[14px] border border-edge bg-surface px-7 pb-[26px] pt-[30px]">
          <div className="mb-[22px] flex items-center gap-2.5">
            <div
              aria-hidden
              className="grid h-8 w-8 place-items-center rounded-lg border border-accent/35 bg-accent/10 font-mono2 text-[15px] font-medium text-accent"
            >
              ▚
            </div>
            <b className="text-[15px] font-semibold tracking-[0.02em]">itms</b>
          </div>

          <h1 className="text-[19px] font-semibold tracking-[-0.01em]">
            Sign in
          </h1>
          <p className="mb-5 mt-1.5 font-mono2 text-xs text-muted">
            $ ssh operator@itms — authenticate to continue
          </p>

          {loginError && (
            <div
              role="alert"
              className="mb-3.5 flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 font-mono2 text-[12.5px] text-red-300"
            >
              <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              {loginError}
            </div>
          )}

          <form onSubmit={submit}>
            <div className="mb-3.5">
              <label
                htmlFor="console-email"
                className="mb-1.5 block font-mono2 text-[11px] tracking-[0.04em] text-muted"
              >
                EMAIL
              </label>
              <input name="email"
                id="console-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@company.com"
                className="w-full rounded-lg border border-edge bg-input px-3 py-2.5 text-sm text-primary transition placeholder:text-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15"
              />
            </div>
            <div className="mb-1.5">
              <label
                htmlFor="console-password"
                className="mb-1.5 block font-mono2 text-[11px] tracking-[0.04em] text-muted"
              >
                PASSPHRASE
              </label>
              <div className="relative">
                <input name="password"
                  id="console-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full rounded-lg border border-edge bg-input px-3 py-2.5 pr-16 text-sm text-primary transition placeholder:text-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 px-2 py-1.5 font-mono2 text-[11px] text-muted transition-colors hover:text-primary"
                >
                  {showPassword ? 'hide' : 'show'}
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={loginPending}
              className="mt-1.5 w-full rounded-lg bg-accent p-[11px] text-sm font-semibold text-[#04120c] transition hover:brightness-110 active:scale-[0.985] disabled:cursor-wait disabled:opacity-70"
            >
              {loginPending ? (
                <>
                  <LoaderCircle className="mr-2 inline h-3.5 w-3.5 animate-spin" />
                  verifying…
                </>
              ) : (
                <>Authenticate ↵</>
              )}
            </button>
          </form>

          {oauthEnabled && (
            <GoogleSsoButton className="mt-2" />
          )}

          <div className="mt-3.5 flex items-center justify-between text-[12.5px]">
            {demoEnabled && (
              <button
                type="button"
                onClick={onDemoClick}
                disabled={demoPending}
                className="text-muted transition-colors hover:text-accent disabled:cursor-wait disabled:opacity-70"
              >
                {demoPending ? 'signing in…' : '→ use demo account'}
              </button>
            )}
            <Link
              to="/forgot-password"
              className="text-muted transition-colors hover:text-accent"
            >
              forgot passphrase?
            </Link>
          </div>

          {flash && (
            <p
              role="status"
              className="mt-3.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 font-mono2 text-[12.5px] text-amber-300"
            >
              {flash}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
