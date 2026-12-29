import ChangelogPage from '@/components/ChangelogPage';

/**
 * Opus Changelog (/changelog, opus override) — full-history manifest page.
 * Markup + manifest loading live in components/ChangelogPage.tsx (shared
 * with the glass fallback); under the opus family it renders the
 * .op-changelog-* classes scoped in opus.css. No admin/staff gate:
 * any signed-in user may read it (see PORTAL_EXEMPT in OpusPortalShell).
 */
export default function OpusChangelog() {
  return <ChangelogPage />;
}
