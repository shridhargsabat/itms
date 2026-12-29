import { useLayoutEffect, type RefObject } from 'react';
import { useMotionMode } from './useMotionMode';
import { GHOST_NODE_CAP } from './tokens';

export type GhostKind = 'modal' | 'drawer' | 'sheet' | 'menu' | 'scrim' | 'toast';

const EXIT_KEYFRAMES: Record<GhostKind, Keyframe[]> = {
  modal: [{ opacity: '1', transform: 'none' }, { opacity: '0', transform: 'translateY(6px) scale(.98)' }],
  drawer: [{ opacity: '1', transform: 'none' }, { opacity: '0', transform: 'translateX(24px)' }],
  sheet: [{ opacity: '1', transform: 'none' }, { opacity: '0', transform: 'translateY(24px)' }],
  menu: [{ opacity: '1', transform: 'none' }, { opacity: '0', transform: 'scale(.96)' }],
  scrim: [{ opacity: '1' }, { opacity: '0' }],
  toast: [{ opacity: '1', transform: 'none' }, { opacity: '0', transform: 'translateY(6px)' }],
};
const EXIT_DURATION: Record<GhostKind, number> = {
  modal: 220,
  drawer: 220,
  sheet: 220,
  menu: 140,
  scrim: 140,
  toast: 140,
};

/** Remove every exit ghost currently in the DOM (tests / teardown). */
export function flushExitGhosts(): void {
  document.querySelectorAll('.mo-ghost').forEach((el) => el.remove());
}

/**
 * Entrance classes stripped from clones: a ghost must never replay the
 * surface's CSS entrance (mo-sheet/mo-scrim/stagger tiles restarting
 * while the WAAPI exit runs). The root kind itself is animated by WAAPI,
 * so stripping its entrance class is what keeps the exit clean;
 * descendants are additionally covered by the `.mo-ghost *` CSS rule.
 */
const ENTRANCE_CLASSES = [
  'mo-modal', 'mo-sheet', 'mo-scrim', 'mo-drawer', 'mo-menu', 'mo-toast',
  'mo-pop', 'mo-page', 'mo-reveal', 'mo-reveal-sm', 'mo-page-reveal',
  'mo-stagger-item', 'mo-empty-reveal', 'mo-grow-bar', 'mo-draw-path',
  'mo-ring-seg', 'mo-nav-progress', 'mo-celebrate-particle', 'mo-ripple',
  'mo-skeleton', 'mo-collapsible', 'mo-pressable',
];

function buildGhost(node: HTMLElement, kind: GhostKind): HTMLElement | null {
  if (node.querySelectorAll('*').length + 1 > GHOST_NODE_CAP) return null;
  const clone = node.cloneNode(true) as HTMLElement;
  const originals = [node, ...Array.from(node.querySelectorAll('*'))];
  const clones = [clone, ...Array.from(clone.querySelectorAll('*'))];
  clones.forEach((el, i) => {
    el.removeAttribute('id');
    el.removeAttribute('role');
    el.removeAttribute('aria-modal');
    el.classList.remove(...ENTRANCE_CLASSES);
    el.removeAttribute('data-mo-item');
    if (el instanceof HTMLElement) el.style.removeProperty('--mo-i');
    const orig = originals[i];
    if (orig instanceof HTMLTextAreaElement || orig instanceof HTMLInputElement) {
      (el as HTMLTextAreaElement | HTMLInputElement).value = orig.value;
    }
    if (orig instanceof HTMLElement && el instanceof HTMLElement) {
      el.scrollTop = orig.scrollTop;
      el.scrollLeft = orig.scrollLeft;
    }
  });
  clone.classList.add('mo-ghost', `mo-ghost-${kind}`);
  clone.setAttribute('aria-hidden', 'true');
  clone.setAttribute('inert', '');
  clone.style.pointerEvents = 'none';
  // Layer floor: a ghost appended to <body> must not sink behind the
  // BottomNav (sheet wrapper z-[55], nav z-50) while it exits — AssetSpec's
  // panel/scrim carry no z at all and menus sit at z-50. Preserve the
  // surface's own layer when it is higher (Modal 60, popovers 70).
  const origZ = Number.parseInt(window.getComputedStyle(node).zIndex, 10);
  clone.style.zIndex = String(Number.isFinite(origZ) ? Math.max(origZ, 56) : 56);
  return clone;
}

/**
 * Exit animation for overlays written as `{open && <Surface/>}`: on
 * unmount, clone the closing surface, strip ids/roles and entrance
 * classes (so the clone never replays its CSS entrance), mark it inert +
 * aria-hidden + pointer-events:none, animate the clone out, remove it.
 * The real node (and focus restore) happens immediately — the ghost never
 * holds focus. Layout-effect cleanup runs while the node is still
 * attached; a microtask `isConnected` check discards StrictMode's
 * simulated-unmount false positives. Surfaces over the node cap skip the
 * ghost. A timeout always removes the clone. Inline transforms on the
 * original (e.g. drag-dismiss) are cloned, so the exit continues from
 * the finger position. In reduced/off mode there is no ghost.
 */
export function useExitGhost(ref: RefObject<HTMLElement | null>, kind: GhostKind = 'modal'): void {
  const mode = useMotionMode();
  useLayoutEffect(() => {
    return () => {
      if (mode !== 'full') return;
      const node = ref.current;
      if (!node || typeof document === 'undefined') return;
      const clone = buildGhost(node, kind);
      if (!clone) return;
      let removed = false;
      const remove = () => {
        if (removed) return;
        removed = true;
        clone.remove();
      };
      document.body.appendChild(clone);
      const duration = EXIT_DURATION[kind];
      const guarantee = window.setTimeout(remove, duration + 200);
      queueMicrotask(() => {
        if (node.isConnected) {
          // StrictMode simulated unmount: the node never left the tree.
          window.clearTimeout(guarantee);
          remove();
          return;
        }
        try {
          // Start from the clone's inline transform when present (e.g. a
          // drag-dismissed sheet at translateY(120px)) so WAAPI does not
          // snap the surface back to rest before playing the exit — the
          // exit continues from the finger position (plan M7).
          const startTransform = clone.style.transform || 'none';
          const keyframes = EXIT_KEYFRAMES[kind].map((frame, i) => {
            if (i === 0 && 'transform' in frame) return { ...frame, transform: startTransform };
            // A sheet dragged past the stock 24px exit travel must keep
            // moving down from the finger, not ease back up to 24px.
            const dragY = startTransform.match(/translateY\(([\d.]+)px\)/)?.[1];
            if (kind === 'sheet' && dragY !== undefined && 'transform' in frame) {
              return { ...frame, transform: `translateY(${Number(dragY) + 24}px)` };
            }
            return frame;
          });
          const anim = clone.animate(keyframes, {
            duration,
            easing: 'cubic-bezier(.4, 0, 1, 1)',
            fill: 'forwards',
          });
          anim.onfinish = () => {
            window.clearTimeout(guarantee);
            remove();
          };
        } catch {
          // WAAPI unavailable — the timeout still guarantees removal.
        }
      });
    };
  }, [mode, kind, ref]);
}
