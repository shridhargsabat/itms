import { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { LoaderCircle } from 'lucide-react';
import { clearSession, exchangeOAuthCode, me, setSession } from '@/api/client';
import { syncThemeAfterLogin } from '@/lib/theme';

/**
 * Neu SSO callback — handling parity with views/OAuthCallback.tsx: the
 * backend 302s here with ONLY a single-use `?code=`. This page POSTs it to
 * /auth/oauth/exchange, stores the session, strips the code from the URL via
 * a synchronous history.replaceState (same entry replaced — the code never
 * survives in history), then overwrites the cached user with an authoritative
 * GET /auth/me and syncs the theme before navigating to '/'. Missing code or
 * a failed exchange clears the session and bounces to /login?error=sso_failed
 * (the login skin surfaces the flash) — never a blank page.
 */
export default function NeuOAuthCallback() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // StrictMode double-invokes effects in dev — the code is single-use, so the
  // second invocation must not re-redeem (it would 400 and bounce to login).
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = params.get('code');
    if (!code) {
      void clearSession().then(() => {
        navigate('/login?error=sso_failed', { replace: true });
      });
      return;
    }
    (async () => {
      try {
        const res = await exchangeOAuthCode(code);
        setSession(res.token, res.user);
        // Strip the single-use ?code= from the URL/history BEFORE any further
        // network hop — WITHOUT navigating: mounting '/' here would mount
        // RequireAuth, whose /auth/me hydrate races syncThemeAfterLogin below
        // and can clobber a login-screen theme choice (or get the stale value
        // pushed back up). replaceState is synchronous and replaces the same
        // history entry, preserving the original strip intent.
        window.history.replaceState(null, '', '/oauth/callback');
        try {
          const fresh = await me();
          setSession(res.token, fresh);
          // Task 16: a login-screen theme choice (session flag survives the
          // SSO round-trip) wins and is pushed up; else the server pref wins.
          await syncThemeAfterLogin(fresh);
        } catch {
          await syncThemeAfterLogin(res.user);
        }
        // Theme settled (choice pushed or server pref hydrated) before the
        // app mounts — RequireAuth's hydrate then reads the same value back.
        navigate('/', { replace: true });
      } catch {
        await clearSession();
        navigate('/login?error=sso_failed', { replace: true });
      }
    })();
  }, [navigate, params]);

  return (
    <div className="neu-root neu-authshell">
      <div className="neu-panel neu-authcard neu-authcenter" role="status">
        <LoaderCircle className="neu-spin animate-spin" aria-hidden="true" />
        <p className="neu-auth-sub">Signing you in…</p>
      </div>
    </div>
  );
}
