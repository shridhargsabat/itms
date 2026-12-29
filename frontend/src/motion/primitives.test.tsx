import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { MotionProvider } from './MotionProvider';
import { useMotionMode } from './useMotionMode';
import { PageTransition } from './PageTransition';
import { Reveal, PageReveal } from './Reveal';
import { Stagger, StaggerItem, staggerProps } from './Stagger';
import { Pressable, useSlidingIndicator } from './Pressable';
import { Collapsible } from './Collapsible';
import { AnimatedNumber, DrawPath, GrowBar, Ring } from './Data';
import { Skeleton, EmptyReveal } from './Skeleton';
import { ToastStack, useToast } from './ToastStack';
import { celebrate } from './celebrate';
import { NavProgress, NAV_PROGRESS_END_EVENT, NAV_PROGRESS_START_EVENT } from './NavProgress';
import { installFreezeGuard } from './freezeGuard';
import { flushGhosts, mockIntersectionObserver, setMotionMode } from './testing';
import type { MotionMode } from './tokens';

const MODES: MotionMode[] = ['full', 'reduced', 'off'];
let restoreIO: (() => void) | null = null;

beforeEach(() => {
  vi.useRealTimers();
});
afterEach(() => {
  cleanup();
  setMotionMode('off');
  flushGhosts();
  restoreIO?.();
  restoreIO = null;
  vi.useRealTimers();
});

function ModeProbe() {
  return <span data-testid="mode">{useMotionMode()}</span>;
}

describe('useMotionMode + MotionProvider', () => {
  it.each(MODES)('reports forced mode %s', (mode) => {
    setMotionMode(mode);
    render(<ModeProbe />);
    expect(screen.getByTestId('mode').textContent).toBe(mode);
    expect(document.documentElement.dataset.motion).toBe(mode);
  });

  it('MotionProvider sets html[data-motion] from its mode prop', () => {
    setMotionMode('off');
    render(
      <MotionProvider mode="reduced">
        <span>x</span>
      </MotionProvider>,
    );
    expect(document.documentElement.dataset.motion).toBe('reduced');
  });

  it('OS reduced-motion always wins over a forced full, reactively', () => {
    let osReduced = false;
    let onOsChange: (() => void) | null = null;
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? osReduced : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: (_: string, cb: () => void) => {
        onOsChange = cb;
      },
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      setMotionMode('full');
      render(<ModeProbe />);
      expect(screen.getByTestId('mode').textContent).toBe('full');
      osReduced = true;
      act(() => onOsChange?.());
      expect(screen.getByTestId('mode').textContent).toBe('reduced');
      osReduced = false;
      act(() => onOsChange?.());
      expect(screen.getByTestId('mode').textContent).toBe('full');
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('freeze guard', () => {
  it('finishes finite mo- animations, skips infinite and non-mo ones', () => {
    setMotionMode('full');
    const finite = { animationName: 'mo-rise', effect: { getTiming: () => ({ iterations: 1 }) }, finish: vi.fn() };
    const infinite = { animationName: 'mo-sheen', effect: { getTiming: () => ({ iterations: Infinity }) }, finish: vi.fn() };
    const other = { animationName: 'op-rise', effect: { getTiming: () => ({ iterations: 1 }) }, finish: vi.fn() };
    const original = document.getAnimations;
    document.getAnimations = () => [finite, infinite, other] as unknown as Animation[];
    const uninstall = installFreezeGuard();
    try {
      fireEvent(document, new Event('visibilitychange'));
      expect(finite.finish).toHaveBeenCalledTimes(1);
      expect(infinite.finish).not.toHaveBeenCalled();
      expect(other.finish).not.toHaveBeenCalled();
      fireEvent(window, new Event('pageshow'));
      expect(finite.finish).toHaveBeenCalledTimes(2);
    } finally {
      uninstall();
      document.getAnimations = original;
    }
  });
});

describe('PageTransition / PageReveal', () => {
  it.each(MODES)('renders children in %s mode with the mo-page wrapper', (mode) => {
    setMotionMode(mode);
    render(
      <PageTransition routeKey="/">
        <p>hello</p>
      </PageTransition>,
    );
    const wrapper = screen.getByText('hello').closest('[data-mo-page]') as HTMLElement;
    expect(wrapper.className).toContain('mo-page');
  });

  it('remounts (replays entrance) when routeKey changes', () => {
    setMotionMode('full');
    const { rerender } = render(
      <PageTransition routeKey="/a">
        <p>a</p>
      </PageTransition>,
    );
    const first = screen.getByText('a').closest('[data-mo-page]');
    rerender(
      <PageTransition routeKey="/b">
        <p>b</p>
      </PageTransition>,
    );
    const second = screen.getByText('b').closest('[data-mo-page]');
    expect(second).not.toBe(first);
  });

  it('PageReveal renders a semantic header', () => {
    setMotionMode('full');
    render(
      <PageReveal as="header">
        <h1>Title</h1>
        <p>Sub</p>
      </PageReveal>,
    );
    expect(screen.getByRole('heading', { name: 'Title' }).closest('header')).not.toBeNull();
  });
});

describe('Reveal', () => {
  it('reveals immediately when IntersectionObserver reports intersecting (full)', () => {
    setMotionMode('full');
    restoreIO = mockIntersectionObserver();
    render(<Reveal><p>card</p></Reveal>);
    expect(screen.getByText('card').closest('[data-mo-reveal]')?.getAttribute('data-mo-state')).toBe('revealed');
  });

  it('renders plain content in reduced/off', () => {
    restoreIO = mockIntersectionObserver();
    for (const mode of ['reduced', 'off'] as const) {
      setMotionMode(mode);
      const { unmount } = render(<Reveal><p>card</p></Reveal>);
      expect(screen.getByText('card').closest('[data-mo-reveal]')?.getAttribute('data-mo-state')).toBe('static');
      unmount();
    }
  });

  it('renders plain content when IntersectionObserver is unavailable', () => {
    setMotionMode('full');
    const saved = window.IntersectionObserver;
    // @ts-expect-error probing the no-observer fallback
    delete window.IntersectionObserver;
    try {
      render(<Reveal><p>card</p></Reveal>);
      expect(screen.getByText('card').closest('[data-mo-reveal]')?.getAttribute('data-mo-state')).toBe('revealed');
    } finally {
      window.IntersectionObserver = saved;
    }
  });
});

describe('Stagger / StaggerItem / staggerProps', () => {
  it('caps animated items at 12 and the index at 8 (full)', () => {
    setMotionMode('full');
    render(
      <Stagger>
        {Array.from({ length: 15 }, (_, i) => (
          <div key={i}>item {i}</div>
        ))}
      </Stagger>,
    );
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(12);
    const seventh = screen.getByText('item 7').closest('[data-mo-item]') as HTMLElement;
    expect(seventh.style.getPropertyValue('--mo-i')).toBe('7');
    const ninth = screen.getByText('item 9').closest('[data-mo-item]') as HTMLElement;
    expect(ninth.style.getPropertyValue('--mo-i')).toBe('8');
    expect(screen.getByText('item 14').closest('[data-mo-item]')).toBeNull();
  });

  it('is plain in reduced/off', () => {
    for (const mode of ['reduced', 'off'] as const) {
      setMotionMode(mode);
      const { unmount } = render(
        <Stagger>
          <div>a</div>
          <div>b</div>
        </Stagger>,
      );
      expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
      unmount();
    }
  });

  it('StaggerItem + staggerProps follow the mode and cap', () => {
    setMotionMode('full');
    render(<StaggerItem index={2}>solo</StaggerItem>);
    expect(screen.getByText('solo').getAttribute('data-mo-item')).toBe('');
    expect(staggerProps(1)).toEqual({ 'data-mo-item': '', style: expect.objectContaining({ '--mo-i': 1 }) });
    expect(staggerProps(12)).toEqual({});
    setMotionMode('reduced');
    expect(staggerProps(1)).toEqual({});
  });
});

describe('Pressable / useSlidingIndicator', () => {
  it.each(MODES)('Pressable renders a button in %s mode', (mode) => {
    setMotionMode(mode);
    render(<Pressable>tap</Pressable>);
    expect(screen.getByRole('button', { name: 'tap' })).toBeTruthy();
  });

  it('creates a ripple only in full mode', () => {
    setMotionMode('full');
    const { unmount } = render(<Pressable>tap</Pressable>);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'tap' }), { clientX: 5, clientY: 5, button: 0 });
    expect(document.querySelector('.mo-ripple')).not.toBeNull();
    unmount();
    setMotionMode('reduced');
    render(<Pressable>tap</Pressable>);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'tap' }), { clientX: 5, clientY: 5, button: 0 });
    expect(document.querySelectorAll('.mo-ripple')).toHaveLength(0);
  });

  it('slides the indicator pill to the active item', () => {
    setMotionMode('full');
    function Tabs({ active }: { active: string }) {
      const ref = useRef<HTMLDivElement | null>(null);
      useSlidingIndicator(ref, active);
      return (
        <div ref={ref} style={{ position: 'relative' }}>
          <div data-mo-indicator="" className="mo-indicator" />
          <button type="button" data-mo-key="a">A</button>
          <button type="button" data-mo-key="b">B</button>
        </div>
      );
    }
    const { rerender } = render(<Tabs active="a" />);
    const pill = document.querySelector('[data-mo-indicator]') as HTMLElement;
    Object.defineProperty(screen.getByRole('button', { name: 'B' }), 'offsetLeft', { value: 80, configurable: true });
    Object.defineProperty(screen.getByRole('button', { name: 'B' }), 'offsetWidth', { value: 60, configurable: true });
    Object.defineProperty(screen.getByRole('button', { name: 'B' }), 'offsetHeight', { value: 32, configurable: true });
    Object.defineProperty(screen.getByRole('button', { name: 'B' }), 'offsetTop', { value: 0, configurable: true });
    rerender(<Tabs active="b" />);
    expect(pill.style.transform).toContain('80px');
    expect(pill.style.width).toBe('60px');
  });
});

describe('Collapsible', () => {
  it('toggles data-open and inert state in every mode', () => {
    for (const mode of MODES) {
      setMotionMode(mode);
      const { unmount } = render(<Collapsible open={false} id="c1"><p>inside</p></Collapsible>);
      const el = document.getElementById('c1') as HTMLElement;
      expect(el.getAttribute('data-open')).toBe('false');
      expect(el.hasAttribute('inert')).toBe(true);
      unmount();
    }
    setMotionMode('off');
    render(<Collapsible open id="c2"><p>inside</p></Collapsible>);
    const el = document.getElementById('c2') as HTMLElement;
    expect(el.getAttribute('data-open')).toBe('true');
    expect(el.hasAttribute('inert')).toBe(false);
  });
});

describe('data primitives', () => {
  it.each(MODES)('AnimatedNumber shows the final formatted value in %s mode', (mode) => {
    setMotionMode(mode);
    render(<AnimatedNumber value={1234567} />);
    expect(screen.getByText('12,34,567')).toBeTruthy();
  });

  it('AnimatedNumber full mode settles on the exact caller-formatted fractional target, not the rounded final frame', () => {
    setMotionMode('full');
    const cbs: FrameRequestCallback[] = [];
    const origR = window.requestAnimationFrame;
    const origC = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cbs.push(cb);
      return cbs.length;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame;
    try {
      const fmt = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
      const { unmount } = render(<AnimatedNumber value={16000.5} format={fmt} />);
      // Flush one frame past the duration: the final frame must emit
      // fmt(16000.5) verbatim (₹16,000.5), never fmt(round(16000.5)).
      cbs[cbs.length - 1](performance.now() + 10000);
      expect(screen.getByText('₹16,000.5')).toBeTruthy();
      expect(screen.queryByText('₹16,001')).toBeNull();
      unmount();
      // Large ints settle on the exact target string too.
      render(<AnimatedNumber value={9876543210} format={String} />);
      cbs[cbs.length - 1](performance.now() + 10000);
      expect(screen.getByText('9876543210')).toBeTruthy();
    } finally {
      window.requestAnimationFrame = origR;
      window.cancelAnimationFrame = origC;
    }
  });

  it('AnimatedNumber fractional value is exact in reduced and off modes (same final text as full)', () => {
    const fmt = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    for (const mode of ['reduced', 'off'] as const) {
      setMotionMode(mode);
      const { unmount } = render(<AnimatedNumber value={16000.5} format={fmt} />);
      expect(screen.getByText('₹16,000.5')).toBeTruthy();
      unmount();
    }
  });

  it('GrowBar carries final scale + ratio var; url-free style', () => {
    setMotionMode('full');
    render(<div style={{ width: 100 }}><GrowBar ratio={0.5} /></div>);
    const bar = document.querySelector('[data-mo-grow]') as HTMLElement;
    expect(bar.style.transform).toBe('scaleX(0.5)');
    expect(bar.style.getPropertyValue('--mo-ratio')).toBe('0.5');
  });

  it('DrawPath draws only in full mode; final dashoffset otherwise', () => {
    setMotionMode('full');
    const { unmount } = render(<DrawPath points="0,50 50,50 100,10" />);
    expect(document.querySelector('.mo-draw-path')).not.toBeNull();
    unmount();
    setMotionMode('reduced');
    render(<DrawPath points="0,50 50,50 100,10" />);
    expect(document.querySelector('.mo-draw-path')).toBeNull();
  });

  it('Ring renders one segment per part (capped at 6)', () => {
    setMotionMode('full');
    render(<Ring parts={Array.from({ length: 8 }, () => ({ value: 0.1, color: '#888' }))} />);
    expect(document.querySelectorAll('.mo-ring-seg')).toHaveLength(6);
  });
});

describe('Skeleton / EmptyReveal', () => {
  it('renders capped skeleton blocks in every mode', () => {
    for (const mode of MODES) {
      setMotionMode(mode);
      const { unmount } = render(<Skeleton shape="chart" count={20} />);
      expect(document.querySelectorAll('.mo-skeleton')).toHaveLength(12);
      expect(document.querySelector('[aria-hidden="true"] [data-shape="chart"]')).not.toBeNull();
      unmount();
    }
  });

  it('EmptyReveal renders children', () => {
    setMotionMode('full');
    render(
      <EmptyReveal>
        <span>icon</span>
        <p>Nothing here</p>
      </EmptyReveal>,
    );
    expect(screen.getByText('Nothing here')).toBeTruthy();
  });
});

describe('ToastStack / useToast', () => {
  function Harness() {
    const toast = useToast();
    return (
      <button type="button" onClick={() => toast.show('Saved', { undo: () => {} })}>
        show
      </button>
    );
  }

  it('shows, offers Undo, and dismisses', () => {
    setMotionMode('full');
    render(
      <ToastStack>
        <Harness />
      </ToastStack>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'show' }));
    expect(screen.getByRole('status').textContent).toContain('Saved');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('auto-dismisses after 8s with Undo (fake timers)', () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(
      <ToastStack>
        <Harness />
      </ToastStack>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'show' }));
    expect(screen.getByRole('status')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(7_900);
    });
    expect(screen.getByRole('status')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole('status')).toBeNull();
    vi.useRealTimers();
  });

  it('useToast throws outside ToastStack', () => {
    setMotionMode('off');
    expect(() => render(<Harness />)).toThrow(/ToastStack/);
  });
});

describe('celebrate', () => {
  it('burst creates at most 14 particles in full mode', () => {
    vi.useFakeTimers();
    setMotionMode('full');
    celebrate({ kind: 'burst' });
    const box = document.querySelector('[data-mo-celebrate="burst"]');
    expect(box).not.toBeNull();
    expect(box?.querySelectorAll('.mo-celebrate-particle')).toHaveLength(14);
    act(() => {
      vi.advanceTimersByTime(1_100);
    });
    expect(document.querySelector('[data-mo-celebrate="burst"]')).toBeNull();
    vi.useRealTimers();
  });

  it('burst degrades to a static tick in reduced mode; check draws a tick', () => {
    vi.useFakeTimers();
    setMotionMode('reduced');
    celebrate({ kind: 'burst' });
    expect(document.querySelector('[data-mo-celebrate="check"]')).not.toBeNull();
    expect(document.querySelectorAll('.mo-celebrate-particle')).toHaveLength(0);
    setMotionMode('off');
    celebrate({ kind: 'check' });
    expect(document.querySelectorAll('[data-mo-celebrate="check"] svg path')).toHaveLength(2);
    act(() => {
      vi.advanceTimersByTime(1_300);
    });
    expect(document.querySelector('[data-mo-celebrate]')).toBeNull();
    vi.useRealTimers();
  });
});

describe('NavProgress', () => {
  it('appears after 150ms and hides on nav-end', () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<NavProgress />);
    expect(screen.queryByRole('progressbar')).toBeNull();
    act(() => {
      window.dispatchEvent(new Event(NAV_PROGRESS_START_EVENT));
    });
    act(() => {
      vi.advanceTimersByTime(149);
    });
    expect(screen.queryByRole('progressbar')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('progressbar')).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event(NAV_PROGRESS_END_EVENT));
      vi.advanceTimersByTime(120);
    });
    expect(screen.queryByRole('progressbar')).toBeNull();
    vi.useRealTimers();
  });
});
