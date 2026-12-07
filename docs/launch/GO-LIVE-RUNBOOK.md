# Mosaid Go-Live Switch-On Runbook

> **Hard prerequisite:** Do **NOT** execute this runbook until **all of R1–R7** pass on the final frozen commit (`freeze-F<n>`), including all 13 lines of [`docs/launch/rehearsal-go-live-gate.md`](./rehearsal-go-live-gate.md) and a **3/3 clean Codex R4 streak** recorded on GitHub issue `#92` and `STATUS.md`.

> **Public-repo rule:** All server addresses, n8n hosts, keys, and test emails below use placeholders (`<LIVE_SERVER>`, `<N8N_HOST>`, `<RANDOM_32_CHAR_KEY>`, `<ALI_TEST_EMAIL>`, `<TEST_COMPANY_ID>`). Never paste real secrets, keys, tokens, or personal data into git, issues, or chat logs.

---

## Architecture notes verified against the codebase

- **Env file:** `/etc/mosaid/mosaid.env` on `<LIVE_SERVER>` (`root:root`, `chmod 600`). Back it up before every edit.
- **Compose project:** `/opt/mosaid-src/deploy/docker-compose.prod.yml` (`-p mosaid`).
  - `api` is a long-running service (`SELF_SIGNUP_ENABLED`, `N8N_SITE_POSTS_KEY`, `ACTIVATION_OUTBOX_PRIVATE_KEY`). Recreate it to load env changes.
  - `ops` is a `profiles: [ops]` one-shot service (`restart: "no"`): each `deploy/mosaid.sh` call and systemd timer spawns a fresh container reading `/etc/mosaid/mosaid.env` directly (`N8N_LIFECYCLE_URL`, `N8N_DEMO_LEAD_URL`, `N8N_LIFECYCLE_KEY`).
- **Critical ordering rule (lifecycle 404 hazard):** `mosaid-lifecycle-send.timer` runs **every 1 minute** (`deploy/systemd/mosaid-lifecycle-send.timer`). In `api/src/mail/lifecycle-send.ts`, an HTTP `404` from an OFF n8n webhook is treated as a **permanent failure** (`retry: false`), which permanently drops queued outbox rows! Therefore, **either switch ON n8n workflow 10 BEFORE setting `N8N_LIFECYCLE_URL`, or stop `mosaid-lifecycle-send.timer` while updating `/etc/mosaid/mosaid.env` and re-enable it only after workflow 10 is ON.**

---

## Step 1 — Pre-flight verification

Confirm the frozen release and baseline server health before changing any switch.

### Commands

```bash
# On local machine: verify the final freeze tag matches origin/main and GitHub CI + AWS CI are green
git fetch origin --tags
git rev-parse freeze-F<n>^{commit}

# On <LIVE_SERVER> (root SSH):
ssh -i <DEPLOY_SSH_KEY> root@<LIVE_SERVER>
cd /opt/mosaid-src

# 1. Confirm deployed commit matches the final freeze tag
git log -1 --oneline

# 2. Confirm core stack, HTTPS, headers, /healthz, and issue register are healthy
deploy/mosaid.sh smoke

# 3. Confirm backups and off-site numbering register are healthy
deploy/mosaid.sh check-backup
deploy/mosaid.sh check-issue-register

# 4. Confirm activation outbox keys and Brevo templates are already present (never print values!)
grep -E '^(ACTIVATION_OUTBOX_PRIVATE_KEY|ACTIVATION_OUTBOX_PUBLIC_KEY|MAIL_TEMPLATE_IDS|N8N_LIFECYCLE_KEY|N8N_DEMO_LEAD_URL)=' /etc/mosaid/mosaid.env \
  | awk -F= '{print $1 " -> length=" length($2)}'

# 5. Pause the 1-minute lifecycle timer during the switch-on window so no row hits a 404 before Step 3
systemctl stop mosaid-lifecycle-send.timer
systemctl is-active mosaid-lifecycle-send.timer || true
```

### Verification checks

- [ ] R1–R7 all marked PASS on `freeze-F<n>` in the release-bar status document.
- [ ] Codex R4 streak **3/3 clean** recorded on GitHub issue `#92` and `STATUS.md`.
- [ ] `deploy/mosaid.sh smoke` ends with `SMOKE TEST OK`.
- [ ] `deploy/mosaid.sh check-backup` and `check-issue-register` exit `0`.
- [ ] `ACTIVATION_OUTBOX_PRIVATE_KEY`, `ACTIVATION_OUTBOX_PUBLIC_KEY`, `MAIL_TEMPLATE_IDS`, `N8N_LIFECYCLE_KEY`, and `N8N_DEMO_LEAD_URL` all show non-zero length.
- [ ] `mosaid-lifecycle-send.timer` is `inactive` until Step 3 confirms n8n workflow 10 is ON.

### Rollback (Step 1)

If any pre-flight check fails, **stop here** and restart the timer if needed (`systemctl start mosaid-lifecycle-send.timer`). No production config has changed.

---

## Step 2 — Server environment switch-on & container recreate

Generate a dedicated random key for `N8N_SITE_POSTS_KEY` (must be ≥ 32 chars and **separate** from `N8N_LIFECYCLE_KEY`), back up `/etc/mosaid/mosaid.env`, update the three go-live variables, and recreate the `api` container.

### Commands

```bash
# On <LIVE_SERVER>:
# 1. Timestamped backup of the live env file (preserves chmod 600)
STAMP="$(date -u +%Y%m%d-%H%M)"
cp -p /etc/mosaid/mosaid.env "/etc/mosaid/mosaid.env.bak-${STAMP}"
ls -l "/etc/mosaid/mosaid.env.bak-${STAMP}"

# 2. Generate a fresh 64-hex-char secret for N8N_SITE_POSTS_KEY (store a copy in Ali's secret vault; never paste in chat/git)
openssl rand -hex 32

# 3. Edit /etc/mosaid/mosaid.env (keep chmod 600) and set:
#    SELF_SIGNUP_ENABLED=true
#    N8N_LIFECYCLE_URL=https://<N8N_HOST>/webhook/mosaid-lifecycle
#    N8N_SITE_POSTS_KEY=<RANDOM_32_CHAR_KEY>
# (Verify SELF_SIGNUP_DAILY_MAX=20 and SELF_SIGNUP_PENDING_MAX=200 defaults are acceptable.)
chmod 600 /etc/mosaid/mosaid.env

# 4. Recreate api (and validate ops profile config).
#    Note: `ops` uses `profiles: [ops]` and `restart: "no"` (one-shot container spawned fresh on every
#    mosaid.sh / timer run), so recreating `api` applies SELF_SIGNUP_ENABLED + N8N_SITE_POSTS_KEY while
#    future `ops` runs automatically read the updated /etc/mosaid/mosaid.env.
cd /opt/mosaid-src/deploy
docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f docker-compose.prod.yml \
  up -d --wait --no-deps --force-recreate api
```

### Verification checks

```bash
# 1. Confirm self-signup status endpoint now returns HTTP 200 {"enabled":true} (was 404 when OFF)
curl -fsS -i https://api.mosaid.ma/v1/public/signup/status

# 2. Confirm POST /v1/public/site-posts now rejects missing key with 401 (was 404 when key empty)
curl -sS -o /dev/null -w '%{http_code}\n' -X POST \
  -H 'content-type: application/json' -d '{}' https://api.mosaid.ma/v1/public/site-posts
# Expected: 401

# 3. Validate lifecycle-send env parsing without posting anything yet (--dry-run exits 0 if URLs/key are valid;
#    note: --dry-run always reports "live":false by design because dryRun=true skips posting;
#    live:true is verified in Step 3 immediately after n8n workflow 10 is switched ON)
/opt/mosaid-src/deploy/mosaid.sh lifecycle-send --dry-run

# 4. Run full stack smoke test
/opt/mosaid-src/deploy/mosaid.sh smoke
```

- [ ] `GET https://api.mosaid.ma/v1/public/signup/status` returns `200` with `{"enabled":true}`.
- [ ] `POST https://api.mosaid.ma/v1/public/site-posts` without key returns `401` (confirms `N8N_SITE_POSTS_KEY` is loaded).
- [ ] `deploy/mosaid.sh lifecycle-send --dry-run` exits `0` (no `config_invalid`) and prints current outbox `counts` and `due`.
- [ ] `deploy/mosaid.sh smoke` ends with `SMOKE TEST OK`.

### Rollback (Step 2)

```bash
cp -p "/etc/mosaid/mosaid.env.bak-${STAMP}" /etc/mosaid/mosaid.env
cd /opt/mosaid-src/deploy
docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f docker-compose.prod.yml \
  up -d --wait --no-deps --force-recreate api
curl -sS -o /dev/null -w '%{http_code}\n' https://api.mosaid.ma/v1/public/signup/status   # expect 404
```

---

## Step 3 — n8n switch-on (workflows 10, 11, and 14)

> **Order matters:** Switch ON **workflow 10** and test it **before** starting `mosaid-lifecycle-send.timer`, so queued lifecycle rows never hit an OFF webhook (`404`).

### 3a. Switch ON Workflow 10 (`Mosaid 10 — Lifecycle e-mails`)

1. Open the n8n editor (`https://<N8N_HOST>`).
2. Open **Workflow 10 — Lifecycle e-mails** (webhook path `/webhook/mosaid-lifecycle`).
3. Verify the Webhook node uses Header Auth `X-Mosaid-Key` matching `N8N_LIFECYCLE_KEY` on the server, and that its Brevo credential is attached and error workflow is set.
4. Toggle Workflow 10 **Active = ON**.
5. On `<LIVE_SERVER>`, run one live `lifecycle-send` pass and then re-enable the 1-minute timer:

```bash
# Verify live:true and zero failures
/opt/mosaid-src/deploy/mosaid.sh lifecycle-send
# Expected JSON contains: "live":true, "failed":0

# Re-enable the 1-minute lifecycle sender timer
systemctl start mosaid-lifecycle-send.timer
systemctl status mosaid-lifecycle-send.timer --no-pager
```

### 3b. Wire Workflow 11 (`Weekly posts`) to `POST /v1/public/site-posts`

1. In n8n **Credentials**, create a new **Header Auth** credential dedicated to site posts:
   - **Header Name:** `X-Mosaid-Key`
   - **Header Value:** `<N8N_SITE_POSTS_KEY>` (the new key generated in Step 2 — **not** `N8N_LIFECYCLE_KEY`).
2. Open **Workflow 11 — Weekly posts** and add an **HTTP Request** node after a post is published:
   - **Method:** `POST`
   - **URL:** `https://api.mosaid.ma/v1/public/site-posts`
   - **Authentication:** Generic Credential Type → Header Auth → select the site-posts credential created above.
   - **Content-Type:** `application/json`
   - **JSON Body** (strict schema verified against `api/src/public/site-posts.ts` — unknown fields are rejected with `400`; max 32 KB; HTML is stripped server-side):

```json
{
  "title": "<plain-text title, 1..120 chars>",
  "text": "<plain-text article body, 1..4000 chars>",
  "feature": "<tva | marches | stock | pointage | tresorerie | mobile | null>",
  "source_names": "<optional source names, <= 500 chars, or null>",
  "published_at": "<optional ISO-8601 datetime with offset, e.g. 2026-12-17T09:30:00Z, or null>"
}
```

   - Expected response: `201 {"ok":true,"slug":"...","created":true}` on first publish, `200 {"ok":true,"slug":"...","created":false}` on idempotent retry.

### 3c. Extend Workflow 14 (`Lead reply drafter`) for `self_signup`

1. Open **Workflow 14 — Lead reply drafter**.
2. Extend the trigger/filter so it drafts a **welcome WhatsApp reply** (emailed to Ali as a draft — **never** auto-sent to the customer) whenever a `self_signup` row arrives in the leads table, in addition to demo-request leads.
3. Keep the existing rule: if `review: true` (ICE mod-97 failed and routed to manual review), mention in the draft alert that manual admin approval is required before activation.
4. Save and keep Workflow 14 **Active = ON**.

### Verification checks (Step 3)

- [ ] Workflow 10 is **Active = ON** and `mosaid.sh lifecycle-send` outputs `"live":true` and `"failed":0`.
- [ ] `mosaid-lifecycle-send.timer` is `active (waiting)`.
- [ ] Workflow 11 has the dedicated `X-Mosaid-Key` credential and HTTP Request node matching `SitePostSchema`.
- [ ] Workflow 14 handles both `demo_lead` and `self_signup` rows (drafts only, never auto-sends).

### Rollback (Step 3)

- Pause `mosaid-lifecycle-send.timer` (`systemctl stop mosaid-lifecycle-send.timer`) first, then toggle Workflow 10 **OFF** (stopping the timer first avoids any 404 permanent failure on queued rows).
- Disable/remove the added HTTP Request node in Workflow 11 and revert Workflow 14's filter to demo leads only.

---

## Step 4 — Brevo single-use link settings

Single-use activation and verification links must never be rewritten or pre-fetched by click-tracking redirects.

### Actions (Brevo dashboard)

1. Sign in to Brevo → **Transactional → Templates**.
2. Open each of the four single-use link templates and verify **Track clicks = OFF** (disable click tracking at the template level):
   - `account-activation-fr` — **template ID 3**
   - `account-activation-ar` — **template ID 4**
   - `signup-verify-fr` — **template ID 57**
   - `signup-verify-ar` — **template ID 58**
3. Confirm each template is **Active** and its sender domain (`mosaid.ma`) is authenticated (SPF/DKIM/DMARC).

### Verification checks

- [ ] Click tracking is **OFF** on Brevo template IDs **3, 4, 57, and 58**.
- [ ] Confirmed in Step 5 that the raw link in both received emails points directly to `https://mosaid.ma/inscription/...#v=...` and `https://app.mosaid.ma/...` (no Brevo redirect wrapper).

### Rollback (Step 4)

None required — keeping click tracking OFF on single-use links is always safe and desirable.

---

## Step 5 — Synthetic go-live smoke test (end-to-end)

Validate the complete public sign-up, verification, activation, welcome email, founder alert, and Actualités publish path using **synthetic test data and Ali's own test mailbox** (never a real customer).

### 5a. Synthetic self-signup & email journey

1. Open `https://mosaid.ma/inscription/` in a clean browser window. Confirm the sign-up form is visible (no "indisponible" fallback).
2. Submit a clearly synthetic test company using Ali's test mailbox:
   - **Entreprise:** `Smoke Go-Live Test SARL`
   - **ICE (valid mod-97 synthetic):** `009999999000012`
   - **Métier / Ville / Nom:** synthetic values (`atelier`, `Casablanca`, `Test Smoke`)
   - **E-mail:** `<ALI_TEST_EMAIL>`
   - **Téléphone:** Ali's test Moroccan number (`+212...`)
   - **Langue:** `fr` · **CGU:** ticked
3. Confirm the page shows the neutral confirmation message ("Vérifiez votre boîte e-mail").
4. Within 1–2 minutes (next `mosaid-lifecycle-send.timer` tick), verify `<ALI_TEST_EMAIL>` receives the **`signup_verify`** email (Brevo template 57):
   - Inspect link URL: direct `https://mosaid.ma/inscription/#v=<token>` (no Brevo click-tracking rewrite).
5. Open the link and click the **confirmation button** (verifies `POST /v1/public/signup/verify` — never auto-verified on `GET`).
6. Verify within 1–2 minutes:
   - `<ALI_TEST_EMAIL>` receives the **account activation** email (Brevo template 3) with a direct, unrewritten activation link.
   - Ali receives the **founder alert** (Workflow 04) and a **welcome WhatsApp draft** (Workflow 14) for the `self_signup` event.
7. Open the activation link, set a test PIN, sign in to `https://app.mosaid.ma`, and verify `<ALI_TEST_EMAIL>` receives the **`welcome_first_login`** lifecycle email after the next timer tick.

### 5b. Actualités blog publish check (`POST /v1/public/site-posts`)

Verify the public list endpoint and (optionally) one authenticated write check or the first scheduled Workflow 11 run:

```bash
# Public list always works (200 JSON)
curl -fsS "https://api.mosaid.ma/v1/public/site-posts?limit=5"
```

If testing a synthetic write with `curl` before Sunday's Workflow 11 run, post a clearly marked test item using `X-Mosaid-Key`, verify `201` and `GET /v1/public/site-posts?limit=5`, and immediately remove the smoke test row from `public.site_posts` on `<LIVE_SERVER>` so it never stays public on `mosaid.ma`.

### 5c. Clean up the synthetic sign-up

1. Sign in to the Mosaid admin dashboard (`https://admin.mosaid.ma`).
2. Locate the synthetic sign-up (`Smoke Go-Live Test SARL`, `<TEST_COMPANY_ID>`) and **block/disable** the test sign-up and company via the admin UI (or flag it in `app.test_companies` and remove it with `deploy/mosaid.sh delete-test-company <TEST_COMPANY_ID>` once flagged, per Ali's approval).
3. Remove the smoke row from the n8n leads table (`mosaid_demo_leads`) so Workflow 06 does not schedule follow-ups for it.

### Verification checks (Step 5)

- [ ] `signup_verify` email received with direct unrewritten `#v=` link.
- [ ] `POST /v1/public/signup/verify` succeeded and queued activation link.
- [ ] `account-activation` email received with direct unrewritten link; activation + sign-in worked.
- [ ] `welcome_first_login` email received.
- [ ] Founder alert (Workflow 04) and welcome draft (Workflow 14) received by Ali.
- [ ] `GET /v1/public/site-posts?limit=5` returns `200`.
- [ ] Synthetic smoke company & test lead cleaned up / blocked.

### Rollback (Step 5)

If **any** check in Step 5 fails (e.g. broken email link, 401/404 in outbox, activation failure, or CORS error), immediately execute **Step 7 (Emergency Rollback)** before diagnosing so no external user hits a half-working sign-up flow.

---

## Step 6 — Post-switch monitoring (first 24–72 h) & go-live log

### Monitoring commands (run at +1 h, +6 h, +24 h, +48 h, +72 h)

```bash
# On <LIVE_SERVER>:
# 1. Lifecycle outbox health (failed must stay 0; due should stay 0 or drain within 1-2 min)
/opt/mosaid-src/deploy/mosaid.sh lifecycle-send --dry-run

# 2. Check lifecycle_event_outbox, activation_outbox, and self_signups status breakdown (counts only, no PII)
docker exec -u postgres mosaid-db-1 psql -d erp -c "
  SELECT event, status, count(*) FROM app.lifecycle_event_outbox GROUP BY 1, 2 ORDER BY 1, 2;
  SELECT status, count(*) FROM auth.activation_outbox GROUP BY 1 ORDER BY 1;
  SELECT status, count(*) FROM auth.self_signups GROUP BY 1 ORDER BY 1;
"

# 3. API & stack health, backups, off-site numbering register, billing dry-run
curl -fsS https://api.mosaid.ma/healthz
/opt/mosaid-src/deploy/mosaid.sh check-backup
/opt/mosaid-src/deploy/mosaid.sh check-issue-register
/opt/mosaid-src/deploy/mosaid.sh billing-mails --dry-run

# 4. Inspect API container logs for any 5xx or self_signup_error / site_posts_error
/opt/mosaid-src/deploy/mosaid.sh logs api | grep -E 'self_signup_error|site_posts_error|activation_unavailable|"level":50' | tail -n 30 || true
```

### External checks (24–72 h)

- [ ] n8n **Workflow 10** execution log: 0 failed runs; **Workflow 16** (Site health): 0 alerts.
- [ ] UptimeRobot: 100% uptime on `https://app.mosaid.ma/healthz` and `https://mosaid.ma`.
- [ ] Phone alerts (`ntfy`): 0 backup/app-down alarms.
- [ ] Log the go-live timestamp, final freeze tag/SHA, smoke test outcome, and any observations in `STATUS.md`, and inform Ali.

---

## Step 7 — Emergency rollback procedure

Use this procedure to immediately turn self-service sign-up, lifecycle sending, and site-post publishing back **OFF** without touching the database or disrupting existing companies.

### Commands

```bash
# On <LIVE_SERVER>:
# 1. Stop the 1-minute lifecycle timer first so no row posts while rolling back
systemctl stop mosaid-lifecycle-send.timer

# 2. Restore the pre-go-live /etc/mosaid/mosaid.env backup (replace <STAMP> with Step 2's timestamp)
ls -lt /etc/mosaid/mosaid.env.bak-* | head -n 5
cp -p "/etc/mosaid/mosaid.env.bak-<STAMP>" /etc/mosaid/mosaid.env
chmod 600 /etc/mosaid/mosaid.env

# 3. Verify the rolled-back switches (never print secret values!)
grep -E '^(SELF_SIGNUP_ENABLED|N8N_LIFECYCLE_URL|N8N_SITE_POSTS_KEY)=' /etc/mosaid/mosaid.env || true
# Expected: SELF_SIGNUP_ENABLED=false (or unset), N8N_LIFECYCLE_URL= (empty), N8N_SITE_POSTS_KEY= (empty)

# 4. Recreate the api service with the restored env
cd /opt/mosaid-src/deploy
docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f docker-compose.prod.yml \
  up -d --wait --no-deps --force-recreate api

# 5. Re-enable the timer ONLY if N8N_DEMO_LEAD_URL is still ON (with N8N_LIFECYCLE_URL empty,
#    only demo leads are claimed; lifecycle events safely remain pending)
systemctl start mosaid-lifecycle-send.timer
```

### n8n rollback (if needed)

- In the n8n editor (`https://<N8N_HOST>`), toggle **Workflow 10 — Lifecycle e-mails** **OFF** (only **after** `N8N_LIFECYCLE_URL` is cleared on the server so no row hits a 404).

### Post-rollback verification

```bash
# 1. Self-signup is OFF (must return 404)
curl -sS -o /dev/null -w '%{http_code}\n' https://api.mosaid.ma/v1/public/signup/status
# Expected: 404

# 2. Site-posts write route is OFF (must return 404)
curl -sS -o /dev/null -w '%{http_code}\n' -X POST \
  -H 'content-type: application/json' -d '{}' https://api.mosaid.ma/v1/public/site-posts
# Expected: 404

# 3. Full smoke test passes for existing app / site / admin
/opt/mosaid-src/deploy/mosaid.sh smoke
```

- [ ] `GET /v1/public/signup/status` returns `404`.
- [ ] `POST /v1/public/site-posts` returns `404`.
- [ ] `SELF_SIGNUP_ENABLED` is `false` (or unset) and `N8N_LIFECYCLE_URL` is empty.
- [ ] `deploy/mosaid.sh smoke` ends with `SMOKE TEST OK`.
- [ ] If an application code regression (not just switches) caused the emergency, also run `deploy/mosaid.sh rollback <prev-tag>` per [`docs/reviews/rollback-drill-template.md`](../reviews/rollback-drill-template.md).
- [ ] Record the rollback timestamp and root cause in `STATUS.md` and notify Ali.
