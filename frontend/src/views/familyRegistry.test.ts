import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAMILY_VIEWS, GLASS_VIEWS, resolveFamilyView, type RouteKey } from './familyRegistry';
import { PORTAL_ROUTES } from '../opus/OpusPortalShell';

const ROUTES = Object.keys(GLASS_VIEWS) as RouteKey[];

describe('family view registry', () => {
  it('registers every routed view exactly once', () => {
    expect(ROUTES).toHaveLength(24);
    expect(new Set(ROUTES).size).toBe(ROUTES.length);
    expect(ROUTES).toContain('DASHBOARD');
    expect(ROUTES).toContain('ANALYTICS');
    expect(ROUTES).toContain('ASSETS');
    expect(ROUTES).toContain('TICKETS');
    expect(ROUTES).toContain('NOT_FOUND');
    expect(ROUTES).toContain('LOGIN');
    expect(ROUTES).toContain('CHANGELOG');
  });

  it('glass family resolves to the glass view for every route', () => {
    ROUTES.forEach((r) => expect(resolveFamilyView(r, 'glass')).toBe(GLASS_VIEWS[r]));
  });

  it('calm overrides dashboard/assets/tickets (P1) + licenses/warranty/labels/requests (P2-A) + cmdb/masters/settings (P2-B) + account/notifications/onboarding/audit (P2-C) + kb/reports/scan (P2-D) + password-flow/oauth-callback/offline/not-found (P2-E) and falls back to glass elsewhere; console overrides dashboard/assets/tickets (P3-A) + licenses/warranty/labels/requests/cmdb/masters (P3-B) + settings/account/notifications/onboarding/audit (P3-C) + kb/reports/scan/password-flow/oauth-callback/offline/not-found (P3-D) and falls back elsewhere', () => {
    const calmRoutes = ['ACCOUNT', 'ANALYTICS', 'ASSETS', 'AUDIT', 'CMDB', 'DASHBOARD', 'KB', 'LABELS', 'LICENSES', 'MASTERS', 'NOTIFICATIONS', 'NOT_FOUND', 'OAUTH_CALLBACK', 'OFFLINE', 'ONBOARDING', 'PASSWORD_FLOW', 'REPORTS', 'REQUESTS', 'SCAN', 'SETTINGS', 'TICKETS', 'WARRANTY'];
    const consoleRoutes = ['ACCOUNT', 'ANALYTICS', 'ASSETS', 'AUDIT', 'CMDB', 'DASHBOARD', 'KB', 'LABELS', 'LICENSES', 'MASTERS', 'NOTIFICATIONS', 'NOT_FOUND', 'OAUTH_CALLBACK', 'OFFLINE', 'ONBOARDING', 'PASSWORD_FLOW', 'REPORTS', 'REQUESTS', 'SCAN', 'SETTINGS', 'TICKETS', 'WARRANTY'];
    expect(Object.keys(FAMILY_VIEWS.calm).sort()).toEqual(calmRoutes);
    expect(Object.keys(FAMILY_VIEWS.console).sort()).toEqual(consoleRoutes);
    // Neu (P6 slice 1 + N2 + N3 + N4 + N5 + N6 + N7): DASHBOARD + ASSETS/TICKETS + LICENSES/
    // WARRANTY/LABELS/REQUESTS + CMDB/MASTERS/SETTINGS + ACCOUNT/NOTIFICATIONS/
    // ONBOARDING/AUDIT + KB/REPORTS/SCAN + PASSWORD_FLOW/OAUTH_CALLBACK/OFFLINE/
    // NOT_FOUND — every route except LOGIN (which is a skin, not a registry view).
    const neuRoutes = ['ACCOUNT', 'ANALYTICS', 'ASSETS', 'AUDIT', 'CMDB', 'DASHBOARD', 'KB', 'LABELS', 'LICENSES', 'MASTERS', 'NOTIFICATIONS', 'NOT_FOUND', 'OAUTH_CALLBACK', 'OFFLINE', 'ONBOARDING', 'PASSWORD_FLOW', 'REPORTS', 'REQUESTS', 'SCAN', 'SETTINGS', 'TICKETS', 'WARRANTY'];
    expect(Object.keys(FAMILY_VIEWS.neu).sort()).toEqual(neuRoutes);
    ROUTES.forEach((r) => {
      if (!calmRoutes.includes(r)) {
        expect(resolveFamilyView(r, 'calm')).toBe(GLASS_VIEWS[r]);
      } else {
        expect(resolveFamilyView(r, 'calm')).not.toBe(GLASS_VIEWS[r]);
      }
      if (!consoleRoutes.includes(r)) {
        expect(resolveFamilyView(r, 'console')).toBe(GLASS_VIEWS[r]);
      } else {
        expect(resolveFamilyView(r, 'console')).not.toBe(GLASS_VIEWS[r]);
      }
      if (!neuRoutes.includes(r)) {
        expect(resolveFamilyView(r, 'neu')).toBe(GLASS_VIEWS[r]);
      } else {
        expect(resolveFamilyView(r, 'neu')).not.toBe(GLASS_VIEWS[r]);
      }
    });
  });

  it('neu family is complete: every RouteKey except LOGIN and CHANGELOG (glass fallback)', () => {
    // Derived from GLASS_VIEWS keys, not a hardcoded list: adding a new
    // RouteKey without a neu override fails here (and in the calm-parity
    // assertion below), so the neu family can never silently fall behind.
    // CHANGELOG is the deliberate exception: it has no calm/console/neu
    // override (glass fallback renders it), only the opus override below.
    const expected = ROUTES.filter((r) => r !== 'LOGIN' && r !== 'CHANGELOG');
    expect(Object.keys(FAMILY_VIEWS.neu).sort()).toEqual([...expected].sort());
    expect(Object.keys(FAMILY_VIEWS.neu).sort()).toEqual(Object.keys(FAMILY_VIEWS.calm).sort());
    expect(Object.keys(FAMILY_VIEWS.neu)).not.toContain('LOGIN');
    expect(resolveFamilyView('LOGIN', 'neu')).toBe(GLASS_VIEWS.LOGIN);
  });

  it('opus family is complete: registry keys ≡ calm keys + CHANGELOG ≡ every RouteKey except LOGIN (F13, #459)', () => {
    // Real set comparison (F13 rewrites the old hardcoded opus list pin):
    // the expected set is DERIVED from GLASS_VIEWS — adding a RouteKey
    // without an opus override fails here, and deleting any single opus
    // override fails the equality below (red-checked by hand, see card).
    // CHANGELOG is the one deliberate asymmetry: opus overrides it, while
    // calm/console/neu fall back to the glass view (which is why the calm
    // reference set excludes it instead of silently shrinking).
    const expected = ROUTES.filter((r) => r !== 'LOGIN');
    const calmKeys = Object.keys(FAMILY_VIEWS.calm).sort();
    // Calm is the reference set — sanity-pin it against the derived set so
    // the comparison can never silently shrink with the registry.
    expect(calmKeys).toEqual([...expected.filter((r) => r !== 'CHANGELOG')].sort());
    expect(Object.keys(FAMILY_VIEWS.opus).sort()).toEqual(calmKeys.concat('CHANGELOG').sort());
    expect(Object.keys(FAMILY_VIEWS.opus)).not.toContain('LOGIN');
    // CHANGELOG resolves to the opus view under opus and the glass view
    // (identical component) under every other family.
    expect(resolveFamilyView('CHANGELOG', 'opus')).not.toBe(GLASS_VIEWS.CHANGELOG);
    for (const fam of ['calm', 'console', 'neu', 'glass'] as const) {
      expect(resolveFamilyView('CHANGELOG', fam)).toBe(GLASS_VIEWS.CHANGELOG);
    }
    ROUTES.forEach((r) => {
      if (r === 'LOGIN') {
        // LOGIN is a skin (skinForTheme), never a registry override — same
        // glass identity as calm/console/neu.
        expect(resolveFamilyView(r, 'opus')).toBe(GLASS_VIEWS[r]);
      } else {
        expect(resolveFamilyView(r, 'opus')).not.toBe(GLASS_VIEWS[r]);
      }
    });
  });

  it('opus gated keys live outside the registry, gated where they live (F6 /apps + F12 portal)', () => {
    // F6 (#452): `/apps` is a net-new opus-only route with no RouteKey and
    // no glass fallback — it must NOT appear in ROUTES or FAMILY_VIEWS.opus.
    expect(ROUTES as string[]).not.toContain('APPS');
    expect(Object.keys(FAMILY_VIEWS.opus) as string[]).not.toContain('APPS');
    // F12 (#458): PORTAL_* routes are likewise outside RouteKey/GLASS_VIEWS/
    // FAMILY_VIEWS by design; their table is PORTAL_ROUTES in
    // OpusPortalShell.tsx (opus-only). Pin the full table + its exclusion.
    expect(PORTAL_ROUTES.map((r) => [r.key, r.path])).toEqual([
      ['PORTAL_HOME', '/portal'],
      ['PORTAL_TICKETS', '/portal/tickets'],
      ['PORTAL_ASSETS', '/portal/assets'],
      ['PORTAL_WARRANTY', '/portal/warranty'],
      ['PORTAL_LICENSES', '/portal/licenses'],
      ['PORTAL_TEAM', '/portal/team'],
      ['PORTAL_APPS', '/portal/apps'],
    ]);
    PORTAL_ROUTES.forEach((r) => {
      expect(ROUTES as string[]).not.toContain(r.key);
      expect(Object.keys(FAMILY_VIEWS.opus) as string[]).not.toContain(r.key);
    });
    // The gates live in main.tsx (route level), not the registry — assert
    // them there so removing a gate fails THIS completeness pin:
    //  - F6: `/apps` mounts OpusAppsGate (non-opus families redirect to /)
    //  - F12: the /portal group mounts OpusPortalGate, and AppShell applies
    //    shouldRedirectToPortal to send non-staff opus users to /portal.
    const mainTsx = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../main.tsx'),
      'utf8',
    );
    expect(mainTsx).toContain('<Route path="/apps" element={<OpusAppsGate />} />');
    expect(mainTsx).toContain('<Route path="/changelog" element={<FamilyView name="CHANGELOG" />} />');
    expect(mainTsx).toContain('<OpusPortalGate />');
    expect(mainTsx).toContain('shouldRedirectToPortal({');
    expect(mainTsx).toContain("return <Navigate to=\"/portal\" replace />;");
  });

  it('unknown families fall back to glass instead of throwing', () => {
    ROUTES.forEach((r) => {
      expect(resolveFamilyView(r, 'banana')).toBe(GLASS_VIEWS[r]);
      expect(resolveFamilyView(r, '')).toBe(GLASS_VIEWS[r]);
      expect(resolveFamilyView(r, undefined)).toBe(GLASS_VIEWS[r]);
      expect(resolveFamilyView(r, null)).toBe(GLASS_VIEWS[r]);
    });
  });

  it('routes without a family override keep component identity across families', () => {
    // P1: calm overrides DASHBOARD/ASSETS/TICKETS; unoverridden routes still
    // resolve to the same component object in every family (no remount).
    expect(resolveFamilyView('DASHBOARD', 'calm')).not.toBe(resolveFamilyView('DASHBOARD', 'glass'));
    expect(resolveFamilyView('DASHBOARD', 'console')).not.toBe(resolveFamilyView('DASHBOARD', 'glass'));
    expect(resolveFamilyView('TICKETS', 'console')).not.toBe(resolveFamilyView('TICKETS', 'glass'));
    expect(resolveFamilyView('REPORTS', 'console')).not.toBe(resolveFamilyView('REPORTS', 'glass'));
    // LOGIN has no calm registry override in any phase (P2-E took
    // PASSWORD_FLOW/OAUTH_CALLBACK/OFFLINE/NOT_FOUND; the Calm login is a
    // skin, not a FamilyView), so it keeps the glass component identity.
    expect(resolveFamilyView('LOGIN', 'calm')).toBe(resolveFamilyView('LOGIN', 'glass'));
  });
});
