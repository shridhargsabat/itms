import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OfflineBanner from './OfflineBanner';
import { RequireAuth } from './RequireAuth';

// GL-QA-03 cold-navigation repro: the auth check never settles on first load.
vi.mock('@/api/client', () => ({
  me: () => new Promise(() => {}),
  getCachedUser: () => ({ id: 'u-1', email: 'admin@itms.local', name: 'Admin', role: 'ADMIN' }),
  clearSession: vi.fn(),
}));

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);

const realOnLine = navigator.onLine;

afterEach(() => {
  Object.defineProperty(navigator, 'onLine', { value: realOnLine, configurable: true });
});

describe('OfflineBanner', () => {
  it('announces politely with status semantics', () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    render(<OfflineBanner />);
    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(/you're offline/i);
    expect(banner).toHaveAttribute('aria-live', 'polite');
  });

  it('hides after a successful fetch even if an offline event fired', async () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    render(<OfflineBanner />);
    expect(screen.queryByRole('status')).toBeNull();

    // Stale offline signal arrives (e.g. captive portal blip, SW hiccup).
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    // A real API response succeeded afterwards — trust the fetch, not the event.
    await act(async () => {
      window.dispatchEvent(new CustomEvent('itms:request-success'));
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('renders nothing while online', () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    const { container } = render(<OfflineBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('GL-QA-03 (#348): renders on a cold/offline first navigation while auth is still pending', () => {
    // First navigation to an inventory route while offline: RequireAuth has
    // not settled (me() pending) so Layout has not mounted — the banner must
    // already be on screen from the app-shell mount, before any event fires.
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/assets']}>
          <OfflineBanner />
          <RequireAuth>
            <div>inventory</div>
          </RequireAuth>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent(/you're offline/i);
    // Auth still pending: the gated route itself has not rendered yet.
    expect(screen.queryByText('inventory')).toBeNull();
  });

  it('GL-QA-03 (#348): mounts in the app shell (main.tsx), not behind RequireAuth in Layout', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const main = readFileSync(resolve(dir, '../main.tsx'), 'utf8');
    const layout = readFileSync(resolve(dir, './Layout.tsx'), 'utf8');
    expect(main).toContain('<OfflineBanner />');
    expect(layout).not.toContain('OfflineBanner');
  });
});
