import {
  Children,
  cloneElement,
  isValidElement,
  type CSSProperties,
  type ElementType,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useMotionMode } from './useMotionMode';
import { currentMotionMode } from './mode';
import { STAGGER, staggerIndex } from './tokens';

function staggerStyle(index: number, extra?: CSSProperties): CSSProperties {
  return { ...extra, ['--mo-i' as string]: staggerIndex(index) } as CSSProperties;
}

/**
 * Props for a bare element (<tr>, <li>) that should take part in a stagger
 * without a wrapper component. Returns {} in reduced/off mode and for
 * items past the animated-items cap.
 */
export function staggerProps(index: number): { 'data-mo-item'?: string; style?: CSSProperties } {
  if (currentMotionMode() !== 'full' || index < 0 || index >= STAGGER.animatedItems) return {};
  return { 'data-mo-item': '', style: staggerStyle(index) };
}

/** Single staggered item (standalone use, e.g. inside a custom container). */
export function StaggerItem({
  as: Tag = 'div',
  index,
  children,
  className,
  style,
}: {
  as?: ElementType;
  index: number;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  const mode = useMotionMode();
  const animate = mode === 'full' && index >= 0 && index < STAGGER.animatedItems;
  return (
    <Tag
      className={animate ? `mo-stagger-item${className ? ` ${className}` : ''}` : className}
      style={animate ? staggerStyle(index, style) : style}
      data-mo-item={animate ? '' : undefined}
      data-mo-index={index}
    >
      {children}
    </Tag>
  );
}

/**
 * Stagger container: clones element children, giving the i-th child the
 * capped --mo-i custom property. Items past the cap render plain.
 * `replayKey` remounts the container so a background refetch does not
 * replay entrances unless the caller explicitly changes the key.
 */
export function Stagger({
  as: Tag = 'div',
  replayKey,
  children,
  className,
  style,
}: {
  as?: ElementType;
  replayKey?: string | number;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  const mode = useMotionMode();
  const animate = mode === 'full';
  const mapped = animate
    ? Children.map(children, (child, i) => {
        if (!isValidElement(child) || i >= STAGGER.animatedItems) return child;
        const el = child as ReactElement<{ className?: string; style?: CSSProperties }>;
        return cloneElement(el, {
          className: el.props.className ? `mo-stagger-item ${el.props.className}` : 'mo-stagger-item',
          style: staggerStyle(i, el.props.style),
          'data-mo-item': '',
        } as Partial<{ className?: string; style?: CSSProperties }>);
      })
    : children;
  return (
    <Tag key={replayKey} className={className} style={style} data-mo-stagger="">
      {mapped}
    </Tag>
  );
}
