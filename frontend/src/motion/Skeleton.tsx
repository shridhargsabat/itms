import type { ReactNode } from 'react';

export type SkeletonShape = 'text' | 'row' | 'card' | 'chart';
const SHAPE_HEIGHT: Record<SkeletonShape, string> = {
  text: '12px',
  row: '40px',
  card: '120px',
  chart: '160px',
};
const MAX_SKELETONS = 12;

/**
 * Loading placeholder. The sheen moves by transform (full mode only);
 * reduced/off render static blocks. At most 12 sheens at once.
 * Hidden from assistive tech (the surrounding region announces loading).
 */
export function Skeleton({
  shape = 'text',
  count = 1,
  className,
}: {
  shape?: SkeletonShape;
  count?: number;
  className?: string;
}) {
  const n = Math.min(MAX_SKELETONS, Math.max(1, count));
  const widths = ['100%', '92%', '78%'];
  return (
    <div aria-hidden="true" data-mo-skeleton="" className={className} style={{ display: 'grid', gap: 8 }}>
      {Array.from({ length: n }, (_, i) => (
        <span
          key={i}
          className="mo-skeleton"
          data-shape={shape}
          style={{
            height: SHAPE_HEIGHT[shape],
            width: shape === 'text' ? widths[i % widths.length] : '100%',
            borderRadius: 8,
            backgroundColor: 'var(--mo-skel-bg, rgba(127,127,127,.25))',
          }}
        />
      ))}
    </div>
  );
}

/**
 * Empty-state entrance binding: icon pops, then title, line and action
 * rise in sequence (full mode only, via .mo-empty-reveal CSS).
 */
export function EmptyReveal({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={className ? `mo-empty-reveal ${className}` : 'mo-empty-reveal'} data-mo-empty="">
      {children}
    </div>
  );
}
