import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * P4-A refined-glass pin: the dir-b discipline block in index.css must
 * (a) stay guard-chain scoped so calm/console/non-liquid themes render
 * unchanged, (b) keep solid-ink text at >= 4.5:1 over the worst-case
 * glass composite, and (c) keep the slide-over drawers solid.
 */
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../index.css'), 'utf8');
const block = css.slice(css.indexOf('P4-A: refined glass'));

const LIGHT_GUARD =
  ':root:not(.dark):not(.theme-paper):not(.theme-console):not(.theme-bold):not(.theme-shell):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark):not(.ledgerly-light)';
const DARK_GUARD =
  '.dark:not(.theme-console):not(.theme-bold):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark)';

function token(name: string, occurrence = 0): string {
  const matches = [...block.matchAll(new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6})`, 'g'))];
  const m = matches[occurrence];
  if (!m) throw new Error(`token ${name} occurrence ${occurrence} missing`);
  return m[1];
}

function hexToRgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance([r, g, b]: [number, number, number]): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(fg: [number, number, number], bg: [number, number, number]): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

function compositeOver(fg: [number, number, number], alpha: number, bg: [number, number, number]): [number, number, number] {
  return fg.map((f, i) => alpha * f + (1 - alpha) * bg[i]) as [number, number, number];
}

describe('P4-A refined glass scope', () => {
  it('keeps a non-empty block', () => {
    expect(block.length).toBeGreaterThan(1000);
  });

  it('scopes every refined rule under the light or dark guard chain (R9)', () => {
    expect(block).not.toMatch(/(?<!\()\.(theme|ledgerly)-[a-z-]+/);
    expect(block).toContain(`${LIGHT_GUARD} .glass-refined .glass-card`);
    expect(block).toContain(`${DARK_GUARD} .glass-refined .glass-card`);
    expect(block).toContain(`${LIGHT_GUARD} .glass-refined-shell aside.glass-chrome`);
    expect(block).toContain(`${DARK_GUARD} .modal-panel.animate-slide-in-right`);
  });

  it('uses one blur material, 20px panels and a solid drawer panel', () => {
    expect(block).toContain('blur(18px) saturate(1.25)');
    expect(block).toContain('border-radius: 20px');
    expect(block).toContain('background: var(--glass-refined-solid)');
    expect(block).toContain('backdrop-filter: none');
  });

  it('aligns every dark chain to the verbatim form (with :not(.theme-clarity))', () => {
    expect(block).not.toContain(
      '.dark:not(.theme-console):not(.theme-bold):not(.theme-terminal):not(.theme-clarity-dark):not(.ledgerly-dark)',
    );
    expect(block).toContain(DARK_GUARD);
  });

  it('mirrors the reduced-transparency guard after the P4-A block for every background/shadow selector', () => {
    const reduceStart = block.lastIndexOf('@media (prefers-reduced-transparency: reduce)');
    expect(reduceStart).toBeGreaterThan(-1);
    // The mirror must sit after the P4-A rules it overrides.
    expect(reduceStart).toBeGreaterThan(block.indexOf(':focus-visible'));
    const mirror = block.slice(reduceStart);
    const suffixes = [
      '.glass-refined-shell aside.glass-chrome',
      '.glass-refined-shell header.glass-chrome',
      '.glass-refined-shell aside nav a[aria-current="page"]',
      '.glass-refined .glass-card',
      '.glass-refined .glass-chrome',
      '.glass-refined .liquid-glass-panel',
      '.glass-refined .liquid-glass-subcard',
      '.modal-panel.animate-slide-in-right',
    ];
    for (const suffix of suffixes) {
      expect(mirror, suffix).toContain(`${LIGHT_GUARD} ${suffix}`);
      expect(mirror, suffix).toContain(`${DARK_GUARD} ${suffix}`);
    }
    expect(mirror).toContain('backdrop-filter: none !important');
    expect(mirror).toContain('background: var(--t-surface); box-shadow: none;');
  });

  it('marker classes are wired in the glass views only', () => {
    const layout = readFileSync(resolve(here, '../components/Layout.tsx'), 'utf8');
    expect(layout).toContain('glass-refined-shell');
    for (const view of ['Dashboard', 'Assets', 'Tickets']) {
      const src = readFileSync(resolve(here, `../views/${view}.tsx`), 'utf8');
      expect(src, view).toContain('glass-refined space-y-');
    }
  });
});

describe('P4-A refined glass contrast (>= 4.5:1 worst case)', () => {
  // Worst light composite: rgba(255,255,255,.68) over the darkest
  // dir-b gradient blob (#9DBEEA). Worst dark composite:
  // rgb(15,23,42,.72) over the lightest plausible dark backdrop.
  const lightBg = compositeOver([255, 255, 255], 0.68, hexToRgb('#9DBEEA'));
  const darkBg = compositeOver([15, 23, 42], 0.72, [30, 41, 59]);
  const lightSolid: [number, number, number] = [255, 255, 255];
  const darkSolid = hexToRgb('#0F172A');

  it.each(['--glass-refined-ink', '--glass-refined-secondary', '--glass-refined-muted', '--glass-refined-accent'])(
    'light %s clears 4.5:1 on glass and on the solid drawer',
    (name) => {
      const fg = hexToRgb(token(name, 0));
      expect(contrast(fg, lightBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fg, lightSolid)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['--glass-refined-ink', '--glass-refined-secondary', '--glass-refined-muted', '--glass-refined-accent'])(
    'dark %s clears 4.5:1 on glass and on the solid drawer',
    (name) => {
      const fg = hexToRgb(token(name, 1));
      expect(contrast(fg, darkBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fg, darkSolid)).toBeGreaterThanOrEqual(4.5);
    },
  );
});

describe('P4-B refined glass — Licenses, Warranty, Labels, Requests, CMDB, Masters', () => {
  const blockB = css.slice(css.indexOf('P4-B: refined glass'));

  it('keeps a non-empty block scoped under both guard chains (R9)', () => {
    expect(blockB.length).toBeGreaterThan(500);
    expect(blockB).not.toMatch(/(?<!\()\.(theme|ledgerly)-[a-z-]+/);
    expect(blockB).toContain(`${LIGHT_GUARD} .glass-refined input:not([type="checkbox"]):not([type="radio"])`);
    expect(blockB).toContain(`${DARK_GUARD} .glass-refined .glass-dense`);
    expect(blockB).toContain(`${LIGHT_GUARD} .glass-refined thead th`);
    // Reuses the P4-A tokens (contrast pinned above); no new text colours.
    expect(blockB).not.toMatch(/--glass-refined-[a-z-]+:\s*#/);
    expect(blockB).toContain('background: var(--glass-refined-panel)');
  });

  it('mirrors the reduced-transparency guard after the P4-B .glass-dense rule', () => {
    const reduceStart = blockB.lastIndexOf('@media (prefers-reduced-transparency: reduce)');
    expect(reduceStart).toBeGreaterThan(-1);
    // The mirror must sit after the P4-B rules it overrides (glass-dense
    // sets background/backdrop-filter at guard-chain specificity).
    expect(reduceStart).toBeGreaterThan(blockB.indexOf('.glass-refined .glass-dense'));
    const mirror = blockB.slice(reduceStart);
    expect(mirror).toContain(`${LIGHT_GUARD} .glass-refined .glass-dense`);
    expect(mirror).toContain(`${DARK_GUARD} .glass-refined .glass-dense`);
    expect(mirror).toContain('backdrop-filter: none !important');
    expect(mirror).toContain('background: var(--t-surface); box-shadow: none;');
  });

  it('wires the marker into all six glass views and their portalled Modal content', () => {
    const roots: Record<string, string> = {
      Licenses: 'glass-refined flex flex-col gap-4',
      Warranty: 'glass-refined space-y-6',
      Labels: 'glass-refined mx-auto max-w-5xl space-y-5',
      Requests: 'glass-refined flex flex-col gap-4',
      CMDB: 'glass-refined space-y-5',
      Masters: 'glass-refined space-y-5',
    };
    for (const [view, marker] of Object.entries(roots)) {
      const src = readFileSync(resolve(here, `../views/${view}.tsx`), 'utf8');
      expect(src, view).toContain(marker);
    }
    // Modal.tsx portals to <body>, so each form/detail surface carries its
    // own marker: Licenses detail+form, Requests form, Masters user/vendor/
    // location/detail, Labels single+batch print.
    const modalMarkers: Record<string, number> = { Licenses: 3, Requests: 2, Masters: 5, Labels: 3 };
    for (const [view, min] of Object.entries(modalMarkers)) {
      const src = readFileSync(resolve(here, `../views/${view}.tsx`), 'utf8');
      const count = src.split('glass-refined ').length - 1;
      expect(count, view).toBeGreaterThanOrEqual(min);
    }
    // Calm/Console views never carry the glass marker.
    for (const file of ['calm/CalmLicenses.tsx', 'console/ConsoleLicenses.tsx', 'calm/CalmMasters.tsx', 'console/ConsoleMasters.tsx']) {
      const src = readFileSync(resolve(here, `../${file}`), 'utf8');
      expect(src, file).not.toContain('glass-refined');
    }
  });

  it('keeps Requests free-text detail chips wrapping (no nowrap on free text)', () => {
    const src = readFileSync(resolve(here, '../views/Requests.tsx'), 'utf8');
    expect(src).toContain('max-w-full rounded-md bg-elevated');
    expect(src).toContain('[overflow-wrap:anywhere]');
    expect(src).not.toContain('bg-elevated px-2 py-1 text-[10px] text-secondary">');
  });
});

describe('P4-C refined glass — Settings, Account, Notifications, Onboarding, Audit Log, KB, Reports, Scan', () => {
  const blockC = css.slice(css.indexOf('P4-C: refined glass'));
  // P4-C copies the P4-A TOKEN-block guard chains verbatim (the dark chain
  // there also carries :not(.theme-clarity), unlike the shorter chain the
  // P4-A/B view rules use).
  const LIGHT_GUARD_C = LIGHT_GUARD;
  const DARK_GUARD_C =
    '.dark:not(.theme-console):not(.theme-bold):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark)';

  it('keeps a non-empty block scoped under both guard chains (R9), no new text colours', () => {
    expect(blockC.length).toBeGreaterThan(500);
    expect(blockC).not.toMatch(/(?<!\()\.(theme|ledgerly)-[a-z-]+/);
    expect(blockC).toContain(`${LIGHT_GUARD_C} .glass-refined .kb-readable-panel`);
    expect(blockC).toContain(`${DARK_GUARD_C} .glass-refined .notif-unread`);
    // Reuses the P4-A tokens (contrast pinned above); no new text colours.
    expect(blockC).not.toMatch(/--glass-refined-[a-z-]+:\s*#/);
  });

  it('keeps KB surfaces solid (no blur under article text) and unread rows accented', () => {
    expect(blockC).toContain('background: var(--glass-refined-solid)');
    expect(blockC).toContain('backdrop-filter: none');
    expect(blockC).toContain('border-color: var(--glass-refined-accent)');
    expect(blockC).toContain('box-shadow: var(--glass-refined-active-shadow)');
  });

  it('mirrors the reduced-transparency guard after the translucent rules (equal specificity, later wins)', () => {
    const mediaAt = blockC.indexOf('@media (prefers-reduced-transparency: reduce)');
    expect(mediaAt).toBeGreaterThan(blockC.indexOf('.kb-readable-panel'));
    const guard = blockC.slice(mediaAt);
    expect(guard).toContain(`${LIGHT_GUARD_C} .glass-refined .glass-card`);
    expect(guard).toContain(`${DARK_GUARD_C} .glass-refined .kb-readable-panel`);
    expect(guard).toContain('background: var(--t-surface)');
    expect(guard).toContain('box-shadow: none');
  });

  it('keeps exactly one trailing reduce mirror after all glass blocks, covering P4-A/P4-B/P4-C selectors', () => {
    // One trailing mirror only: a second @media block after the P4-A
    // marker would split coverage and let whichever block comes first
    // lose to the later P4-C rules it does not restate.
    const tail = css.slice(css.indexOf('P4-A: refined glass'));
    expect(tail.split('\n@media (prefers-reduced-transparency: reduce) {').length - 1).toBe(1);
    expect(blockC.split('\n@media (prefers-reduced-transparency: reduce) {').length - 1).toBe(1);
    const mirrorAt = tail.lastIndexOf('\n@media (prefers-reduced-transparency: reduce) {');
    const mirror = tail.slice(mirrorAt);
    // The single mirror sits after every P4-B/P4-C rule that sets
    // background/box-shadow/backdrop-filter (fails if P4-C CSS reverted).
    expect(mirrorAt).toBeGreaterThan(tail.indexOf('.glass-refined .kb-readable-panel'));
    expect(mirrorAt).toBeGreaterThan(tail.indexOf('.glass-refined .notif-unread'));
    expect(mirrorAt).toBeGreaterThan(tail.indexOf('.glass-refined .glass-dense'));
    for (const suffix of [
      '.glass-refined-shell aside.glass-chrome',
      '.glass-refined-shell header.glass-chrome',
      '.glass-refined-shell aside nav a[aria-current="page"]',
      '.glass-refined .glass-card',
      '.glass-refined .glass-chrome',
      '.glass-refined .liquid-glass-panel',
      '.glass-refined .liquid-glass-subcard',
      '.modal-panel.animate-slide-in-right',
      '.glass-refined .glass-dense',
      '.glass-refined .kb-readable-panel',
      '.glass-refined .notif-unread',
    ]) {
      expect(mirror, suffix).toContain(`${LIGHT_GUARD_C} ${suffix}`);
      expect(mirror, suffix).toContain(`${DARK_GUARD_C} ${suffix}`);
    }
    expect(mirror).toContain('backdrop-filter: none !important');
    expect(mirror).toContain('background: var(--t-surface); box-shadow: none;');
  });

  it('wires the marker into all eight glass views and the portalled Onboarding modals', () => {
    const roots: Record<string, string> = {
      Settings: 'glass-refined mx-auto max-w-2xl space-y-6',
      Account: 'glass-refined mx-auto w-full max-w-md',
      Notifications: 'glass-refined mx-auto max-w-2xl',
      Onboarding: 'glass-refined flex flex-col gap-4',
      AuditLog: 'glass-refined space-y-5',
      KnowledgeBase: 'glass-refined mx-auto max-w-6xl px-4 py-6',
      Reports: 'glass-refined mx-auto max-w-5xl space-y-5 p-4 sm:p-6',
      Scan: 'glass-refined mx-auto max-w-2xl space-y-5 lg:max-w-5xl',
    };
    for (const [view, marker] of Object.entries(roots)) {
      const src = readFileSync(resolve(here, `../views/${view}.tsx`), 'utf8');
      expect(src, view).toContain(marker);
    }
    // Modal.tsx portals to <body>: Create/Detail/Edit roots carry their own
    // marker (root + 3 modal roots = 4 in Onboarding).
    const onboarding = readFileSync(resolve(here, '../views/Onboarding.tsx'), 'utf8');
    expect(onboarding.split('glass-refined ').length - 1).toBeGreaterThanOrEqual(4);
    // KB: article card, canned card and both inline forms are solid panels.
    const kb = readFileSync(resolve(here, '../views/KnowledgeBase.tsx'), 'utf8');
    expect(kb.split('kb-readable-panel').length - 1).toBeGreaterThanOrEqual(4);
    // Notifications unread rows + Audit mono timestamps + Scan AA tally pairs.
    const notif = readFileSync(resolve(here, '../views/Notifications.tsx'), 'utf8');
    expect(notif).toContain('notif-unread glass-card');
    const audit = readFileSync(resolve(here, '../views/AuditLog.tsx'), 'utf8');
    expect(audit).toContain('whitespace-nowrap font-mono text-xs text-secondary');
    const scan = readFileSync(resolve(here, '../views/Scan.tsx'), 'utf8');
    expect(scan).toContain('text-emerald-700 dark:text-emerald-400');
    expect(scan).toContain('text-amber-700 dark:text-amber-400');
    // Calm/Console views never carry the glass marker.
    for (const file of [
      'calm/CalmSettings.tsx', 'console/ConsoleSettings.tsx',
      'calm/CalmAccount.tsx', 'console/ConsoleAccount.tsx',
      'calm/CalmNotifications.tsx', 'console/ConsoleNotifications.tsx',
      'calm/CalmOnboarding.tsx', 'console/ConsoleOnboarding.tsx',
      'calm/CalmAuditLog.tsx', 'console/ConsoleAuditLog.tsx',
      'calm/CalmKnowledgeBase.tsx', 'console/ConsoleKnowledgeBase.tsx',
      'calm/CalmReports.tsx', 'console/ConsoleReports.tsx',
      'calm/CalmScan.tsx', 'console/ConsoleScan.tsx',
    ]) {
      const src = readFileSync(resolve(here, `../${file}`), 'utf8');
      expect(src, file).not.toContain('glass-refined');
    }
  });
});

describe('P4-D refined glass — edge/auth views (Login glass skin, PasswordFlow, OAuthCallback, Offline, NotFound)', () => {
  const blockD = css.slice(css.indexOf('P4-D: refined glass'));

  it('keeps a non-empty block scoped under both guard chains (R9), no new text colours', () => {
    expect(blockD.length).toBeGreaterThan(500);
    expect(blockD).not.toMatch(/(?<!\()\.(theme|ledgerly)-[a-z-]+/);
    expect(blockD).toContain(`${LIGHT_GUARD} .glass-refined .glass-edge-panel`);
    expect(blockD).toContain(`${DARK_GUARD} .glass-refined .glass-edge-panel`);
    // Reuses the P4-A tokens (contrast pinned above); no new text colours.
    expect(blockD).not.toMatch(/--glass-refined-[a-z-]+:\s*#/);
    expect(blockD).toContain('background: var(--glass-refined-panel)');
    expect(blockD).toContain('border-radius: 20px');
    expect(blockD).toContain('box-shadow: var(--glass-refined-shadow)');
  });

  it('extends the single trailing reduce mirror to cover .glass-edge-panel', () => {
    const tail = css.slice(css.indexOf('P4-A: refined glass'));
    expect(tail.split('\n@media (prefers-reduced-transparency: reduce) {').length - 1).toBe(1);
    expect(blockD.split('\n@media (prefers-reduced-transparency: reduce) {').length - 1).toBe(1);
    const mirrorAt = tail.lastIndexOf('\n@media (prefers-reduced-transparency: reduce) {');
    const mirror = tail.slice(mirrorAt);
    // The mirror must sit after the P4-D panel rule it overrides (fails if
    // the P4-D CSS or its mirror coverage is reverted).
    expect(mirrorAt).toBeGreaterThan(tail.indexOf('.glass-refined .glass-edge-panel'));
    expect(mirror).toContain(`${LIGHT_GUARD} .glass-refined .glass-edge-panel`);
    expect(mirror).toContain(`${DARK_GUARD} .glass-refined .glass-edge-panel`);
    expect(mirror).toContain('backdrop-filter: none !important');
    expect(mirror).toContain('background: var(--t-surface); box-shadow: none;');
  });

  it('wires the marker into the glass edge/auth views only', () => {
    const roots: Record<string, string> = {
      'login/skins/LegacyLogin': 'glass-refined relative flex min-h-dvh',
      PasswordFlow: 'glass-refined relative flex min-h-dvh',
      OAuthCallback: 'glass-refined flex min-h-dvh',
      Offline: 'glass-refined flex min-h-[60vh]',
      NotFound: 'glass-refined flex min-h-[60vh]',
    };
    for (const [view, marker] of Object.entries(roots)) {
      const src = readFileSync(resolve(here, `../views/${view}.tsx`), 'utf8');
      expect(src, view).toContain(marker);
    }
    // The three views that rendered bare text now carry the refined panel.
    for (const view of ['OAuthCallback', 'Offline', 'NotFound']) {
      const src = readFileSync(resolve(here, `../views/${view}.tsx`), 'utf8');
      expect(src, view).toContain('glass-edge-panel');
    }
    // Calm/Console edge views and the Calm login skin never carry the marker.
    for (const file of [
      'views/login/skins/CalmLogin.tsx',
      'calm/CalmPasswordFlow.tsx', 'console/ConsolePasswordFlow.tsx',
      'calm/CalmOAuthCallback.tsx', 'console/ConsoleOAuthCallback.tsx',
      'calm/CalmOffline.tsx', 'console/ConsoleOffline.tsx',
      'calm/CalmNotFound.tsx', 'console/ConsoleNotFound.tsx',
    ]) {
      const src = readFileSync(resolve(here, `../${file}`), 'utf8');
      expect(src, file).not.toContain('glass-refined');
      expect(src, file).not.toContain('glass-edge-panel');
    }
  });
});
