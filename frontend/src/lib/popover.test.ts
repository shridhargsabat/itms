import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dismissedBySameGesture,
  recordPopoverDismiss,
  useNativePopover,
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
