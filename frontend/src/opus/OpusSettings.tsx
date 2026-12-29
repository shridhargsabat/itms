import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, Copy, Eye, EyeOff, ShieldCheck, TriangleAlert } from 'lucide-react';
import { getOAuthAdmin, updateOAuthAdmin } from '@/api/client';
import type { OAuthConfig } from '@/api/types';
import ThemeManager, { THEMES } from '@/components/ThemeManager';
import { getThemeMode, onThemeChanged, type ThemeMode } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { Collapsible } from '@/motion';

function CurrentThemeSummary() {
  const [mode, setMode] = useState<ThemeMode>(getThemeMode());
  useEffect(() => onThemeChanged(() => setMode(getThemeMode())), []);
  const meta = THEMES.find((t) => t.value === mode) ?? THEMES.find((t) => t.value === 'light') ?? THEMES[0];
  const Icon = meta.icon;
  return (
    <div className="op-set-theme">
      <Icon className="op-set-themeicon" aria-hidden="true" />
      <div className="op-set-themetext">
        <p className="op-set-themename">{meta.label}</p>
        <p className="op-quiet op-set-themedesc">{meta.description}</p>
      </div>
    </div>
  );
}

/** Opus Settings — parity with glass views/Settings.tsx (authority) via the
 *  Calm-fixed semantics: Appearance (theme preference synced via
 *  PUT /auth/theme through the shared bare ThemeManager) + Google SSO admin
 *  config. Glass exposes no other sections, so none are invented. Local
 *  overrides start undefined so `?? cfg.*` hydration works (R3-FE-01): an
 *  untouched Save round-trips the server config instead of flashing the
 *  phantom-OFF/empty form. The client secret is write-only — GET returns
 * `has_secret` only, empty on save means keep the stored secret.
 *
 * Motion (C9): the SSO switch knob rides the shared C2 transform binding
 * (translateX, token-timed in opus.css — no `left` animation, no native
 * control beyond the existing checkbox). The dependent config fields live
 * in the shared Collapsible, open only while SSO is enabled; the banner,
 * error/saved feedback and the Save action stay outside it so disabling
 * SSO (or saving untouched) remains reachable with the fields collapsed. */
export default function OpusSettings() {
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
      <div className="op-set">
        <div className="op-page-head">
          <div>
            <h1>Settings</h1>
            <p>Appearance + Google SSO — configured here, no server edits needed.</p>
          </div>
        </div>
        <div className="op-set-panel op-set-state" role="status">Loading settings…</div>
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="op-set">
        <div className="op-page-head">
          <div>
            <h1>Settings</h1>
            <p>Appearance + Google SSO — configured here, no server edits needed.</p>
          </div>
        </div>
        <div role="alert" className="op-set-panel op-set-state">
          <p className="op-set-state-title">Couldn&apos;t load the SSO configuration.</p>
          <button type="button" className="op-btn" onClick={() => void refetch()}>Retry</button>
        </div>
      </div>
    );
  }

  const cfg: OAuthConfig = data;
  const effectiveEnabled = enabled ?? cfg.enabled;
  const redirectUri = `${window.location.origin}/api/v1/auth/oauth/callback`;

  return (
    <div className="op-set">
      <div className="op-page-head">
        <div>
          <h1>Settings</h1>
          <p>Appearance + Google SSO — configured here, no server edits needed.</p>
        </div>
      </div>

      <section className="op-set-panel" aria-label="Appearance">
        <div className="op-set-headrow">
          <div className="op-set-headtext">
            <h2 className="op-set-h2">Appearance</h2>
            <CurrentThemeSummary />
          </div>
          <button type="button" className="op-btn" disabled={save.isPending} onClick={() => setThemeOpen(true)}>Change theme</button>
        </div>
        <p className="op-set-note">
          Your theme follows your account — change it on any device and it syncs everywhere.
        </p>
      </section>
      <ThemeManager open={themeOpen} onClose={() => setThemeOpen(false)} />

      <section className="op-set-panel" aria-label="Google SSO">
        <div className="op-set-headrow">
          <div className="op-set-ssotitle">
            <ShieldCheck className="op-set-shield" aria-hidden="true" />
            <div className="op-set-headtext">
              <h2 className="op-set-h2">Sign in with Google</h2>
              <p className="op-quiet op-set-sub">
                Users sign in with their Google account and get linked to their existing ITMS account by email.
              </p>
            </div>
          </div>
          <label className="op-set-switchwrap">
            <span className="op-sr-only">Google sign-in enabled</span>
            <input
              name="google-signin-enabled" type="checkbox"
              checked={effectiveEnabled} disabled={save.isPending}
              onChange={(e) => setEnabled(e.target.checked)}
              className="op-set-switchinput"
            />
            <span className={cn('op-set-switch', effectiveEnabled && 'on')} data-mo-switch="" aria-hidden="true"><span className="op-set-switchknob" /></span>
          </label>
        </div>

        {effectiveEnabled ? (
          <p role="status" className="op-set-banner on">
            SSO is enabled — the login page shows “Continue with Google”. Local logins stay available as fallback.
          </p>
        ) : (
          <p className="op-set-banner off">
            Disabled — local accounts remain the only way in. (Recommended until you&apos;ve added your Google client.)
          </p>
        )}

        <form
          className="op-set-form"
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
          <Collapsible open={effectiveEnabled} id="opus-oauth-config-fields">
            <div style={{ display: 'grid', gap: 16, minWidth: 0 }}>
          <label className="op-set-field" htmlFor="opus-oauth-client-id">
            OAuth Client ID
            <input
              id="opus-oauth-client-id" name="oauth-client-id" className="op-set-input op-set-mono"
              value={clientId ?? cfg.client_id} disabled={save.isPending}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="1234567890-xxxx.apps.googleusercontent.com"
            />
          </label>
          <div className="op-set-field">
            <label htmlFor="opus-oauth-client-secret">OAuth Client Secret</label>
            <div className="op-set-secretwrap">
              <input
                id="opus-oauth-client-secret" name="oauth-client-secret"
                className="op-set-input op-set-mono op-set-secretinput"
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
                className="op-set-eye"
              >
                {showSecret ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              </button>
            </div>
          </div>
          <div>
            <label className="op-set-field" htmlFor="opus-oauth-allowed-domains">
              Allowed domains <span className="op-quiet op-set-fieldhint">(comma-separated; empty = any existing account)</span>
            </label>
            <input
              id="opus-oauth-allowed-domains" name="oauth-allowed-domains"
              className="op-set-input op-set-mono"
              value={domains ?? cfg.allowed_domains.join(', ')} disabled={save.isPending}
              onChange={(e) => setDomains(e.target.value)}
              placeholder="example.com"
            />
            <p className="op-quiet op-set-domainsnote">
              Security default: SSO never auto-creates accounts — it only links to existing users by email. A domain
              allowlist is strongly recommended.
            </p>
          </div>

          <div>
            <label className="op-set-field" htmlFor="opus-oauth-redirect-uri">Authorized redirect URI (Google Cloud → OAuth client → add this)</label>
            <div className="op-set-redirectrow">
              <input
                id="opus-oauth-redirect-uri" name="oauth-redirect-uri" readOnly
                value={redirectUri} onFocus={(e) => e.target.select()}
                className="op-set-input op-set-mono op-set-redirectinput"
              />
              <button
                type="button" disabled={save.isPending} onClick={() => void copyRedirectUri(redirectUri)}
                aria-label="Copy redirect URI" title="Copy redirect URI"
                className="op-btn op-set-copybtn"
              >
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <p className="op-quiet op-set-footnote">
            Setup: Google Cloud Console → APIs &amp; Services → Credentials → Create OAuth client ID (Web application) →
            add the redirect URI above → paste the client ID + secret here → enable SSO. First sign-in test: use a Google
            account whose email already exists in ITMS (admin creates the account first if needed).
          </p>
            </div>
          </Collapsible>

          {error && (
            <p role="alert" className="op-set-alert">
              <TriangleAlert aria-hidden="true" /> {error}
            </p>
          )}
          {saved && (
            <p role="status" className="op-set-saved">
              <CheckCircle2 aria-hidden="true" /> Saved.
            </p>
          )}
          <div className="op-set-actions">
            <button type="submit" className="op-btn primary" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save configuration'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
