import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushGhosts, setMotionMode } from '@/motion/testing';
import { OpusMenu } from './ui';

// Regression (top-nav More menu showed nothing): .op-nav has
// overflow-x:auto, which computes overflow-y to auto, so an absolute menu
// rendered inside the nav was clipped to its 44px box and never
// hit-testable. OpusMenu now portals the menu to <body> as position:fixed
// anchored to the trigger. These tests pin the escape + the close/focus
// contract that must survive the portal move.
afterEach(() => {
  cleanup();
  flushGhosts();
  setMotionMode('off');
});

function renderMenu() {
  const onRow = vi.fn();
  render(
    <div className="op-nav">
      <OpusMenu
        label="More"
        trigger={(props) => (
          <button type="button" {...props}>
            More
          </button>
        )}
      >
        {(close) => (
          <>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onRow();
                close();
              }}
            >
              Licenses
            </button>
          </>
        )}
      </OpusMenu>
    </div>,
  );
  const trigger = screen.getByRole('button', { name: 'More' });
  const wrap = trigger.closest('.op-menu-wrap') as HTMLElement;
  // jsdom rects are all zero; give the trigger a known rect at the right
  // edge (bottom 48, right 1000) so placement math is assertable.
  wrap.getBoundingClientRect = () =>
    ({
      x: 920,
      y: 8,
      top: 8,
      left: 920,
      bottom: 48,
      right: 1000,
      width: 80,
      height: 40,
      toJSON: () => ({}),
    }) as DOMRect;
  return { trigger, wrap, onRow };
}

describe('OpusMenu portal placement', () => {
  it('renders the menu into <body>, not inside the trigger wrapper, anchored below-right of the trigger', () => {
    const { trigger, wrap } = renderMenu();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    const menu = screen.getByRole('menu', { name: 'More' });
    // THE regression pin: parent is <body> — fails on the old in-place
    // absolute render inside .op-nav/.op-menu-wrap.
    expect(menu.parentElement).toBe(document.body);
    expect(wrap.contains(menu)).toBe(false);
    expect(menu).toHaveClass('op-menu');
    // Fixed anchoring: top = trigger bottom + 8; left right-aligns the
    // 300px (jsdom offsetWidth 0 → CSS-width fallback) menu to the
    // trigger's right edge, clamped inside the 1024px jsdom viewport.
    expect(menu.style.top).toBe('56px');
    expect(menu.style.left).toBe('700px');
  });

  // F2 (QA t_6bf024ad): an off-viewport trigger (right edge past the
  // viewport, e.g. mid-resize) must still clamp the menu's RIGHT edge
  // inside: vw 1000, menu w 300 -> left 692, right 992 <= 1000-8. The old
  // formula used maxLeft as a LEFT bound and parked the menu 8px past
  // the edge (left 708, right 1008).
  it('clamps the menu right edge inside the viewport for an off-viewport trigger', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
    try {
      const { trigger, wrap } = renderMenu();
      wrap.getBoundingClientRect = () =>
        ({
          x: 928,
          y: 8,
          top: 8,
          left: 928,
          bottom: 48,
          right: 1008,
          width: 80,
          height: 40,
          toJSON: () => ({}),
        }) as DOMRect;
      fireEvent.click(trigger);
      const menu = screen.getByRole('menu', { name: 'More' });
      expect(menu.style.left).toBe('692px');
      const left = parseFloat(menu.style.left);
      expect(left + 300).toBeLessThanOrEqual(1000 - 8);
    } finally {
      if (descriptor) Object.defineProperty(window, 'innerWidth', descriptor);
    }
  });

  it('row click closes the menu (mousedown inside the portaled menu does not pre-close it)', () => {
    const { trigger, onRow } = renderMenu();
    fireEvent.click(trigger);
    const row = screen.getByRole('menuitem', { name: 'Licenses' });
    // Portal trap: mousedown on the row must NOT trigger the outside-click
    // closer and unmount the menu before its click lands.
    fireEvent.mouseDown(row);
    expect(screen.getByRole('menu', { name: 'More' })).toBeTruthy();
    fireEvent.click(row);
    expect(onRow).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: 'More' })).toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('Escape closes and returns focus to the trigger', () => {
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    expect(screen.getByRole('menu', { name: 'More' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'More' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('outside mousedown closes; mousedown on the trigger does not', () => {
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    fireEvent.mouseDown(trigger);
    expect(screen.getByRole('menu', { name: 'More' })).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu', { name: 'More' })).toBeNull();
  });

  it('repositions on window resize following a moved trigger', () => {
    const { trigger, wrap } = renderMenu();
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: 'More' });
    expect(menu.style.left).toBe('700px');
    // Nav strip scrolled / window resized: trigger moved left.
    wrap.getBoundingClientRect = () =>
      ({
        x: 420,
        y: 8,
        top: 8,
        left: 420,
        bottom: 48,
        right: 500,
        width: 80,
        height: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    fireEvent(window, new Event('resize'));
    expect(menu.style.left).toBe('200px');
    expect(menu.style.top).toBe('56px');
  });
});

describe('OpusMenu motion bindings (C2)', () => {
  it('menu carries mo-menu; Escape close leaves a role-less inert ghost and focus on the trigger same tick', () => {
    setMotionMode('full');
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: 'More' });
    expect(menu).toHaveClass('mo-menu');
    fireEvent.keyDown(document, { key: 'Escape' });
    // No menu role remains anywhere while the ghost plays.
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0);
    const ghost = document.querySelector('.mo-ghost-menu') as HTMLElement;
    expect(ghost).toBeTruthy();
    expect(ghost.getAttribute('role')).toBeNull();
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('reduced mode: closing leaves no ghost and no menu role', () => {
    setMotionMode('reduced');
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    expect(screen.getByRole('menu', { name: 'More' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.querySelector('.mo-ghost')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
