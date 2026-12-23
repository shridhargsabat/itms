import { Component, type ReactNode } from 'react';
import { RefreshCcw, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/Button';
import { isChunkLoadError, reloadOnceForStaleBundle } from '@/lib/chunkRecovery';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Route-level error boundary. With code splitting, a lazy chunk can fail to
 * load (stale service worker precache after a deploy, flaky network, 404 on
 * an old hash) — without this, the route hangs on the Suspense spinner
 * forever and every table/button on the page "disappears".
 *
 * Chunk-load failures (stale bundle after a deploy) auto-reload once to pick
 * up the new bundle; if that reload already happened inside the guard
 * window, the friendly copy below offers a manual Reload instead. Retry
 * (re-import) only makes sense for non-chunk errors, where it clears the
 * error state and remounts the subtree.
 */
export default class RouteErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[route-chunk] load failure:', error?.message);
    // Stale-bundle chunk failure: one automatic reload picks up the new
    // bundle. reloadOnceForStaleBundle() returns false when it already
    // reloaded inside the window — then render() shows the friendly copy
    // with a manual Reload button rather than looping.
    if (isChunkLoadError(error?.message ?? '')) {
      reloadOnceForStaleBundle();
    }
  }

  private retry = () => {
    this.setState({ error: null });
  };

  private reload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.error) return this.props.children;
    const failed = isChunkLoadError(this.state.error.message);
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-base px-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl glass-card">
          <TriangleAlert className="h-6 w-6 text-red-700 dark:text-red-400" />
        </div>
        <div>
          <h2 className="text-base font-semibold text-primary">
            {failed ? "This screen couldn't load" : 'Something went wrong'}
          </h2>
          <p className="mt-1 max-w-[260px] text-xs text-muted">
            {failed
              ? "This screen couldn't load — the app update didn't finish on this device. Tap Reload."
              : this.state.error.message.slice(0, 140)}
          </p>
        </div>
        <div className="flex gap-2">
          {failed ? (
            <Button type="button" onClick={this.reload} variant="primary">
              Reload
            </Button>
          ) : (
            <>
              <Button type="button" onClick={this.reload} variant="secondary">
                Reload
              </Button>
              <Button
                type="button"
                onClick={this.retry}
                variant="primary"
                leftIcon={<RefreshCcw className="h-3.5 w-3.5" />}
              >
                Retry
              </Button>
            </>
          )}
        </div>
      </div>
    );
  }
}
