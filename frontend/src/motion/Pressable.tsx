import {
  useEffect,
  useRef,
  type ElementType,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useMotionMode } from './useMotionMode';

export interface PressableProps extends HTMLAttributes<HTMLElement> {
  as?: ElementType;
  ripple?: boolean;
  lift?: boolean;
  children?: ReactNode;
}

/**
 * Press feedback for surfaces without a shared class: pointer ripple (one
 * pseudo-sized span at the pointer) + :active scale via .mo-pressable.
 * Hover lift only under (hover: hover) — see motion.css. Reduced mode
 * fades instead of scaling; off renders a plain element.
 */
export function Pressable({ as: Tag = 'button', ripple = true, lift = false, children, style, onPointerDown, ...rest }: PressableProps) {
  const mode = useMotionMode();
  const timers = useRef<number[]>([]);

  useEffect(() => () => {
    for (const t of timers.current) window.clearTimeout(t);
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    onPointerDown?.(e);
    if (!ripple || mode !== 'full' || e.button !== 0) return;
    const host = e.currentTarget;
    const rect = host.getBoundingClientRect();
    const span = document.createElement('span');
    span.className = 'mo-ripple';
    span.setAttribute('aria-hidden', 'true');
    const size = Math.max(rect.width, rect.height) * 1.2;
    span.style.width = `${size}px`;
    span.style.height = `${size}px`;
    span.style.left = `${e.clientX - rect.left - size / 2}px`;
    span.style.top = `${e.clientY - rect.top - size / 2}px`;
    host.appendChild(span);
    const t = window.setTimeout(() => span.remove(), 600);
    timers.current.push(t);
  };

  return (
    <Tag
      {...rest}
      onPointerDown={handlePointerDown}
      className={['mo-pressable', (rest as { className?: string }).className].filter(Boolean).join(' ')}
      data-mo-press=""
      data-mo-lift={lift ? '' : undefined}
      style={{ position: 'relative', overflow: 'hidden', ...style }}
    >
      {children}
    </Tag>
  );
}

/**
 * One pill glides between items by transform. `ref` points at the
 * container; the pill is the [data-mo-indicator] descendant. The active
 * item is [data-mo-key="<activeKey>"] (falling back to [aria-current] /
 * [data-active]). Measures on key change, container/item resize, and
 * child-list changes (items inserting/removing before the active item
 * with an unchanged key — e.g. role-gated nav entries appearing after
 * /roles resolves); the selected button's own background remains the
 * no-JS fallback.
 */
export function useSlidingIndicator(ref: RefObject<HTMLElement | null>, activeKey: string): void {
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const measure = () => {
      const pill = container.querySelector<HTMLElement>('[data-mo-indicator]');
      if (!pill) return;
      const target =
        container.querySelector<HTMLElement>(`[data-mo-key="${CSS.escape(activeKey)}"]`) ??
        container.querySelector<HTMLElement>('[aria-current="true"], [data-active="true"]');
      if (!target) {
        pill.style.opacity = '0';
        return;
      }
      pill.style.opacity = '';
      pill.style.width = `${target.offsetWidth}px`;
      pill.style.height = `${target.offsetHeight}px`;
      pill.style.transform = `translate(${target.offsetLeft}px, ${target.offsetTop}px)`;
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(container);
    // Child-list changes move the active item even when activeKey and the
    // container size are unchanged (nav items inserting ahead of it), so
    // re-measure on DOM mutations and keep the item observers in sync.
    // Attributes are deliberately not observed: measure() writes pill
    // styles, and geometry-affecting attribute changes surface as item
    // resizes instead.
    let itemRO: ResizeObserver | null = null;
    const syncItemObservers = () => {
      if (!ro) return;
      itemRO?.disconnect();
      itemRO = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
      container
        .querySelectorAll('[data-mo-key], [aria-current="true"], [data-active="true"]')
        .forEach((el) => itemRO?.observe(el));
    };
    syncItemObservers();
    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            syncItemObservers();
            measure();
          })
        : null;
    mo?.observe(container, { childList: true, subtree: true });
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      itemRO?.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [ref, activeKey]);
}
