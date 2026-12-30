import { useEffect, useSyncExternalStore } from 'react';
import { getCachedUser } from '@/api/client';

/**
 * "What's new" — deploy-time manifest (scripts/whats-new.mjs ->
 * /whats-new.json, NetworkOnly in the SW) + per-user seen-build tracking.
 *
 * Behaviour contract:
 * - First visit ever for this user (nothing stored): store the current
 *   build silently, never open the sheet.
 * - Seen build != current build: `unseen` and the host auto-opens once.
 * - Same build: nothing.
 * - `dismiss()` ("Got it") writes the current build and closes.
 * - `openManual()` always opens (Account / UpdateToast entries), even
 *   when the build was already seen.
 * - Manifest fetch failure (404/offline/dev): manifest=null, items=[];
 *   the sheet shows "No change notes for this build." — never crashes.
 */

export interface WhatsNewItem {
  sha: string;
  pr: number | null;
  title: string;
  date: string;
}

export interface WhatsNewManifest {
  build: string;
  generatedAt: string;
  items: WhatsNewItem[];
}

export type WhatsNewKind = 'Feature' | 'Fix' | 'Polish';

const KIND_BY_PREFIX: Record<string, WhatsNewKind> = {
  feat: 'Feature',
  feature: 'Feature',
  fix: 'Fix',
  hotfix: 'Fix',
  polish: 'Polish',
  style: 'Polish',
};

/**
 * Strip ONLY a conventional-commit prefix (feat|fix|chore|perf|refactor|
 * style|test|docs|build|ci — plus the feature/hotfix/polish aliases mapped
 * below — optional "(scope)" and optional "!"). A plain title that merely
 * starts with a word and a colon ("Security: tighten session cookies")
 * keeps its first word; only the rest after a REAL prefix is verbatim.
 */
const PREFIX_RE = /^(feat|feature|fix|hotfix|chore|perf|refactor|style|test|docs|build|ci|polish)(?:\([^)]*\))?!?:\s+(.+)$/i;

/** Format a manifest ISO date for display day-first ("30 Dec 2026", the
 * app-wide R21/D24 convention — en-GB like lib/utils formatDateOnly),
 * anchored at UTC midnight (timeZone:'UTC') so the calendar day never
 * shifts with the viewer's timezone. Returns the raw string when
 * unparseable. */
const WHATS_NEW_DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

export function formatWhatsNewDate(raw: string): string {
  const text = raw.trim();
  if (!text) return text;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  const ms = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : Date.parse(text);
  if (Number.isNaN(ms)) return text;
  return WHATS_NEW_DATE_FMT.format(new Date(ms));
}

/** Strip a conventional-commit prefix, capitalise, map the type chip. */
export function humaniseWhatsNewTitle(raw: string): { label: string; kind?: WhatsNewKind } {
  const text = raw.trim();
  const m = PREFIX_RE.exec(text);
  const type = m?.[1]?.toLowerCase();
  const rest = (m?.[2] ?? text).trim();
  const label = rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : rest;
  return { label, kind: type ? KIND_BY_PREFIX[type] : undefined };
}

export type ChangelogKindFilter = 'All' | WhatsNewKind;

/** Changelog kind filter: 'All' keeps every item; a kind keeps only items
 * whose humanised kind matches (unknown-kind items show under All only). */
export function filterWhatsNewByKind(
  items: readonly WhatsNewItem[],
  filter: ChangelogKindFilter,
): WhatsNewItem[] {
  if (filter === 'All') return [...items];
  return items.filter((item) => humaniseWhatsNewTitle(item.title).kind === filter);
}

export interface WhatsNewDateGroup {
  /** Displayed date via formatWhatsNewDate (the grouping key). */
  label: string;
  items: WhatsNewItem[];
}

/**
 * Group manifest items by DISPLAYED date, newest first. The manifest is
 * already newest-first, but sort a copy by the raw ISO date descending
 * (stable, so same-day order is preserved) so the page stays honest even
 * if a manifest arrives unsorted; undated items sort last and group
 * under their raw (empty) label.
 */
export function groupWhatsNewByDate(items: readonly WhatsNewItem[]): WhatsNewDateGroup[] {
  const sorted = [...items].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const groups: WhatsNewDateGroup[] = [];
  const byLabel = new Map<string, WhatsNewDateGroup>();
  for (const item of sorted) {
    const label = formatWhatsNewDate(item.date);
    const existing = byLabel.get(label);
    if (existing) existing.items.push(item);
    else {
      const group: WhatsNewDateGroup = { label, items: [item] };
      byLabel.set(label, group);
      groups.push(group);
    }
  }
  return groups;
}

export function seenKeyFor(userId: string | null | undefined): string {
  return userId ? `itms:whats-new-seen:${userId}` : 'itms:whats-new-seen';
}

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode / quota: seen-tracking is best-effort only.
  }
}

function parseManifest(data: unknown): WhatsNewManifest | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as { build?: unknown; generatedAt?: unknown; items?: unknown };
  if (typeof d.build !== 'string' || !d.build) return null;
  const rawItems = Array.isArray(d.items) ? d.items : [];
  const items: WhatsNewItem[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const it = raw as Record<string, unknown>;
    if (typeof it.title !== 'string' || !it.title) continue;
    items.push({
      sha: typeof it.sha === 'string' ? it.sha : '',
      pr: typeof it.pr === 'number' ? it.pr : null,
      title: it.title,
      date: typeof it.date === 'string' ? it.date : '',
    });
  }
  return {
    build: d.build,
    generatedAt: typeof d.generatedAt === 'string' ? d.generatedAt : '',
    items,
  };
}

let manifestPromise: Promise<WhatsNewManifest | null> | null = null;

/** Load (once, cached) /whats-new.json network-first. Never rejects.
 * A FAILED load (network error, non-OK, unparseable) is NOT cached: the
 * cached promise is cleared so the next call retries instead of pinning
 * the failure for the whole session. */
export function loadWhatsNewManifest(): Promise<WhatsNewManifest | null> {
  if (!manifestPromise) {
    manifestPromise = (async () => {
      let result: WhatsNewManifest | null = null;
      try {
        if (typeof fetch === 'function') {
          const res = await fetch('/whats-new.json', { cache: 'no-store' });
          if (res.ok) result = parseManifest(await res.json());
        }
      } catch {
        result = null;
      }
      if (!result) manifestPromise = null;
      return result;
    })();
  }
  return manifestPromise;
}

export interface WhatsNewState {
  manifest: WhatsNewManifest | null;
  loaded: boolean;
  open: boolean;
  unseen: boolean;
  build: string;
  items: WhatsNewItem[];
}

interface Store {
  state: WhatsNewState;
  userId: string | null;
  enabled: boolean;
  evaluatedFor: string | null;
  /** Auto-opened build per seen-key (seenKeyFor(userId)): scoped per user
   * so a same-session user switch (A -> B) can still auto-open for B. */
  autoOpenedByKey: Record<string, string>;
}

const FALLBACK_BUILD = typeof __BUILD_SHA__ !== 'undefined' ? __BUILD_SHA__ : 'local';

function initialState(): WhatsNewState {
  return { manifest: null, loaded: false, open: false, unseen: false, build: FALLBACK_BUILD, items: [] };
}

let store: Store = { state: initialState(), userId: null, enabled: true, evaluatedFor: null, autoOpenedByKey: {} };
const listeners = new Set<() => void>();

function setState(patch: Partial<WhatsNewState>): void {
  store.state = { ...store.state, ...patch };
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function getSnapshot(): WhatsNewState {
  return store.state;
}

/** Evaluate seen-vs-current for the current user scope; auto-open once. */
function evaluate(manifest: WhatsNewManifest): void {
  if (!store.enabled) return;
  const scope = `${store.userId ?? ''}|${manifest.build}`;
  if (store.evaluatedFor === scope) return;
  store.evaluatedFor = scope;
  const key = seenKeyFor(store.userId);
  const seen = storageGet(key);
  if (seen === manifest.build) {
    if (store.state.unseen) setState({ unseen: false });
    return;
  }
  if (seen === null) {
    // First visit ever for this scope: store silently, never open.
    storageSet(key, manifest.build);
    return;
  }
  // New build after a previously seen one.
  setState({ unseen: true });
  if (manifest.items.length > 0 && store.autoOpenedByKey[key] !== manifest.build) {
    store.autoOpenedByKey[key] = manifest.build;
    setState({ open: true });
  }
}

function ensureLoaded(): Promise<WhatsNewManifest | null> {
  if (store.state.loaded) return Promise.resolve(store.state.manifest);
  return loadWhatsNewManifest().then((manifest) => {
    setState({
      manifest,
      loaded: true,
      build: manifest?.build ?? FALLBACK_BUILD,
      items: manifest?.items ?? [],
    });
    if (manifest) evaluate(manifest);
    return manifest;
  });
}

export interface UseWhatsNewResult extends WhatsNewState {
  /** Open the sheet manually (Account / UpdateToast "What's new"). */
  openManual: () => Promise<void>;
  /** "Got it": persist the seen build and close. */
  dismiss: () => void;
}

export function useWhatsNew(opts?: { userId?: string | null; enabled?: boolean }): UseWhatsNewResult {
  const userId = opts?.userId ?? getCachedUser()?.id ?? null;
  const enabled = opts?.enabled ?? true;

  // Register the latest scope in an effect (never mutate/notify during
  // render); a user-scope change re-evaluates against the loaded manifest.
  useEffect(() => {
    const scopeChanged = store.userId !== userId;
    store.userId = userId;
    store.enabled = enabled;
    if (scopeChanged) store.evaluatedFor = null;
    if (store.state.manifest) evaluate(store.state.manifest);
  }, [userId, enabled]);

  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  // Kick the one-time load. The state check keeps re-renders cheap; the
  // cached promise means concurrent consumers share a single fetch.
  if (!store.state.loaded) void ensureLoaded();

  return {
    ...store.state,
    openManual: async () => {
      await ensureLoaded();
      setState({ open: true });
    },
    dismiss: () => {
      const build = store.state.manifest?.build ?? store.state.build;
      storageSet(seenKeyFor(store.userId), build);
      setState({ open: false, unseen: false });
    },
  };
}

/** Test-only: drop the cached manifest promise and all store state. */
export function resetWhatsNewForTests(): void {
  manifestPromise = null;
  store = { state: initialState(), userId: null, enabled: true, evaluatedFor: null, autoOpenedByKey: {} };
  for (const fn of listeners) fn();
}
