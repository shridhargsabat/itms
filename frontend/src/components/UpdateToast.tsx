import { useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { useUpdatePrompt } from '@/lib/pwa';
import { useWhatsNew } from '@/lib/whatsNew';
import { Button } from '@/components/Button';
import { useExitGhost } from '@/motion/useExitGhost';

/**
 * The toast surface as its own component so useExitGhost's cleanup runs
 * when the prompt clears (C3). This is a persistent two-action prompt, not
 * an auto-dismissing message: it does not go through ToastStack (whose
 * items carry only msg/Undo and time out in 5s/8s, and whose provider
 * mount lives in main.tsx outside this card's file list). It takes the
 * shared `mo-toast` enter + `toast` exit ghost instead.
 */
function UpdateToastSurface({ onWhatsNew, onReload }: { onWhatsNew: () => void; onReload: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useExitGhost(ref, 'toast');
  return (
    <div ref={ref} className="mo-toast fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-50 flex items-center gap-3 rounded-xl glass-chrome px-4 py-3 lg:bottom-4">
      <span className="text-sm text-primary">A new version is available.</span>
      <Button variant="secondary" size="sm" onClick={onWhatsNew}>
        What&apos;s new
      </Button>
      <Button onClick={onReload} variant="primary" size="sm" leftIcon={<RefreshCw className="h-3.5 w-3.5" />}>
        Reload
      </Button>
    </div>
  );
}

export default function UpdateToast() {
  const { updateAvailable, reload } = useUpdatePrompt();
  const { openManual } = useWhatsNew();
  if (!updateAvailable) return null;

  return <UpdateToastSurface onWhatsNew={() => void openManual()} onReload={reload} />;
}
