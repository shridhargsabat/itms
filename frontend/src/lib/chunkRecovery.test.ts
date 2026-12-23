import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isChunkLoadError, reloadOnceForStaleBundle } from './chunkRecovery';

const KEY = 'itms:chunk-reload-at';

// jsdom's Location.reload is a non-configurable prototype method, so stub
// by swapping `window.location` wholesale (restored in afterEach).
const originalLocation = window.location;

function stubReload() {
  const reload = vi.fn();
  Object.defineProperty(window, 'location', {
    value: {
      ...originalLocation,
      href: originalLocation.href,
      origin: originalLocation.origin,
      pathname: originalLocation.pathname,
      search: originalLocation.search,
      hash: originalLocation.hash,
      reload,
    },
    configurable: true,
    writable: true,
  });
  return reload;
}

function restoreLocation() {
  Object.defineProperty(window, 'location', {
    value: originalLocation,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  restoreLocation();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('isChunkLoadError', () => {
  it.each([
    ['WebKit (iOS Safari)', 'Importing a module script failed.'],
    ['Chrome/Vite', 'Failed to fetch dynamically imported module: https://example/assets/Dashboard-abc123.js'],
    ['Firefox', 'error loading dynamically imported module'],
    ['Webpack', 'Loading chunk 42 failed.'],
    ['Webpack named error', 'ChunkLoadError: Loading chunk 7 failed'],
    ['generic fetch failure', 'Failed to fetch'],
  ])('matches the %s phrasing', (_label, message) => {
    expect(isChunkLoadError(message)).toBe(true);
  });

  it.each([
    'Something went wrong',
    'Cannot read properties of undefined (reading "length")',
    'User with email admin@itms.local not found',
    'Network request timed out after 30s',
    '',
  ])('does not match a normal error: %j', (message) => {
    expect(isChunkLoadError(message)).toBe(false);
  });
});

describe('reloadOnceForStaleBundle', () => {
  it('reloads once and stamps sessionStorage, then blocks a second call inside the window', () => {
    const reload = stubReload();

    expect(reloadOnceForStaleBundle()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    const stamped = Number(sessionStorage.getItem(KEY));
    expect(Number.isFinite(stamped)).toBe(true);
    expect(Math.abs(Date.now() - stamped)).toBeLessThan(5_000);

    expect(reloadOnceForStaleBundle()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('allows a reload again once the stored stamp is older than the window', () => {
    const reload = stubReload();
    sessionStorage.setItem(KEY, String(Date.now() - 61_000));

    expect(reloadOnceForStaleBundle()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('blocks when the stored stamp is inside the window', () => {
    const reload = stubReload();
    sessionStorage.setItem(KEY, String(Date.now() - 5_000));

    expect(reloadOnceForStaleBundle()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('treats a malformed stored stamp as no prior reload', () => {
    const reload = stubReload();
    sessionStorage.setItem(KEY, 'not-a-number');

    expect(reloadOnceForStaleBundle()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
