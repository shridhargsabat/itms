import { currentMotionMode } from './mode';
import { DUR } from './tokens';

export interface CelebrateOptions {
  from?: HTMLElement;
  kind: 'check' | 'burst';
}

const PARTICLE_COLORS = ['var(--t-accent, #888)', '#34c759', '#ffb340', '#4f8cff'];

/**
 * Success moment: a drawn tick ('check'), or at most 14 transform-only
 * particles for 900ms ('burst'). In reduced/off mode a burst degrades to
 * the static tick. Success is always also carried by text elsewhere —
 * this is decoration only (aria-hidden, pointer-events none).
 */
export function celebrate(opts: CelebrateOptions): void {
  if (typeof document === 'undefined') return;
  const mode = currentMotionMode();
  const kind = opts.kind === 'burst' && mode === 'full' ? 'burst' : 'check';

  const container = document.createElement('div');
  container.setAttribute('aria-hidden', 'true');
  container.dataset.moCelebrate = kind;
  container.style.cssText = 'position:fixed;pointer-events:none;z-index:10000;width:0;height:0;';
  const rect = opts.from?.getBoundingClientRect();
  const cx = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
  const cy = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;
  container.style.left = `${cx}px`;
  container.style.top = `${cy}px`;
  document.body.appendChild(container);

  if (kind === 'check') {
    container.innerHTML =
      '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path class="mo-draw-path" d="M4 12.5l5 5L20 6.5" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" pathLength="1"/><\/svg>';
    window.setTimeout(() => container.remove(), DUR.celebrate + 300);
    return;
  }

  for (let i = 0; i < 14; i += 1) {
    const p = document.createElement('span');
    p.className = 'mo-celebrate-particle';
    const angle = (i / 14) * Math.PI * 2;
    const dist = 40 + (i % 4) * 14;
    p.style.setProperty('--mo-px', `${Math.round(Math.cos(angle) * dist)}px`);
    p.style.setProperty('--mo-py', `${Math.round(Math.sin(angle) * dist)}px`);
    const size = 5 + (i % 3) * 2;
    p.style.width = `${size}px`;
    p.style.height = `${size}px`;
    p.style.background = PARTICLE_COLORS[i % PARTICLE_COLORS.length];
    container.appendChild(p);
  }
  window.setTimeout(() => container.remove(), DUR.celebrate + 100);
}
