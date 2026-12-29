import { lazy, useEffect, useState, type ComponentType, type LazyExoticComponent } from 'react';
import { getThemeFamily, onThemeChanged } from '@/lib/theme';
import { isThemeFamily, type ThemeFamily } from '@/lib/theme-registry';

/**
 * Per-family view registry (redesign P0).
 *
 * Each route key resolves through the current design family: a family that
 * has built its own view for that route wins, otherwise today's view (the
 * `GLASS_VIEWS` lazy import, unchanged from the pre-family main.tsx) renders.
 * With no overrides registered yet, every family renders the glass views —
 * byte-identical behaviour. P1+ registers a family view by adding one entry:
 *
 *   calm: { DASHBOARD: lazy(() => import('@/views/calm/Dashboard')) }
 *
 * Static maps only (no dynamic require): the type checker proves every key
 * and every registered override exists.
 */
export type RouteKey =
  | 'DASHBOARD'
  | 'ANALYTICS'
  | 'ASSETS'
  | 'WARRANTY'
  | 'ONBOARDING'
  | 'NOTIFICATIONS'
  | 'REQUESTS'
  | 'LICENSES'
  | 'TICKETS'
  | 'CMDB'
  | 'AUDIT'
  | 'MASTERS'
  | 'SETTINGS'
  | 'OFFLINE'
  | 'ACCOUNT'
  | 'KB'
  | 'REPORTS'
  | 'SCAN'
  | 'LABELS'
  | 'CHANGELOG'
  | 'NOT_FOUND'
  | 'LOGIN'
  | 'PASSWORD_FLOW'
  | 'OAUTH_CALLBACK';

/** All routed views take no props (see views/*.tsx default exports). */
export type ViewComponent = LazyExoticComponent<ComponentType<object>>;

/** Today's views — the fallback for every family and route. */
export const GLASS_VIEWS: Record<RouteKey, ViewComponent> = {
  DASHBOARD: lazy(() => import('@/views/Dashboard')),
  // F2 (#448): `/analytics` aliases the glass Dashboard for glass and as the
  // fallback for families without their own analytics view.
  ANALYTICS: lazy(() => import('@/views/Dashboard')),
  ASSETS: lazy(() => import('@/views/Assets')),
  WARRANTY: lazy(() => import('@/views/Warranty')),
  ONBOARDING: lazy(() => import('@/views/Onboarding')),
  NOTIFICATIONS: lazy(() => import('@/views/Notifications')),
  REQUESTS: lazy(() => import('@/views/Requests')),
  LICENSES: lazy(() => import('@/views/Licenses')),
  TICKETS: lazy(() => import('@/views/Tickets')),
  CMDB: lazy(() => import('@/views/CMDB')),
  AUDIT: lazy(() => import('@/views/AuditLog')),
  MASTERS: lazy(() => import('@/views/Masters')),
  SETTINGS: lazy(() => import('@/views/Settings')),
  OFFLINE: lazy(() => import('@/views/Offline')),
  ACCOUNT: lazy(() => import('@/views/Account')),
  KB: lazy(() => import('@/views/KnowledgeBase')),
  REPORTS: lazy(() => import('@/views/Reports')),
  SCAN: lazy(() => import('@/views/Scan')),
  LABELS: lazy(() => import('@/views/Labels')),
  CHANGELOG: lazy(() => import('@/views/Changelog')),
  NOT_FOUND: lazy(() => import('@/views/NotFound')),
  LOGIN: lazy(() => import('@/views/Login')),
  PASSWORD_FLOW: lazy(() => import('@/views/PasswordFlow')),
  OAUTH_CALLBACK: lazy(() => import('@/views/OAuthCallback')),
};

/**
 * Per-family overrides, filled in as each family lands (P1 calm, P3 console).
 * Partial by design: a missing route falls back to the glass view above.
 */
export const FAMILY_VIEWS: Record<Exclude<ThemeFamily, 'glass'>, Partial<Record<RouteKey, ViewComponent>>> = {
  calm: {
    DASHBOARD: lazy(() => import('@/calm/CalmDashboard')),
    ANALYTICS: lazy(() => import('@/calm/CalmDashboard')),
    ASSETS: lazy(() => import('@/calm/CalmAssets')),
    TICKETS: lazy(() => import('@/calm/CalmTickets')),
    LICENSES: lazy(() => import('@/calm/CalmLicenses')),
    WARRANTY: lazy(() => import('@/calm/CalmWarranty')),
    LABELS: lazy(() => import('@/calm/CalmLabels')),
    REQUESTS: lazy(() => import('@/calm/CalmRequests')),
    CMDB: lazy(() => import('@/calm/CalmCMDB')),
    MASTERS: lazy(() => import('@/calm/CalmMasters')),
    SETTINGS: lazy(() => import('@/calm/CalmSettings')),
    ACCOUNT: lazy(() => import('@/calm/CalmAccount')),
    NOTIFICATIONS: lazy(() => import('@/calm/CalmNotifications')),
    ONBOARDING: lazy(() => import('@/calm/CalmOnboarding')),
    AUDIT: lazy(() => import('@/calm/CalmAuditLog')),
    KB: lazy(() => import('@/calm/CalmKnowledgeBase')),
    REPORTS: lazy(() => import('@/calm/CalmReports')),
    SCAN: lazy(() => import('@/calm/CalmScan')),
    PASSWORD_FLOW: lazy(() => import('@/calm/CalmPasswordFlow')),
    OAUTH_CALLBACK: lazy(() => import('@/calm/CalmOAuthCallback')),
    OFFLINE: lazy(() => import('@/calm/CalmOffline')),
    NOT_FOUND: lazy(() => import('@/calm/CalmNotFound')),
  },
  console: {
    DASHBOARD: lazy(() => import('@/console/ConsoleDashboard')),
    ANALYTICS: lazy(() => import('@/console/ConsoleDashboard')),
    ASSETS: lazy(() => import('@/console/ConsoleAssets')),
    TICKETS: lazy(() => import('@/console/ConsoleTickets')),
    LICENSES: lazy(() => import('@/console/ConsoleLicenses')),
    WARRANTY: lazy(() => import('@/console/ConsoleWarranty')),
    LABELS: lazy(() => import('@/console/ConsoleLabels')),
    REQUESTS: lazy(() => import('@/console/ConsoleRequests')),
    CMDB: lazy(() => import('@/console/ConsoleCMDB')),
    MASTERS: lazy(() => import('@/console/ConsoleMasters')),
    SETTINGS: lazy(() => import('@/console/ConsoleSettings')),
    ACCOUNT: lazy(() => import('@/console/ConsoleAccount')),
    NOTIFICATIONS: lazy(() => import('@/console/ConsoleNotifications')),
    ONBOARDING: lazy(() => import('@/console/ConsoleOnboarding')),
    AUDIT: lazy(() => import('@/console/ConsoleAuditLog')),
    KB: lazy(() => import('@/console/ConsoleKnowledgeBase')),
    REPORTS: lazy(() => import('@/console/ConsoleReports')),
    SCAN: lazy(() => import('@/console/ConsoleScan')),
    PASSWORD_FLOW: lazy(() => import('@/console/ConsolePasswordFlow')),
    OAUTH_CALLBACK: lazy(() => import('@/console/ConsoleOAuthCallback')),
    OFFLINE: lazy(() => import('@/console/ConsoleOffline')),
    NOT_FOUND: lazy(() => import('@/console/ConsoleNotFound')),
  },
  neu: {
    DASHBOARD: lazy(() => import('@/neu/NeuDashboard')),
    ANALYTICS: lazy(() => import('@/neu/NeuDashboard')),
    ASSETS: lazy(() => import('@/neu/NeuAssets')),
    TICKETS: lazy(() => import('@/neu/NeuTickets')),
    LICENSES: lazy(() => import('@/neu/NeuLicenses')),
    WARRANTY: lazy(() => import('@/neu/NeuWarranty')),
    LABELS: lazy(() => import('@/neu/NeuLabels')),
    REQUESTS: lazy(() => import('@/neu/NeuRequests')),
    CMDB: lazy(() => import('@/neu/NeuCMDB')),
    MASTERS: lazy(() => import('@/neu/NeuMasters')),
    SETTINGS: lazy(() => import('@/neu/NeuSettings')),
    ACCOUNT: lazy(() => import('@/neu/NeuAccount')),
    NOTIFICATIONS: lazy(() => import('@/neu/NeuNotifications')),
    ONBOARDING: lazy(() => import('@/neu/NeuOnboarding')),
    AUDIT: lazy(() => import('@/neu/NeuAuditLog')),
    KB: lazy(() => import('@/neu/NeuKnowledgeBase')),
    REPORTS: lazy(() => import('@/neu/NeuReports')),
    SCAN: lazy(() => import('@/neu/NeuScan')),
    PASSWORD_FLOW: lazy(() => import('@/neu/NeuPasswordFlow')),
    OAUTH_CALLBACK: lazy(() => import('@/neu/NeuOAuthCallback')),
    OFFLINE: lazy(() => import('@/neu/NeuOffline')),
    NOT_FOUND: lazy(() => import('@/neu/NeuNotFound')),
  },
  // Opus (F1 #447, F2 #448): Today at `/`, Dashboard at `/analytics`; every
  // other route falls back to the glass view inside OpusShell until its
  // slice lands.
  opus: {
    DASHBOARD: lazy(() => import('@/opus/OpusToday')),
    ANALYTICS: lazy(() => import('@/opus/OpusDashboard')),
    TICKETS: lazy(() => import('@/opus/OpusTickets')),
    ASSETS: lazy(() => import('@/opus/OpusAssets')),
    WARRANTY: lazy(() => import('@/opus/OpusWarranty')),
    LICENSES: lazy(() => import('@/opus/OpusLicenses')),
    ONBOARDING: lazy(() => import('@/opus/OpusOnboarding')),
    REQUESTS: lazy(() => import('@/opus/OpusRequests')),
    KB: lazy(() => import('@/opus/OpusKnowledgeBase')),
    REPORTS: lazy(() => import('@/opus/OpusReports')),
    CMDB: lazy(() => import('@/opus/OpusCMDB')),
    AUDIT: lazy(() => import('@/opus/OpusAuditLog')),
    MASTERS: lazy(() => import('@/opus/OpusMasters')),
    SETTINGS: lazy(() => import('@/opus/OpusSettings')),
    NOTIFICATIONS: lazy(() => import('@/opus/OpusNotifications')),
    ACCOUNT: lazy(() => import('@/opus/OpusAccount')),
    LABELS: lazy(() => import('@/opus/OpusLabels')),
    CHANGELOG: lazy(() => import('@/opus/OpusChangelog')),
    SCAN: lazy(() => import('@/opus/OpusScan')),
    // F11 (#457): auth/leaf views. LOGIN stays glass-resolved (the Opus
    // login is a skin selected via skinForTheme, not a registry override).
    PASSWORD_FLOW: lazy(() => import('@/opus/OpusPasswordFlow')),
    OAUTH_CALLBACK: lazy(() => import('@/opus/OpusOAuthCallback')),
    OFFLINE: lazy(() => import('@/opus/OpusOffline')),
    NOT_FOUND: lazy(() => import('@/opus/OpusNotFound')),
  },
};

/**
 * Resolve the view component for a route + family. Unknown families and
 * routes without a family override fall back to today's glass view, so a
 * partial family can never break a route.
 */
export function resolveFamilyView(name: RouteKey, family: unknown): ViewComponent {
  const fam: ThemeFamily = isThemeFamily(family) ? family : 'glass';
  if (fam !== 'glass') {
    return FAMILY_VIEWS[fam][name] ?? GLASS_VIEWS[name];
  }
  return GLASS_VIEWS[name];
}

/** Current family, kept in sync with theme changes from anywhere. */
export function useThemeFamily(): ThemeFamily {
  const [family, setFamily] = useState<ThemeFamily>(getThemeFamily);
  useEffect(() => {
    setFamily(getThemeFamily());
    return onThemeChanged(() => setFamily(getThemeFamily()));
  }, []);
  return family;
}

/**
 * Route element that renders the current family's view for `name`.
 * Relies on the app-level <Suspense> in main.tsx (same fallback as the
 * direct lazy routes it replaces). While every family resolves to the same
 * glass component identity, switching themes never remounts the view.
 */
export function FamilyView({ name }: { name: RouteKey }) {
  const family = useThemeFamily();
  const View = resolveFamilyView(name, family);
  return <View />;
}
