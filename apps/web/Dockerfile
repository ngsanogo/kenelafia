# syntax=docker/dockerfile:1.27.1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e
#
# =============================================================================
# apps/web/Dockerfile — Kéné Lafia PWA (@kenelafia/web)
# React 19 + Vite -> static nginx, non-root, on port 8080.
# =============================================================================
#
# WHY these choices:
#   - BUILD CONTEXT = repository ROOT (see docker-compose: `context: .`,
#     `dockerfile: apps/web/Dockerfile`). This is essential to have the pnpm
#     lockfile and the WHOLE workspace (packages/*) available, otherwise
#     `--frozen-lockfile` cannot be reproduced identically.
#   - Multi-stage: the final image contains ONLY static files served by nginx —
#     no Node, no node_modules, no source code, no secrets.
#   - Base versions PINNED (never `:latest`) for reproducible builds.
#   - NO secret enters the image. The build arguments (below, stage `build`) are
#     public switches — the API path, the demo/e2e/draft-content flavour flags, object
#     storage on/off and the release version — never a credential.

# -----------------------------------------------------------------------------
# Stage `base` — Node + the pinned pnpm (shared foundation for deps/build)
# -----------------------------------------------------------------------------
# `--platform=$BUILDPLATFORM` pins every heavy stage descending from `base` (deps install + Vite
# build) to the builder's native architecture, so a cross-arch build does not emulate the whole
# Vite build through QEMU/Rosetta. Sound because the output is arch-neutral static files; only the
# final `prod` stage is left unpinned, built per TARGETPLATFORM for its nginx base layer.
# DL3029 is suppressed deliberately: `$BUILDPLATFORM` is a BuildKit built-in, never a hardcoded
# arch, so this use is the portability-safe exception hadolint's rule cannot distinguish.
# The digest pins the MANIFEST INDEX for `node:26.11.1-alpine3.24` (covers linux/amd64 and
# linux/arm64), not one architecture's manifest, so a floating tag cannot swap the reviewed bits
# under a name already trusted. The readable tag stays in front of the `@` for readability;
# Dependabot bumps tag and digest together.
# hadolint ignore=DL3029
FROM --platform=$BUILDPLATFORM node:26.13.0-alpine3.24@sha256:8996bb5821d62a8fd9bb27c1cb07462f3fdce6e47d640c6a881ead0b064ce216 AS base
# PNPM_HOME is the root of the pnpm store; we add it to PATH for the pnpm CLI.
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Node 25 and later ship no corepack, so pnpm is installed by name at the exact version
# package.json `packageManager` and `mise.toml` pin -> no version drift, and no self-download.
# `--allow-scripts=pnpm`: the one install script that runs is pnpm's own, and it is what puts its
# native binary in place. Without it `pnpm` stays a shell placeholder: a shell runs it, but the
# package builds start `pnpm exec tsc` from Node, which cannot (ENOEXEC), and the image does not build.
RUN npm install -g --allow-scripts=pnpm pnpm@12.16.1
WORKDIR /app

# -----------------------------------------------------------------------------
# Stage `deps` — dependency installation (cached layer)
# -----------------------------------------------------------------------------
# We copy the manifests FIRST: as long as no package.json and no lockfile
# change, this layer (and therefore the install) stays cached.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json ./
# All workspace manifests are required so that a `--frozen-lockfile` install
# reproduces the locked graph EXACTLY.
COPY apps/web/package.json apps/web/package.json
COPY apps/sync-api/package.json apps/sync-api/package.json
COPY packages/api-contract/package.json packages/api-contract/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/omop-cdm/package.json packages/omop-cdm/package.json
COPY packages/i18n/package.json packages/i18n/package.json
COPY packages/config/package.json packages/config/package.json
# `--frozen-lockfile`: fails if the lockfile is out of date -> no install that
# silently "drifts". The BuildKit cache speeds up rebuilds without ever
# polluting the final image (shared store, outside the layer).
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile

# -----------------------------------------------------------------------------
# Stage `build` — TypeScript compilation + Vite bundle
# -----------------------------------------------------------------------------
FROM deps AS build
# API URL injected at BUILD time (Vite inlines VITE_* into the bundle).
# Default = "/api": same origin as the PWA, hence "simple" CORS and no hardcoded
# host value. Not sensitive.
ARG VITE_SYNC_API_URL=/api
ARG VITE_DEMO_BOOTSTRAP=false
# The facility the demo server provisions; empty everywhere but the local demo.
ARG VITE_DEMO_FACILITY_ID=
ARG VITE_E2E_ENROLLMENT=false
# Attachment sync ON by default, as every caller builds it (docker-compose.yml, the
# artifact and release builds): attachments are half of the record, and a
# plain `docker build` that silently shipped a PWA unable to send an X-ray was the
# opposite of a safe default. `false` is an explicit choice, never an omission.
ARG VITE_OBJECT_STORAGE=true
# Demo / e2e may boot with a draft clinical pack; customer prod must not.
ARG VITE_ALLOW_DRAFT_CONTENT=false
# Decision support stays off in the image that ships. Set to false only with a clinician's
# sign-off of the rules that build would show.
ARG VITE_DISABLE_CLINICAL_SAFETY=true
# Release version stamped by the publish pipeline, exactly as `apps/sync-api/Dockerfile` does it.
# Left unset, `vite.config.ts` falls back to the root package.json version rather than to the
# never-bumped `apps/web/package.json` — an unstamped build stays truthful instead of claiming 0.1.0.
ARG APP_VERSION
# NO error-webhook build arg. Crash reporting's receiver ships with the product — the facility's
# own sync-api — so there is nothing to bake in at build time, and prod pulls a prebuilt image, so
# such an arg here would be a knob no operator could reach.
ENV VITE_SYNC_API_URL=$VITE_SYNC_API_URL
ENV VITE_DEMO_BOOTSTRAP=$VITE_DEMO_BOOTSTRAP
ENV VITE_DEMO_FACILITY_ID=$VITE_DEMO_FACILITY_ID
ENV VITE_E2E_ENROLLMENT=$VITE_E2E_ENROLLMENT
ENV VITE_OBJECT_STORAGE=$VITE_OBJECT_STORAGE
ENV VITE_ALLOW_DRAFT_CONTENT=$VITE_ALLOW_DRAFT_CONTENT
ENV VITE_DISABLE_CLINICAL_SAFETY=$VITE_DISABLE_CLINICAL_SAFETY
ENV APP_VERSION=$APP_VERSION
# Shared TS bases (extends) + the workspace sources the PWA compiles + the app.
COPY packages/config packages/config
COPY packages/api-contract packages/api-contract
COPY packages/core packages/core
COPY packages/domain packages/domain
COPY packages/omop-cdm packages/omop-cdm
COPY packages/i18n packages/i18n
COPY apps/web apps/web
# One build, no workspace package built first: the PWA compiles @kenelafia/api-contract from
# SOURCE (tsconfig.app.json `paths`, vite.config.ts alias), and every @kenelafia/domain export it
# imports points at TypeScript source (the one export pointing at dist,
# `./reference/omopVocabulary`, is the migrate job's, not the PWA's). Direct build via
# pnpm --filter: deterministic, and without a Turbo daemon inside the container. Output -> apps/web/dist.
RUN pnpm --filter @kenelafia/web build

# -----------------------------------------------------------------------------
# Stage `prod` — static nginx, non-root, on 8080 (target referenced by compose)
# -----------------------------------------------------------------------------
# Same manifest-index pinning rationale as the base image above (digest covers linux/amd64 and
# linux/arm64, not one architecture's manifest).
FROM nginx:1.31.10-alpine3.24@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae AS prod
# Pull the latest patched Alpine packages within the pinned base: the nginx
# image often lags security fixes (c-ares, curl, openssl, libexpat...).
RUN apk upgrade --no-cache
# COMPLETE, non-root nginx config: web.prod.conf must define, at the main level,
# `pid /tmp/nginx.pid;`, `listen 8080;` and logs to stdout/stderr. We install it
# as nginx.conf (and not as a mere conf.d snippet) so that the `pid` directive —
# valid only in the main context — is accepted, and so that NO default :80
# server remains.
COPY infra/nginx/web.prod.conf /etc/nginx/nginx.conf
# Safety net: we remove the :80 vhost shipped by the base image.
RUN rm -f /etc/nginx/conf.d/default.conf
# Runtime config generator: the base image's entrypoint runs /docker-entrypoint.d/*.sh before nginx.
# This writes /tmp/config.js from DEFAULT_LOCALE so one image ships a per-deployment default language.
COPY apps/web/docker-entrypoint.d/40-app-config.sh /docker-entrypoint.d/40-app-config.sh
RUN chmod +x /docker-entrypoint.d/40-app-config.sh
# Map tile relay snippet: OpenStreetMap tiles pass only under the User-Agent the operator sets.
COPY apps/web/docker-entrypoint.d/45-map-tiles.sh /docker-entrypoint.d/45-map-tiles.sh
RUN chmod +x /docker-entrypoint.d/45-map-tiles.sh
# Content-Security-Policy snippet, generated because `connect-src` must name the attachment origin
# (the browser talks to `storage.<domain>` directly). nginx `include`s it; a missing file is a
# refusal to start, not a silent policy-free deployment.
COPY apps/web/docker-entrypoint.d/50-csp.sh /docker-entrypoint.d/50-csp.sh
RUN chmod +x /docker-entrypoint.d/50-csp.sh
# Static PWA artifacts (the ONLY content of the final image).
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
# The nginx user (uid 101) must be able to read the served content.
RUN chown -R nginx:nginx /usr/share/nginx/html
# Non-root switch: the nginx master runs as `nginx` (uid and gid 101 in the base image),
# written as numbers so a runtime can prove it is not root without reading /etc/passwd
# (hadolint DL3066).
# In production (read_only: true), writable paths are provided as tmpfs:
# /tmp (pid), /var/cache/nginx (temp), /var/run — see docker-compose.yml.
USER 101:101
# Documentation only: NO port is published here. The host's Traefik edge reaches this
# container on 8080 over the `edge` network (routing labels: docker-compose.yml).
EXPOSE 8080
# The licence and the third-party notices travel with the image; NOTICE names the texts under
# LICENSES/ that its rows require.
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md /usr/share/licenses/kenelafia/
COPY LICENSES /usr/share/licenses/kenelafia/LICENSES
LABEL org.opencontainers.image.title="kenelafia/web" \
      org.opencontainers.image.description="Kéné Lafia PWA — React static build served by nginx" \
      org.opencontainers.image.vendor="Kéné Lafia" \
      org.opencontainers.image.source="https://github.com/ngsanogo/kenelafia" \
      org.opencontainers.image.licenses="MIT"

# Local liveness probe (busybox wget is present in the alpine image).
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/"]
CMD ["nginx", "-g", "daemon off;"]
