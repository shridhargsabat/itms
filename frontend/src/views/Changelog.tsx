import ChangelogPage from '@/components/ChangelogPage';

/**
 * Glass Changelog (/changelog) — the fallback for glass/calm/console/neu.
 * Markup + manifest loading live in components/ChangelogPage.tsx (shared
 * with the opus view); this view renders semantic Tailwind/token classes
 * so it stays legible in every family that has no override.
 */
export default function Changelog() {
  return <ChangelogPage />;
}
