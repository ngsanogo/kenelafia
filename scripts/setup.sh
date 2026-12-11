#!/usr/bin/env bash
# One-command bootstrap: install the toolchain, install the dependencies, copy
# the env file, say whether Docker is up. Tool versions come from mise.toml only.
# Docs: CONTRIBUTING.md
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! command -v mise >/dev/null 2>&1; then
  echo "setup: missing 'mise'. It is the only prerequisite: https://mise.jdx.dev" >&2
  echo "setup: install it, open a new shell, then re-run: pnpm bootstrap" >&2
  exit 1
fi

# Node, pnpm, and gate binaries from mise.toml / mise.lock.
echo "setup: mise install — reads mise.toml…"
mise install

if [[ ! -f .env ]]; then
  if [[ -f .env.example ]]; then
    cp .env.example .env
    echo "setup: created .env from .env.example"
  else
    echo "setup: no .env.example found — skipping .env copy" >&2
  fi
else
  echo "setup: .env already present — left untouched"
fi

# engineStrict in pnpm-workspace.yaml — fail early on wrong Node.
echo "setup: pnpm install…"
pnpm install

# Warn if Docker missing — packages-only work does not need it.
if ! command -v docker >/dev/null 2>&1; then
  echo "setup: ⚠ Docker not found — pnpm dev / pnpm demo need it (Postgres + RustFS)." >&2
  echo "setup:   Install a container engine, then: pnpm dev" >&2
elif ! docker info >/dev/null 2>&1; then
  echo "setup: ⚠ Docker is installed but the daemon is not responding." >&2
  echo "setup:   Start it, then just run: pnpm dev" >&2
fi

echo "setup: done. Next: pnpm dev  →  http://localhost:5173"
