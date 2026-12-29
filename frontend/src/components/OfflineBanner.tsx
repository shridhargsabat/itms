import { useRef } from 'react';
import { WifiOff } from 'lucide-react';
import { useOnline } from '@/lib/offline';
import { useExitGhost } from '@/motion/useExitGhost';

/**
 * The banner surface as its own component so useExitGhost's cleanup runs
 * when connectivity returns (C3). Enters with the shared `mo-toast` rise;
 * exits as an inert ghost clone. The banner itself is not a ToastStack
 * item — it is a persistent status strip, not an auto-dismissing message.
 */
function OfflineBannerSurface() {
  const ref = useRef<HTMLDivElement>(null);
  useExitGhost(ref, 'toast');
  return (
    <div ref={ref} role="status" aria-live="polite" className="mo-toast fixed inset-x-0 top-[calc(2.875rem+env(safe-area-inset-top))] z-50 flex items-center justify-center gap-2 border-b border-amber-500/30 glass-chrome px-4 py-1.5 text-xs font-semibold text-amber-600 lg:top-0 dark:text-amber-400">
      <WifiOff aria-hidden="true" className="h-3.5 w-3.5" />
      You're offline — showing cached data. Reconnect to sync.
    </div>
  );
}

export default function OfflineBanner() {
  const online = useOnline();
  if (online) return null;

  return <OfflineBannerSurface />;
}
