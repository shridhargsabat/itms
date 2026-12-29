import { describe, expect, it } from 'vitest';
import { MOBILE_LEAF_ORDER, primaryNav, restGroups, visibleNavGroups } from './nav';
import { isStaffRole } from './roleLabel';
import type { Role } from '@/api/types';

const paths = (user: { role: string } | null, roles?: Role[]) =>
  visibleNavGroups(user, roles).flatMap((g) => g.children.map((c) => c.to));

const customRoles: Role[] = [
  {
    code: 'OPS_LEAD', name: 'Ops Lead', description: '', tier: 'staff',
    is_system: false, active: true, user_count: 0,
  },
  {
    code: 'HELPDESK', name: 'Helpdesk', description: '', tier: 'requester',
    is_system: false, active: true, user_count: 0,
  },
];

// #277: Audit Log is staff-only on the backend, so the nav entry must be
// hidden from requester-tier users in every shell (all read nav.ts).
describe('Audit Log nav visibility (#277)', () => {
  it('hides /audit from EMPLOYEE in groups, primaries and rest groups', () => {
    const employee = { role: 'EMPLOYEE' };
    expect(paths(employee)).not.toContain('/audit');
    expect(primaryNav(employee).map((c) => c.to)).not.toContain('/audit');
    const rest = restGroups(employee).flatMap((g) => g.children.map((c) => c.to));
    expect(rest).not.toContain('/audit');
  });

  it('shows /audit to built-in staff tiers (AGENT, ADMIN)', () => {
    expect(paths({ role: 'AGENT' })).toContain('/audit');
    expect(paths({ role: 'ADMIN' })).toContain('/audit');
  });

  it('custom roles follow their tier when the roles list is supplied', () => {
    expect(paths({ role: 'OPS_LEAD' }, customRoles)).toContain('/audit');
    expect(paths({ role: 'HELPDESK' }, customRoles)).not.toContain('/audit');
  });

  it('unknown or missing roles fail closed (no /audit)', () => {
    expect(paths({ role: 'NOPE' })).not.toContain('/audit');
    expect(paths(null)).not.toContain('/audit');
  });

  it('isStaffRole: tier wins over the built-in fallback map', () => {
    expect(isStaffRole('OPS_LEAD', customRoles)).toBe(true);
    expect(isStaffRole('HELPDESK', customRoles)).toBe(false);
    expect(isStaffRole('AGENT')).toBe(true);
    expect(isStaffRole('EMPLOYEE')).toBe(false);
    expect(isStaffRole(undefined)).toBe(false);
  });
});

// /changelog: full-history page reachable by every signed-in user.
describe('Changelog nav entry', () => {
  it('is visible to every signed-in user (employee, agent, admin, anonymous-shell user)', () => {
    for (const user of [{ role: 'EMPLOYEE' }, { role: 'AGENT' }, { role: 'ADMIN' }, null]) {
      expect(paths(user)).toContain('/changelog');
    }
  });

  it('appends /changelog at the END of MOBILE_LEAF_ORDER (existing order frozen)', () => {
    expect(MOBILE_LEAF_ORDER[MOBILE_LEAF_ORDER.length - 1]).toBe('/changelog');
    expect(MOBILE_LEAF_ORDER.slice(0, -1)).toEqual([
      '/', '/assets', '/tickets', '/licenses', '/warranty', '/onboarding',
      '/requests', '/cmdb', '/audit', '/kb', '/reports', '/scan', '/labels',
      '/masters', '/settings',
    ]);
  });

  it('appears in rest groups (More menu / phone sheet) and never in primaries', () => {
    const employee = { role: 'EMPLOYEE' };
    expect(primaryNav(employee).map((c) => c.to)).not.toContain('/changelog');
    const rest = restGroups(employee).flatMap((g) => g.children.map((c) => c.to));
    expect(rest).toContain('/changelog');
  });
});
