// ITMS demo capture: animated clips (WebM) for docs/demo/ — hero-dashboard,
// theme-switch, tickets-flow, cmdb-impact, mobile-nav. Static PNGs are shot
// separately with pwbox (see docs/DEMO.md); this script is video-only.
//
// Usage (seeded demo stack — REQUIRED, there is no default target):
//   ITMS_BASE_URL='http://localhost:5173' ITMS_DEMO_PASSWORD='<seeded admin password>' \
//     node scripts/demo/capture.mjs [--only=<clip|all>]
// ITMS_BASE_URL must point at a local/seeded demo stack (see SHOTLIST).
// The script refuses to run without it and refuses the prod host — prod
// rows hold real employees and must never be captured for the gallery.
// Usage (house pwbox runner — browser QA only runs there):
//   pwbox run scripts/demo/capture.mjs --shot-dir <dir> --env-file <0600 env with ITMS_BASE_URL + ITMS_DEMO_PASSWORD>
//   (pwbox sets SHOT_OUT; WebMs land there — move them into docs/demo/raw/ after.)
// Output: WebM into docs/demo/raw/ (convert.sh makes final GIF/MP4). Auth
// bootstrap is a real API/form login; clips record from storageState so the
// login form (and password) never appear.
//
// Themes: default theme is Opus Light. Each clip pre-sets the server theme
// pref in a short unrecorded context (PUT /auth/theme) + localStorage init
// script, so boots land on the right theme with no flash. The admin's
// measured original pref is restored in `finally`. theme-switch drives the
// real Settings → Change theme → ThemeManager UI (Opus → Opus Dark).
// Clips are READ-ONLY against the seeded stack: no ticket Advance, no CMDB edits.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

// Capture-target guards (before loading Playwright, so misuse fails fast):
// ITMS_BASE_URL is required and must not be the prod host. There is no
// default target — capturing prod rows is exactly what SHOTLIST forbids.
const BASE_RAW = (process.env.ITMS_BASE_URL || '').trim();
if (!BASE_RAW) {
  console.error('ITMS_BASE_URL is required: point it at a local/seeded demo stack (e.g. http://localhost:5173). There is no default target.');
  process.exit(2);
}
let BASE;
try {
  const u = new URL(BASE_RAW);
  if (u.hostname === 'itms.ai-automation-hub.tech' || u.hostname.endsWith('.ai-automation-hub.tech')) {
    console.error(`refusing to capture prod host ${u.hostname}: use a local/seeded demo stack (see docs/demo/SHOTLIST.md).`);
    process.exit(2);
  }
  BASE = BASE_RAW.replace(/\/$/, '');
} catch {
  console.error(`ITMS_BASE_URL is not a valid URL: ${BASE_RAW}`);
  process.exit(2);
}
const EMAIL = process.env.ITMS_DEMO_EMAIL || 'admin@itms.local';
const PASSWORD = process.env.ITMS_DEMO_PASSWORD || '';

const { chromium } = require('playwright'); // CJS resolve: host node_modules or pwbox NODE_PATH

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// pwbox mounts the script dir read-only and sets SHOT_OUT=/shots.
const RAW = process.env.ITMS_DEMO_RAW || process.env.SHOT_OUT || join(ROOT, 'docs', 'demo', 'raw');
mkdirSync(RAW, { recursive: true });
const only = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1] || 'all';
const CLIPS = ['hero-dashboard', 'theme-switch', 'tickets-flow', 'cmdb-impact', 'mobile-nav'];
if (only !== 'all' && !CLIPS.includes(only)) {
  console.error(`unknown --only=${only}; want all|${CLIPS.join('|')}`);
  process.exit(2);
}
if (!PASSWORD) {
  console.error('ITMS_DEMO_PASSWORD is required (never hardcode/default a password).');
  process.exit(2);
}
const log = [];
const note = (m) => { log.push(m); console.log(m); };

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 375, height: 812 };

async function newPage(browser, { theme, viewport, video = false, storageState }) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    // Deterministic capture: no SW update toast ("A new version is
    // available") covering the mobile tab bar mid-clip.
    serviceWorkers: 'block',
    ignoreHTTPSErrors: !!process.env.ITMS_IGNORE_HTTP_ERRORS, // seeded scratch stacks with self-signed certs
    // Explicit size: Playwright otherwise defaults recordings to 800px wide.
    recordVideo: video ? { dir: RAW, size: { width: viewport.width, height: viewport.height } } : undefined,
    storageState,
  });
  await context.addInitScript((t) => localStorage.setItem('itms_theme', t), theme);
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') note(`console.error: ${msg.text().slice(0, 160)}`);
  });
  page.on('pageerror', (err) => note(`page.error: ${String(err).slice(0, 160)}`));
  return { context, page };
}

async function goto(page, path) {
  if (!/^\/[\w/-]*$/.test(path)) throw new Error(`refusing non-path goto: ${path}`);
  // nosemgrep: javascript.playwright.security.audit.playwright-goto-injection.playwright-goto-injection -- path is allowlist-validated above and every call site passes a literal in this script; BASE is the operator-set capture target
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1800); // settle: data + entrance motion
}

/** PUT the server theme pref from an authed page (cookie session). */
async function putTheme(page, theme) {
  // nosemgrep: javascript.playwright.security.audit.playwright-evaluate-arg-injection.playwright-evaluate-arg-injection -- demo capture script; theme is an internal literal (opus-light/opus-dark) or the admin's measured pref restored verbatim, and the API validates it (422 on unknown values)
  await page.evaluate(async (t) => {
    const r = await fetch('/api/v1/auth/theme', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: t }),
    });
    if (!r.ok) throw new Error(`PUT /auth/theme ${t} -> ${r.status}`);
  }, theme);
  note(`server theme pref -> ${theme}`);
}

/** Short unrecorded context that sets the server pref before a clip records. */
async function presetTheme(browser, authState, theme) {
  const { context, page } = await newPage(browser, { theme: 'opus-light', viewport: DESKTOP, storageState: authState });
  try {
    await goto(page, '/');
    await putTheme(page, theme);
  } finally {
    await context.close();
  }
}

async function formLogin(page) {
  await goto(page, '/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(EMAIL);
  await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 });
  await page.waitForTimeout(1500);
}

async function saveVideo(page, context, name) {
  await context.close(); // flushes video
  const v = page.video();
  if (!v) throw new Error('no video recorded for ' + name);
  const src = await v.path();
  renameSync(src, join(RAW, name));
  note(`video ${name}`);
}

const EXTRA_ARGS = (process.env.ITMS_CHROMIUM_EXTRA_ARGS || '').split(',').map((s) => s.trim()).filter(Boolean);
const browser = await chromium.launch({ args: ['--no-sandbox', ...EXTRA_ARGS] });
const AUTH = join(RAW, 'auth.json');
let originalTheme = 'opus-light';
let trackedTheme = null; // last theme we preset/applied server-side

try {
  // ---- Auth bootstrap (unrecorded): login once, measure + save state ----
  {
    const { context, page } = await newPage(browser, { theme: 'opus-light', viewport: DESKTOP });
    await formLogin(page);
    originalTheme = await page.evaluate(async () => {
      const r = await fetch('/api/v1/auth/me');
      const j = await r.json().catch(() => ({}));
      return (j.user || j).theme || 'opus-light';
    });
    note(`admin original theme pref: ${originalTheme}`);
    await context.storageState({ path: AUTH });
    await context.close();
    note('auth state saved');
  }

  const want = (name) => only === 'all' || only === name;
  const ensureTheme = async (theme) => {
    if (trackedTheme !== theme) {
      await presetTheme(browser, AUTH, theme);
      trackedTheme = theme;
    }
  };

  // 1. hero-dashboard (Opus Light): /analytics Dashboard KPI strip + charts.
  if (want('hero-dashboard')) {
    await ensureTheme('opus-light');
    const { context, page } = await newPage(browser, { theme: 'opus-light', viewport: DESKTOP, video: true, storageState: AUTH });
    await goto(page, '/analytics');
    await page.waitForSelector('text=/Open tickets/', { timeout: 10000 }).catch(() => note('WARN hero: KPI strip not seen'));
    await page.mouse.move(500, 300, { steps: 12 });
    await page.waitForTimeout(1800);
    const chart = page.locator('text=Tickets opened and solved').first();
    if ((await chart.count()) > 0) await chart.hover();
    await page.mouse.wheel(0, 320);
    await page.waitForTimeout(2200);
    await page.mouse.wheel(0, -320);
    await page.waitForTimeout(1800);
    await saveVideo(page, context, 'hero-dashboard.webm');
  }

  // 2. theme-switch (Opus Light -> Opus Dark via the real ThemeManager).
  if (want('theme-switch')) {
    await ensureTheme('opus-light');
    const { context, page } = await newPage(browser, { theme: 'opus-light', viewport: DESKTOP, video: true, storageState: AUTH });
    await goto(page, '/analytics');
    await page.waitForTimeout(1200);
    await goto(page, '/settings');
    const opener = page.locator('button:has-text("Change theme")').first();
    if ((await opener.count()) === 0) throw new Error('theme-switch: Change theme button missing');
    await opener.click();
    await page.waitForTimeout(1000);
    const darkOpt = page.locator('[role="radio"]:has-text("Opus Dark")').first();
    if ((await darkOpt.count()) === 0) throw new Error('theme-switch: Opus Dark radio missing');
    await darkOpt.scrollIntoViewIfNeeded().catch(() => {});
    await darkOpt.click();
    await page.waitForTimeout(700);
    await page.locator('button:has-text("Apply theme")').first().click();
    trackedTheme = 'opus-dark'; // Apply PUTs the server pref
    await page.waitForTimeout(1500);
    await goto(page, '/analytics');
    await page.waitForTimeout(2200);
    await saveVideo(page, context, 'theme-switch.webm');
  }

  // 3. tickets-flow (Opus Dark, READ-ONLY): list -> open the Open ticket's
  // drawer -> scroll inside it -> Escape. No status mutation.
  if (want('tickets-flow')) {
    await ensureTheme('opus-dark');
    const { context, page } = await newPage(browser, { theme: 'opus-dark', viewport: DESKTOP, video: true, storageState: AUTH });
    await goto(page, '/tickets');
    await page.waitForTimeout(1500);
    // Prefer the Open row (status pill "Open"); fall back to first row.
    let row = page.locator('tbody tr:has-text("Open")').first();
    if ((await row.count()) === 0 || !(await row.isVisible().catch(() => false))) {
      note('WARN tickets: no Open row visible, clicking first row');
      row = page.locator('tbody tr').first();
    }
    if ((await row.count()) === 0) throw new Error('tickets-flow: no ticket rows');
    await row.scrollIntoViewIfNeeded().catch(() => {});
    await row.click();
    const drawer = page.locator('.op-tkt-sheet').first();
    await drawer.waitFor({ state: 'visible', timeout: 6000 }).catch(() => note('WARN ticket drawer never opened'));
    await page.waitForTimeout(1500);
    const box = await drawer.boundingBox().catch(() => null);
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 420);
    await page.waitForTimeout(2000);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1200);
    await saveVideo(page, context, 'tickets-flow.webm');
  }

  // 4. cmdb-impact (Opus Light, READ-ONLY): click the second CI row; the
  // impact panel re-renders for the newly selected item. On the seeded
  // stack the panel shows the Catalyst switch's downstream servers.
  if (want('cmdb-impact')) {
    await ensureTheme('opus-light');
    const { context, page } = await newPage(browser, { theme: 'opus-light', viewport: DESKTOP, video: true, storageState: AUTH });
    await goto(page, '/cmdb');
    const rows = page.locator('tbody tr');
    const n = await rows.count();
    note(`cmdb rows: ${n}`);
    if (n === 0) throw new Error('cmdb-impact: no CI rows');
    await page.waitForTimeout(1200); // first CI auto-selected, panel settled
    // Seeded demo: the Catalyst switch has 2 downstream servers — the
    // money row. Fall back to the second row if it is absent.
    const catalyst = page.locator('tbody tr:has-text("Catalyst 9300-48P")').first();
    const target = (await catalyst.count()) > 0 ? catalyst : rows.nth(1);
    if (n > 1) {
      await target.scrollIntoViewIfNeeded().catch(() => {});
      await target.click();
      await page.waitForTimeout(2600);
    }
    await rows.first().click();
    await page.waitForTimeout(2600);
    await saveVideo(page, context, 'cmdb-impact.webm');
  }

  // 5. mobile-nav (Opus Light, 375px): Today -> Tickets tab -> More sheet
  // -> CMDB tile -> back to Today tab.
  if (want('mobile-nav')) {
    await ensureTheme('opus-light');
    const { context, page } = await newPage(browser, { theme: 'opus-light', viewport: MOBILE, video: true, storageState: AUTH });
    await goto(page, '/');
    await page.waitForTimeout(1000);
    const barTap = async (href, label) => {
      const tab = page.locator(`nav.op-tabbar a[href="${href}"]`).first();
      if ((await tab.count()) === 0 || !(await tab.isVisible().catch(() => false))) {
        note(`WARN mobile bar tab missing/hidden: ${label}`);
        return false;
      }
      await tab.click();
      await page.waitForTimeout(1600);
      return true;
    };
    const sheetTap = async (href, label) => {
      const more = page.locator('nav.op-tabbar button:has-text("More")').first();
      if ((await more.count()) === 0 || !(await more.isVisible().catch(() => false))) {
        note('WARN mobile More button missing');
        return false;
      }
      await more.click();
      await page.waitForTimeout(1100);
      const item = page.locator(`.op-sheet a[href="${href}"]`).first();
      if ((await item.count()) === 0) {
        note(`WARN sheet item missing: ${label}`);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(700);
        return false;
      }
      await item.scrollIntoViewIfNeeded().catch(() => {});
      await item.click();
      await page.waitForTimeout(1700);
      return true;
    };
    await barTap('/tickets', 'Tickets');
    await sheetTap('/cmdb', 'CMDB');
    await barTap('/', 'Today');
    await page.waitForTimeout(900);
    await saveVideo(page, context, 'mobile-nav.webm');
  }
} finally {
  // Restore the admin's measured theme pref — recordings flip it server-side.
  try {
    if (trackedTheme !== null && trackedTheme !== originalTheme) {
      await presetTheme(browser, AUTH, originalTheme);
      note(`restored admin theme pref: ${originalTheme}`);
    }
  } catch (e) {
    note(`WARN restore theme failed: ${String(e).slice(0, 160)}`);
  }
  await browser.close();
  try { rmSync(AUTH); } catch {} // contains a session cookie — never commit (also gitignored)
}
writeFileSync(join(RAW, 'capture.log'), [`base=${BASE}`, `clips=${only}`, ...log].join('\n') + '\n');
note(`done -> ${RAW}`);
