#!/bin/sh
# Runtime deployment config for the PWA, run by the nginx base image's entrypoint before nginx starts.
# Writes /tmp/config.js (the root filesystem is read-only in production; /tmp is tmpfs). nginx serves
# it at /config.js (see infra/nginx/web.prod.conf); the app reads window.__APP_CONFIG__ (packages/i18n).
#
# One pulled image ships a different default UI language per deployment via the DEFAULT_LOCALE env,
# with no rebuild. The app rejects any locale it does not embed and falls back to the product default,
# so this only sets the DEFAULT for a fresh visitor — a user's own choice always wins.
#
# Optional LEGAL_* env vars fill the public imprint (publisher, host, data-protection contact). Empty
# means unfinished — the UI says so and invents nothing. Optional SUPPORT_* name how a facility
# reaches the operator's support (Help screen, professional page); empty ones are not shown.
set -eu

# Sanitise to locale-ID characters only: this value lands inside a JS string literal, so strip
# anything that could break out of it. The app revalidates against the embedded locales anyway.
DEFAULT_LOCALE=$(printf '%s' "${DEFAULT_LOCALE:-fr}" | tr -cd 'a-zA-Z-')
[ -n "$DEFAULT_LOCALE" ] || DEFAULT_LOCALE=fr

# Escape a value for a JSON double-quoted string: drop ASCII controls, escape \ and ".
json_str() {
  printf '%s' "$1" | tr -d '\000-\037\177' | sed 's/\\/\\\\/g; s/"/\\"/g'
}

LEGAL_PUBLISHER_NAME=$(json_str "${LEGAL_PUBLISHER_NAME:-}")
LEGAL_PUBLISHER_ADDRESS=$(json_str "${LEGAL_PUBLISHER_ADDRESS:-}")
LEGAL_PUBLISHER_CONTACT=$(json_str "${LEGAL_PUBLISHER_CONTACT:-}")
LEGAL_HOSTING_PROVIDER=$(json_str "${LEGAL_HOSTING_PROVIDER:-}")
LEGAL_DPO_CONTACT=$(json_str "${LEGAL_DPO_CONTACT:-}")
SUPPORT_PHONE=$(json_str "${SUPPORT_PHONE:-}")
SUPPORT_EMAIL=$(json_str "${SUPPORT_EMAIL:-}")
SUPPORT_WHATSAPP=$(json_str "${SUPPORT_WHATSAPP:-}")
SUPPORT_HOURS=$(json_str "${SUPPORT_HOURS:-}")

# APP_CONFIG_PATH is for the test that runs this script on the host. The container leaves it
# unset: nginx aliases /config.js to /tmp/config.js (infra/nginx/web.prod.conf).
OUT=${APP_CONFIG_PATH:-/tmp/config.js}

# The recovery below handles a stale service worker: if a precached shell tries to import a module
# that no longer exists in the new deployment, the page would stay white, since the update prompt
# (`registerType: 'prompt'` in apps/web/vite.config.ts) needs React to render first. /config.js is
# never precached (Cache-Control: no-store), so a stale shell still executes this script. A waiting
# worker is activated only after a module fails to load — an open consultation is not reloaded
# merely because an update is waiting.
{
  printf 'window.__APP_CONFIG__ = {"defaultLocale":"%s","legal":{"publisherName":"%s","publisherAddress":"%s","publisherContact":"%s","hostingProvider":"%s","dpoContact":"%s"},"support":{"phone":"%s","email":"%s","whatsapp":"%s","hours":"%s"}};\n' \
    "$DEFAULT_LOCALE" \
    "$LEGAL_PUBLISHER_NAME" \
    "$LEGAL_PUBLISHER_ADDRESS" \
    "$LEGAL_PUBLISHER_CONTACT" \
    "$LEGAL_HOSTING_PROVIDER" \
    "$LEGAL_DPO_CONTACT" \
    "$SUPPORT_PHONE" \
    "$SUPPORT_EMAIL" \
    "$SUPPORT_WHATSAPP" \
    "$SUPPORT_HOURS"
  cat <<'EOF'
;(function () {
  if (!('serviceWorker' in navigator)) return
  var broken = false
  var recovering = false
  function reloadOnce() {
    if (recovering) return
    recovering = true
    location.reload()
  }
  function arm() {
    if (!broken || recovering) return
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg || !reg.waiting || recovering) return
      navigator.serviceWorker.addEventListener('controllerchange', reloadOnce)
      reg.waiting.postMessage({ type: 'SKIP_WAITING' })
      setTimeout(reloadOnce, 500)
    })
  }
  function markBroken(message) {
    if (!/dynamically imported module|Importing a module script failed/i.test(message || '')) return
    broken = true
    arm()
  }
  window.addEventListener(
    'error',
    function (event) {
      var target = event.target
      if (target && target.src) markBroken(String(target.src))
    },
    true,
  )
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason
    markBroken(reason && (reason.message || String(reason)))
  })
  navigator.serviceWorker.ready.then(function (reg) {
    reg.addEventListener('updatefound', function () {
      var worker = reg.installing
      if (!worker) return
      worker.addEventListener('statechange', function () {
        if (worker.state === 'installed') arm()
      })
    })
    if (reg.waiting) arm()
  })
})()
EOF
} >"$OUT"

# The app is the authority on which locales are embedded — it validates this value against its
# bundle and falls back to the shipped default if it is not one of them. So this reports the
# REQUESTED value, not necessarily the effective one, to avoid a log that claims 'es' is applied
# when only fr/en ship.
echo "40-app-config: requested default UI locale = ${DEFAULT_LOCALE} (app falls back to its shipped default if not embedded)"
