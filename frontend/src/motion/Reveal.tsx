import {
  useEffect,
  useRef,
  useState,
  type ElementType,
  type ReactNode,
} from 'react';
import { useMotionMode } from './useMotionMode';

// One shared IntersectionObserver for every Reveal (no per-component observers).
type RevealCallback = (intersecting: boolean) => void;
const registry = new Map<Element, RevealCallback>();
let sharedObserver: IntersectionObserver | null = null;

function sharedObserve(el: Element, cb: RevealCallback): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    cb(true);
    return () => {};
  }
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          registry.get(entry.target)?.(entry.isIntersecting);
        }
      },
      { threshold: 0.15 },
    );
  }
  registry.set(el, cb);
  sharedObserver.observe(el);
  return () => {
    registry.delete(el);
    sharedObserver?.unobserve(el);
  };
}

export interface RevealProps {
  as?: ElementType;
  from?: 'up' | 'left' | 'scale';
  once?: boolean;
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Scroll-triggered entrance. Above the fold it plays immediately; below,
 * the shared observer reveals it. No observer support / reduced / off:
 * plain content, always readable (pending state sits at the fade floor).
 */
export function Reveal({ as: Tag = 'div', from = 'up', once = true, children, className, style }: RevealProps) {
  const mode = useMotionMode();
  const ref = useRef<HTMLElement | null>(null);
  const [revealed, setRevealed] = useState(false);
  const animate = mode === 'full';

  useEffect(() => {
    const el = ref.current;
    if (!el || !animate) return;
    return sharedObserve(el, (intersecting) => {
      if (intersecting) setRevealed(true);
      else if (!once) setRevealed(false);
    });
  }, [animate, once]);

  const state = !animate ? 'static' : revealed ? 'revealed' : 'pending';
  const fromClass = from === 'scale' ? 'mo-reveal mo-pop' : from === 'left' ? 'mo-reveal' : 'mo-reveal';
  return (
    <Tag
      ref={ref}
      className={`${fromClass}${revealed ? ' mo-revealed' : ''}${className ? ` ${className}` : ''}`}
      style={style}
      data-mo-reveal=""
      data-mo-state={state}
      data-mo-from={from}
    >
      {children}
    </Tag>
  );
}

/** Header block: title, subtitle, then actions rise in sequence. */
export function PageReveal({
  as: Tag = 'div',
  children,
  className,
  style,
}: {
  as?: 'header' | 'div';
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <Tag className={className ? `mo-page-reveal ${className}` : 'mo-page-reveal'} style={style} data-mo-page-reveal="">
      {children}
    </Tag>
  );
}
