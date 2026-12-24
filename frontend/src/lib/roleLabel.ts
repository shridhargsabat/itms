import type { Role } from '@/api/types';

/** Built-in display names used until (or unless) GET /roles resolves, so a
 *  stale/pending roles query never flashes the raw code (e.g. "AGENT"). */
export const ROLE_FALLBACK_LABELS: Record<string, string> = {
  ADMIN: 'Administrator',
  AGENT: 'IT Support Engineer',
  EMPLOYEE: 'Employee',
};

/**
 * Display label for a role code: the name from the fetched roles list wins,
 * then the built-in fallback map, then the raw code for unknown/custom roles.
 * Empty/nullish codes render as an empty string (no user signed in).
 */
export function roleLabel(
  code: string | null | undefined,
  roles?: readonly Pick<Role, 'code' | 'name'>[] | null,
): string {
  if (!code) return '';
  return roles?.find((r) => r.code === code)?.name ?? ROLE_FALLBACK_LABELS[code] ?? code;
}

/** Built-in staff-tier codes, kept here so call sites never scatter raw codes. */
const STAFF_FALLBACK_CODES = new Set(['ADMIN', 'AGENT']);

/**
 * Staff-tier check (#277): when the fetched roles list is available its
 * tier wins (custom staff/admin roles included); otherwise the built-in
 * fallback applies. Unknown/empty codes are NOT staff (fail-closed for
 * nav visibility — the backend still enforces access with a real 403).
 */
export function isStaffRole(
  code: string | null | undefined,
  roles?: readonly Pick<Role, 'code' | 'tier'>[] | null,
): boolean {
  if (!code) return false;
  const role = roles?.find((r) => r.code === code);
  if (role) return role.tier === 'staff' || role.tier === 'admin';
  return STAFF_FALLBACK_CODES.has(code);
}

export function isStaffUser(
  user: { role?: string | null; code?: string | null } | null | undefined,
  roles?: readonly Pick<Role, 'code' | 'tier'>[] | null,
): boolean {
  return isStaffRole(user?.code ?? user?.role, roles);
}
