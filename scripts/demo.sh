#!/usr/bin/env bash
# The product stack (docker-compose.yml) with the demo settings of .env.demo and a local Traefik
# on port 80. Usage: scripts/demo.sh [up|down|clean|logs]. DEMO_PROJECT renames the Compose project.
set -euo pipefail
cd "$(dirname "$0")/.."

compose() {
  docker compose -p "${DEMO_PROJECT:-kenelafia-demo}" --env-file .env.demo --profile local "$@"
}

case "${1:-up}" in
  up)
    # External edge network, as behind a host Traefik.
    edge="${EDGE_NETWORK:-kenelafia_demo_edge}"
    docker network inspect "$edge" >/dev/null 2>&1 || docker network create "$edge" >/dev/null
    compose up -d --build --remove-orphans
    ;;
  down) compose down --remove-orphans ;;
  clean) compose down -v --remove-orphans ;;
  logs) compose logs -f ;;
  *)
    echo "usage: scripts/demo.sh [up|down|clean|logs]" >&2
    exit 2
    ;;
esac
