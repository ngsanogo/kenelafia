#!/bin/sh
# Emit the Content-Security-Policy header as an nginx snippet, at container start.
#
# WHY GENERATED, and not a literal line in web.prod.conf:
#   The browser uploads and downloads attachment bytes DIRECTLY to the object store, on a different
#   origin (`storage.<domain>`) — the pre-signed URL is signed for that host, because SigV4 signs
#   the Host header. A static `connect-src 'self'` therefore blocks every attachment.
#
#   Naming the ONE origin the product genuinely needs, instead of relaxing `connect-src` to `*`,
#   matters because a compromised PWA holds the DEK and decrypted PHI in memory — a wildcard would
#   let it open a connection to any host on the internet.
#
# The root filesystem is read-only (see docker-compose.yml), so this writes to /tmp, which is a
# tmpfs, and web.prod.conf `include`s it. If this file is missing nginx refuses to start: no CSP at
# all is worse than a CSP that needs a restart to fix.
set -eu

# Overridable only so the test suite can point it at a scratch file; production never sets it, and
# web.prod.conf includes the default path literally.
CSP_FILE="${CSP_FILE:-/tmp/csp.conf}"

# Accept only scheme://host[:port]. Anything else — a path, a wildcard, a second origin smuggled in
# through a space — is dropped rather than interpolated into a security header.
storage_origin=''
raw="${S3_PUBLIC_ENDPOINT:-}"
if [ -n "$raw" ]; then
  candidate=$(printf '%s' "$raw" | sed -n 's|^\(https\{0,1\}://[A-Za-z0-9.-]\{1,\}\(:[0-9]\{1,5\}\)\{0,1\}\)/*$|\1|p')
  if [ -n "$candidate" ]; then
    storage_origin=" $candidate"
  else
    echo "50-csp: S3_PUBLIC_ENDPOINT is not a bare scheme://host[:port] — ignoring it: $raw" >&2
  fi
fi

# `connect-src` carries the API (same origin) plus the object store. `form-action 'self'` was
# missing entirely: without it a script-injected <form> can post to an attacker's host.
#
# SCRIPT-SRC: `'wasm-unsafe-eval'` BESIDE `'self'`, NEVER bare `'unsafe-eval'`.
#   Password hashes are Argon2id via `hash-wasm`, which compiles an inlined WebAssembly module in
#   the browser. Under Chromium/Firefox a CSP without `'wasm-unsafe-eval'` blocks that compile, and
#   enrollment / password change fail with a generic error while the console only shows a CSP
#   violation. The keyword admits WASM only; it does not re-open `eval()` / `new Function()`.
#
# STYLE-SRC: TWO HASHES, NOT 'unsafe-inline'.
#   The bundle ships its CSS as files and React applies `style` props through the CSSOM, which CSP
#   does not govern — so what 'unsafe-inline' bought was the right for ANY injected `<style>` element
#   or `style="…"` attribute to restyle the clinical UI. Dropping it outright is not an option:
#   React Aria injects two `<style>` elements of its own at runtime, and a blocked one is a real
#   regression on a touch device, not cosmetics. Naming their exact sha256 admits those two texts
#   and nothing else.
#
#   A hash is a literal, so it rots the day react-aria changes one character of that CSS. It is
#   therefore re-derived, not trusted: `apps/web/src/test/sweeps/reactAriaCspHashes.test.tsx` RENDERS the real
#   components, hashes what they actually inject, and fails with the new value — in `pnpm check`, on
#   every push and on every dependency-bump PR, long before a browser drops the rule in silence.
#
# `usePress` — `touch-action` on every pressable, so a double tap does not zoom instead of clicking.
react_aria_press_style="'sha256-38RhXrc7EdReTKsOm23ZPOCUgniTUUcjky8QOOrQx6o='"
# `usePreventScroll` — `overscroll-behavior` under an open modal. Mobile WebKit only, i.e. the iPad
# a clinician holds at the bedside; never reached by the Chromium the e2e suite drives.
react_aria_scroll_style="'sha256-gYiS/BvZvRcK27JIXTuwhZ3hs2+VJ1X+2gUlE+farlg='"
style_src="'self' ${react_aria_press_style} ${react_aria_scroll_style}"
# WASM compile for Argon2id (`hash-wasm`); keep beside 'self', never broaden to 'unsafe-eval'.
script_src="'self' 'wasm-unsafe-eval'"

cat >"$CSP_FILE" <<EOF
add_header Content-Security-Policy "default-src 'self'; script-src ${script_src}; style-src ${style_src}; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'${storage_origin}; worker-src 'self' blob:; manifest-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'" always;
EOF

if [ -n "$storage_origin" ]; then
  echo "50-csp: attachment origin allowed in connect-src =${storage_origin}"
else
  echo "50-csp: no attachment origin configured (S3_PUBLIC_ENDPOINT unset) — attachments will not upload"
fi
