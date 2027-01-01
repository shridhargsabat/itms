# ITMS Demo Shot List (v2 — seeded demo data, Opus default theme)

Viewports: desktop 1440x900 (recorded 1x, exported 1440w MP4 / 800w GIF),
mobile 375x812 (recorded 374w). Source: a **seeded, non-production** stack
(`tools.seed` demo data — IT Admin / Support Lead / Finance Employee,
Catalyst switch with 2 downstream servers) running the same build images
as prod, via `scripts/demo/capture.mjs` (storageState after a real form
login — the login form/password never appear). Never capture prod rows:
prod holds real employees — `capture.mjs` enforces this by requiring
`ITMS_BASE_URL` (no default target) and refusing the prod host. Credentials come from
`ITMS_DEMO_PASSWORD`/`ITMS_DEMO_EMAIL` env only; the admin's measured
theme pref is restored after recording. For a local seeded stack behind
pwbox, point `ITMS_BASE_URL` at it and pass
`ITMS_CHROMIUM_EXTRA_ARGS=--host-resolver-rules=MAP <host> <gateway-ip>`
(plus `ITMS_IGNORE_HTTP_ERRORS=1` for a self-signed cert — the session
cookie is Secure-only). Static PNGs are re-shot separately with pwbox
(see DEMO.md).

## Animated (MP4 primary + GIF fallback, 6–9s, no audio, read-only)

1. `hero-dashboard.mp4/.gif` — Opus Light Dashboard (/analytics): KPI strip
   (Open tickets, Tickets solved, High-priority, Devices, Software cost ₹)
   + opened/solved chart drift and scroll. The README hero.
2. `theme-switch.mp4/.gif` — Settings → Change theme → ThemeManager: Opus
   (the default) → click **Opus Dark** → Apply theme → dark Dashboard.
   GIF window starts at the settled manager so the bare Settings page
   (SSO fields) is never dwelt on.
3. `tickets-flow.mp4/.gif` — Opus Dark: Tickets list → open an Open
   ticket's drawer → scroll inside it → Escape. Read-only: no status
   is advanced.
4. `cmdb-impact.mp4/.gif` — Opus Light: CMDB CI list → click the Catalyst
   switch (AST-0006) → impact panel shows **2 impacted** servers → back
   to the first CI. (Seed relationships; prod has none defined yet.)
5. `mobile-nav.mp4/.gif` — 375px Opus tab bar: Today → Tickets tab →
   More ("All pages" sheet) → CMDB tile → back to Today tab. Light theme.

## Static (PNG, ≤400KB each — pwbox, not capture.mjs) — Opus Light / Opus Dark (the default theme), seeded demo data only, never production
- `dashboard-light.png` / `dashboard-dark.png` (1440x900)
- `assets-light.png` / `assets-dark.png`
- `tickets-light.png` / `tickets-dark.png`
- `ai-write-assist-light.png` (ticket detail modal, Improve writing button)
- `cmdb-light.png`
- `login-light.png` / `login-dark.png`
- `theme-manager-light.png` / `theme-manager-dark.png` (modal open, Opus/Opus Dark cards)
- `mobile-dashboard-light.png` (375x812)
- `social-preview.png` (1200x630)

## Out of scope

Audio narration, mutating prod data for a prettier clip, other themes
(the picker itself shows them in clip 2).
