# ITMS — IT Management System

<p align="center">
  <a href="https://itms.ai-automation-hub.tech"><img src="https://img.shields.io/badge/●_Live-online-brightgreen?style=for-the-badge" alt="Live deployment online"></a>
  <img src="https://img.shields.io/github/stars/shridhargsabat/itms?style=for-the-badge&label=Stars" alt="GitHub stars">
  <img src="https://img.shields.io/badge/Python_3.12-FastAPI-blue?style=for-the-badge" alt="Python 3.12 FastAPI">
  <img src="https://img.shields.io/badge/React-19-blue?style=for-the-badge" alt="React 19">
  <img src="https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge" alt="MIT license">
</p>

> **One system for ITAM + ITSM + CMDB** — track assets, resolve tickets, and map blast radius. Liquid Glass UI in light & dark. 👇 Watch it move:
>
> 1. **ITAM** — hardware inventory, JSONB specs, user assignments, lifecycle tracking
> 2. **ITSM** — incidents, service requests, priority matrices, requester→asset linkages
> 3. **CMDB** — CI dependency mapping with recursive downstream impact analysis
> - **Google Workspace SSO** — admins enable it in Settings → Google SSO (Google Cloud OAuth Web client; redirect URI `https://itms.ai-automation-hub.tech/api/v1/auth/oauth/callback`); existing ITMS users are linked by email, and first-time sign-ins from allowed domains are auto-provisioned as `EMPLOYEE`.

<p align="center">
  <a href="https://itms.ai-automation-hub.tech">
    <img src="./docs/demo/hero-dashboard.gif" alt="ITMS Dashboard in Opus Light: KPI strip and tickets opened/solved chart" width="800">
  </a>
  <br><em>Live deployment — accounts are provisioned by the IT admin; there is no demo login on the production site — <a href="https://itms.ai-automation-hub.tech">itms.ai-automation-hub.tech →</a></em>
</p>

## ✨ Themes — Opus light & dark (default)

<p align="center">
  <img src="./docs/demo/theme-switch.gif" alt="Switching ITMS from Opus to Opus Dark in the Theme Manager" width="800">
  <br><em>Settings → Change theme: Opus (default) → Opus Dark, applied live.</em>
</p>

| ☀︎ Liquid Glass Light | ☾ Liquid Glass Dark |
|---|---|
| ![Dashboard light](./docs/demo/dashboard-light.png) | ![Dashboard dark](./docs/demo/dashboard-dark.png) |
| ![Assets light](./docs/demo/assets-light.png) | ![Assets dark](./docs/demo/assets-dark.png) |
| ![Login light](./docs/demo/login-light.png) | ![Login dark](./docs/demo/login-dark.png) |
| ![Ticket drawer with AI write assist](./docs/demo/ai-write-assist-light.png) | ![Tickets dark](./docs/demo/tickets-dark.png) |

Liquid Glass is one of five design families (Calm, Console, Neu, Opus) — new visitors land on Opus Light by default, and everyone can pick their own in Settings → Change theme (it syncs across devices).

<details>
<summary>🎬 More clips (tickets · CMDB impact · mobile)</summary>
<br>

| Flow | Preview |
|---|---|
| 🎫 Tickets (Opus Dark) — list → open ticket drawer | <img src="./docs/demo/tickets-flow.gif" alt="Ticket drawer opening for the open ticket" width="480"> |
| 🕸 CMDB impact (light) — click a CI → impact panel | <img src="./docs/demo/cmdb-impact.gif" alt="CMDB impact panel for the selected configuration item" width="480"> |
| 📱 Mobile bottom-nav (375px) | <img src="./docs/demo/mobile-nav.gif" alt="Mobile navigation across Today, Tickets and the All pages sheet to CMDB" width="240"> |

Full-quality MP4s (no GIF dither): [`docs/demo/`](./docs/demo/) — `hero-dashboard.mp4`, `theme-switch.mp4`, `tickets-flow.mp4`, `cmdb-impact.mp4`, `mobile-nav.mp4`.

</details>

📸 Full gallery with MP4s: [`docs/DEMO.md`](./docs/DEMO.md).

---

## Stack

| Layer | Tech |
|---|---|
| Backend | Python 3.12 · FastAPI 0.133 (OpenAPI/docs off) · psycopg 3 sync (single uvicorn worker) · pydantic 2 · Argon2 password hashing |
| Database | PostgreSQL 18 (`postgres:18-alpine`) · jsonb specs |
| Frontend | React 19 · Vite · TypeScript · Tailwind CSS v4 · TanStack Query · react-router 7 |
| Routing/TLS | Traefik v3.6 (shared VPS ingress, Let's Encrypt) |
| Deploy | Docker Compose on `itms-net` + `dokploy-network` |

## Layout

```
backend_py/ Python API server (FastAPI + uvicorn, `python -m itms`), `itms/migrate.py` migrator writing `_sqlx_migrations`, `parity/` harness, `tools/seed.py` demo seed
frontend/   React SPA (Vite build → nginx, /api proxied to backend)
docs/       DEMO.md gallery + demo/ screenshots & clips
docker-compose.yml   db + backend + frontend, Traefik labels for itms.ai-automation-hub.tech
```

History: the original Rust/axum backend is archived verbatim on branch `archive/rust-backend` / tag `rust-backend-final`, and the `itms-rust-latest` GHCR image remains pullable.

## Local run

```bash
cp .env.example .env   # set POSTGRES_PASSWORD and INTAKE_SENDER_ALLOWLIST (both required by docker-compose.yml)
docker compose up -d   # db + backend + frontend (backend/frontend images pulled from GHCR)

# optional demo data (truncates the demo tables — refuses to run without ITMS_ALLOW_TRUNCATE=yes):
cd backend_py && uv sync
ITMS_ALLOW_TRUNCATE=yes DATABASE_URL=postgres://itms:<password>@localhost:5432/itms uv run python -m tools.seed

# run the backend directly without Docker (migrations apply on boot):
uv run python -m itms  # uvicorn on PORT (default 8080), single worker
uv run pytest -q       # backend tests (DB-backed tests need TEST_DATABASE_URL)
```

## API surface

- `GET /api/v1/dashboard/metrics`
- `GET|POST /api/v1/assets` · `PATCH /api/v1/assets/:id/assign`
- `GET|POST /api/v1/tickets` · `PATCH /api/v1/tickets/:id/status`
- `GET /api/v1/cmdb/topology` · `GET /api/v1/cmdb/impact/:asset_id`
- `GET /api/v1/audit/log`

## Project management

Issues and milestones live here on GitHub. Live deployment: https://itms.ai-automation-hub.tech (production accounts are provisioned by the IT admin — there is no demo login on the production site; demo login is disabled by default and local dev stacks can enable it with `DEMO_LOGIN_ENABLED=true`).

## License

MIT — see [LICENSE](LICENSE).
