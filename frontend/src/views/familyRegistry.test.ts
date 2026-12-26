import { describe, expect, it } from 'vitest';
import { FAMILY_VIEWS, GLASS_VIEWS, resolveFamilyView, type RouteKey } from './familyRegistry';

const ROUTES = Object.keys(GLASS_VIEWS) as RouteKey[];

describe('family view registry', () => {
  it('registers every routed view exactly once', () => {
    expect(ROUTES).toHaveLength(23);
    expect(new Set(ROUTES).size).toBe(ROUTES.length);
    expect(ROUTES).toContain('DASHBOARD');
    expect(ROUTES).toContain('ANALYTICS');
    expect(ROUTES).toContain('ASSETS');
    expect(ROUTES).toContain('TICKETS');
    expect(ROUTES).toContain('NOT_FOUND');
    expect(ROUTES).toContain('LOGIN');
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

  it('neu family is complete: every RouteKey except LOGIN (N7)', () => {
    // Derived from GLASS_VIEWS keys, not a hardcoded list: adding a new
    // RouteKey without a neu override fails here (and in the calm-parity
    // assertion below), so the neu family can never silently fall behind.
    const expected = ROUTES.filter((r) => r !== 'LOGIN');
    expect(Object.keys(FAMILY_VIEWS.neu).sort()).toEqual([...expected].sort());
    expect(Object.keys(FAMILY_VIEWS.neu).sort()).toEqual(Object.keys(FAMILY_VIEWS.calm).sort());
    expect(Object.keys(FAMILY_VIEWS.neu)).not.toContain('LOGIN');
    expect(resolveFamilyView('LOGIN', 'neu')).toBe(GLASS_VIEWS.LOGIN);
  });

  it('opus family registers DASHBOARD + ANALYTICS + TICKETS + ASSETS + WARRANTY + LICENSES + ONBOARDING + REQUESTS + KB + REPORTS + CMDB + AUDIT + MASTERS + SETTINGS + NOTIFICATIONS + ACCOUNT + LABELS + SCAN (F1–F10) + PASSWORD_FLOW + OAUTH_CALLBACK + OFFLINE + NOT_FOUND (F11); LOGIN stays glass-resolved (skin, not registry) and other routes fall back to glass', () => {
    expect(Object.keys(FAMILY_VIEWS.opus).sort()).toEqual(['ACCOUNT', 'ANALYTICS', 'ASSETS', 'AUDIT', 'CMDB', 'DASHBOARD', 'KB', 'LABELS', 'LICENSES', 'MASTERS', 'NOTIFICATIONS', 'NOT_FOUND', 'OAUTH_CALLBACK', 'OFFLINE', 'ONBOARDING', 'PASSWORD_FLOW', 'REPORTS', 'REQUESTS', 'SCAN', 'SETTINGS', 'TICKETS', 'WARRANTY']);
    expect(resolveFamilyView('DASHBOARD', 'opus')).not.toBe(GLASS_VIEWS.DASHBOARD);
    expect(resolveFamilyView('ANALYTICS', 'opus')).not.toBe(GLASS_VIEWS.ANALYTICS);
    expect(resolveFamilyView('TICKETS', 'opus')).not.toBe(GLASS_VIEWS.TICKETS);
    expect(resolveFamilyView('ASSETS', 'opus')).not.toBe(GLASS_VIEWS.ASSETS);
    expect(resolveFamilyView('WARRANTY', 'opus')).not.toBe(GLASS_VIEWS.WARRANTY);
    expect(resolveFamilyView('LICENSES', 'opus')).not.toBe(GLASS_VIEWS.LICENSES);
    expect(resolveFamilyView('ONBOARDING', 'opus')).not.toBe(GLASS_VIEWS.ONBOARDING);
    expect(resolveFamilyView('REQUESTS', 'opus')).not.toBe(GLASS_VIEWS.REQUESTS);
    expect(resolveFamilyView('KB', 'opus')).not.toBe(GLASS_VIEWS.KB);
    expect(resolveFamilyView('REPORTS', 'opus')).not.toBe(GLASS_VIEWS.REPORTS);
    expect(resolveFamilyView('CMDB', 'opus')).not.toBe(GLASS_VIEWS.CMDB);
    expect(resolveFamilyView('AUDIT', 'opus')).not.toBe(GLASS_VIEWS.AUDIT);
    expect(resolveFamilyView('MASTERS', 'opus')).not.toBe(GLASS_VIEWS.MASTERS);
    expect(resolveFamilyView('SETTINGS', 'opus')).not.toBe(GLASS_VIEWS.SETTINGS);
    expect(resolveFamilyView('NOTIFICATIONS', 'opus')).not.toBe(GLASS_VIEWS.NOTIFICATIONS);
    expect(resolveFamilyView('ACCOUNT', 'opus')).not.toBe(GLASS_VIEWS.ACCOUNT);
    expect(resolveFamilyView('LABELS', 'opus')).not.toBe(GLASS_VIEWS.LABELS);
    expect(resolveFamilyView('SCAN', 'opus')).not.toBe(GLASS_VIEWS.SCAN);
    expect(resolveFamilyView('PASSWORD_FLOW', 'opus')).not.toBe(GLASS_VIEWS.PASSWORD_FLOW);
    expect(resolveFamilyView('OAUTH_CALLBACK', 'opus')).not.toBe(GLASS_VIEWS.OAUTH_CALLBACK);
    expect(resolveFamilyView('OFFLINE', 'opus')).not.toBe(GLASS_VIEWS.OFFLINE);
    expect(resolveFamilyView('NOT_FOUND', 'opus')).not.toBe(GLASS_VIEWS.NOT_FOUND);
    // LOGIN is a skin (skinForTheme), never a registry override — same
    // glass identity as calm/console/neu.
    expect(Object.keys(FAMILY_VIEWS.opus)).not.toContain('LOGIN');
    expect(resolveFamilyView('LOGIN', 'opus')).toBe(GLASS_VIEWS.LOGIN);
    ROUTES.forEach((r) => {
      if (r !== 'DASHBOARD' && r !== 'ANALYTICS' && r !== 'TICKETS' && r !== 'ASSETS' && r !== 'WARRANTY' && r !== 'LICENSES' && r !== 'ONBOARDING' && r !== 'REQUESTS' && r !== 'KB' && r !== 'REPORTS' && r !== 'CMDB' && r !== 'AUDIT' && r !== 'MASTERS' && r !== 'SETTINGS' && r !== 'NOTIFICATIONS' && r !== 'ACCOUNT' && r !== 'LABELS' && r !== 'SCAN' && r !== 'PASSWORD_FLOW' && r !== 'OAUTH_CALLBACK' && r !== 'OFFLINE' && r !== 'NOT_FOUND') expect(resolveFamilyView(r, 'opus')).toBe(GLASS_VIEWS[r]);
    });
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
