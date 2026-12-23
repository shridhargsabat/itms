import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RouteErrorBoundary from './RouteErrorBoundary';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);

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

function Boom({ message }: { message: string }): never {
  throw new Error(message);
}

beforeEach(() => {
  sessionStorage.clear();
  // React logs caught render errors; silence so test output stays clean.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  restoreLocation();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('RouteErrorBoundary chunk recovery', () => {
  it('chunk error: friendly copy, auto-reloads once, Reload only (no Retry)', () => {
    const reload = stubReload();

    render(
      <RouteErrorBoundary>
        <Boom message="Importing a module script failed." />
      </RouteErrorBoundary>,
    );

    expect(screen.getByText("This screen couldn't load")).toBeInTheDocument();
    expect(
      screen.getByText(/app update didn't finish on this device\. Tap Reload\./),
    ).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reload/i })).toBeInTheDocument();
    // componentDidCatch triggered the one guarded auto-reload.
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
  });

  it('chunk error with the guard already spent: no auto-reload, manual Reload reloads', () => {
    const reload = stubReload();
    sessionStorage.setItem(KEY, String(Date.now()));

    render(
      <RouteErrorBoundary>
        <Boom message="Failed to fetch dynamically imported module: https://example/chunk.js" />
      </RouteErrorBoundary>,
    );

    expect(screen.getByText("This screen couldn't load")).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /reload/i }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('normal error: generic copy with the message, Retry present, no auto-reload', () => {
    const reload = stubReload();

    render(
      <RouteErrorBoundary>
        <Boom message="Widget exploded unexpectedly" />
      </RouteErrorBoundary>,
    );

    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByText(/Widget exploded unexpectedly/)).toBeInTheDocument();
    expect(screen.queryByText(/didn't finish on this device/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});
