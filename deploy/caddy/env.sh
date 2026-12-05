#!/bin/sh
# Entry point of the web (Caddy) image: turns two allow-lists into the form Caddy's remote_ip matcher
# reads, then runs Caddy.
#   ADMIN_ALLOW_IPS  comma-separated addresses / CIDR (the admin program reads the same value), e.g.
#                    "196.200.1.2,41.250.0.0/16". Each item is trimmed of spaces / tabs. Empty = off.
#   ADMIN_CADDY_ALLOW (made here) the same list, space-separated; off = "0.0.0.0/0 ::/0" (everyone).
#                    (plan 2026-11-20-admin-dashboard D2, optional IP allow-list)
#   N8N_ALLOW_IPS    the same format, for the n8n editor (docs/deploy/n8n.md).
#   N8N_CADDY_ALLOW  (made here) the same list, space-separated. FAIL CLOSED, the opposite of the admin
#                    list: empty = nobody ("192.0.2.1/32", a documentation address nobody has).
# Every item must be a whole IPv4 / IPv6 address, with an optional /0-32 or /0-128 (the same rules as
# the admin program's parseAllowList). A BAD VALUE NEVER STOPS CADDY (QA STOP 4 S4-1: the app, the API,
# MCP and the public site stay up): the admin site alone refuses everyone (403, ADMIN_CADDY_ALLOW =
# 192.0.2.1/32, a documentation address nobody has) and a line in Caddy's log says why. Only checked
# addresses are pasted into the Caddyfile, so the value can never carry Caddyfile syntax.
set -eu
DENY_ALL='192.0.2.1/32'
# normalize <NAME of an environment variable>: prints the checked space-separated list ("" when empty,
# "BAD" when one item is wrong).
normalize() { NORMALIZE_VAR="$1" awk '
  function v4(a,   n, p, i) {
    n = split(a, p, ".")
    if (n != 4) return 0
    for (i = 1; i <= 4; i++) {
      if (p[i] !~ /^[0-9]+$/ || length(p[i]) > 3 || p[i] + 0 > 255) return 0
      if (length(p[i]) > 1 && substr(p[i], 1, 1) == "0") return 0
    }
    return 1
  }
  function v6(a,   b, dbl, n, p, i, cnt) {
    if (a ~ /:::/ || a !~ /:/) return 0
    b = a
    dbl = gsub(/::/, "::", b)
    if (dbl > 1) return 0
    if (substr(a, 1, 1) == ":" && substr(a, 1, 2) != "::") return 0
    if (substr(a, length(a), 1) == ":" && substr(a, length(a) - 1, 2) != "::") return 0
    n = split(a, p, ":")
    cnt = 0
    for (i = 1; i <= n; i++) {
      if (p[i] == "") continue
      if (i == n && p[i] ~ /\./) { if (!v4(p[i])) return 0; cnt += 2; continue }
      if (p[i] !~ /^[0-9A-Fa-f]+$/ || length(p[i]) > 4) return 0
      cnt++
    }
    return dbl ? cnt <= 7 : cnt == 8
  }
  BEGIN {
    raw = ENVIRON[ENVIRON["NORMALIZE_VAR"]]
    n = split(raw, items, ",")
    out = ""
    for (i = 1; i <= n; i++) {
      it = items[i]
      sub(/^[ \t]+/, "", it); sub(/[ \t]+$/, "", it)
      if (it == "") continue
      k = split(it, part, "/")
      if (k > 2) { print "BAD"; exit }
      if (v4(part[1])) max = 32; else if (v6(part[1])) max = 128; else { print "BAD"; exit }
      if (k == 2 && (part[2] !~ /^[0-9]+$/ || length(part[2]) > 3 || part[2] + 0 > max)) { print "BAD"; exit }
      out = out (out == "" ? "" : " ") it
    }
    print out
  }'; }
list="$(normalize ADMIN_ALLOW_IPS)"
if [ "$list" = BAD ]; then
  echo "ADMIN_ALLOW_IPS is not a list of addresses / CIDR separated by commas (e.g. 196.200.1.2,41.250.0.0/16): the ADMIN site now refuses everyone (403); the other sites are not touched. Fix the value in the env file, then: deploy/mosaid.sh restart" >&2
  list="$DENY_ALL"
elif [ -z "$list" ]; then
  list='0.0.0.0/0 ::/0'
fi
export ADMIN_CADDY_ALLOW="$list"
# n8n editor: closed unless the list names someone (a bad value closes it too, and says so).
nlist="$(normalize N8N_ALLOW_IPS)"
if [ "$nlist" = BAD ]; then
  echo "N8N_ALLOW_IPS is not a list of addresses / CIDR separated by commas (e.g. 102.78.73.102): the n8n EDITOR now refuses everyone (403); /webhook/* and the other sites are not touched. Fix the value in the env file, then: deploy/mosaid.sh restart" >&2
  nlist="$DENY_ALL"
elif [ -z "$nlist" ]; then
  echo "N8N_ALLOW_IPS is empty: the n8n EDITOR refuses everyone (403) until you set it (e.g. N8N_ALLOW_IPS=102.78.73.102); /webhook/* stays public" >&2
  nlist="$DENY_ALL"
fi
export N8N_CADDY_ALLOW="$nlist"
exec "$@"
