#!/bin/sh
# The /map-tiles/ relay of the public directory map, written as an nginx snippet at container start.
#
# The OpenStreetMap Foundation's tile usage policy (https://operations.osmfoundation.org/policies/tiles/)
# lets a proxy relay its tiles only if it sends a User-Agent that names the service and a way to reach
# whoever runs it, and if it passes the tile servers' caching headers through. The project cannot
# name an installation's operator, so the operator does, in MAP_TILE_USER_AGENT. Without a value that
# carries a contact (an e-mail address or an http(s) address), nothing is relayed: /map-tiles/ answers
# 404 and the directory map shows its markers on an empty background.
#
# The root filesystem is read-only, so this writes to /tmp (a tmpfs) and web.prod.conf `include`s the
# file. It is always written, so nginx never starts without a decision about the relay.
set -eu

# Overridable only so the tests can point it at a scratch file; production never sets it.
MAP_TILES_FILE="${MAP_TILES_FILE:-/tmp/map-tiles.conf}"
ua="${MAP_TILE_USER_AGENT:-}"

# The value lands inside a double-quoted nginx string: only characters that can neither close the
# string nor name an nginx variable pass, and a newline makes the comparison fail.
allowed=$(printf '%s' "$ua" | tr -cd 'A-Za-z0-9 ._/+:@()~,=-')
contact='[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|https?://[A-Za-z0-9.-]+\.[A-Za-z]{2,}'

if [ -n "$ua" ] && [ "$allowed" = "$ua" ] && [ "${#ua}" -le 200 ] &&
  printf '%s' "$ua" | grep -Eq "$contact"; then
  # Only z/x/y.png reaches the tile server; any other path under /map-tiles/ stays here. Cookie and
  # Authorization never leave; Referer passes, as the policy asks. Upstream caching headers pass
  # unchanged: nothing here sets Cache-Control.
  cat >"$MAP_TILES_FILE" <<EOF
location ~ "^/map-tiles/([0-9]{1,2})/([0-9]{1,7})/([0-9]{1,7})\\.png\$" {
  resolver 127.0.0.11 ipv6=off valid=30s;
  set \$osm_host tile.openstreetmap.org;
  proxy_pass https://\$osm_host/\$1/\$2/\$3.png;
  proxy_ssl_server_name on;
  proxy_set_header Host \$osm_host;
  proxy_set_header User-Agent "$ua";
  proxy_set_header Cookie "";
  proxy_set_header Authorization "";
  proxy_set_header Accept-Encoding "";
  proxy_hide_header Set-Cookie;
  proxy_connect_timeout 5s;
  proxy_read_timeout 10s;
}
location /map-tiles/ {
  return 404;
}
EOF
  echo "45-map-tiles: relaying OpenStreetMap tiles as \"$ua\""
else
  cat >"$MAP_TILES_FILE" <<'EOF'
location /map-tiles/ {
  return 404;
}
EOF
  if [ -n "$ua" ]; then
    echo "45-map-tiles: MAP_TILE_USER_AGENT carries no contact or a character it may not: no map tiles are relayed" >&2
  else
    echo "45-map-tiles: MAP_TILE_USER_AGENT is unset: no map tiles are relayed"
  fi
fi
