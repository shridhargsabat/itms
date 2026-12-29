import '@testing-library/jest-dom/vitest';

// Motion defaults to 'off' in tests: primitives render their final state
// synchronously. Tests that exercise motion opt in via setMotionMode('full')
// from '@/motion/testing' (or a MotionProvider mode prop).
(window as unknown as { __ITMS_MOTION_MODE__?: string }).__ITMS_MOTION_MODE__ = 'off';
document.documentElement.dataset.motion = 'off';

// jsdom lacks window.matchMedia; theme.ts (watchSystemTheme) and several
// components call it on mount. Provide the standard minimal stub.
if (!window.matchMedia) {
  window.matchMedia = ((query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// jsdom lacks the Popover API; components exercise their native path
// (showPopover/hidePopover + `toggle` sync) via this minimal emulation.
// Tests emulate browser light-dismiss/Escape by calling hidePopover() on the
// open popover element — the resulting `toggle` event drives the same React
// sync handler as a real outside-click or Escape key.
(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  if (typeof proto.showPopover === 'function') return;
  const OPEN_ATTR = 'data-popover-open';
  // jsdom's UA stylesheet hides `[popover]:not(:popover-open)` with
  // display:none and its :popover-open never matches — so a shown popover
  // would stay unfocusable and invisible to role queries. Emulate the UA's
  // shown-state rendering for the polyfill's open flag (author rules beat
  // UA rules, so no !important needed).
  const emulationStyle = document.createElement('style');
  emulationStyle.textContent = `[${OPEN_ATTR}] { display: block; }`;
  document.head.appendChild(emulationStyle);
  // `toggle` is a ToggleEvent in browsers (jsdom has no such class); the
  // components only read `newState`, so attach it to a plain Event.
  const fireToggle = (el: HTMLElement, newState: 'open' | 'closed') => {
    const e = new Event('toggle');
    Object.defineProperty(e, 'newState', { value: newState });
    el.dispatchEvent(e);
  };
  proto.showPopover = function (this: HTMLElement) {
    // Mirror native preconditions: needs the popover attribute, throws when
    // already showing.
    if (!this.hasAttribute('popover')) {
      throw new DOMException('Not a popover element', 'NotSupportedError');
    }
    if (this.hasAttribute(OPEN_ATTR)) {
      throw new DOMException('Already showing', 'InvalidStateError');
    }
    this.setAttribute(OPEN_ATTR, '');
    fireToggle(this, 'open');
  };
  proto.hidePopover = function (this: HTMLElement) {
    if (!this.hasAttribute(OPEN_ATTR)) {
      throw new DOMException('Not showing', 'InvalidStateError');
    }
    this.removeAttribute(OPEN_ATTR);
    fireToggle(this, 'closed');
  };
  proto.togglePopover = function (this: HTMLElement, force?: boolean) {
    const show = force ?? !this.hasAttribute(OPEN_ATTR);
    if (show) {
      (this as unknown as { showPopover: () => void }).showPopover();
    } else {
      (this as unknown as { hidePopover: () => void }).hidePopover();
    }
    return show;
  };
})();
