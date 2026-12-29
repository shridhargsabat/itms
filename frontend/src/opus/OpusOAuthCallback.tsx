import { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { LoaderCircle } from 'lucide-react';
import { clearSession, exchangeOAuthCode, me, setSession } from '@/api/client';
import { syncThemeAfterLogin } from '@/lib/theme';
import { Reveal } from '@/motion';

/**
 * Opus SSO callback — handling parity with views/OAuthCallback.tsx (via the
 * Calm port): the backend 302s here with ONLY a single-use `?code=`. This
 * page POSTs it to /auth/oauth/exchange exactly once (StrictMode ref guard),
 * stores the session, strips the code from the URL via a synchronous
 * history.replaceState (same entry — the code never survives in history),
 * then overwrites the cached user with an authoritative GET /auth/me and
 * syncs the theme BEFORE navigating to '/'. Missing code or a failed
 * exchange clears the session and bounces to /login?error=sso_failed.
 * Motion (C9): the status card reveals via the shared Reveal; the spinner
 * is essential loading feedback (data-mo-essential: spins in full mode,
 * slow opacity pulse in reduced, static in off).
 */
export default function OpusOAuthCallback() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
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
        window.history.replaceState(null, '', '/oauth/callback');
        try {
          const fresh = await me();
          setSession(res.token, fresh);
          await syncThemeAfterLogin(fresh);
        } catch {
          await syncThemeAfterLogin(res.user);
        }
        navigate('/', { replace: true });
      } catch {
        await clearSession();
        navigate('/login?error=sso_failed', { replace: true });
      }
    })();
  }, [navigate, params]);

  return (
    <div className="op-root op-authshell">
      <Reveal>
        <div className="op-authcard op-authcenter" role="status">
          <LoaderCircle className="op-spin" data-mo-essential="" aria-hidden="true" />
          <p className="op-auth-sub">Signing you in…</p>
        </div>
      </Reveal>
    </div>
  );
}
