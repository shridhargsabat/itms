import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { staggerDelayMs } from '@/motion/tokens';

/**
 * Opus chart primitives (F2, #448) — ported from the prototype's
 * shared/charts.tsx to the family style. Pure SVG + CSS (opus.css `.op-*`
 * chart classes), no chart library. Entrances bind the shared motion core
 * (motion.css): lines draw in, columns/bars grow, donut segments sweep —
 * once per mount, in full mode only, capped at 6 animated paths per chart
 * and the --mo-data (700ms) token; reduced/off render final values. Every
 * element keeps its final geometry, so there is no layout shift and a
 * frozen frame still reads correctly. ResizeObserver width handling
 * mirrors the prototype.
 */

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function niceMax(v: number) {
  const step = [1, 2, 4, 5, 10, 20, 40, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000].find(
    (s) => s * 4 >= v,
  ) ?? v / 4;
  return step * 4;
}

export interface Series {
  name: string;
  values: number[];
}

/** Two-series line chart with a crosshair. Arrow keys move the crosshair. */
export function Lines({
  labels,
  series,
  height = 190,
  title,
}: {
  labels: string[];
  series: Series[];
  height?: number;
  title: string;
}) {
  const [ref, w] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const left = 26, right = 10, top = 10, bottom = 22;
  const span = labels.length - 1;
  const x = (i: number) => (span > 0 ? left + (i * (w - left - right)) / span : left);
  const y = (v: number) => top + (1 - v / max) * (height - top - bottom);
  const every = Math.ceil(labels.length / Math.max(2, Math.floor(w / 90)));

  if (labels.length === 0) {
    return (
      <figure className="op-chart">
        <div className="op-legend">
          {series.map((s, i) => (
            <span key={s.name}>
              <i className={`op-key s${i + 1}`} />
              {s.name}
            </span>
          ))}
        </div>
        <p className="op-quiet">No data yet.</p>
      </figure>
    );
  }

  const tipAt = at ?? span;
  return (
    <figure className="op-chart">
      <div className="op-legend">
        {series.map((s, i) => (
          <span key={s.name}>
            <i className={`op-key s${i + 1}`} />
            {s.name}
          </span>
        ))}
      </div>
      <div
        ref={ref}
        className="op-plot"
        style={{ height }}
        tabIndex={0}
        role="img"
        aria-label={`${title}. Use left and right arrow keys to read each day.`}
        onPointerMove={(e) => {
          if (w - left - right <= 0) return;
          const r = e.currentTarget.getBoundingClientRect();
          setAt(
            Math.max(
              0,
              Math.min(
                span,
                Math.round(((e.clientX - r.left - left) / (w - left - right)) * span),
              ),
            ),
          );
        }}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (d) {
            e.preventDefault();
            e.stopPropagation();
            setAt((a) => Math.max(0, Math.min(span, (a ?? (d > 0 ? -1 : labels.length)) + d)));
          }
        }}
      >
        {w > 0 && (
          <svg width={w} height={height} aria-hidden="true">
            {[0, 0.5, 1].map((f) => (
              <g key={f}>
                <line className={f ? 'grid' : 'base'} x1={left} x2={w - right} y1={y(max * f)} y2={y(max * f)} />
                <text x={left - 6} y={y(max * f) + 4} textAnchor="end">
                  {max * f}
                </text>
              </g>
            ))}
            {labels.map((l, i) =>
              i % every === 0 ? (
                <text key={i} x={x(i)} y={height - 4} textAnchor={i ? 'middle' : 'start'}>
                  {l}
                </text>
              ) : null,
            )}
            {at !== null && <line className="cross" x1={x(at)} x2={x(at)} y1={top} y2={height - bottom} />}
            {series.map((s, i) => (
              <g key={s.name} className={`s${i + 1}`}>
                {/* Draw-in (first 6 series only — the path cap): the polyline
                    keeps its final points; .mo-draw-path animates the dash
                    offset once on mount in full mode. */}
                <polyline
                  points={s.values.map((v, j) => `${x(j)},${y(v)}`).join(' ')}
                  className={i < 6 ? 'mo-draw-path' : undefined}
                  pathLength={i < 6 ? 1 : undefined}
                  strokeDasharray={i < 6 ? 1 : undefined}
                  strokeDashoffset={i < 6 ? 0 : undefined}
                />
                <circle cx={x(tipAt)} cy={y(s.values[tipAt] ?? 0)} r={4.5} />
              </g>
            ))}
          </svg>
        )}
        {at !== null && (
          <div className="op-tip" style={x(at) > w / 2 ? { right: w - x(at) + 10 } : { left: x(at) + 10 }}>
            <b>{labels[at]}</b>
            {series.map((s, i) => (
              <span key={s.name}>
                <i className={`op-key s${i + 1}`} />
                {s.name}
                <b>{s.values[at]}</b>
              </span>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}

export interface Column {
  label: string;
  value: number;
  note: string;
}

/** Single-series columns. With onPick, each column is a filter button. */
export function Columns({
  items,
  format = String,
  picked,
  onPick,
  label,
  emptyMessage = 'No data yet.',
}: {
  items: Column[];
  format?: (n: number) => string;
  picked?: number | null;
  onPick?: (i: number) => void;
  label: string;
  emptyMessage?: string;
}) {
  // No positive values: a tall empty plot reads as a broken chart
  // (audit #15 — the 12-month plan was ~190px of blank above the axis).
  if (items.length === 0 || items.every((c) => !(c.value > 0))) {
    return <p className="op-chart-empty">{emptyMessage}</p>;
  }
  const max = Math.max(1, ...items.map((c) => c.value));
  return (
    <div className="op-columns" role="group" aria-label={label}>
      {items.map((c, i) => (
        <button
          key={c.label + i}
          type="button"
          className="op-column"
          aria-pressed={onPick ? picked === i : undefined}
          aria-label={`${c.label}: ${format(c.value)}. ${c.note}`}
          onClick={() => onPick?.(i)}
        >
          <span className="op-col-area">
            <b>{c.value ? format(c.value) : ''}</b>
            {/* Final height always; scaleY grows it once on mount (full mode). */}
            <i
              className="mo-grow-bar"
              data-axis="y"
              style={{ height: `${(c.value / max) * 100}%`, '--mo-ratio': 1, animationDelay: `${staggerDelayMs(i)}ms` } as CSSProperties}
            />
          </span>
          <span className="op-col-label">{c.label}</span>
          <span className="op-tip">
            <b>{c.label}</b>
            <span>{c.note}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

export interface Bar {
  key: string;
  label: string;
  value: number;
  show: string;
  onClick?: () => void;
}

export function Bars({ rows }: { rows: Bar[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="op-hbars">
      {rows.map((r, i) => {
        const inner = (
          <>
            <span>{r.label}</span>
            <i>
              <b
                className="mo-grow-bar"
                data-axis="x"
                style={{ width: `${(r.value / max) * 100}%`, '--mo-ratio': 1, animationDelay: `${staggerDelayMs(i)}ms` } as CSSProperties}
              />
            </i>
            <em>{r.show}</em>
          </>
        );
        return (
          <li key={r.key}>
            {r.onClick ? (
              <button type="button" onClick={r.onClick}>
                {inner}
              </button>
            ) : (
              <div>{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** One whole split into a few named parts, with the first part's share in the middle. */
export function Donut({ parts, word }: { parts: { name: string; value: number; color: string }[]; word: string }) {
  const rawTotal = parts.reduce((n, p) => n + p.value, 0);
  const total = Math.max(1, rawTotal);
  const isEmpty = rawTotal <= 0;
  const len = 2 * Math.PI * 54;
  return (
    <div className="op-donut">
      <svg
        viewBox="0 0 140 140"
        role="img"
        aria-label={`${isEmpty ? 'No data yet. ' : ''}${parts.map((p) => `${p.name}: ${p.value}`).join(', ')}`}
      >
        {/* Neutral track always drawn so the zero state keeps its ring
            instead of leaving the centre label floating (audit #15). */}
        <circle
          className="op-donut-track"
          cx="70"
          cy="70"
          r="54"
          fill="none"
          strokeWidth="18"
          transform="rotate(-90 70 70)"
        />
        {parts.map((p, i) => {
          const before = parts.slice(0, i).reduce((n, x) => n + x.value, 0);
          const part = (p.value / total) * len;
          return (
            part > 0 && (
              <circle
                key={p.name}
                className={i < 6 ? 'mo-ring-seg' : undefined}
                cx="70"
                cy="70"
                r="54"
                fill="none"
                stroke={p.color}
                strokeWidth="18"
                strokeDasharray={`${Math.max(1, part - 2)} ${len}`}
                strokeDashoffset={-(before / total) * len}
                transform="rotate(-90 70 70)"
                style={{ '--mo-seg': `${Math.max(1, part - 2)} ${len}` } as CSSProperties}
              >
                <title>
                  {p.name}: {p.value}
                </title>
              </circle>
            )
          );
        })}
        <text x="70" y="72" textAnchor="middle">
          {isEmpty ? '—' : `${Math.round(((parts[0]?.value ?? 0) / total) * 100)}%`}
        </text>
        <text x="70" y="90" textAnchor="middle" className="sub">
          {isEmpty ? 'no data' : word}
        </text>
      </svg>
      <ul>
        {parts.map((p) => (
          <li key={p.name}>
            <i style={{ background: p.color }} />
            {p.name}
            <b>{p.value}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}
