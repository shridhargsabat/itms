import { lazy, Suspense } from 'react';
import { Navigate } from 'react-router-dom';
import { Skeleton } from '@/motion/Skeleton';
import { useThemeFamily } from '@/views/familyRegistry';

/**
 * Opus-only gate for `/apps` (F6, #452). The apps register is a net-new
 * route with no glass counterpart and no RouteKey: in the opus family it
 * renders OpusApps; every other family redirects to `/` (whose dashboard
 * exists in all families, so this never loops). Unauthenticated users
 * never reach here — the route sits inside RequireAuth in main.tsx.
 */
const OpusApps = lazy(() => import('./OpusApps'));

export default function OpusAppsGate() {
  const family = useThemeFamily();
  if (family !== 'opus') return <Navigate to="/" replace />;
  return (
    <Suspense
      fallback={
        <div role="status" aria-label="Loading page" className="op-route-skeleton">
          <Skeleton shape="card" count={3} />
        </div>
      }
    >
      <OpusApps />
    </Suspense>
  );
}
