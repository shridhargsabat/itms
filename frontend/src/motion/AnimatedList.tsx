/**
 * AnimatedList — the ONLY module file that imports motion/react.
 * Import from '@/motion/AnimatedList' (its own path) so `m` + LazyMotion
 * stay out of the entry chunk; consumers load it with their route chunk.
 * Never sets a hidden `initial`, so content is visible even before/if the
 * lazy features fail to load. Over 40 items (or reduced/off) it falls
 * back to plain rendering.
 *
 * AnimatedList owns the list-item wrapper: for `ul`/`ol` containers every
 * item is wrapped in an `<li>` in BOTH the animated (`m.li`) and plain
 * paths, so `renderItem` must return the item's content (e.g. a `<button>`),
 * never an `<li>` of its own. `div` containers get no wrapper in the plain
 * path.
 */
import { Fragment, type CSSProperties, type ReactNode } from 'react';
import { AnimatePresence, LazyMotion, domAnimation, m } from 'motion/react';
import { useMotionMode } from './useMotionMode';
import { ANIMATED_LIST_FALLBACK_LIMIT, SPRING } from './tokens';

export interface AnimatedListProps<T> {
  items: T[];
  getKey: (t: T) => string;
  as?: 'ul' | 'ol' | 'div';
  renderItem: (t: T, i: number) => ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function AnimatedList<T>({
  items,
  getKey,
  as = 'ul',
  renderItem,
  className,
  style,
}: AnimatedListProps<T>) {
  const mode = useMotionMode();
  const Container = as;

  if (mode !== 'full' || items.length > ANIMATED_LIST_FALLBACK_LIMIT) {
    return (
      <Container className={className} style={style} data-mo-list="plain">
        {items.map((item, i) =>
          as === 'div' ? (
            <Fragment key={getKey(item)}>{renderItem(item, i)}</Fragment>
          ) : (
            <li key={getKey(item)}>{renderItem(item, i)}</li>
          ),
        )}
      </Container>
    );
  }

  const Item = as === 'div' ? m.div : m.li;
  const transition = { type: SPRING.gentle.type, stiffness: SPRING.gentle.stiffness, damping: SPRING.gentle.damping } as never;
  return (
    <LazyMotion features={domAnimation} strict>
      <Container className={className} style={style} data-mo-list="animated">
        <AnimatePresence initial={false}>
          {items.map((item, i) => (
            <Item
              key={getKey(item)}
              layout="position"
              initial={false}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={transition}
            >
              {renderItem(item, i)}
            </Item>
          ))}
        </AnimatePresence>
      </Container>
    </LazyMotion>
  );
}
