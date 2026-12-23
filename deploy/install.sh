#!/usr/bin/env bash
# One-command install on a FRESH Ubuntu 24.04 server (A11). Safe to run again (idempotent): each
# step checks before it changes anything, and existing secrets are never replaced.
#   sudo deploy/install.sh            (from the checked-out code, e.g. /opt/mosaid)
# What it does:
#   1. time zone Africa/Casablanca; security updates installed automatically (unattended-upgrades)
#   2. firewall (ufw): only SSH, 80, 443 open; fail2ban for SSH; SSH: keys only (when a key is
#      already authorized for the login user), root by key only, sshd config checked before reload
#   3. swap file (SWAP_SIZE, default 2G) when the server has none
#   4. Docker Engine + compose plugin from Docker's own apt repository
#   5. /etc/mosaid/mosaid.env (root, chmod 600) from deploy/mosaid.env.example; database passwords,
#      PIN_PEPPER and STAFF_PEPPER generated; STOPS and lists what Ali must fill when values are missing
#   6. DNS check: site / app / api / mcp / admin names must point to this server (else Let's Encrypt fails)
#   7. systemd: mosaid.service (start at boot) + the timers (nightly backup, purges, health beat)
#   7b. admin dashboard login erp_admin (deploy/admin-login.sql, as the db superuser) when it is missing:
#      admin-api cannot start without it (erp_migrator cannot create roles)
#   8. build + roles (idempotent superuser step, deploy/roles.sql) + migrate + start + smoke test,
#      then the admin dashboard's manual steps
# Docs: docs/deploy/README.md. Nothing here creates an account or pays for anything.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
ENV_DIR=/etc/mosaid
ENV_FILE="$ENV_DIR/mosaid.env"
SWAP_SIZE="${SWAP_SIZE:-2G}"
say() { printf '\n== %s\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "run as root: sudo $0" >&2; exit 1; }
. /etc/os-release
if [[ "${ID:-}" != ubuntu || "${VERSION_ID:-}" != 24.04 ]]; then
  echo "warning: written for Ubuntu 24.04, this is ${PRETTY_NAME:-unknown}" >&2
fi
export DEBIAN_FRONTEND=noninteractive

say "1. time zone + automatic security updates"
timedatectl set-timezone Africa/Casablanca
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg ufw fail2ban unattended-upgrades dnsutils
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
systemctl enable --now unattended-upgrades >/dev/null

say "2. firewall: SSH, 80, 443 only"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null
ufw status | sed 's/^/   /'
systemctl enable --now fail2ban >/dev/null

say "2b. SSH: keys only"
# Only when the person running this (sudo user, else root) already logs in with a key: turning
# passwords off without one would lock everybody out. The new file is checked with `sshd -t`
# before the reload; on any error it is removed again and the old settings stay.
SSH_USER="${SUDO_USER:-root}"
SSH_HOME="$(getent passwd "$SSH_USER" | cut -d: -f6)"
SSH_DROPIN=/etc/ssh/sshd_config.d/10-mosaid-hardening.conf
if [[ -n "$SSH_HOME" ]] && grep -qE '^(ssh-(ed25519|rsa)|ecdsa-sha2-|sk-)' "$SSH_HOME/.ssh/authorized_keys" 2>/dev/null; then
  cat > "$SSH_DROPIN.new" <<'EOF'
# Mosaid (deploy/install.sh): log in with an SSH key only.
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
EOF
  if ! cmp -s "$SSH_DROPIN.new" "$SSH_DROPIN" 2>/dev/null; then
    mv "$SSH_DROPIN.new" "$SSH_DROPIN"
    chmod 644 "$SSH_DROPIN"
    if sshd -t; then
      # 24.04 may start sshd per connection (ssh.socket): new logins read the file anyway.
      systemctl try-reload-or-restart ssh.service 2>/dev/null || true
      echo "   key-only login on (authorized key found for $SSH_USER); keep this session open and test a new login"
    else
      rm -f "$SSH_DROPIN"
      echo "   WARN: sshd rejected the new settings; nothing changed"
    fi
  else
    rm -f "$SSH_DROPIN.new"
    echo "   already key-only"
  fi
else
  echo "   SKIPPED: no SSH key in ~$SSH_USER/.ssh/authorized_keys. Add one (ssh-copy-id), log in with it,"
  echo "   then run this script again: passwords are turned off only after that."
fi

say "3. swap"
if [[ -z "$(swapon --show --noheadings)" ]]; then
  fallocate -l "$SWAP_SIZE" /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "   swap $SWAP_SIZE created"
else
  echo "   swap already on: $(swapon --show --noheadings | awk '{print $1, $3}' | tr '\n' ' ')"
fi

say "4. Docker"
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker >/dev/null
docker --version | sed 's/^/   /'

say "5. secrets file $ENV_FILE"
install -d -m 700 -o root -g root "$ENV_DIR"
if [[ ! -f "$ENV_FILE" ]]; then
  install -m 600 -o root -g root "$HERE/mosaid.env.example" "$ENV_FILE"
  echo "   created from the template"
fi
chmod 600 "$ENV_FILE"
val() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-; }
fill() { # fill <NAME> <value>: only when the line exists and is empty
  if grep -qE "^$1=$" "$ENV_FILE"; then sed -i "s|^$1=$|$1=$2|" "$ENV_FILE"; echo "   $1 generated"; fi
}
# Names added after a server's env file was made (admin dashboard): an empty line, filled below or by Ali.
for v in ADMIN_DOMAIN ERP_ADMIN_PASSWORD STAFF_PEPPER ADMIN_ALLOW_IPS N8N_ENCRYPTION_KEY N8N_ALLOW_IPS; do
  if ! grep -qE "^$v=" "$ENV_FILE"; then
    # a file without a final newline would glue the name to the last value (QA STOP 4 S4-6)
    [[ -s "$ENV_FILE" && -n "$(tail -c 1 "$ENV_FILE")" ]] && echo >> "$ENV_FILE"
    echo "$v=" >> "$ENV_FILE"; echo "   $v added to the file"
  fi
done
rnd() { openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'; }
for v in POSTGRES_PASSWORD ERP_MIGRATOR_PASSWORD ERP_API_PASSWORD ERP_ADMIN_PASSWORD PIN_PEPPER STAFF_PEPPER; do fill "$v" "$(rnd)"; done
# n8n's key (docs/deploy/n8n.md): made once, only while the line is empty (a key already there is never replaced).
fill N8N_ENCRYPTION_KEY "$(openssl rand -hex 32)"
missing=()
for v in SITE_DOMAIN APP_DOMAIN API_DOMAIN MCP_DOMAIN ADMIN_DOMAIN ACME_EMAIL FILES_MASTER_KEY AGE_RECIPIENT BACKUP_REMOTE; do
  [[ -n "$(val "$v")" ]] || missing+=("$v")
done
if [[ ${#missing[@]} -gt 0 ]]; then
  echo "   STOP: fill these in $ENV_FILE (sudo nano $ENV_FILE), then run this script again:"
  printf '     - %s\n' "${missing[@]}"
  echo "   (see docs/deploy/README.md: what Ali provides)"
  exit 2
fi
echo "   all required values present (not printed)"

say "6. DNS"
ip="$(curl -fsS -4 -m 10 https://api.ipify.org || true)"
for name in "$(val SITE_DOMAIN)" "www.$(val SITE_DOMAIN)" "$(val APP_DOMAIN)" "$(val API_DOMAIN)" "$(val MCP_DOMAIN)" "$(val ADMIN_DOMAIN)"; do
  got="$(dig +short A "$name" | tail -n 1)"
  if [[ -n "$ip" && "$got" == "$ip" ]]; then echo "   ok   $name -> $got"; else echo "   WARN $name -> ${got:-nothing} (this server: ${ip:-unknown}); HTTPS certificates will fail until it points here"; fi
done

say "7. systemd units"
for u in mosaid.service mosaid-backup.service mosaid-backup.timer mosaid-backup-check.service mosaid-backup-check.timer \
         mosaid-issue-register.service mosaid-issue-register.timer mosaid-issue-register-check.service mosaid-issue-register-check.timer \
         mosaid-purge-drive.service mosaid-purge-drive.timer mosaid-purge-demo-requests.service mosaid-purge-demo-requests.timer \
         mosaid-purge-oauth.service mosaid-purge-oauth.timer mosaid-calc-market.service mosaid-calc-market.timer mosaid-billing-mails.service mosaid-billing-mails.timer mosaid-lifecycle-send.service mosaid-lifecycle-send.timer mosaid-guide-leads-sync.service mosaid-guide-leads-sync.timer \
         mosaid-mail.service mosaid-mail.timer mosaid-health-beat.service mosaid-health-beat.timer \
         mosaid-import-notices.service mosaid-import-notices.timer          mosaid-notice-reader.service mosaid-notice-reader.timer \
         mosaid-finance-agent.service mosaid-finance-agent.timer mosaid-appdown.service mosaid-appdown.timer \
         mosaid-n8n-firewall.service mosaid-alert@.service; do
  sed "s|@MOSAID_DIR@|$ROOT|g" "$HERE/systemd/$u" > "/etc/systemd/system/$u"
done
chmod +x "$HERE/mosaid.sh" "$HERE/scripts/"*.sh
systemctl daemon-reload
systemctl enable mosaid.service mosaid-backup.timer mosaid-backup-check.timer mosaid-issue-register.timer mosaid-issue-register-check.timer mosaid-purge-drive.timer mosaid-purge-demo-requests.timer mosaid-purge-oauth.timer mosaid-calc-market.timer mosaid-billing-mails.timer mosaid-lifecycle-send.timer mosaid-guide-leads-sync.timer mosaid-health-beat.timer mosaid-appdown.timer >/dev/null
# The finance agent timer is copied but NOT enabled (the agent ships OFF); the lead runs `deploy/mosaid.sh finance-agent-switch on`.
systemctl start mosaid-backup.timer mosaid-backup-check.timer mosaid-purge-drive.timer mosaid-purge-demo-requests.timer mosaid-purge-oauth.timer mosaid-calc-market.timer mosaid-billing-mails.timer mosaid-lifecycle-send.timer mosaid-guide-leads-sync.timer mosaid-health-beat.timer mosaid-appdown.timer
# Nightly public tender notice import: only once its database login is set (DATABASE_NOTICE_URL in the env
# file, from deploy/notice-importer-login.sql). Ali switched it on 2026-11-22.
if grep -qE '^DATABASE_NOTICE_URL=.+' "$ENV_FILE"; then
  systemctl enable --now mosaid-import-notices.timer >/dev/null
else
  systemctl disable --now mosaid-import-notices.timer >/dev/null 2>&1 || true
fi

say "7b. admin dashboard database login (erp_admin), before the migrations"
# deploy/admin-login.sql as the db superuser, only when erp_admin is missing (plan R3: without it
# admin-api cannot start; app_staff itself also comes from deploy/roles.sql). A changed ERP_ADMIN_PASSWORD
# later: sudo deploy/mosaid.sh admin-login --rotate
MOSAID_ENV_FILE="$ENV_FILE" "$HERE/mosaid.sh" admin-login

say "8. build + start + smoke test"
# `up` first applies deploy/roles.sql as the database superuser (missing NOLOGIN roles), then migrates;
# on a failure it prints the migration's own error. set -e stops this script there, loudly.
if ! MOSAID_ENV_FILE="$ENV_FILE" "$HERE/mosaid.sh" up; then
  echo "   FAILED: roles / migrations / start (error printed above). The app is NOT updated; the previous containers may still run." >&2
  echo "   Read the 'migrate' lines above, fix, and run this script again (it is safe to repeat)." >&2
  exit 1
fi
systemctl start mosaid.service
systemctl start mosaid-issue-register.timer mosaid-issue-register-check.timer
MOSAID_ENV_FILE="$ENV_FILE" "$HERE/mosaid.sh" issue-register publish || echo "   issued-number register publication failed; check the backup box settings"
MOSAID_ENV_FILE="$ENV_FILE" "$HERE/mosaid.sh" check-issue-register || echo "   issued-number register health check failed"
MOSAID_ENV_FILE="$ENV_FILE" "$HERE/mosaid.sh" smoke || echo "   smoke test failed: if DNS was not ready, wait and run: sudo deploy/mosaid.sh smoke"

say "admin dashboard https://$(val ADMIN_DOMAIN): 3 steps by hand (docs/deploy/README.md, section Admin dashboard)"
echo "   1. DNS: an A record \"admin\" pointing to this server (checked in step 6; HTTPS waits for it)."
echo "   2. Database login erp_admin: made in step 7b (deploy/admin-login.sql as superuser)."
echo "      By hand, if it failed: sudo deploy/mosaid.sh admin-login"
echo "   3. Secrets: ERP_ADMIN_PASSWORD and STAFF_PEPPER are now in $ENV_FILE (generated, never printed);"
echo "      keep a copy of STAFF_PEPPER with Ali. Then create Ali's staff account (temporary password shown ONCE):"
echo "      sudo deploy/mosaid.sh staff create --email <e-mail> --name \"Ali\" --role admin"
echo "   Optional IP allow-list: ADMIN_ALLOW_IPS=<addresses> in $ENV_FILE, then: sudo deploy/mosaid.sh restart"

say "done. Next: run one backup now (sudo MOSAID_ENV_FILE=$ENV_FILE deploy/mosaid.sh backup) and the restore drill on a second machine (docs/deploy/README.md)."
