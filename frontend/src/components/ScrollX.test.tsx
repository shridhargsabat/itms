import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import ScrollX from './ScrollX';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);

if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

/** jsdom reports 0 for every scroll metric — fake the geometry on the scroller. */
function setMetrics(el: HTMLElement, m: { scrollWidth: number; clientWidth: number; scrollLeft: number }) {
  Object.defineProperty(el, 'scrollWidth', { value: m.scrollWidth, configurable: true });
  Object.defineProperty(el, 'clientWidth', { value: m.clientWidth, configurable: true });
  Object.defineProperty(el, 'scrollLeft', { value: m.scrollLeft, writable: true, configurable: true });
}

function renderScroller() {
  const { container } = render(
    <ScrollX aria-label="Assets table">
      <div style={{ width: 800 }}>wide content</div>
    </ScrollX>,
  );
  const scroller = container.querySelector('.overflow-x-auto') as HTMLElement;
  expect(scroller).not.toBeNull();
  return { container, scroller };
}

describe('ScrollX scroll affordance (GL-QA-02, #348)', () => {
  it('shows no pill when the content fits without overflowing', () => {
    const { container, scroller } = renderScroller();
    setMetrics(scroller, { scrollWidth: 300, clientWidth: 300, scrollLeft: 0 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(container.querySelector('[data-scroll-affordance="right"]')).toBeNull();
    expect(container.querySelector('[data-scroll-affordance="left"]')).toBeNull();
  });

  it('shows the right pill when content overflows to the right (375px clipped column)', () => {
    const { container, scroller } = renderScroller();
    setMetrics(scroller, { scrollWidth: 800, clientWidth: 300, scrollLeft: 0 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    const pill = container.querySelector('[data-scroll-affordance="right"]');
    expect(pill).not.toBeNull();
    expect(pill!.querySelector('svg')).not.toBeNull();
    expect(container.querySelector('[data-scroll-affordance="left"]')).toBeNull();
  });

  it('arms the affordance when content grows after mount (async rows arriving)', () => {
    const { container, scroller } = renderScroller();
    // Mounted fitting (e.g. skeleton), then real rows land and it overflows.
    setMetrics(scroller, { scrollWidth: 300, clientWidth: 300, scrollLeft: 0 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(container.querySelector('[data-scroll-affordance="right"]')).toBeNull();

    setMetrics(scroller, { scrollWidth: 800, clientWidth: 300, scrollLeft: 0 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(container.querySelector('[data-scroll-affordance="right"]')).not.toBeNull();
  });

  it('swaps pills as the scroller moves (right pill retires at the end, left pill appears)', () => {
    const { container, scroller } = renderScroller();
    setMetrics(scroller, { scrollWidth: 800, clientWidth: 300, scrollLeft: 0 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(container.querySelector('[data-scroll-affordance="right"]')).not.toBeNull();

    setMetrics(scroller, { scrollWidth: 800, clientWidth: 300, scrollLeft: 500 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(container.querySelector('[data-scroll-affordance="right"]')).toBeNull();
    expect(container.querySelector('[data-scroll-affordance="left"]')).not.toBeNull();
  });
});
