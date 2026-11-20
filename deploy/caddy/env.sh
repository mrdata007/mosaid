#!/bin/sh
# Entry point of the web (Caddy) image: turns ADMIN_ALLOW_IPS into the form Caddy's remote_ip matcher
# reads, then runs Caddy (plan 2026-11-20-admin-dashboard D2, optional IP allow-list).
#   ADMIN_ALLOW_IPS  comma-separated addresses / CIDR (the admin program reads the same value), e.g.
#                    "196.200.1.2,41.250.0.0/16". Empty = off.
#   ADMIN_CADDY_ALLOW (made here) the same list, space-separated; off = "0.0.0.0/0 ::/0" (everyone).
# Only digits, hex letters, '.', ':', '/', ',' and spaces are accepted: anything else stops Caddy with a
# message (the value is pasted into the Caddyfile, so it must never carry Caddyfile syntax).
set -eu
raw="${ADMIN_ALLOW_IPS:-}"
case "$raw" in
  *[!0-9A-Fa-f.:/,\ ]*)
    echo "ADMIN_ALLOW_IPS: only addresses / CIDR separated by commas (e.g. 196.200.1.2,41.250.0.0/16)" >&2
    exit 1
    ;;
esac
list="$(printf '%s' "$raw" | tr ',' ' ' | tr -s ' ' | sed -e 's/^ //' -e 's/ $//')"
if [ -z "$list" ]; then
  list='0.0.0.0/0 ::/0'
fi
export ADMIN_CADDY_ALLOW="$list"
exec "$@"
