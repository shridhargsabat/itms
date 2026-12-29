// iOS standalone viewport simulation harness (regression check for the
// first-launch tab-bar band bug).
//
// Reproduces the iPhone numbers in headless Chromium:
// - served CSS gets env(safe-area-inset-*) rewritten to the iPhone values
//   (top 59px / bottom 34px), then :has(...) rules are stripped to
//   simulate WebKit's first-paint :has() miss;
// - context viewport 393x793 against a 393x852 screen = the short layout
//   viewport from the user screenshot (gap below the bar == 59px);
// - asserts the PASS oracle: html background == --op-surface (the canvas
//   paints the surface colour, so no cream band), data-opus-shell set by
//   the mounted shell, tab-bar padding-bottom == 6px + 34px.
//
// Screenshots cannot show the band (they stop at the layout viewport),
// so this asserts computed styles + geometry, per leg:
// workspace light/dark, portal light/dark (all with :has stripped).
//
// Run (from frontend/, after `npm run build`):
//   npm run sim:ios-viewport
// which copies dist/ beside this script, runs it under pwbox, and cleans
// up. Direct pwbox use: copy dist to scripts/dist first, then
//   pwbox run scripts/ios-viewport-sim.cjs --shot-dir docs/screenshots/ios-viewport-sim
// Exit code is non-zero if any leg fails.

const path = require('path');
const fs = require('fs');
const http = require('http');
const { chromium } = require('playwright');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
};

function findDist() {
  const candidates = [
    path.join(__dirname, 'dist'),
    path.join(__dirname, '.sim-dist'),
    path.join(__dirname, '..', 'dist'),
  ];
  return candidates.find((c) => fs.existsSync(path.join(c, 'index.html')));
}

const DIST = findDist();
if (!DIST && !process.env.PREVIEW_BASE) {
  console.error('FAIL no dist/ found — run `npm run build` first (or use npm run sim:ios-viewport)');
  process.exit(2);
}

const server = DIST
  ? http.createServer((req, res) => {
      const urlPath = decodeURIComponent(req.url.split('?')[0]);
      const resolved = path.resolve(DIST, '.' + (urlPath === '/' ? '/index.html' : urlPath));
      const safe = resolved.startsWith(DIST + path.sep);
      const file =
        safe && fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()
          ? resolved
          : path.join(DIST, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    })
  : null;

// iPhone Dynamic Island insets (CSS px), from the user screenshot math.
const SA = { top: '59px', bottom: '34px' };

async function patchCss(css) {
  return css
    .replace(/env\(safe-area-inset-top(?:,\s*[^)]+)?\)/g, `var(--sim-sa-t, ${SA.top})`)
    .replace(/env\(safe-area-inset-bottom(?:,\s*[^)]+)?\)/g, `var(--sim-sa-b, ${SA.bottom})`)
    .replace(/env\(safe-area-inset-left(?:,\s*[^)]+)?\)/g, '0px')
    .replace(/env\(safe-area-inset-right(?:,\s*[^)]+)?\)/g, '0px')
    // WebKit first-paint simulation: dynamic :has() rules do not apply.
    .replace(/[^{}]*:has\([^{}]*\{[^}]*\}/g, '');
}

const ROLES = [
  { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
  { code: 'AGENT', name: 'IT Support Engineer', description: '', tier: 'staff', is_system: true, active: true, user_count: 1 },
  { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', is_system: true, active: true, user_count: 1 },
];

async function mockApi(page, user, theme) {
  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    const json = (body) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.includes('/auth/me')) return json({ ...user, theme });
    if (url.includes('/roles')) return json(ROLES);
    if (url.includes('/notifications/unread-count')) return json({ unread: 0 });
    // apiFetchCount endpoints return a BARE array (+ x-total-count header);
    // an object mock becomes `items` itself and crashes views on .filter.
    if (
      /\/(kb\/articles|audit\/log|assets|tickets|users|onboarding|requests|licenses|apps|notifications)(\?|$|\/)/.test(
        url,
      )
    ) {
      return json([]);
    }
    if (url.includes('/portal/summary')) {
      return json({
        user: { name: user.name },
        onboarding: null,
        recent_tickets: [],
        devices: [],
        requests: [],
      });
    }
    if (url.includes('/kb/suggest')) return json([]);
    if (url.includes('/dashboard') || url.includes('/insights')) return json({});
    return json({ items: [], total: 0, limit: 20, offset: 0 });
  });
}

async function patchCssRoute(page) {
  await page.route('**/*.css', async (route) => {
    const res = await route.fetch();
    const body = await res.text();
    await route.fulfill({
      status: res.status(),
      contentType: 'text/css',
      body: await patchCss(body),
    });
  });
}

const LEGS = [
  {
    name: 'workspace light',
    path: '/',
    theme: 'opus-light',
    role: 'ADMIN',
    expectShell: 'workspace',
    expectHtmlBg: 'rgb(255, 255, 255)',
  },
  {
    name: 'workspace dark',
    path: '/',
    theme: 'opus-dark',
    role: 'ADMIN',
    expectShell: 'workspace',
    expectHtmlBg: 'rgb(38, 24, 43)',
  },
  {
    name: 'portal light',
    path: '/portal',
    theme: 'opus-light',
    role: 'EMPLOYEE',
    expectShell: 'portal',
    expectHtmlBg: 'rgb(255, 255, 255)',
  },
  {
    name: 'portal dark',
    path: '/portal',
    theme: 'opus-dark',
    role: 'EMPLOYEE',
    expectShell: 'portal',
    expectHtmlBg: 'rgb(20, 48, 38)', // #143026
  },
];

async function runLeg(browser, base, leg) {
  const ctx = await browser.newContext({
    viewport: { width: 393, height: 793 },
    screen: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript((t) => localStorage.setItem('itms_theme', t), leg.theme);
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 160)));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push('console: ' + m.text().slice(0, 200));
  });
  const user = {
    id: 'u1', email: 'ada@x.com', name: 'Ada Admin', role: leg.role, department: 'IT',
  };
  await mockApi(page, user, leg.theme);
  await patchCssRoute(page);
  await page.goto(base + leg.path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);

  const out = await page.evaluate(() => {
    const de = document.documentElement;
    const bar = document.querySelector('.op-tabbar');
    const r = bar ? bar.getBoundingClientRect() : null;
    return {
      shell: de.getAttribute('data-opus-shell'),
      htmlBg: getComputedStyle(de).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      barPadBottom: bar ? getComputedStyle(bar).paddingBottom : null,
      barBottom: r ? Math.round(r.bottom) : -1,
      gapBelowBar: r ? screen.height - Math.round(r.bottom) : -1,
      sw: de.scrollWidth,
      cw: de.clientWidth,
    };
  });

  const shotOut = process.env.SHOT_OUT;
  if (shotOut) {
    await page.screenshot({ path: path.join(shotOut, `sim-${leg.name.replace(/\s+/g, '-')}.png`) });
  }
  await ctx.close();

  const checks = [
    ['data-opus-shell', out.shell === leg.expectShell, out.shell],
    ['html bg == --op-surface', out.htmlBg === leg.expectHtmlBg, out.htmlBg],
    ['tabbar padding-bottom 40px (6 + 34 env)', out.barPadBottom === '40px', out.barPadBottom],
    ['short layout viewport reproduced (gap 59)', out.gapBelowBar === 59, out.gapBelowBar],
    ['no horizontal overflow', out.sw === out.cw, `${out.sw}/${out.cw}`],
  ];
  const failed = checks.filter(([, ok]) => !ok);
  console.log(
    `${failed.length === 0 ? 'PASS' : 'FAIL'}  ${leg.name}  ` +
      checks.map(([n, ok, v]) => `${ok ? '✓' : '✗'} ${n}=${v}`).join('  ') +
      (pageErrors.length ? `  pageerrors=${JSON.stringify(pageErrors.slice(0, 2))}` : ''),
  );
  return failed.length === 0;
}

(async () => {
  let base = process.env.PREVIEW_BASE;
  if (server) {
    await new Promise((resolve) => server.listen(4173, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:4173';
  }
  const browser = await chromium.launch();
  let ok = true;
  for (const leg of LEGS) {
    try {
      ok = (await runLeg(browser, base, leg)) && ok;
    } catch (e) {
      ok = false;
      console.log(`FAIL  ${leg.name}  threw: ${String(e.message).split('\n')[0]}`);
    }
  }
  await browser.close();
  if (server) server.close();
  console.log(ok ? 'ALL LEGS PASS' : 'SIM FAILED');
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  console.error('SIM FAILED', e.message);
  process.exit(1);
});
