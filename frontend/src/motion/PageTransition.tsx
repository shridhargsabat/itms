import { Suspense, type ReactNode } from 'react';

/**
 * Route wrapper: replaces the keyed <div> in each shell. Wraps the outlet
 * in a keyed <Suspense> so the shell (and active tab) respond at once while
 * the chunk loads. The wrapper animates opacity ONLY (.mo-page in
 * motion.css) — a transform would re-anchor position:fixed descendants.
 * Pass routeKey (e.g. location.pathname) to replay the entrance per route.
 */
export function PageTransition({
  children,
  skeleton,
  routeKey,
  className,
}: {
  children: ReactNode;
  skeleton?: ReactNode;
  routeKey?: string | number;
  className?: string;
}) {
  return (
    <div key={routeKey} className={className ? `mo-page ${className}` : 'mo-page'} data-mo-page="">
      <Suspense fallback={skeleton ?? null}>{children}</Suspense>
    </div>
  );
}
