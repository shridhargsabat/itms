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
