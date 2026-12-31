# syntax=docker/dockerfile:1
FROM ghcr.io/astral-sh/uv:0.11.28@sha256:0f36cb9361a3346885ca3677e3767016687b5a170c1a6b88465ec14aefec90aa AS uv

FROM python:3.12-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2 AS deps
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
# --no-build: wheels only, so no compiler is ever needed
RUN --mount=type=cache,id=itms-uv,target=/root/.cache/uv \
    UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never uv sync --frozen --no-dev --no-build --compile-bytecode

FROM python:3.12-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates wget poppler-utils \
    && groupadd -g 10001 itms && useradd -u 10001 -g itms -d /app -s /usr/sbin/nologin itms \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/.venv ./.venv
COPY --from=migrations . ./migrations
COPY itms ./itms
RUN .venv/bin/python -m compileall -q itms && mkdir -p uploads && chown itms:itms /app uploads
# MALLOC_ARENA_MAX=1: sync handlers run on a 40-thread pool; without it glibc
# gives each thread its own arena and Argon2's 19 MiB work buffers stay stranded
# in every arena that ever ran a verify (measured +228 MiB retained for 12
# threads, never trimmed because the holes sit mid-heap). One shared arena makes
# the freed blocks reusable by any thread: measured +19 MiB (one buffer) retained.
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 MIGRATIONS_DIR=/app/migrations MALLOC_ARENA_MAX=1
USER 10001:10001
EXPOSE 8080
CMD ["python", "-m", "itms"]
