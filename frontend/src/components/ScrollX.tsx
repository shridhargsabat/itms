import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ScrollXProps {
  children: ReactNode;
  className?: string;
  /** Class for the scrolling element itself. */
  innerClassName?: string;
  /** Inline styles forwarded to the scrolling element (e.g. a fill-height max-height). */
  style?: CSSProperties;
  /** Accessible label for the scrollable region (DataTable passes its caption through). */
  'aria-label'?: string;
  /** Alias for `aria-label`. */
  ariaLabel?: string;
}

/**
 * Horizontally scrollable container with edge affordances.
 * GL-QA-02 (#348): on a 375px viewport the next column is clipped inside the
 * card, so the overflow must be *signalled*, not just scrollable. The old
 * right-edge fade alone failed twice over: it faded from `--t-edge` (a pale
 * border token, near-invisible on the surface) and its ResizeObserver watched
 * only the scroller box, so width changes from async/async-sized content
 * (rows arriving after mount) never re-armed it. Now: observe the scroller
 * AND its content, track scroll position, and show a chevron pill at whichever
 * edge still has content beyond it.
 * The scroller is a focusable region so keyboard users can scroll it.
 */
export default function ScrollX({
  children,
  className,
  innerClassName,
  style,
  'aria-label': ariaLabelProp,
  ariaLabel: ariaLabelAlias,
}: ScrollXProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const ariaLabel = ariaLabelAlias ?? ariaLabelProp;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const maxLeft = el.scrollWidth - el.clientWidth;
      const next = { left: el.scrollLeft > 4, right: maxLeft - el.scrollLeft > 4 };
      setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    // Content can grow/shrink without the scroller box resizing (async rows,
    // font/layout shifts) — watching only `el` left the affordance stale.
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  const pillClass =
    'pointer-events-none absolute top-1/2 z-[6] flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full border border-edge2 bg-elevated text-primary shadow-sm';

  return (
    <div className={cn('relative', className)}>
      <div
        ref={ref}
        style={style}
        role={ariaLabel ? 'region' : undefined}
        tabIndex={ariaLabel ? 0 : undefined}
        aria-label={ariaLabel}
        className={cn('overflow-x-auto', innerClassName)}
      >
        {children}
      </div>
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-y-0 right-0 z-[5] w-10 bg-gradient-to-l from-edge2/60 to-transparent transition-opacity duration-[var(--mo-base)]',
          edges.right ? 'opacity-100' : 'opacity-0',
        )}
      />
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-y-0 left-0 z-[5] w-10 bg-gradient-to-r from-edge2/60 to-transparent transition-opacity duration-[var(--mo-base)]',
          edges.left ? 'opacity-100' : 'opacity-0',
        )}
      />
      {edges.right && (
        <div aria-hidden data-scroll-affordance="right" className={cn(pillClass, 'right-1')}>
          <ChevronRight className="h-4 w-4" />
        </div>
      )}
      {edges.left && (
        <div aria-hidden data-scroll-affordance="left" className={cn(pillClass, 'left-1')}>
          <ChevronLeft className="h-4 w-4" />
        </div>
      )}
    </div>
  );
}
