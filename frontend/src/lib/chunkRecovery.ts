/**
 * Stale-bundle chunk recovery.
 *
 * After a deploy, the new service worker (`autoUpdate`: skipWaiting +
 * clientsClaim) drops the old precache while an iOS/Android PWA may still be
 * running the previous bundle. A lazy route import for a chunk hash from that
 * old bundle then 404s and the engine throws a chunk-load error, which
 * propagates through Suspense to the route error boundary. Reloading once
 * picks up the new bundle; reloading in a loop would not, so recovery is
 * rate-limited to one reload per window via sessionStorage (survives the
 * reload itself, unlike in-memory state).
 */

const RELOAD_STORAGE_KEY = 'itms:chunk-reload-at';
const RELOAD_WINDOW_MS = 60_000;

/**
 * True for the phrasings browsers/bundlers use when a dynamically imported
 * chunk fails to load:
 * - WebKit (iOS Safari): "Importing a module script failed."
 * - Chrome/Vite: "Failed to fetch dynamically imported module: …"
 * - Firefox: "error loading dynamically imported module"
 * - Webpack: "Loading chunk 123 failed." / "ChunkLoadError: …"
 */
export function isChunkLoadError(message: string): boolean {
  if (!message) return false;
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk|ChunkLoadError|Failed to fetch/i.test(
    message,
  );
}

/**
 * Reload the page at most once per ~60s window. Returns true when a reload
 * was triggered; false when the guard blocked it (a reload already happened
 * inside the window), so callers can fall back to friendly copy with a
 * manual Reload button instead of looping.
 */
export function reloadOnceForStaleBundle(): boolean {
  const now = Date.now();
  let lastReloadAt: number | null = null;
  try {
    const stored = sessionStorage.getItem(RELOAD_STORAGE_KEY);
    if (stored) {
      const parsed = Number(stored);
      if (Number.isFinite(parsed)) lastReloadAt = parsed;
    }
  } catch {
    // Storage unavailable (private mode etc.): without a durable guard an
    // automatic reload could loop forever on a persistent failure, so fail
    // closed and let the boundary show its manual Reload button.
    return false;
  }
  if (lastReloadAt !== null && now - lastReloadAt < RELOAD_WINDOW_MS) {
    return false;
  }
  try {
    // Stamp before reloading so the guard survives the navigation.
    sessionStorage.setItem(RELOAD_STORAGE_KEY, String(now));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}
