import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export default function FilterBar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-mo-filterbar=""
      className={cn(
        'flex flex-wrap items-center gap-2 rounded-2xl glass-card p-2.5',
        // Chip/trigger buttons inside any FilterBar share the token-paced
        // colour transition (press feedback comes from .mo-pressable on
        // the shared Button). Durations/easing are --mo-* tokens, not raw ms.
        '[&>button]:transition-colors [&>button]:duration-[var(--mo-fast)] [&>button]:ease-[var(--mo-ease-standard)]',
        className,
      )}
    >
      {children}
    </div>
  );
}
