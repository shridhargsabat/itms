import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, Copy, Eye, EyeOff, ShieldCheck, TriangleAlert } from 'lucide-react';
import { getOAuthAdmin, updateOAuthAdmin } from '@/api/client';
import type { OAuthConfig } from '@/api/types';
import ThemeManager, { THEMES } from '@/components/ThemeManager';
import { getThemeMode, onThemeChanged, type ThemeMode } from '@/lib/theme';
import { cn } from '@/lib/utils';

function CurrentThemeSummary() {
  const [mode, setMode] = useState<ThemeMode>(getThemeMode());
  useEffect(() => onThemeChanged(() => setMode(getThemeMode())), []);
  const meta = THEMES.find((t) => t.value === mode) ?? THEMES.find((t) => t.value === 'light') ?? THEMES[0];
  const Icon = meta.icon;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
      <Icon className="h-5 w-5" aria-hidden="true" />
      <div style={{ minWidth: 0 }}>
        <p style={{ fontSize: 14, fontWeight: 650, color: 'var(--calm-ink)' }}>{meta.label}</p>
        <p className="calm-mut" style={{ fontSize: 12 }}>{meta.description}</p>
      </div>
    </div>
  );
}

/** Calm Settings — parity with glass views/Settings.tsx: Appearance (theme
 *  preference synced via PUT /auth/theme through ThemeManager) + Google SSO
 *  admin config. Glass exposes no other sections, so none are invented.
 *  Local overrides start undefined so `?? cfg.*` hydration works (R3-FE-01). */
export default function CalmSettings() {
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ['admin-oauth'], queryFn: getOAuthAdmin });
  const [enabled, setEnabled] = useState<boolean | undefined>(undefined);
  const [clientId, setClientId] = useState<string | undefined>(undefined);
  const [clientSecret, setClientSecret] = useState('');
  const [domains, setDomains] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [themeOpen, setThemeOpen] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [copied, setCopied] = useState(false);

  const save = useMutation({
    mutationFn: (input: Parameters<typeof updateOAuthAdmin>[0]) => updateOAuthAdmin(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-oauth'] });
      setEnabled(undefined);
      setClientId(undefined);
      setClientSecret('');
      setDomains(undefined);
      setSaved(true);
      setTimeout(() => setSaved(false), 4000);
    },
    onError: (e: Error) => setError(e.message),
  });

  const copyRedirectUri = async (redirectUri: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(redirectUri);
      } else {
        const ta = document.createElement('textarea');
        ta.value = redirectUri;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable — URI stays selectable.
    }
  };

  if (isLoading) {
    return (
      <div>
        <div className="calm-top"><div><h1>Settings</h1><p>Appearance + Google SSO.</p></div></div>
        <div className="calm-panel calm-empty" role="status">Loading settings…</div>
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div style={{ maxWidth: 672 }}>
        <div className="calm-top"><div><h1>Settings</h1><p>Appearance + Google SSO.</p></div></div>
        <div role="alert" className="calm-panel calm-empty">
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn&apos;t load the SSO configuration.</p>
          <button type="button" className="calm-btn" style={{ marginTop: 12 }} onClick={() => void refetch()}>Retry</button>
        </div>
      </div>
    );
  }

  const cfg: OAuthConfig = data;
  const effectiveEnabled = enabled ?? cfg.enabled;
  const redirectUri = `${window.location.origin}/api/v1/auth/oauth/callback`;

  return (
    <div style={{ maxWidth: 672, display: 'grid', gap: 20 }}>
      <div className="calm-top" style={{ marginBottom: 0 }}>
        <div>
          <h1>Settings</h1>
          <p>Appearance + Google SSO — configured here, no server edits needed.</p>
        </div>
      </div>

      <section className="calm-panel" aria-label="Appearance" style={{ padding: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ fontSize: 14, fontWeight: 650, marginBottom: 8 }}>Appearance</h2>
            <CurrentThemeSummary />
          </div>
          <button type="button" className="calm-btn" onClick={() => setThemeOpen(true)}>Change theme</button>
        </div>
        <p className="calm-mut" style={{ marginTop: 12, fontSize: 12, background: 'var(--calm-hover)', borderRadius: 8, padding: 8 }}>
          Your theme follows your account — change it on any device and it syncs everywhere.
        </p>
      </section>
      <ThemeManager open={themeOpen} onClose={() => setThemeOpen(false)} />

      <section className="calm-panel" aria-label="Google SSO" style={{ padding: 20 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', gap: 10, minWidth: 0 }}>
            <ShieldCheck className="h-5 w-5" aria-hidden="true" style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <h2 style={{ fontSize: 14, fontWeight: 650 }}>Sign in with Google</h2>
              <p className="calm-mut" style={{ fontSize: 12 }}>
                Users sign in with their Google account and get linked to their existing ITMS account by email.
              </p>
            </div>
          </div>
          <label className="calm-switchwrap">
            <span className="sr-only">Google sign-in enabled</span>
            <input
              name="google-signin-enabled" type="checkbox"
              checked={effectiveEnabled} disabled={save.isPending}
              onChange={(e) => setEnabled(e.target.checked)}
              className="calm-switch-input"
            />
            <span className={cn('calm-switch', effectiveEnabled && 'on')} aria-hidden="true"><span className="calm-switch-knob" /></span>
          </label>
        </div>

        {effectiveEnabled ? (
          <p role="status" style={{ marginTop: 12, borderRadius: 8, padding: 8, fontSize: 12, background: 'var(--calm-accent-soft)', color: 'var(--calm-accent-deep)' }}>
            SSO is enabled — the login page shows “Continue with Google”. Local logins stay available as fallback.
          </p>
        ) : (
          <p className="calm-mut" style={{ marginTop: 12, borderRadius: 8, padding: 8, fontSize: 12, background: 'var(--calm-hover)' }}>
            Disabled — local accounts remain the only way in. (Recommended until you&apos;ve added your Google client below.)
          </p>
        )}

        <form
          style={{ display: 'grid', gap: 16, marginTop: 20 }}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setError('');
            save.mutate({
              enabled: enabled ?? cfg.enabled,
              client_id: (clientId ?? cfg.client_id).trim() || undefined,
              client_secret: clientSecret.trim() || undefined,
              allowed_domains: (domains ?? cfg.allowed_domains.join(', ')).split(',').map((d) => d.trim()).filter(Boolean),
            });
          }}
        >
          <label className="calm-field" htmlFor="calm-oauth-client-id">
            OAuth Client ID
            <input
              id="calm-oauth-client-id" name="oauth-client-id" className="calm-input calm-mono"
              value={clientId ?? cfg.client_id} disabled={save.isPending}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="1234567890-xxxx.apps.googleusercontent.com"
            />
          </label>
          <div className="calm-field">
            <label htmlFor="calm-oauth-client-secret">OAuth Client Secret</label>
            <div style={{ position: 'relative' }}>
              <input
                id="calm-oauth-client-secret" name="oauth-client-secret"
                className="calm-input calm-mono" style={{ paddingRight: 44 }}
                value={clientSecret} disabled={save.isPending}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder={cfg.has_secret ? '•••••••• (leave blank to keep)' : 'GOCSPX-…'}
                type={showSecret ? 'text' : 'password'} autoComplete="new-password"
              />
              <button
                type="button" disabled={save.isPending} onClick={() => setShowSecret((v) => !v)}
                aria-pressed={showSecret}
                aria-label={showSecret ? 'Hide secret' : 'Show secret'}
                title={showSecret ? 'Hide secret' : 'Show secret'}
                className="calm-secret-eye"
              >
                {showSecret ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>
          </div>
          <div>
            <label className="calm-field" htmlFor="calm-oauth-allowed-domains">
              Allowed domains <span className="calm-mut" style={{ fontWeight: 400 }}>(comma-separated; empty = any existing account)</span>
            </label>
            <input
              id="calm-oauth-allowed-domains" name="oauth-allowed-domains"
              className="calm-input calm-mono"
              value={domains ?? cfg.allowed_domains.join(', ')} disabled={save.isPending}
              onChange={(e) => setDomains(e.target.value)}
              placeholder="example.com"
            />
            <p className="calm-mut" style={{ marginTop: 4, fontSize: 11 }}>
              Security default: SSO never auto-creates accounts — it only links to existing users by email. A domain
              allowlist is strongly recommended.
            </p>
          </div>

          <div className="calm-field">
            <label htmlFor="calm-oauth-redirect-uri">Authorized redirect URI (Google Cloud → OAuth client → add this)</label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                id="calm-oauth-redirect-uri" name="oauth-redirect-uri" readOnly
                value={redirectUri} onFocus={(e) => e.target.select()}
                className="calm-input calm-mono" style={{ fontSize: 11, color: 'var(--calm-accent-deep)' }}
              />
              <button
                type="button" disabled={save.isPending} onClick={() => void copyRedirectUri(redirectUri)}
                aria-label="Copy redirect URI" title="Copy redirect URI"
                className="calm-btn" style={{ flexShrink: 0 }}
              >
                {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
                <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          {error && (
            <p role="alert" style={{ display: 'flex', gap: 6, alignItems: 'center', borderRadius: 8, padding: 8, fontSize: 12, background: 'var(--calm-warn-bg)', color: 'var(--calm-warn)' }}>
              <TriangleAlert className="h-4 w-4" aria-hidden="true" /> {error}
            </p>
          )}
          {saved && (
            <p role="status" style={{ display: 'flex', gap: 6, alignItems: 'center', borderRadius: 8, padding: 8, fontSize: 12, background: 'var(--calm-accent-soft)', color: 'var(--calm-accent-deep)' }}>
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Saved.
            </p>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="submit" className="calm-btn primary" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save configuration'}
            </button>
          </div>
        </form>
      </section>

      <p className="calm-mut" style={{ fontSize: 11, lineHeight: 1.6 }}>
        Setup: Google Cloud Console → APIs &amp; Services → Credentials → Create OAuth client ID (Web application) →
        add the redirect URI above → paste the client ID + secret here → enable SSO. First sign-in test: use a Google
        account whose email already exists in ITMS (admin creates the account first if needed).
      </p>
    </div>
  );
}
