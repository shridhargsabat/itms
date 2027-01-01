# ITMS Demo Gallery

All captures are scripted and reproducible: `cd scripts/demo && npm install && ITMS_BASE_URL=http://localhost:5173 ITMS_DEMO_PASSWORD=… node capture.mjs` (clips, against a seeded demo stack — `ITMS_BASE_URL` is required and the script refuses the prod host; see SHOTLIST; or via pwbox with an env file carrying both vars), then `./convert.sh`. Budgets: GIF ≤3MB, MP4 ≤8MB, PNG ≤400KB.

> **Animated clips were re-shot from seeded demo data** (2027-01-01, Opus Light default / Opus Dark; same build images as prod, `tools.seed` dataset — prod rows are never captured for the public gallery) with `scripts/demo/capture.mjs` under pwbox; raw WebMs are in `demo/raw/`. **Static PNGs were re-shot on a throwaway seeded demo stack** (build `itms-a46d7da2`, 2027-01-01), never on production: `backend_py` + Postgres seeded with `python -m tools.seed` (demo users `IT Admin` / `Support Lead` / `Finance Employee`, 20 assets, 12 tickets — no real people) plus a few extra generic demo rows. Captured with pwbox at 1440×900 (375×812 mobile, 1200×630 social preview) in the default **Opus Light / Opus Dark** themes, set server-side via `PUT /api/v1/auth/theme` (`opus-light` / `opus-dark`); uncompressed originals are in `demo/raw/`. The ticket-detail shot shows the **Improve writing** AI button — generating a suggestion needs a configured LLM key, which the throwaway stack deliberately has none of.
>
> Legacy capture stack (clips): Postgres via podman + native backend (`PORT=8080`) + Vite dev (`:5173`, proxies `/api`). Set `ITMS_BASE_URL=http://localhost:5173`. Needs `ffmpeg` (libx264 preferred; Hermes toolchain has it); `gifsicle` is used opportunistically if present.

## Hero

![Hero dashboard](./demo/hero-dashboard.gif)

[`hero-dashboard.mp4`](./demo/hero-dashboard.mp4) — full quality, no dither.

## Theme switch (Opus → Opus Dark)

![Theme switch](./demo/theme-switch.gif)

[`theme-switch.mp4`](./demo/theme-switch.mp4)

## Flows

### Tickets (Opus Dark) — list → open ticket drawer

![Tickets flow](./demo/tickets-flow.gif) — [`tickets-flow.mp4`](./demo/tickets-flow.mp4)

### CMDB impact (light) — click a CI → impact panel

![CMDB impact](./demo/cmdb-impact.gif) — [`cmdb-impact.mp4`](./demo/cmdb-impact.mp4)

### Mobile nav (375px, light)

<img src="./demo/mobile-nav.gif" alt="Mobile bottom navigation" width="240">

[`mobile-nav.mp4`](./demo/mobile-nav.mp4)

## Static — Opus Light vs Dark (default theme)

| View | Light | Dark |
|---|---|---|
| Dashboard | ![dl](./demo/dashboard-light.png) | ![dd](./demo/dashboard-dark.png) |
| Assets | ![al](./demo/assets-light.png) | ![ad](./demo/assets-dark.png) |
| Login | ![ll](./demo/login-light.png) | ![ld](./demo/login-dark.png) |
| Theme manager | ![tl](./demo/theme-manager-light.png) | ![td](./demo/theme-manager-dark.png) |
| Tickets | ![Tickets light](./demo/tickets-light.png) | ![Tickets dark](./demo/tickets-dark.png) |
| Ticket detail + AI write assist | ![Ticket detail with Improve writing](./demo/ai-write-assist-light.png) | — |
| CMDB | ![CMDB light — CI selected, impact panel](./demo/cmdb-light.png) | — |
| Mobile dashboard (375px) | ![Mobile dashboard light](./demo/mobile-dashboard-light.png) | — |

## Social preview (1200×630)

![Social preview](./demo/social-preview.png)

## Re-shoot checklist

1. Start stack (any throwaway local password — e.g. `export PGPASS="$(openssl rand -hex 12)"`): `podman run -d --name itms-demo-db -e POSTGRES_USER=itms -e POSTGRES_PASSWORD="$PGPASS" -e POSTGRES_DB=itms -p 5433:5432 postgres:18-alpine` → backend `cd backend_py && uv sync && DATABASE_URL=postgres://itms:***@localhost:5433/itms uv run python -m itms` → seed `ITMS_ALLOW_TRUNCATE=yes DATABASE_URL=... uv run python -m tools.seed` → frontend `npm run dev` (or `docker compose up -d` where compose exists)
2. `cd scripts/demo && npm install && npx playwright install chromium && ITMS_BASE_URL=http://localhost:5173 ITMS_DEMO_PASSWORD=… node capture.mjs` — for the static Opus gallery, log in on the seeded stack and set the theme with the app's own setter (`PUT /api/v1/auth/theme` with `{"theme":"opus-light"}` or `{"theme":"opus-dark"}`; the server pref overrides localStorage on load), capture at 1440×900 / 375×812, then restore the pref. Never capture these shots against production — it holds real people.
3. `FFMPEG=<libx264 ffmpeg> ./convert.sh` → budget check (Task 9) → commit.
