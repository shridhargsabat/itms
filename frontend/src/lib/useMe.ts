import { useQuery } from '@tanstack/react-query';
import { getCachedUser, me } from '@/api/client';
import type { AuthUser } from '@/api/types';

/**
 * Signed-in identity for shells: the live /auth/me query data first,
 * the localStorage snapshot only as the offline/loading fallback.
 * getCachedUser() alone reads a snapshot that PWA storage eviction can
 * drop while the httpOnly cookie stays valid — the shell then treated
 * an admin as a guest (employee nav, "?" avatar). Fail-closed: with no
 * live data and no cache the result is null, so staff gating stays off.
 * Shares RequireAuth's ['me'] query key, so this adds no extra request.
 */
export function useMe(): AuthUser | null {
  const { data } = useQuery({ queryKey: ['me'], queryFn: me, retry: false });
  return data ?? getCachedUser();
}
