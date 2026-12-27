import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dismissedBySameGesture,
  hasCoarsePointer,
  menuShouldClose,
  recordPopoverDismiss,
  useNativePopover,
  type ViewportBox,
} from './popover';

// Guard (t_4d7cf722): the iOS soft-keyboard fix lives in the shared popover
// helper — if someone drops the visualViewport handling there, every
// measured-fixed popover (Select, DatePicker) regresses silently.
const source = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), 'popover.ts'),
  'utf8',
);

describe('lib/popover visualViewport guard', () => {
  it('references window.visualViewport for placement and subscriptions', () => {
    expect(source).toContain('visualViewport');
    expect(source).toContain('window.visualViewport');
  });

  it('subscribes to both visualViewport resize and scroll', () => {
    expect(source).toMatch(/addEventListener\('resize'/);
    expect(source).toMatch(/addEventListener\('scroll'/);
  });
});

// Same-gesture echo guard: a real press on the OPEN trigger light-dismisses
// the popover on pointerdown (toggle closed → React open=false), then the
// click ending that press must not re-open it. Automation's same-tick
// pointerdown+click never modelled the commit in between — these tests
// dispatch the events in real-device order.
describe('lib/popover same-gesture dismiss guard', () => {
  function harness() {
    const wrap = document.createElement('div');
    const trigger = document.createElement('button');
    wrap.appendChild(trigger);
    const pop = document.createElement('div');
    pop.setAttribute('popover', 'auto');
    wrap.appendChild(pop);
    document.body.appendChild(wrap);
    const onNativeDismiss = vi.fn();
    const { unmount } = renderHook(() =>
      useNativePopover({ current: pop }, {
        open: true,
        onNativeDismiss,
        insideRefs: [{ current: wrap }],
      }),
    );
    return { wrap, trigger, pop, onNativeDismiss, unmount };
  }

  function fireToggleClosed(el: HTMLElement) {
    const e = new Event('toggle');
    Object.defineProperty(e, 'newState', { value: 'closed' });
    act(() => {
      el.dispatchEvent(e);
    });
  }

  it('records the native dismiss: true for this gesture, false after a fresh pointerdown', () => {
    const { wrap, trigger, pop, onNativeDismiss, unmount } = harness();
    try {
      // The press (pointerdown on the trigger) then the browser's
      // light-dismiss toggle — the echo-click guard must see it.
      fireEvent.pointerDown(trigger);
      fireToggleClosed(pop);
      expect(onNativeDismiss).toHaveBeenCalledTimes(1);
      expect(dismissedBySameGesture(wrap)).toBe(true);
      // The armed guard justifies exactly one echo click.
      expect(dismissedBySameGesture()).toBe(false);
      // A fresh press starts a new gesture — the echo window is gone.
      fireEvent.pointerDown(trigger);
      expect(dismissedBySameGesture(wrap)).toBe(false);
      expect(dismissedBySameGesture()).toBe(false);
    } finally {
      unmount();
    }
  });

  it('does not block a different popover dismissed by the same press', () => {
    const a = harness();
    const b = harness();
    try {
      fireEvent.pointerDown(a.trigger);
      fireToggleClosed(a.pop);
      expect(dismissedBySameGesture(a.wrap)).toBe(true);
      // Tapping B's trigger dismisses A and must still open B.
      expect(dismissedBySameGesture(b.wrap)).toBe(false);
    } finally {
      a.unmount();
      b.unmount();
    }
  });

  it('does not block when the press target is outside the guarded wrapper', () => {
    const { wrap, unmount } = harness();
    const elsewhere = document.createElement('button');
    document.body.appendChild(elsewhere);
    try {
      fireEvent.pointerDown(elsewhere);
      recordPopoverDismiss(wrap);
      expect(dismissedBySameGesture(wrap)).toBe(false);
      // ... but the dismiss did bind to that press (targetless check).
      expect(dismissedBySameGesture()).toBe(true);
    } finally {
      unmount();
    }
  });

  it('Escape-style dismiss after the opening press ended does not arm the guard', () => {
    const { wrap, trigger, pop, unmount } = harness();
    try {
      // Pointer-open: the opening click consults the guard (consuming
      // the press for binding), then the finger lifts.
      fireEvent.pointerDown(trigger);
      expect(dismissedBySameGesture(wrap)).toBe(false);
      fireEvent.pointerUp(trigger);
      // Escape arrives long after — no active/unconsumed press, so the
      // dismiss must NOT arm against a following bare (keyboard) click.
      fireToggleClosed(pop);
      expect(dismissedBySameGesture(wrap)).toBe(false);
    } finally {
      unmount();
    }
  });

  it('a press held 1.1s still binds its light-dismiss (no dismiss-age window)', () => {
    let now = 1000;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { wrap, trigger, pop, unmount } = harness();
    try {
      // Press lands (browser light-dismisses during the hold)...
      fireEvent.pointerDown(trigger);
      fireToggleClosed(pop);
      // ...finger stays down 1.1s, then releases; the echo click that
      // follows must still be recognised despite the age.
      now += 1100;
      fireEvent.pointerUp(trigger);
      expect(dismissedBySameGesture(wrap)).toBe(true);
      expect(dismissedBySameGesture(wrap)).toBe(false);
    } finally {
      unmount();
      spy.mockRestore();
    }
  });

  it('drag-off release (pointerup outside the trigger) does not block the next bare click', () => {
    const { wrap, trigger, pop, unmount } = harness();
    const elsewhere = document.createElement('button');
    document.body.appendChild(elsewhere);
    try {
      // Press on the trigger light-dismisses, finger slides off and
      // releases elsewhere — no trigger click ends this gesture.
      fireEvent.pointerDown(trigger);
      fireToggleClosed(pop);
      fireEvent.pointerUp(elsewhere);
      // A following bare (keyboard) click must open, never be swallowed.
      expect(dismissedBySameGesture(wrap)).toBe(false);
      expect(dismissedBySameGesture(wrap)).toBe(false);
    } finally {
      unmount();
    }
  });

  it('pointercancel does not block the next bare click', () => {
    const { wrap, trigger, pop, unmount } = harness();
    try {
      fireEvent.pointerDown(trigger);
      fireToggleClosed(pop);
      fireEvent.pointerCancel(trigger);
      expect(dismissedBySameGesture(wrap)).toBe(false);
      expect(dismissedBySameGesture(wrap)).toBe(false);
    } finally {
      unmount();
    }
  });

  it('armed guard lapses shortly after press-end when no echo click consumes it', () => {
    let now = 1000;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { wrap, trigger, pop, unmount } = harness();
    try {
      fireEvent.pointerDown(trigger);
      fireToggleClosed(pop);
      fireEvent.pointerUp(trigger);
      // No trigger click follows; long after the echo window a bare
      // (pointer-less) click must open instead of being swallowed.
      now += 60_000;
      expect(dismissedBySameGesture(wrap)).toBe(false);
    } finally {
      unmount();
      spy.mockRestore();
    }
  });
});

// iOS New-Ticket Requester bug (t_bd17106f): a searchable Select autofocused
// its filter on touch, the soft keyboard shrank/panned the *visual*
// viewport, and the trigger (near the sheet bottom) fell outside the visual
// box, so menuShouldClose closed the just-opened menu. The close decision
// must key on the *layout* viewport (where getBoundingClientRect lives):
// a keyboard pan leaves the trigger inside layout → re-place/clamp; a
// genuine scroll-away leaves layout too → close.
describe('lib/popover menuShouldClose (keyboard pan vs scroll-away)', () => {
  const box = (top: number, height: number, width = 375): ViewportBox => ({
    top,
    left: 0,
    width,
    height,
    right: width,
    bottom: top + height,
  });
  const rect = (top: number, bottom: number) => ({ top, bottom, left: 20, right: 180 });

  it('stays open when the keyboard shrinks the visual box below the trigger but the trigger is still in the layout viewport', () => {
    // Visual box after keyboard: [0,400). Trigger at 600..640 (covered by
    // the keyboard) but layout viewport is [0,844) — still in layout.
    expect(menuShouldClose(rect(600, 640), box(0, 400), box(0, 844))).toBe(false);
  });

  it('stays open when the visual viewport pans (offsetTop>0) above the trigger but it remains in layout', () => {
    expect(menuShouldClose(rect(100, 140), box(200, 400), box(0, 844))).toBe(false);
  });

  it('closes when the trigger has genuinely scrolled out of the layout viewport', () => {
    expect(menuShouldClose(rect(900, 940), box(0, 844), box(0, 844))).toBe(true);
    expect(menuShouldClose(rect(-80, -40), box(0, 844), box(0, 844))).toBe(true);
  });

  it('closes when the visible space above+below is under MIN_MENU_SPACE (preserved)', () => {
    // Visual box [0,150), trigger 60..100: above 60 + below 50 = 110 < 120.
    expect(menuShouldClose(rect(60, 100), box(0, 150), box(0, 844))).toBe(true);
  });

  it('two-arg call keeps the legacy visual-box behaviour (default layout = visual)', () => {
    expect(menuShouldClose(rect(500, 540), box(0, 300))).toBe(true);
    expect(menuShouldClose(rect(100, 140), box(0, 844))).toBe(false);
  });
});

describe('lib/popover hasCoarsePointer', () => {
  function stubMatchMedia(matches: boolean) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });
  }
  function removeMatchMedia() {
    delete (window as unknown as Record<string, unknown>).matchMedia;
  }

  it('is true when the primary pointer is coarse (touch)', () => {
    try {
      stubMatchMedia(true);
      expect(hasCoarsePointer()).toBe(true);
    } finally {
      removeMatchMedia();
    }
  });

  it('is false for a fine primary pointer', () => {
    try {
      stubMatchMedia(false);
      expect(hasCoarsePointer()).toBe(false);
    } finally {
      removeMatchMedia();
    }
  });

  it('is false where matchMedia is unavailable', () => {
    removeMatchMedia();
    expect(hasCoarsePointer()).toBe(false);
  });
});
