# n8n, self-hosted on the Mosaid server (walled)

Decision: Ali, 2026-12-05 (plan `erp-data/reviews/plan-auto-onboarding-2026-12-05.md`, section 6). n8n runs the
**channels** only (WhatsApp first). It posts answers to Mosaid through the public API name with its own key.
Mosaid keeps the data, the review, the company creation, the links and every e-mail. n8n never gets a staff session,
the admin API, the database, `PIN_PEPPER` or any Mosaid secret.

**Risk, said once:** n8n has had serious remote-takeover bugs and it executes workflow code. It shares the machine with
customer data. The walls below are the price. A separate small server (about 5 EUR a month) stays the safer option
for later; moving then = restore the volume copy there (section 6) and change one DNS record.

Everything here ships in the PR "Ops: self-hosted n8n (walled)". Nothing is deployed by merging it: the lead deploys
(section 4).

## 1. What is public, what is not

Site `n8n.mosaid.ma` (Caddy block `{$N8N_DOMAIN}` in `deploy/caddy/Caddyfile`; DNS `A n8n -> 2.31.160.130` is live).

| Path | Who can reach it |
|---|---|
| `/webhook/*` | everyone (n8n's production webhooks: Meta's calls, the site chat later) |
| everything else: the editor `/`, `/rest/*`, `/signin`, `/healthz`, `/webhook-test/*` (editor test URLs; lead's decision 2026-12-05), `/form*`, `/webhook-waiting/*`, `/assets/*`, `/mcp` ... | only the addresses in `N8N_ALLOW_IPS` (Caddy answers 403 to anyone else). **Fail closed:** an empty or mistyped list = nobody (unlike `ADMIN_ALLOW_IPS`, where empty = off). |

Other rules of the site: a decoded path containing `..` is never public; public requests carry at most 2 MB;
`X-Forwarded-For` is overwritten with the connecting address (n8n runs with `N8N_PROXY_HOPS=1`); n8n's own owner
login and two-factor authentication come on top of the allow-list.

Note for testing: a test webhook (`/webhook-test/...`) can only be called from an allowed address (or a tool run from it). Meta's webhook
verification must be done against the production URL, with the workflow active.

Note for later flows: `webhook-waiting` (Wait node resume links) and `form*` (n8n forms) are NOT public. If a flow needs
one, open exactly that path in `@public`, and add a test line in `deploy/test/caddyfile-check.sh`.

**CSP exception (this site only).** The strict policy of the other sites (`script-src 'self'`, no eval) cannot work
for the n8n editor. n8n sends its own `Content-Security-Policy` (from n8n 3.0: nonce + `'strict-dynamic'` +
`'unsafe-eval'`, `object-src 'none'`, `base-uri 'none'`). Caddy does not replace it: it adds a second policy
(`frame-ancestors 'self'; base-uri 'none'; object-src 'none'`; a browser enforces both), plus HSTS, nosniff,
`Referrer-Policy: no-referrer`, CORP `same-origin`, COOP `same-origin-allow-popups` (the OAuth "connect" window of a
credential must talk back to the editor), `X-Robots-Tag: noindex`, `Cache-Control: no-store` when n8n set none, no
`Server` header. `frame-ancestors 'self'` rather than the plan's `'none'`: the editor shows its own form / chat
previews in frames. Deploy check: the editor's answer must carry n8n's own CSP (section 4, step 9).

**Walls inside the server** (`deploy/docker-compose.prod.yml`, checked by `deploy/test/compose-check.sh`):

- Own networks: `n8n_edge` (internal, shared with Caddy only) and `n8n_egress` (the internet, shared with nobody).
  Not on `backend` (database), `admin` (admin program) or the shared `egress` (api, ops, notice reader). The plan said
  "`egress`"; a dedicated one is stricter: on the shared one n8n could have reached `api:8080` directly, skipping Caddy
  (the API believes `X-Forwarded-For`).
- No host port. No bind mount, no Docker socket; one volume, `n8n_data`, with SQLite in it (not the Mosaid database).
- The environment holds n8n settings only. No Mosaid secret. n8n calls Mosaid by its public name with its own key.
- `cap_drop: ALL`, `no-new-privileges`, 768 MB, 1 CPU, 256 processes, restart `unless-stopped`, healthcheck.
- Workflows cannot read the environment, n8n's own files, run commands, touch files, use SSH or git; community packages are off;
  no public REST API. Successful runs are not stored; failed runs are kept 7 days (at most 1000).

**Not done yet / limits (say so, do not assume):**

- The container's root file system is writable (n8n writes outside its data folder at start-up). `read_only: true` with
  a `/tmp` tmpfs is a follow-up once the first start has shown what it writes; I could not run the image here.
- Without the host firewall (section 4, step 7) n8n can reach the internet AND the Docker host's gateway address with every
  port the host listens on (SSH, anything bound to 0.0.0.0), the LAN and the cloud metadata address. The compose walls
  do not cover that: `deploy/scripts/n8n-firewall.sh` does. It is a deploy step, not optional.
- Calling Mosaid from n8n by its public name (`https://api.mosaid.ma`) goes out to the server's own public address and
  back in (hairpin). Whether that path works on this host is NOT verified here; the firewall lets exactly that traffic
  through (web ports DNATed to Caddy). If it fails, the fix is a network alias (`api.mosaid.ma` on `n8n_edge` pointing at
  Caddy, real certificate, no hairpin): decide that in the flows PR, after a test from the container.
- The flows PR must verify Meta's `X-Hub-Signature-256` HMAC (app secret) on every `/webhook/*` call inside the workflow:
  Caddy has no rate limit and any host on the internet can post to `/webhook/*`; a workflow must not trust a call without it.
- 768 MB is the plan's figure. n8n 3.x starts a task runner for Code nodes inside the same container. Watch it the first
  days: `docker stats --no-stream`, and `docker inspect -f '{{.State.OOMKilled}}' <container>`; raise `mem_limit` if killed.
- The editor is closed to IPv6 clients unless an IPv6 address is in `N8N_ALLOW_IPS`. Ali's address is IPv4 (102.78.73.102);
  a changed address = the editor is 403 until the list is updated (webhooks keep working).
- The workflow export (JSON without secrets) and `deploy/n8n/workflows/` from the plan are not in this PR (they need a
  running n8n with real workflows). Until then the nightly encrypted volume copy is the backup.

## 2. Image

`n8nio/n8n:3.4.4@sha256:239af82b5092901ccf086942e1312a535faf6e329053ba653dad310eba119d19`
(`x-image-n8n` at the top of `deploy/docker-compose.prod.yml`, the only place to change it).

- Version: n8n release notes (https://docs.n8n.io/release-notes/): "Current `stable`: 3.4.4" (read on 2026-12-05).
- Digest: Docker Hub (registry `registry-1.docker.io`, repository `n8nio/n8n`): tags `3.4.4` and `stable` both resolve to the
  index digest above on 2026-12-05 (amd64 manifest `sha256:7281f487...`, arm64 `sha256:03c1f49b...`). The image runs as user
  `node` (uid 1000); its entry point is `tini -- /docker-entrypoint.sh`.
- To look up a digest later: `TOKEN=$(curl -s "https://auth.docker.io/token?service=registry.docker.io&scope=repository:n8nio/n8n:pull" | jq -r .token)` then
  `curl -sI -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.oci.image.index.v1+json" https://registry-1.docker.io/v2/n8nio/n8n/manifests/<version> | grep -i docker-content-digest`.

## 3. Settings (all names read on docs.n8n.io)

| Setting | Value | Page (docs.n8n.io/hosting/configuration/...) |
|---|---|---|
| `N8N_ENCRYPTION_KEY` | from the env file (guarded: the container refuses to start with fewer than 32 characters) | environment-variables/deployment/ |
| `N8N_HOST`, `N8N_PROTOCOL`, `N8N_PORT` | `n8n.mosaid.ma`, `https`, `5678` | environment-variables/deployment/ |
| `N8N_EDITOR_BASE_URL` | `https://n8n.mosaid.ma/` | environment-variables/deployment/ |
| `N8N_WEBHOOK_URL` | `https://n8n.mosaid.ma/` | configuration-examples/webhook-url/ . The task text said `WEBHOOK_URL`: that name is deprecated since n8n 2.35.0 and replaced by `N8N_WEBHOOK_URL` (available from 2.30.0). Check in the editor that the webhook URL shown starts with `https://n8n.mosaid.ma/webhook/` (section 5). |
| `N8N_PROXY_HOPS` | `1` | environment-variables/deployment/ |
| `N8N_SECURE_COOKIE` | `true` (also the default) | environment-variables/security/ |
| `N8N_MFA_ENABLED` | `true` (the default: 2FA available to every user; n8n has no setting that forces it, so Ali turns it on for himself) | environment-variables/user-management-smtp-2fa/ |
| `GENERIC_TIMEZONE`, `TZ` | `Africa/Casablanca` | docs.n8n.io/hosting/installation/docker/ |
| `N8N_DIAGNOSTICS_ENABLED`, `N8N_VERSION_NOTIFICATIONS_ENABLED`, `N8N_TEMPLATES_ENABLED`, `N8N_PERSONALIZATION_ENABLED`, `N8N_HIRING_BANNER_ENABLED` | `false` | environment-variables/deployment/ |
| `N8N_METRICS` | `false` | environment-variables/endpoints/ |
| `N8N_PUBLIC_API_DISABLED`, `N8N_PUBLIC_API_SWAGGERUI_DISABLED` | `true` | docs.n8n.io/hosting/securing/disable-public-api/ |
| `N8N_BLOCK_ENV_ACCESS_IN_NODE`, `N8N_BLOCK_FILE_ACCESS_TO_N8N_FILES` | `true` (also the defaults, set explicitly) | environment-variables/security/ |
| `N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS` | `true` | environment-variables/security/ |
| `N8N_COMMUNITY_PACKAGES_ENABLED` | `false` | environment-variables/nodes/ |
| `NODES_EXCLUDE` | executeCommand, localFileTrigger, readWriteFile, ssh, git | environment-variables/nodes/ |
| `EXECUTIONS_DATA_SAVE_ON_SUCCESS` / `_ON_ERROR` / `_SAVE_MANUAL_EXECUTIONS` | `none` / `all` / `false` | environment-variables/executions/ |
| `EXECUTIONS_DATA_PRUNE`, `_MAX_AGE`, `_PRUNE_MAX_COUNT` | `true`, `168` (hours = 7 days), `1000` | environment-variables/executions/ |
| `EXECUTIONS_TIMEOUT`, `EXECUTIONS_TIMEOUT_MAX` | `300`, `600` seconds | environment-variables/executions/ |
| `N8N_PAYLOAD_SIZE_MAX` | `2` (MiB) | environment-variables/endpoints/ |

Left at n8n's defaults on purpose: SQLite (`DB_TYPE=sqlite`, always WAL mode; environment-variables/database/), task runners in
`internal` mode (environment-variables/task-runners/), `N8N_SAMESITE_COOKIE=lax`.

## 4. Deploy steps for the lead (after the PR is merged; nothing here was run by the builder)

On the server, in the checked-out repo, as root. The env file is `/etc/mosaid/mosaid.env`. **Never print the key.**

1. DNS: `dig +short n8n.mosaid.ma` must answer `2.31.160.130`.
2. Backup of the env file, then the three names (idempotent; only adds a line when it is missing):
   `cp -p /etc/mosaid/mosaid.env /etc/mosaid/mosaid.env.before-n8n`
   `for v in N8N_DOMAIN N8N_ENCRYPTION_KEY N8N_ALLOW_IPS; do grep -q "^$v=" /etc/mosaid/mosaid.env || echo "$v=" >> /etc/mosaid/mosaid.env; done`
   (`deploy/install.sh` does the same and also fills the key; running it again later never replaces a key that is there.)
3. The key, once, only if empty:
   `grep -q '^N8N_ENCRYPTION_KEY=.\+' /etc/mosaid/mosaid.env || sed -i "s|^N8N_ENCRYPTION_KEY=$|N8N_ENCRYPTION_KEY=$(openssl rand -hex 32)|" /etc/mosaid/mosaid.env`
   Then put a copy in `erp-data/secrets` and in Ali's password manager (copy from the file, not from a terminal
   that logs). **A lost key = every credential saved in n8n is lost.**
4. The list and the profile: keep **`N8N_ALLOW_IPS` EMPTY for now** (the editor is then 403 for everyone: nobody can
   create the owner account yet). Set `N8N_DOMAIN=n8n.mosaid.ma` and add `n8n` to `COMPOSE_PROFILES` (e.g.
   `COMPOSE_PROFILES=n8n`, or `procurement,n8n` when another profile is already there). Check the file is still `chmod 600`.
5. Start. The web image carries the Caddyfile and `env.sh`, so it must be REBUILT, not only restarted:
   `deploy/mosaid.sh up` (build + migrate + start everything, n8n included through the profile), or only the two:
   `docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f deploy/docker-compose.prod.yml build web && docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f deploy/docker-compose.prod.yml up -d --wait n8n web`.
   The first n8n start pulls the image and migrates its database (up to about a minute). Caddy asks Let's Encrypt for
   `n8n.mosaid.ma` on its own (ports 80/443 as for the other names). Caddy's log says "N8N_ALLOW_IPS is empty": expected.
   Without the profile in the env file, `deploy/mosaid.sh up|restart` leave n8n alone (it keeps running; it is not recreated).
6. Checks with the list still EMPTY (from the server and from anywhere):
   - `curl -s -o /dev/null -w '%{http_code}\n' https://n8n.mosaid.ma/` gives `403`; same for `/rest/settings`, `/healthz`,
     `/webhook-test/x`, `/signin`.
   - `curl -s -o /dev/null -w '%{http_code}\n' https://n8n.mosaid.ma/webhook/anything` gives a `404` JSON from n8n
     ("webhook not registered"): it is public and n8n answers.
   - `docker stats --no-stream` (n8n under 768 MB), `deploy/mosaid.sh smoke` (the app smoke test), and
     `deploy/mosaid.sh backup` once by hand, then look for `n8n copy ... published` in its output.
7. **Host firewall (root).** `deploy/scripts/n8n-firewall.sh apply` (idempotent; `check` and `remove` also exist; or
   `deploy/mosaid.sh n8n-firewall apply`). It adds two chains and one jump each in `DOCKER-USER` and `INPUT`: n8n's network
   may send DNS (53) and web (80/443) only; the host itself (gateway address, SSH, every listening port), the private
   ranges, the CGNAT range and `169.254.0.0/16` (cloud metadata) are dropped. Make it survive reboots:
   `systemctl enable --now mosaid-n8n-firewall.service` (the unit is copied by `deploy/install.sh`, not enabled). The rules
   use the network's subnet and bridge name, so run `apply` again after any `docker compose down` that removes the network
   (the unit does it at boot). Then the wall check, from inside the container:
   `deploy/mosaid.sh n8n-check-walls`: every line must say `ok`: `db:5432`, `api:8080`, `admin-api:8081`, `admin-api-edge:8081`,
   the gateway on 22 / 25 / 5432 / 8080 / 8081 / 80 / 443, `169.254.169.254:80` UNREACHABLE, and the control (the internet on 443)
   REACHABLE. Without step 7 the gateway lines FAIL: that is the point of the check.
8. **Only when Ali is at his keyboard**, and after confirming that `102.78.73.102` is his OWN fixed address (not a shared or
   mobile CGNAT one: ask him to compare with what https://ifconfig.me shows on his computer): set `N8N_ALLOW_IPS=102.78.73.102` in the env file and
   `deploy/mosaid.sh restart` (or `docker compose ... up -d web`: only Caddy needs the new list). Ali creates the owner account
   AT ONCE (section 5) and turns on 2FA. The owner-setup form is open to whoever is in the list until he has finished: that
   is why the list stays empty until this moment. After the owner exists, open nothing more.
9. From Ali's address: the editor opens; `curl -sI https://n8n.mosaid.ma/` from there shows n8n's own `content-security-policy`
   (with a nonce and `unsafe-eval`) AND ours (`frame-ancestors 'self'`). Then, in the editor, a Code or HTTP Request node test
   against `http://<gateway>:22` (the gateway address is the one on the `22` line of `n8n-check-walls`)
   must fail: the same wall seen from n8n's own side.

If n8n does not become healthy: `deploy/mosaid.sh logs n8n`. "n8n refuses to start: set N8N_ENCRYPTION_KEY" = the key
is empty, shorter than 32 characters, has a space or a character other than letters, digits and `_+/=.-`, or is one
character repeated. The rest of the stack is not affected (the customer site does not wait for n8n).

## 5. First login (Ali, in the editor, never in chat)

1. Only after the lead set `N8N_ALLOW_IPS` to Ali's address (section 4, step 8), from that address, open `https://n8n.mosaid.ma`. The "Set up owner account" form appears.
2. Ali types his own e-mail, name and a long password (password manager). Nobody else sees them; nothing goes in chat.
3. Right after: Settings > Personal > Two-factor authentication: turn it on (n8n cannot force it).
4. Check the webhook URL: add a Webhook node; the Production URL must read `https://n8n.mosaid.ma/webhook/...`.
5. The Meta token and the Mosaid intake key are typed by Ali into n8n credentials (never into chat or git). They are
   stored encrypted with `N8N_ENCRYPTION_KEY`.

## 6. Backup and restore

**Nightly** (`deploy/mosaid.sh backup`, i.e. the systemd timer): before the database / Drive backup, `deploy/scripts/ops/n8n-backup.sh`
makes an encrypted copy of the whole n8n data folder (workflows, saved credentials, owner account, failed runs).
n8n is **paused** (frozen, not stopped) for the few seconds of the copy and always resumed, even on an error or a signal,
because SQLite in WAL mode copied while n8n writes can be torn. The tar goes straight through `age` (the same public key
`AGE_RECIPIENT` as the database dump): clear text never touches a disk. Then it is uploaded to `$BACKUP_REMOTE/n8n/`
(`n8n-<UTC stamp>.tar.age`, `.sha256`, `.info` = the n8n image the copy was made with), read back and compared. Local copies
live in the `backups` volume (`/backup/n8n`), kept `BACKUP_KEEP_LOCAL_DAYS`; the box keeps `BACKUP_KEEP_REMOTE_DAYS`.
The ops image carries `/data/n8n` owned by uid 1000 (n8n's own user), so the volume has the right owner whichever
container creates it first. A failure of the n8n copy alerts and fails the job but never skips the database backup. If a run is killed (SIGKILL, OOM,
a systemd timeout) while n8n is frozen, the next run finds it `paused`, resumes it and alerts; the work inside the pause has a 5-minute
limit. Retention: copies older than the keep days are deleted on the server and on the box, but the newest 3 always stay. n8n not installed yet (no
database in its volume) = "nothing to back up", not an error. By hand: `deploy/mosaid.sh n8n-backup`.

The credentials inside the copy are encrypted by `N8N_ENCRYPTION_KEY` AND the whole copy by age: restoring needs Ali's
private age key **and** the n8n key (from `erp-data/secrets` / the password manager).

**Restore** (disaster, a bad upgrade, or moving to another server):

1. Which copy and which image: `docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f deploy/docker-compose.prod.yml run --rm -T --no-deps ops sh -c 'rclone lsf "$BACKUP_REMOTE/n8n" | sort | tail'`, then `... ops sh -c 'rclone cat "$BACKUP_REMOTE/n8n/<name>.info"'`.
2. Stop n8n: `docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f deploy/docker-compose.prod.yml --profile n8n stop n8n`.
3. `AGE_IDENTITY_FILE=<Ali's private backup key file> deploy/mosaid.sh n8n-restore latest --yes` (or a copy name instead of `latest`).
   It first makes a safety copy of what is in the volume now, then empties the volume and unpacks the chosen copy (the
   checksum and the decryption are verified BEFORE anything is emptied).
4. The env file must hold the SAME `N8N_ENCRYPTION_KEY` as when the copy was made. Pin the image named in the `.info`
   (`x-image-n8n`), then `docker compose ... up -d n8n`. Open the editor, check the workflows and one credential's "test".
   A restore drill is the same steps on a spare machine; the automated round trip is `deploy/test/n8n-backup.sh` (CI).

## 7. Upgrade and rollback

n8n's database changes do **not** go backwards: a rollback is "restore the copy made before the upgrade".

1. Copy first: `deploy/mosaid.sh n8n-backup` (check the `published` line). Note the copy's name.
2. A PR bumps `x-image-n8n` (exact version + digest, section 2; take the version from the n8n release notes, read the
   release notes of every version in between for breaking changes). CI re-checks the compose file.
3. Merge, then on the server: `git pull`, `docker compose ... up -d n8n` (or `deploy/mosaid.sh up` with the profile on).
4. Check: the editor opens from Ali's address, `/webhook/anything` still answers 404 from outside, run a test webhook, look at
   `deploy/mosaid.sh logs n8n`.
5. **Rollback:** stop n8n, `deploy/mosaid.sh n8n-restore <the copy made in step 1> --yes`, put the previous pin back (revert the
   PR), `up -d n8n`.

Monthly patching is part of the cost of self-hosting: n8n publishes security fixes often; do this when the release notes
name a security fix, not only monthly.

## 8. Rotating the key (read the warning first)

**`N8N_ENCRYPTION_KEY` encrypts every saved credential. If it is lost or changed without the steps below, every saved
credential is unreadable and must be typed again** (the workflows themselves stay). Never change it "to see what happens".
The key is not in the nightly copy in clear: the copy holds the credentials encrypted by it.

If it must change (leak suspected): not tested in this PR; rehearse on a restored copy first, as the n8n documentation's
route is a decrypted export (https://docs.n8n.io/hosting/cli-commands/ ):

1. `deploy/mosaid.sh n8n-backup`, and keep that copy until the end.
2. Export the credentials decrypted, inside the running container, into its own temporary folder:
   `docker compose ... exec n8n n8n export:credentials --all --decrypted --output=/tmp/credentials.json`
   (**plain-text secrets**; the file lives only in the container's `/tmp`).
3. Stop n8n and give it a NEW empty data volume (new key + old data folder do not fit together): from a rehearsal, the
   simplest is to restore only the workflows (export / import, `n8n export:workflow --all`) into the fresh install, then
   `n8n import:credentials --input=/tmp/credentials.json` there, so they are re-encrypted with the new key.
4. Delete `/tmp/credentials.json` in the container (recreating the container also removes it), update `erp-data/secrets` and the password manager, and
   delete the old key copies only after the next good nightly backup.

Simpler and always safe when the number of credentials is small (WhatsApp token, Mosaid key): put the new key in the env
file, start with a fresh volume, type the credentials again in the editor, import the workflows from the old copy.

## 9. Tests (CI)

- `deploy/test/caddyfile-check.sh`: `caddy validate` of the whole Caddyfile (dummies `N8N_DOMAIN`, `N8N_CADDY_ALLOW`), then the n8n
  site through the real `env.sh` in front of a stand-in n8n: webhook paths answer from outside, everything else is 403 (also with an
  empty list: fail closed), `..` tricks are refused, a forged `X-Forwarded-For` is overwritten, n8n's own CSP is kept and ours added,
  headers on the 403, the 2 MB body limit in the adapted configuration.
- `deploy/test/compose-check.sh`: `docker compose config` with a dummy env (also without the n8n key), the walls above, and the key guard.
- `deploy/test/n8n-backup.sh`: snapshot, ship, restore round trip with real age and rclone, damaged copy, wrong key, retention.
- `deploy/test/n8n-deploy.test.mjs`: `env.sh` lists, Caddyfile shape, `mosaid.sh backup` order, the always-resume trap, the paused-n8n
  recovery and 300 s limit, the firewall rules printed by `n8n-firewall.sh print`, the wall-check ports.
- Not in CI (needs the real server): `deploy/scripts/n8n-firewall.sh apply|check` (iptables) and `deploy/mosaid.sh n8n-check-walls`
  (a running n8n). They are deploy steps 7 and 9; I could not run them here.
