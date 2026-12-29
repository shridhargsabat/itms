/**
 * Freeze guard (visibility-safety layer 3): when the page is hidden or
 * shown again (iOS may freeze a mid-entrance frame), finish every finite
 * mo- animation so content lands on its final, readable state.
 * Infinite animations (spinners/sheen) are skipped — finish() throws on them.
 */
export function finishFiniteMoAnimations(doc: Document = document): void {
  if (typeof doc.getAnimations !== 'function') return;
  let animations: Animation[] = [];
  try {
    animations = doc.getAnimations();
  } catch {
    return;
  }
  for (const anim of animations) {
    const name = (anim as Animation & { animationName?: string }).animationName ?? '';
    if (!name.startsWith('mo-')) continue;
    let iterations: number | null = null;
    try {
      iterations = anim.effect?.getTiming().iterations ?? null;
    } catch {
      continue;
    }
    if (iterations === Infinity) continue;
    try {
      anim.finish();
    } catch {
      // Already finished / idle — nothing to do.
    }
  }
}

export function installFreezeGuard(doc: Document = document): () => void {
  if (typeof doc.addEventListener !== 'function') return () => {};
  const onVisibility = () => finishFiniteMoAnimations(doc);
  const onPageShow = () => finishFiniteMoAnimations(doc);
  doc.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    doc.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pageshow', onPageShow);
  };
}
