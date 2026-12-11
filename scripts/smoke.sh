#!/usr/bin/env bash
# Builds the real images, starts the product stack on fresh volumes, and runs one Playwright
# folder against it with the API required. Usage: scripts/smoke.sh demo|enrollment
# Uses port 80 like `pnpm demo`: stop the demo first.
set -euo pipefail
cd "$(dirname "$0")/.."

suite="${1:-}"
case "$suite" in
  demo) ;;
  enrollment) export VITE_DEMO_BOOTSTRAP=false VITE_E2E_ENROLLMENT=true ;;
  *)
    echo "usage: scripts/smoke.sh demo|enrollment" >&2
    exit 2
    ;;
esac

export DEMO_PROJECT="kenelafia-smoke-${suite}" IMAGE_TAG="smoke-${suite}"
trap 'bash scripts/demo.sh clean' EXIT
bash scripts/demo.sh clean
bash scripts/demo.sh up

base_url=http://demo.kenelafia.localhost
echo "Waiting for ${base_url}/api/v1/health to report the database up…"
for _ in $(seq 1 90); do
  if curl -sf "${base_url}/api/v1/health" | grep -q '"db"[[:space:]]*:[[:space:]]*"up"'; then
    break
  fi
  sleep 2
done
curl -sf "${base_url}/api/v1/health" | grep -q '"db"[[:space:]]*:[[:space:]]*"up"' || {
  docker compose -p "$DEMO_PROJECT" --env-file .env.demo --profile local logs --tail=100 >&2
  echo "smoke: the stack never became healthy" >&2
  exit 1
}

E2E_BASE_URL="$base_url" E2E_REQUIRE_API=1 pnpm e2e "e2e/${suite}"
