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
 *   calm: { DASHBOARD: lazyView(() => import('@/views/calm/Dashboard')) }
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

/**
 * Loader registry behind every lazy view below: `lazyView` is `lazy` plus
 * remembering the factory, so a shell can warm a route chunk on
 * pointer-down (`preloadViewChunkForPath`) and the subsequent navigation
 * never suspends. Calling the factory early is safe — Vite/React cache
 * the module, and the real lazy component reuses it.
 */
const VIEW_LOADERS = new WeakMap<object, () => Promise<unknown>>();

function lazyView(loader: () => Promise<{ default: ComponentType<object> }>): ViewComponent {
  const component = lazy(loader);
  VIEW_LOADERS.set(component, loader as () => Promise<unknown>);
  return component;
}

/** Today's views — the fallback for every family and route. */
export const GLASS_VIEWS: Record<RouteKey, ViewComponent> = {
  DASHBOARD: lazyView(() => import('@/views/Dashboard')),
  // F2 (#448): `/analytics` aliases the glass Dashboard for glass and as the
  // fallback for families without their own analytics view.
  ANALYTICS: lazyView(() => import('@/views/Dashboard')),
  ASSETS: lazyView(() => import('@/views/Assets')),
  WARRANTY: lazyView(() => import('@/views/Warranty')),
  ONBOARDING: lazyView(() => import('@/views/Onboarding')),
  NOTIFICATIONS: lazyView(() => import('@/views/Notifications')),
  REQUESTS: lazyView(() => import('@/views/Requests')),
  LICENSES: lazyView(() => import('@/views/Licenses')),
  TICKETS: lazyView(() => import('@/views/Tickets')),
  CMDB: lazyView(() => import('@/views/CMDB')),
  AUDIT: lazyView(() => import('@/views/AuditLog')),
  MASTERS: lazyView(() => import('@/views/Masters')),
  SETTINGS: lazyView(() => import('@/views/Settings')),
  OFFLINE: lazyView(() => import('@/views/Offline')),
  ACCOUNT: lazyView(() => import('@/views/Account')),
  KB: lazyView(() => import('@/views/KnowledgeBase')),
  REPORTS: lazyView(() => import('@/views/Reports')),
  SCAN: lazyView(() => import('@/views/Scan')),
  LABELS: lazyView(() => import('@/views/Labels')),
  CHANGELOG: lazyView(() => import('@/views/Changelog')),
  NOT_FOUND: lazyView(() => import('@/views/NotFound')),
  LOGIN: lazyView(() => import('@/views/Login')),
  PASSWORD_FLOW: lazyView(() => import('@/views/PasswordFlow')),
  OAUTH_CALLBACK: lazyView(() => import('@/views/OAuthCallback')),
};

/**
 * Per-family overrides, filled in as each family lands (P1 calm, P3 console).
 * Partial by design: a missing route falls back to the glass view above.
 */
export const FAMILY_VIEWS: Record<Exclude<ThemeFamily, 'glass'>, Partial<Record<RouteKey, ViewComponent>>> = {
  calm: {
    DASHBOARD: lazyView(() => import('@/calm/CalmDashboard')),
    ANALYTICS: lazyView(() => import('@/calm/CalmDashboard')),
    ASSETS: lazyView(() => import('@/calm/CalmAssets')),
    TICKETS: lazyView(() => import('@/calm/CalmTickets')),
    LICENSES: lazyView(() => import('@/calm/CalmLicenses')),
    WARRANTY: lazyView(() => import('@/calm/CalmWarranty')),
    LABELS: lazyView(() => import('@/calm/CalmLabels')),
    REQUESTS: lazyView(() => import('@/calm/CalmRequests')),
    CMDB: lazyView(() => import('@/calm/CalmCMDB')),
    MASTERS: lazyView(() => import('@/calm/CalmMasters')),
    SETTINGS: lazyView(() => import('@/calm/CalmSettings')),
    ACCOUNT: lazyView(() => import('@/calm/CalmAccount')),
    NOTIFICATIONS: lazyView(() => import('@/calm/CalmNotifications')),
    ONBOARDING: lazyView(() => import('@/calm/CalmOnboarding')),
    AUDIT: lazyView(() => import('@/calm/CalmAuditLog')),
    KB: lazyView(() => import('@/calm/CalmKnowledgeBase')),
    REPORTS: lazyView(() => import('@/calm/CalmReports')),
    SCAN: lazyView(() => import('@/calm/CalmScan')),
    PASSWORD_FLOW: lazyView(() => import('@/calm/CalmPasswordFlow')),
    OAUTH_CALLBACK: lazyView(() => import('@/calm/CalmOAuthCallback')),
    OFFLINE: lazyView(() => import('@/calm/CalmOffline')),
    NOT_FOUND: lazyView(() => import('@/calm/CalmNotFound')),
  },
  console: {
    DASHBOARD: lazyView(() => import('@/console/ConsoleDashboard')),
    ANALYTICS: lazyView(() => import('@/console/ConsoleDashboard')),
    ASSETS: lazyView(() => import('@/console/ConsoleAssets')),
    TICKETS: lazyView(() => import('@/console/ConsoleTickets')),
    LICENSES: lazyView(() => import('@/console/ConsoleLicenses')),
    WARRANTY: lazyView(() => import('@/console/ConsoleWarranty')),
    LABELS: lazyView(() => import('@/console/ConsoleLabels')),
    REQUESTS: lazyView(() => import('@/console/ConsoleRequests')),
    CMDB: lazyView(() => import('@/console/ConsoleCMDB')),
    MASTERS: lazyView(() => import('@/console/ConsoleMasters')),
    SETTINGS: lazyView(() => import('@/console/ConsoleSettings')),
    ACCOUNT: lazyView(() => import('@/console/ConsoleAccount')),
    NOTIFICATIONS: lazyView(() => import('@/console/ConsoleNotifications')),
    ONBOARDING: lazyView(() => import('@/console/ConsoleOnboarding')),
    AUDIT: lazyView(() => import('@/console/ConsoleAuditLog')),
    KB: lazyView(() => import('@/console/ConsoleKnowledgeBase')),
    REPORTS: lazyView(() => import('@/console/ConsoleReports')),
    SCAN: lazyView(() => import('@/console/ConsoleScan')),
    PASSWORD_FLOW: lazyView(() => import('@/console/ConsolePasswordFlow')),
    OAUTH_CALLBACK: lazyView(() => import('@/console/ConsoleOAuthCallback')),
    OFFLINE: lazyView(() => import('@/console/ConsoleOffline')),
    NOT_FOUND: lazyView(() => import('@/console/ConsoleNotFound')),
  },
  neu: {
    DASHBOARD: lazyView(() => import('@/neu/NeuDashboard')),
    ANALYTICS: lazyView(() => import('@/neu/NeuDashboard')),
    ASSETS: lazyView(() => import('@/neu/NeuAssets')),
    TICKETS: lazyView(() => import('@/neu/NeuTickets')),
    LICENSES: lazyView(() => import('@/neu/NeuLicenses')),
    WARRANTY: lazyView(() => import('@/neu/NeuWarranty')),
    LABELS: lazyView(() => import('@/neu/NeuLabels')),
    REQUESTS: lazyView(() => import('@/neu/NeuRequests')),
    CMDB: lazyView(() => import('@/neu/NeuCMDB')),
    MASTERS: lazyView(() => import('@/neu/NeuMasters')),
    SETTINGS: lazyView(() => import('@/neu/NeuSettings')),
    ACCOUNT: lazyView(() => import('@/neu/NeuAccount')),
    NOTIFICATIONS: lazyView(() => import('@/neu/NeuNotifications')),
    ONBOARDING: lazyView(() => import('@/neu/NeuOnboarding')),
    AUDIT: lazyView(() => import('@/neu/NeuAuditLog')),
    KB: lazyView(() => import('@/neu/NeuKnowledgeBase')),
    REPORTS: lazyView(() => import('@/neu/NeuReports')),
    SCAN: lazyView(() => import('@/neu/NeuScan')),
    PASSWORD_FLOW: lazyView(() => import('@/neu/NeuPasswordFlow')),
    OAUTH_CALLBACK: lazyView(() => import('@/neu/NeuOAuthCallback')),
    OFFLINE: lazyView(() => import('@/neu/NeuOffline')),
    NOT_FOUND: lazyView(() => import('@/neu/NeuNotFound')),
  },
  // Opus (F1 #447, F2 #448): Today at `/`, Dashboard at `/analytics`; every
  // other route falls back to the glass view inside OpusShell until its
  // slice lands.
  opus: {
    DASHBOARD: lazyView(() => import('@/opus/OpusToday')),
    ANALYTICS: lazyView(() => import('@/opus/OpusDashboard')),
    TICKETS: lazyView(() => import('@/opus/OpusTickets')),
    ASSETS: lazyView(() => import('@/opus/OpusAssets')),
    WARRANTY: lazyView(() => import('@/opus/OpusWarranty')),
    LICENSES: lazyView(() => import('@/opus/OpusLicenses')),
    ONBOARDING: lazyView(() => import('@/opus/OpusOnboarding')),
    REQUESTS: lazyView(() => import('@/opus/OpusRequests')),
    KB: lazyView(() => import('@/opus/OpusKnowledgeBase')),
    REPORTS: lazyView(() => import('@/opus/OpusReports')),
    CMDB: lazyView(() => import('@/opus/OpusCMDB')),
    AUDIT: lazyView(() => import('@/opus/OpusAuditLog')),
    MASTERS: lazyView(() => import('@/opus/OpusMasters')),
    SETTINGS: lazyView(() => import('@/opus/OpusSettings')),
    NOTIFICATIONS: lazyView(() => import('@/opus/OpusNotifications')),
    ACCOUNT: lazyView(() => import('@/opus/OpusAccount')),
    LABELS: lazyView(() => import('@/opus/OpusLabels')),
    CHANGELOG: lazyView(() => import('@/opus/OpusChangelog')),
    SCAN: lazyView(() => import('@/opus/OpusScan')),
    // F11 (#457): auth/leaf views. LOGIN stays glass-resolved (the Opus
    // login is a skin selected via skinForTheme, not a registry override).
    PASSWORD_FLOW: lazyView(() => import('@/opus/OpusPasswordFlow')),
    OAUTH_CALLBACK: lazyView(() => import('@/opus/OpusOAuthCallback')),
    OFFLINE: lazyView(() => import('@/opus/OpusOffline')),
    NOT_FOUND: lazyView(() => import('@/opus/OpusNotFound')),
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

/** Workspace path -> registry key (main.tsx route table). `/apps` has no
 *  RouteKey (opus-only gate in OpusAppsGate) and is handled separately. */
export const PATH_ROUTE_KEYS: Record<string, RouteKey> = {
  '/': 'DASHBOARD',
  '/analytics': 'ANALYTICS',
  '/assets': 'ASSETS',
  '/warranty': 'WARRANTY',
  '/onboarding': 'ONBOARDING',
  '/notifications': 'NOTIFICATIONS',
  '/requests': 'REQUESTS',
  '/licenses': 'LICENSES',
  '/tickets': 'TICKETS',
  '/cmdb': 'CMDB',
  '/audit': 'AUDIT',
  '/masters': 'MASTERS',
  '/settings': 'SETTINGS',
  '/offline': 'OFFLINE',
  '/account': 'ACCOUNT',
  '/kb': 'KB',
  '/reports': 'REPORTS',
  '/scan': 'SCAN',
  '/labels': 'LABELS',
  '/changelog': 'CHANGELOG',
};

/**
 * Warm the lazy chunk for `path` in `family` (shells call this on
 * pointer-down, before the click navigates). Best-effort: a failed
 * preload is swallowed — the real lazy import retries on navigation.
 */
export function preloadViewChunkForPath(path: string, family: unknown): void {
  try {
    if (path === '/apps') {
      void import('@/opus/OpusApps').catch(() => {});
      return;
    }
    const name = PATH_ROUTE_KEYS[path];
    if (!name) return;
    const loader = VIEW_LOADERS.get(resolveFamilyView(name, family));
    void loader?.().catch(() => {});
  } catch {
    // Preload is an optimisation only; navigation imports lazily anyway.
  }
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
