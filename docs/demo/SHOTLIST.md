# ITMS Demo Shot List (v2 — live prod, Opus default theme)

Viewports: desktop 1440x900 (recorded 1x, exported 1440w MP4 / 800w GIF),
mobile 375x812 (recorded 374w). Source: live production
(https://itms.ai-automation-hub.tech) via `scripts/demo/capture.mjs`
(storageState after a real form login — the login form/password never
appear). Credentials come from `ITMS_DEMO_PASSWORD`/`ITMS_DEMO_EMAIL`
env only; the admin's measured theme pref is restored after recording.
Static PNGs are re-shot separately with pwbox (see DEMO.md).

## Animated (MP4 primary + GIF fallback, 6–9s, no audio, read-only vs prod)

1. `hero-dashboard.mp4/.gif` — Opus Light Dashboard (/analytics): KPI strip
   (Open tickets, Tickets solved, High-priority, Devices, Software cost ₹)
   + opened/solved chart drift and scroll. The README hero.
2. `theme-switch.mp4/.gif` — Settings → Change theme → ThemeManager: Opus
   (the default) → click **Opus Dark** → Apply theme → dark Dashboard.
   GIF window starts at the settled manager so the bare Settings page
   (SSO fields) is never dwelt on.
3. `tickets-flow.mp4/.gif` — Opus Dark: Tickets list → open the Open
   ticket's drawer (INC-0022) → scroll inside it → Escape. Read-only:
   no status is advanced on prod.
4. `cmdb-impact.mp4/.gif` — Opus Light: CMDB CI list → click the second
   CI (AST-0002) → impact panel re-renders for it → back to AST-0001.
   Live data has no relationships yet, so the panel honestly shows
   "0 impacted / No downstream impact".
5. `mobile-nav.mp4/.gif` — 375px Opus tab bar: Today → Tickets tab →
   More ("All pages" sheet) → CMDB tile → back to Today tab. Light theme.

## Static (PNG, ≤400KB each — pwbox, not capture.mjs)

- `dashboard-light.png` / `dashboard-dark.png` (1440x900)
- `assets-light.png` / `assets-dark.png`
- `tickets-dark.png`
- `cmdb-light.png`
- `login-light.png` / `login-dark.png`
- `theme-manager-light.png` / `theme-manager-dark.png` (modal open)
- `mobile-dashboard-light.png` (375x812)
- `social-preview.png` (1280x640)

## Out of scope

Audio narration, mutating prod data for a prettier clip, other themes
(the picker itself shows them in clip 2).
