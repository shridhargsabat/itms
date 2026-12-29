import { useEffect, useRef, type CSSProperties } from 'react';
import { useMotionMode } from './useMotionMode';
import { DUR, staggerDelayMs } from './tokens';

const defaultFormat = (n: number) => new Intl.NumberFormat('en-IN').format(n);

/**
 * Count-up/down. React renders the FINAL text; the effect only rewrites
 * the text node per frame (first count from 0, updates from the previous
 * value), so no-JS / reduced / off all show the final value synchronously.
 * Tabular numerals prevent jitter. Not a live region.
 */
export function AnimatedNumber({
  value,
  format = defaultFormat,
  className,
}: {
  value: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const mode = useMotionMode();
  const ref = useRef<HTMLSpanElement | null>(null);
  const prevRef = useRef(0);
  const formatRef = useRef(format);
  formatRef.current = format;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const from = prevRef.current;
    prevRef.current = value;
    if (mode !== 'full' || from === value) {
      el.textContent = formatRef.current(value);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / DUR.data);
      if (t >= 1) {
        // Final frame: caller-formatted exact target verbatim — never a
        // re-format of the rounded interpolation (16000.5 must not settle
        // at 16001). Reduced/off take the formatRef branch above and end
        // on this same string, so all modes settle identically.
        el.textContent = formatRef.current(value);
        return;
      }
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = formatRef.current(Math.round(from + (value - from) * eased));
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [value, mode]);

  return (
    <span ref={ref} className={className ? `mo-numeric ${className}` : 'mo-numeric'} data-mo-number="">
      {format(value)}
    </span>
  );
}

/**
 * Bar/meter fill. The element always has its final size (scale of ratio);
 * only the transform animates — no width/height animation, no CLS.
 */
export function GrowBar({
  ratio,
  axis = 'x',
  index,
  className,
  style,
}: {
  ratio: number;
  axis?: 'x' | 'y';
  index?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const mode = useMotionMode();
  const clamped = Math.min(1, Math.max(0, ratio));
  const scale = axis === 'x' ? `scaleX(${clamped})` : `scaleY(${clamped})`;
  return (
    <div
      className={`mo-grow-bar${mode === 'full' ? '' : ''}${className ? ` ${className}` : ''}`}
      data-axis={axis}
      data-mo-grow=""
      style={
        {
          width: axis === 'x' ? '100%' : undefined,
          height: axis === 'y' ? '100%' : undefined,
          transform: scale,
          animationDelay: index !== undefined ? `${staggerDelayMs(index)}ms` : undefined,
          '--mo-ratio': clamped,
          ...style,
        } as CSSProperties
      }
    />
  );
}

/** Polyline drawn in once per mount (pathLength=1 dash draw, capped 700ms). */
export function DrawPath({
  points,
  stroke = 'currentColor',
  strokeWidth = 2,
  className,
}: {
  points: string;
  stroke?: string;
  strokeWidth?: number;
  className?: string;
}) {
  const mode = useMotionMode();
  return (
    <svg className={className} data-mo-draw="" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <polyline
        className={mode === 'full' ? 'mo-draw-path' : undefined}
        points={points}
        fill="none"
        stroke={stroke}
        strokeWidth={strokeWidth}
        pathLength={1}
        strokeDasharray={1}
        strokeDashoffset={0}
      />
    </svg>
  );
}

export interface RingPart {
  value: number; // 0..1 fraction of the full circle
  color: string;
}

/** Donut ring: stroke-dash segments drawn in once per mount (max 6 parts). */
export function Ring({ parts, size = 40, strokeWidth = 4 }: { parts: RingPart[]; size?: number; strokeWidth?: number }) {
  const mode = useMotionMode();
  const shown = parts.slice(0, 6);
  let start = 0;
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" data-mo-ring="" aria-hidden="true">
      <g transform="rotate(-90 18 18)">
        {shown.map((part, i) => {
          const v = Math.min(1, Math.max(0, part.value));
          const offset = -start * 100;
          start += v;
          return (
            <circle
              key={i}
              className={mode === 'full' ? 'mo-ring-seg' : undefined}
              cx={18}
              cy={18}
              r={15.9155}
              fill="none"
              stroke={part.color}
              strokeWidth={strokeWidth}
              pathLength={100}
              strokeDasharray={`${v * 100} ${100 - v * 100}`}
              strokeDashoffset={offset}
              style={{ '--mo-seg': `${v * 100} ${100 - v * 100}` } as CSSProperties}
            />
          );
        })}
      </g>
    </svg>
  );
}
