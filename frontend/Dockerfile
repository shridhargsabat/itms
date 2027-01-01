# syntax: docker/dockerfile:1
# #90: node build image pinned by digest; runtime is nginx-unprivileged
# (uid 101, listens 8080 — works with cap_drop ALL since 8080 > 1024).
FROM node:22-alpine@sha256:c610fcdfb1d5b4740dd70c284ed3cb16bb857e0f7166196e36a5501df7a3aa32 AS build
ARG BUILD_SHA=local
ENV BUILD_SHA=$BUILD_SHA
WORKDIR /app
COPY package.json package-lock.json ./
# Intermittent npm-registry ETIMEDOUT flakes have failed CI deploys (the single
# `npm ci` step is a non-retried network op). Combine npm's built-in fetch
# retries with a shell retry loop (3 tries, 10s backoff) so a transient registry
# timeout can't fail the whole image build. `exit 0` on success short-circuits;
# falling through 3 failed attempts exits 1 so the build fails loudly at npm ci
# (never silently continues without node_modules).
RUN for i in 1 2 3; do \
      npm ci --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 \
      && exit 0; \
      echo "npm ci attempt $i failed (network flake?)"; \
      [ "$i" -lt 3 ] && sleep 10; \
    done; \
    echo "npm ci failed after 3 attempts" >&2; exit 1
COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.31-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080