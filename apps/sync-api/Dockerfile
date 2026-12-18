# syntax=docker/dockerfile:1.27.1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e
#
# =============================================================================
# apps/sync-api/Dockerfile — Kéné Lafia sync API (@kenelafia/sync-api)
# Hono + pg, compiled by tsc -> Node 26 on Alpine, non-root, port 3000.
# =============================================================================
#
# WHY these choices:
#   - BUILD CONTEXT = repository ROOT (docker-compose: `context: .`,
#     `dockerfile: apps/sync-api/Dockerfile`): required for the lockfile and the
#     whole workspace (the sync contract is shared between client and server).
#   - Multi-stage: we COMPILE in a throwaway stage, then ship in the final image
#     ONLY the PROD dependencies + the compiled code. The code is "baked" into
#     the image (nothing is mounted at runtime), with no secrets inside.
#   - `pnpm deploy --prod` produces a SELF-CONTAINED bundle (prod node_modules,
#     workspace dependencies materialized rather than symlinked) — perfect for a
#     small, deterministic image.
#   - Base versions PINNED. Secrets (DATABASE_URL...) injected at RUNTIME.

# -----------------------------------------------------------------------------
# Stage `base` — Node + the pinned pnpm
# -----------------------------------------------------------------------------
# `--platform=$BUILDPLATFORM` PINS every heavy stage that descends from `base`
# (deps install + tsc compile + `pnpm deploy`) to the BUILDER's native
# architecture, so they run ONCE at native speed even in a multi-arch build. Only
# the final `prod` stage below is left unpinned, so BuildKit materializes it per
# TARGETPLATFORM. This is sound because the runtime is arch-NEUTRAL JavaScript
# (hono/pg/jose/zod/aws-sdk — verified: no native addons; `pnpm deploy --prod`
# ships pure-JS node_modules) — the amd64 and arm64 images differ only in their
# node:26.11.1-alpine3.24 base layer. Without this pin, building the amd64 image on an arm64
# host would emulate the whole tsc build via QEMU/Rosetta, costing hours per publish.
# DL3029 is suppressed DELIBERATELY: hadolint flags any `--platform` on FROM as a
# portability risk, but here it is the whole point — `$BUILDPLATFORM` (a BuildKit
# built-in, never a hardcoded arch) keeps the heavy build on the builder's own
# architecture. The final `prod` stage carries NO `--platform`, so the image stays multi-arch.
# Inline + reasoned, per the .hadolint.yaml convention.
# Why the digest costs no architecture: a floating tag lets an upstream
# rebuild change the bits under a name we already reviewed and scanned. The digest below is the
# MANIFEST INDEX for `node:26.11.1-alpine3.24`, not one architecture's manifest, so a `--platform linux/arm64`
# build still resolves that architecture's child of the same index — the multi-arch publish
# is unaffected. This index covers linux/amd64 and linux/arm64.
# The readable tag stays in front of the `@` so the line still says WHAT it is, and Dependabot
# bumps tag and digest together.
# hadolint ignore=DL3029
FROM --platform=$BUILDPLATFORM node:26.13.0-alpine3.24@sha256:8996bb5821d62a8fd9bb27c1cb07462f3fdce6e47d640c6a881ead0b064ce216 AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Node 25 and later ship no corepack, so pnpm is installed by name at the exact version
# package.json `packageManager` and `mise.toml` pin. A pnpm of another version would download the
# pinned one and re-exec into it on every command: a self-download is not a pin.
# `--allow-scripts=pnpm`: the one install script that runs is pnpm's own, and it is what puts its
# native binary in place. Without it `pnpm` stays a shell placeholder: a shell runs it, but the
# package builds start `pnpm exec tsc` from Node, which cannot (ENOEXEC), and the image does not build.
RUN npm install -g --allow-scripts=pnpm pnpm@12.16.1
WORKDIR /app

# -----------------------------------------------------------------------------
# Stage `deps` — locked install (cached layer)
# -----------------------------------------------------------------------------
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json ./
# All workspace manifests: required to reproduce the frozen lockfile.
COPY apps/web/package.json apps/web/package.json
COPY apps/sync-api/package.json apps/sync-api/package.json
# All packages/* manifests: the shared lockfile references the complete graph
# (e.g. @kenelafia/i18n, which only the PWA depends on). Without them,
# `pnpm install` / `pnpm deploy` fails with ERR_PNPM_WORKSPACE_PKG_NOT_FOUND.
COPY packages/api-contract/package.json packages/api-contract/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/omop-cdm/package.json packages/omop-cdm/package.json
COPY packages/i18n/package.json packages/i18n/package.json
COPY packages/config/package.json packages/config/package.json
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile

# -----------------------------------------------------------------------------
# Stage `build` — tsc compilation + self-contained deployment bundle
# -----------------------------------------------------------------------------
FROM deps AS build
# Shared TS bases (extends) + sync contract + API code.
# core + domain: the server imports a few of their modules for a VALUE — the OMOP
# seed the migrate job loads, the FHIR namespace, the patient
# identifiers and the value-type map the FHIR projections use. The
# sources alone are not enough: Node refuses to strip types under node_modules
# (throws ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING), so each such module has a built entry in its
# package's `exports`, compiled to `dist/` here, and the prod stage copies those
# dists the same way as the contract (gitignored, so `pnpm deploy` may omit them).
COPY packages/config packages/config
COPY packages/api-contract packages/api-contract
COPY packages/core packages/core
COPY packages/domain packages/domain
COPY packages/omop-cdm packages/omop-cdm
COPY apps/sync-api apps/sync-api
# Dependency order: core before domain, whose build imports core's dist with Node
# to prove its entries load. sync-api's tsc resolves their types from source and
# Node resolves the same specifiers to their dist. omop-cdm is the CDM boundary
# package the warehouse export loads at runtime — same dist bake.
RUN pnpm --filter @kenelafia/api-contract build \
 && pnpm --filter @kenelafia/core build \
 && pnpm --filter @kenelafia/domain build \
 && pnpm --filter @kenelafia/omop-cdm build \
 && pnpm --filter @kenelafia/sync-api build
# SELF-CONTAINED bundle: PROD deps ONLY from the frozen lockfile, with the
# workspace packages materialized (copied, not symlinked) under node_modules.
# Target OUTSIDE the workspace (/prod) to avoid any recursion.
# `--legacy`: otherwise pnpm requires `injectWorkspacePackages: true` (a
# WORKSPACE-wide setting that would also change dev installs); the `--legacy` flag keeps
# the historical deployment behaviour WITHOUT touching the rest of the monorepo.
# `--no-optional`: the image ships exactly what `pnpm licenses list --prod` inventories in
# THIRD_PARTY_NOTICES.md, and since pnpm 12 that listing does not follow optional
# dependencies. The only one in this graph is `pg-cloudflare`, the
# socket `pg` loads on Cloudflare Workers and never under Node (pg/lib/stream.js). An
# optional dependency this server DID need would be a native addon, which the
# cross-architecture build above cannot carry anyway; the container smoke would say so.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm deploy --legacy --filter=@kenelafia/sync-api --prod --no-optional /prod/sync-api

# -----------------------------------------------------------------------------
# Stage `prod` — Node 26 on Alpine, non-root (target referenced by docker-compose)
# -----------------------------------------------------------------------------
FROM node:26.13.0-alpine3.24@sha256:8996bb5821d62a8fd9bb27c1cb07462f3fdce6e47d640c6a881ead0b064ce216 AS prod
# Pull the latest patched Alpine packages within the pinned base: the node image lags security
# fixes for the OS libraries the runtime links (musl, openssl, zlib, ...), and CI's Trivy scan
# runs with --ignore-unfixed — so an Alpine CVE that HAS a fix but has not yet reached an upstream
# base rebuild would otherwise sit unpatched on the ONE image that serves the medical record over
# HTTP. Same step, same reason, as the web, postgres and backup images.
#
# In the same layer, the runtime container loses its package manager: npm and npx (and the
# vulnerable modules npm vendors, e.g. sigstore/picomatch flagged by Trivy) are removed. The
# app is fully baked at build time; only `node` is needed. (The Node 26 image carries neither
# corepack nor yarn, so there is nothing else to remove.)
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx
# NODE_ENV=production: disables the libraries' debug paths. PORT/HOST are read
# by the server (apps/sync-api/src/index.ts). These are NOT secrets.
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
# Version the running image reports on /api/v1/health, /system-health and /metrics. Passed by the
# release pipeline (`--build-arg APP_VERSION=$TAG`); left unstamped it reads `0.0.0-dev`, which is
# the point — an operator must be able to tell a release from a local build during an incident.
ARG APP_VERSION
ENV APP_VERSION=${APP_VERSION}
WORKDIR /app

# Art. 17 erasure ledger mount point. The named volume is mounted here at runtime;
# pre-create so USER node can write even if the volume starts empty with root ownership quirks.
RUN mkdir -p /var/lib/kenelafia/erasure-ledger && chown -R node:node /var/lib/kenelafia

# 1) Self-contained bundle produced by `pnpm deploy`: the PROD dependencies of
#    apps/sync-api/package.json `dependencies` (hono, @hono/node-server, pg, jose, zod,
#    the two @aws-sdk S3 packages) with the workspace packages it names materialized
#    (@kenelafia/api-contract, @kenelafia/core, @kenelafia/domain, @kenelafia/config/env,
#    @kenelafia/omop-cdm), + package.json.
#    Ownership given to the `node` user at copy time.
COPY --from=build --chown=node:node /prod/sync-api ./

# 2) Safety net — we re-apply the authoritative compilation outputs.
#    Depending on the pnpm version and the .gitignore, `pnpm deploy` may NOT
#    ship `dist` (often gitignored). This guarantees that the compiled code, the
#    migrations and every workspace package's dist (the built entries above) are
#    properly "baked" into the image.
#    (Ideally, apps/sync-api/package.json declares `"files": ["dist","migrations"]`
#    to make these extra copies unnecessary.)
COPY --from=build --chown=node:node /app/apps/sync-api/dist ./dist
COPY --from=build --chown=node:node /app/apps/sync-api/migrations ./migrations
COPY --from=build --chown=node:node /app/packages/api-contract/dist ./node_modules/@kenelafia/api-contract/dist
COPY --from=build --chown=node:node /app/packages/core/dist ./node_modules/@kenelafia/core/dist
COPY --from=build --chown=node:node /app/packages/domain/dist ./node_modules/@kenelafia/domain/dist
COPY --from=build --chown=node:node /app/packages/omop-cdm/dist ./node_modules/@kenelafia/omop-cdm/dist

# Non-root execution (user `node`, uid and gid 1000, provided by the image). Written as
# numbers: a runtime that must PROVE the container is not root before starting it cannot
# resolve a name without reading the image's /etc/passwd (hadolint DL3066).
# In production: read_only: true + tmpfs /tmp (see docker-compose.yml).
USER 1000:1000
# Documentation only: no port published. Traefik reaches this container on 3000
# over the `edge` network; Postgres is reached over the `internal` network.
EXPOSE 3000
# The licence and the third-party notices travel with the image; NOTICE names the texts under
# LICENSES/ that its rows require.
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md /usr/share/licenses/kenelafia/
COPY LICENSES /usr/share/licenses/kenelafia/LICENSES
LABEL org.opencontainers.image.title="kenelafia/sync-api" \
      org.opencontainers.image.description="Kéné Lafia sync API — Hono + PostgreSQL facility source of truth" \
      org.opencontainers.image.vendor="Kéné Lafia" \
      org.opencontainers.image.source="https://github.com/ngsanogo/kenelafia" \
      org.opencontainers.image.licenses="MIT"

# Application probe: Node's native fetch against the health endpoint.
# r.ok is false when the database is "down" (health returns 503) -> container
# marked unhealthy for as long as Postgres is unreachable.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/v1/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# Node as PID 1 handles SIGTERM (clean shutdown of the pg pool). Enable
# `init: true` on the compose side for zombie reaping if needed.
CMD ["node", "dist/index.js"]
