#!/bin/sh
# build-deploy.sh — ITMS CI/CD deploy script.
#
# Builds BOTH the backend (Rust) and frontend (React/Vite) images, pushes them
# to GHCR (shridhargsabat namespace), then brings the live stack up with
# --pull always so every service actually recreates with the freshly pushed
# image (fixes the stale-backend trap where a locally-built `itms-backend`
# image tag never changes and compose silently skips rebuilding).
#
# Runs EITHER directly on the VPS (/root/itms checkout, invoked over SSH by
# .github/workflows/ci-cd.yml) OR inside the legacy Gitea helper container
# (Alpine, /code mount). Expected inputs:
#   CODE_DIR (/code)           → deploy checkout (e.g. /root/itms)
#   /var/run/docker.sock       → host docker daemon (helper-container mode)
#   /run/secrets/registry-token → registry token file, if present (otherwise
#                                  REGISTRY_TOKEN env is used)
#
# Env overrides:
#   CODE_DIR (default /code)   deploy checkout directory
#   BRANCH (default main)      branch to deploy from
#   PROJECT (default itms)     compose project name
#   COMPOSE_FILE (default docker-compose.yml)
#   ENV_FILE (default .env)    compose env file
#   REGISTRY (default ghcr.io)
#   PUSH_USER (default shridhargsabat)  registry push identity
#   REGISTRY_TOKEN (or token file)      registry password (GHCR: GITHUB_TOKEN)
#   LATEST_TAG (default itms-latest)
#   IMAGE_PREFIX (default itms)  image name stem → itms-backend / itms-frontend
# ── Self-replace guard ────────────────────────────────────────────────────
# This script resets its own checkout (step 1, below) while the shell is
# still reading it. On the FIRST deploy carrying a change to this file,
# bash/sh keeps reading from the OLD byte offsets in the NEW file and can
# silently skip blocks added after the reset point. So: before any git
# operation, copy the running script to a temp file and exec the copy —
# the running code is then independent of the on-disk reset. The env flag
# stops the copy from re-execing itself; the EXIT/INT/TERM trap in the
# copy removes the temp file when the deploy finishes. If the copy fails
# (stdin invocation, no mktemp), fall through to the old behaviour.
if [ -z "${_BUILD_DEPLOY_REEXEC:-}" ]; then
  _bd_self="$0"
  case "$_bd_self" in
    /*) ;;
    *) _bd_self="$(pwd)/$_bd_self" ;;
  esac
  _bd_copy="$(mktemp 2>/dev/null || true)"
  if [ -n "$_bd_copy" ] && [ -f "$_bd_self" ] && cp "$_bd_self" "$_bd_copy" 2>/dev/null; then
    _BUILD_DEPLOY_REEXEC=1 exec sh "$_bd_copy" "$@"
  fi
  _bd_self=""
  _bd_copy=""
else
  trap 'rm -f "$0" 2>/dev/null || true' EXIT INT TERM 2>/dev/null || true
fi
set -eu

# ── Config ──────────────────────────────────────────────────────────────
CODE_DIR="${CODE_DIR:-/code}"
BRANCH="${BRANCH:-main}"
PROJECT="${PROJECT:-itms}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
ENV_FILE="${ENV_FILE:-.env}"
REGISTRY="${REGISTRY:-ghcr.io}"
PUSH_USER="${PUSH_USER:-shridhargsabat}"
LATEST_TAG="${LATEST_TAG:-itms-latest}"
IMAGE_PREFIX="${IMAGE_PREFIX:-itms}"

cd "$CODE_DIR"

# ── 1. Reset checkout to the branch tip ─────────────────────────────────
# Retry: the VPS uplink is occasionally filtered/flaky — a single failed
# fetch must not fail the deploy, and failures must be VISIBLE (an early
# version silenced git stderr and died as a bare exit 128).
FETCH_OK=""
for i in 1 2 3; do
  if OUT=$(git fetch --force origin "$BRANCH:refs/remotes/origin/$BRANCH" 2>&1); then
    echo "$OUT" | tail -2
    FETCH_OK=1
    break
  fi
  echo "$OUT" | tail -3 >&2
  echo "!! fetch attempt $i failed — retrying in 10s" >&2
  sleep 10
done
[ -n "$FETCH_OK" ] || { echo "FATAL: git fetch origin $BRANCH failed 3 times" >&2; exit 1; }
git checkout -f --detach "refs/remotes/origin/$BRANCH"
git reset --hard "refs/remotes/origin/$BRANCH"
SHA="$(git rev-parse --short=8 HEAD)"
TAG="itms-${SHA}"
BACKEND_IMG="${REGISTRY}/${PUSH_USER}/${IMAGE_PREFIX}-backend"
FRONTEND_IMG="${REGISTRY}/${PUSH_USER}/${IMAGE_PREFIX}-frontend"
echo "==> Building ITMS for ${BRANCH} @ ${SHA}"

# ── 2. Registry login ───────────────────────────────────────────────────
REG_TOKEN="$(cat /run/secrets/registry-token 2>/dev/null || echo "${REGISTRY_TOKEN:-}")"
if [ -z "$REG_TOKEN" ]; then
  echo "FATAL: no registry token (/run/secrets/registry-token or REGISTRY_TOKEN)" >&2
  exit 1
fi
echo "$REG_TOKEN" | docker login "$REGISTRY" -u "$PUSH_USER" --password-stdin >/dev/null 2>&1
echo "==> Registry login OK (${PUSH_USER}@${REGISTRY})"

# ── 3. Build + push backend (Rust and Python; deploy/backend-impl picks the live one)
BACKEND_IMPL="$(tr -d '[:space:]' < deploy/backend-impl 2>/dev/null || echo rust)"
case "$BACKEND_IMPL" in rust|py) ;; *) echo "FATAL: bad deploy/backend-impl '$BACKEND_IMPL'" >&2; exit 1 ;; esac
echo "==> Building backend images (live: ${BACKEND_IMPL})..."
docker build -t "${BACKEND_IMG}:itms-rust-${SHA}" -t "${BACKEND_IMG}:itms-rust-latest" \
  -f backend/Dockerfile backend
docker build --build-context migrations=backend/migrations \
  -t "${BACKEND_IMG}:itms-py-${SHA}" -t "${BACKEND_IMG}:itms-py-latest" \
  -f backend_py/Dockerfile backend_py
docker tag "${BACKEND_IMG}:itms-${BACKEND_IMPL}-${SHA}" "${BACKEND_IMG}:${TAG}"
docker tag "${BACKEND_IMG}:itms-${BACKEND_IMPL}-${SHA}" "${BACKEND_IMG}:${LATEST_TAG}"
for t in "itms-rust-${SHA}" itms-rust-latest "itms-py-${SHA}" itms-py-latest "$TAG" "$LATEST_TAG"; do
  docker push "${BACKEND_IMG}:${t}" >/dev/null
done
echo "==> Pushed ${BACKEND_IMG}:${TAG} (${BACKEND_IMPL})"

# ── 4. Build + push frontend ────────────────────────────────────────────
echo "==> Building frontend..."
# What's-new manifest (frontend/public/whats-new.json): generated from the
# checkout's merge history BEFORE the docker build so it is baked into the
# image. Best-effort only — a missing node/git must never fail the deploy
# (the UI falls back to "No change notes for this build."). BUILD_SHA=$TAG
# pins the manifest build id to the image tag being built.
WN_NODE="$(command -v node 2>/dev/null || true)"
[ -n "$WN_NODE" ] || [ ! -x /root/.hermes/node/bin/node ] || WN_NODE=/root/.hermes/node/bin/node
if [ -n "$WN_NODE" ]; then
  BUILD_SHA="$TAG" "$WN_NODE" scripts/whats-new.mjs || echo "!! WARN: whats-new manifest generation failed — continuing without it" >&2
else
  echo "!! WARN: node not found — skipping whats-new manifest generation" >&2
fi
# BUILD_SHA is baked into the runtime so the in-app version badge + PWA show
# the exact deploy commit (frontend Dockerfile ARG BUILD_SHA).
docker build --build-arg BUILD_SHA="$TAG" \
  -t "${FRONTEND_IMG}:${TAG}" -t "${FRONTEND_IMG}:${LATEST_TAG}" \
  -f frontend/Dockerfile frontend
docker push "${FRONTEND_IMG}:${TAG}" >/dev/null
docker push "${FRONTEND_IMG}:${LATEST_TAG}" >/dev/null
echo "==> Pushed ${FRONTEND_IMG}:${TAG} + ${LATEST_TAG}"

# ── 5. Deploy — pull freshly pushed images, recreate BOTH services ──────
BACKEND_TAG="$TAG" FRONTEND_TAG="$TAG" \
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" -p "$PROJECT" \
  up -d --pull always --remove-orphans
echo "==> Deployed ${PROJECT} with backend+frontend ${TAG}"

# ── 6. Smoke test (FAIL-CLOSED: any failure exits nonzero) ─────────────────
echo "==> Waiting for backend health..."
# /healthz answers HTTP 200 with a PLAIN 'ok' body (text/plain, not JSON).
HEALTH_OK=""
for i in $(seq 1 30); do
  if [ "$(docker exec "$PROJECT-backend" wget -qO- http://localhost:8080/api/v1/healthz 2>/dev/null)" = "ok" ]; then
    echo "==> Healthz OK (attempt $i)"
    HEALTH_OK=1
    break
  fi
  sleep 2
done
[ -n "$HEALTH_OK" ] || { echo "FATAL: healthz never became ready after 30 attempts — backend unhealthy, failing deploy" >&2; exit 1; }

echo "==> Smoke: /api/v1/dashboard/metrics ..."
# No host port is exposed, so probe from inside the backend container. HTTP 200
# or 401 both prove the API stack answers (/metrics is auth-gated by design).
METRICS_CODE="$(docker exec "$PROJECT-backend" wget -S -O /dev/null http://localhost:8080/api/v1/dashboard/metrics 2>&1 | grep -oE 'HTTP/[0-9.]+ [0-9]{3}' | tail -1 | awk '{print $2}')"
if [ "$METRICS_CODE" = "200" ] || [ "$METRICS_CODE" = "401" ]; then
  echo "==> metrics endpoint OK (HTTP ${METRICS_CODE})"
else
  echo "FATAL: metrics endpoint smoke failed (HTTP ${METRICS_CODE:-none}) — failing deploy" >&2
  exit 1
fi

# ── 7. Freshness guard (non-blocking, loud warning) ─────────────────────
# Compose --pull always should recreate both containers; if the backend came
# up with an OLD digest anyway, warn loudly rather than fail the run.
BACKEND_IMAGE="$(docker inspect "${PROJECT}-backend" --format '{{.Image}}' 2>/dev/null || true)"
BACKEND_TAG_LABEL=""
# Best-effort: check the running container's image ref via docker inspect
RUNNING_IMG="$(docker inspect "${PROJECT}-backend" --format '{{index .Config.Image}}' 2>/dev/null || true)"
case "$RUNNING_IMG" in
  *"${TAG}"*) echo "==> freshness OK: backend running ${RUNNING_IMG}" ;;
  "")
    echo "!! WARN: could not read backend container image — check itms-backend" >&2
    ;;
  *)
    echo "!! WARN: backend NOT running expected ${BACKEND_IMG}:${TAG} — got ${RUNNING_IMG}. Check for stale container (compose --pull always should have recreated it)." >&2
    ;;
esac

docker logout "$REGISTRY" >/dev/null 2>&1 || true
echo "==> Done"
