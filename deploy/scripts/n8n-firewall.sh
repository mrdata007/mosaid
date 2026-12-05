#!/usr/bin/env bash
# Host firewall for n8n's own network `n8n_egress` (docs/deploy/n8n.md, section "Host firewall"). Run as root on the
# server. The compose walls keep n8n away from the other containers; this keeps it away from the HOST and the LAN:
# its gateway address and every port the host listens on (SSH, anything bound to 0.0.0.0), the private ranges, the
# cloud metadata address 169.254.169.254. Only DNS (53) and web (80, 443) leave n8n_egress.
#   n8n-firewall.sh apply    (re)build the rules; idempotent: our two chains are flushed and refilled, the jumps are
#                            added once. Safe to run again after `docker compose down/up` (a recreated network has a
#                            new bridge name / subnet). Boot: systemd unit mosaid-n8n-firewall.service.
#   n8n-firewall.sh check    exit 0 only when both jumps and both chains are in place for the CURRENT network
#   n8n-firewall.sh remove   take everything out again
#   n8n-firewall.sh print    print the rules `apply` would add (nothing is changed; no root, no Docker needed with
#                            --subnet and --bridge): used by deploy/test/n8n-deploy.test.mjs
# Options: --subnet <cidr> --bridge <br-name> (otherwise read from `docker network inspect <project>_n8n_egress`),
#          project name from MOSAID_PROJECT (default mosaid).
# Rules (the packet's view AFTER Docker's DNAT, which is why published ports need their own line):
#   DOCKER-USER -s <subnet> -j MOSAID-N8N     everything n8n sends that is forwarded (other containers, the LAN, the internet)
#     MOSAID-N8N:  DNS (udp/tcp 53) -> RETURN (the host's resolver may be a private address)
#                  tcp 80/443 that Docker DNATed (n8n calling our own public names, which land on Caddy) -> RETURN
#                  private, link-local (metadata), CGNAT, loopback ranges -> DROP
#                  tcp 80/443 to anywhere else (Meta, the internet) -> RETURN
#                  everything else -> DROP
#   INPUT -i <bridge> -j MOSAID-N8N-IN        what n8n sends TO the host itself: DROP (replies to host-initiated
#                                             traffic are not affected: they match ESTABLISHED first)
set -euo pipefail
PROJECT="${MOSAID_PROJECT:-mosaid}"
IPT="${IPTABLES:-iptables}"
FWD=MOSAID-N8N
INP=MOSAID-N8N-IN
mode="${1:-}"; shift || true
subnet=""; bridge=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --subnet) subnet="${2:-}"; shift 2 ;;
    --bridge) bridge="${2:-}"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
PRIVATE=(10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 127.0.0.0/8 0.0.0.0/8 192.0.0.0/24 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4)

discover() {
  local net="${PROJECT}_n8n_egress" id name
  if [[ -z "$subnet" || -z "$bridge" ]]; then
  id="$(docker network inspect -f '{{.Id}}' "$net" 2>/dev/null)" || { echo "the network $net does not exist yet: start n8n first (docker compose ... up -d n8n)" >&2; exit 1; }
  [[ -n "$subnet" ]] || subnet="$(docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' "$net" | tr ' ' '\n' | grep -m1 -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$')"
  if [[ -z "$bridge" ]]; then
    name="$(docker network inspect -f '{{index .Options "com.docker.network.bridge.name"}}' "$net" 2>/dev/null || true)"
    bridge="${name:-br-${id:0:12}}"
  fi
  fi
  [[ "$subnet" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$ && "$bridge" =~ ^[A-Za-z0-9_.-]{1,15}$ ]] || { echo "cannot read the subnet / bridge of $net (subnet='$subnet' bridge='$bridge')" >&2; exit 1; }
}

rules() { # prints one iptables argument line per rule, "chain|args"
  echo "$FWD|-p udp --dport 53 -j RETURN"
  echo "$FWD|-p tcp --dport 53 -j RETURN"
  echo "$FWD|-p tcp -m multiport --dports 80,443 -m conntrack --ctstate DNAT -j RETURN"
  local r
  for r in "${PRIVATE[@]}"; do echo "$FWD|-d $r -j DROP"; done
  echo "$FWD|-p tcp -m multiport --dports 80,443 -j RETURN"
  echo "$FWD|-j DROP"
  echo "$INP|-m conntrack --ctstate RELATED,ESTABLISHED -j RETURN"
  echo "$INP|-j DROP"
}

case "$mode" in
  print)
    discover
    echo "DOCKER-USER|-s $subnet -j $FWD"
    echo "INPUT|-i $bridge -j $INP"
    rules
    ;;
  apply)
    discover
    "$IPT" -w -N "$FWD" 2>/dev/null || true
    "$IPT" -w -N "$INP" 2>/dev/null || true
    "$IPT" -w -F "$FWD"
    "$IPT" -w -F "$INP"
    while IFS='|' read -r chain args; do
      # shellcheck disable=SC2086
      "$IPT" -w -A "$chain" $args
    done < <(rules)
    # Remove every old jump to our chains (whatever its source / interface), newest first, then add the current ones.
    for chain_tgt in "DOCKER-USER $FWD" "INPUT $INP"; do
      set -- $chain_tgt
      while "$IPT" -w -S "$1" 2>/dev/null | grep -q -- "-j $2\$"; do
        old="$("$IPT" -w -S "$1" | grep -m1 -- "-j $2\$" | sed -e "s/^-A $1 //")"
        # shellcheck disable=SC2086
        "$IPT" -w -D "$1" $old
      done
    done
    "$IPT" -w -I DOCKER-USER 1 -s "$subnet" -j "$FWD"
    "$IPT" -w -I INPUT 1 -i "$bridge" -j "$INP"
    echo "n8n firewall applied: n8n_egress $subnet ($bridge): out = DNS + 80/443 only; no access to the host, private ranges or 169.254.0.0/16"
    ;;
  check)
    discover
    "$IPT" -w -C DOCKER-USER -s "$subnet" -j "$FWD" 2>/dev/null && "$IPT" -w -C INPUT -i "$bridge" -j "$INP" 2>/dev/null \
      && "$IPT" -w -S "$FWD" 2>/dev/null | grep -q -- '-A MOSAID-N8N -j DROP' \
      && "$IPT" -w -S "$INP" 2>/dev/null | grep -q -- '-A MOSAID-N8N-IN -j DROP' \
      && { echo "n8n firewall: in place for $subnet ($bridge)"; exit 0; }
    echo "n8n firewall: NOT in place for the current n8n_egress network (run: deploy/scripts/n8n-firewall.sh apply)" >&2
    exit 1
    ;;
  remove)
    for chain_tgt in "DOCKER-USER $FWD" "INPUT $INP"; do
      set -- $chain_tgt
      while "$IPT" -w -S "$1" 2>/dev/null | grep -q -- "-j $2\$"; do
        old="$("$IPT" -w -S "$1" | grep -m1 -- "-j $2\$" | sed -e "s/^-A $1 //")"
        # shellcheck disable=SC2086
        "$IPT" -w -D "$1" $old
      done
      "$IPT" -w -F "$2" 2>/dev/null || true
      "$IPT" -w -X "$2" 2>/dev/null || true
    done
    echo "n8n firewall removed"
    ;;
  *)
    echo "usage: n8n-firewall.sh apply | check | remove | print [--subnet <cidr> --bridge <br-name>]" >&2
    exit 2
    ;;
esac
