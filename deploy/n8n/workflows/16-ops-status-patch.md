# n8n Workflow 16 (`<WORKFLOW_16_ID>`) — Protected `/v1/public/ops-status` Integration

> **DEPLOY ORDER — IMPORTANT:** Do **NOT** wire this node into live n8n workflow 16 until **F8 is deployed** to production AND `N8N_OPS_STATUS_KEY` is configured on the `api` container. While F7 is running (or when `N8N_OPS_STATUS_KEY` is unset), `GET https://api.mosaid.ma/v1/public/ops-status` intentionally answers **`404`** (fail-closed), which would trigger false alerts if wired before F8 goes live.

---

## 1. Generate and configure `N8N_OPS_STATUS_KEY` (on server)

Generate a dedicated random secret (≥ 32 chars, **separate** from `N8N_LIFECYCLE_KEY` and `N8N_SITE_POSTS_KEY`):

```bash
openssl rand -hex 32
```

1. Store a copy in Ali's secret vault (never paste into git, chat, or workflow JSON).
2. Add `N8N_OPS_STATUS_KEY=<GENERATED_KEY>` to `/etc/mosaid/mosaid.env` (chmod `600`).
3. Recreate only the `api` service (`deploy/mosaid.sh up` or `docker compose ... up -d --no-deps --force-recreate api`).
4. Verify fail-closed behavior before touching n8n:
   - `curl -sS -o /dev/null -w '%{http_code}\n' https://api.mosaid.ma/v1/public/ops-status` → **`401`**
   - `curl -sS -H 'X-Mosaid-Key: <GENERATED_KEY>' https://api.mosaid.ma/v1/public/ops-status | jq '{ok, migrations, backup: .backup.state, errorCounts}'` → **`200`** with `ok: true` (or current operational state)

---

## 2. Create a dedicated n8n Header Auth credential

In n8n Cloud (workflow `<WORKFLOW_16_ID>`):

1. **Credentials → Add Credential → Header Auth (`httpHeaderAuth`)**
2. **Name:** `Mosaid Ops Status Key`
3. **Name (Header):** `X-Mosaid-Key`
4. **Value:** `<N8N_OPS_STATUS_KEY>` (the dedicated key from step 1 — **never** reuse `N8N_LIFECYCLE_KEY` or `N8N_SITE_POSTS_KEY`)

---

## 3. HTTP Request node configuration (template — secret-free)

Add this node to workflow 16 (`<WORKFLOW_16_ID>`) in parallel with (or right after) the existing public site checks:

```json
{
  "parameters": {
    "method": "GET",
    "url": "https://api.mosaid.ma/v1/public/ops-status",
    "authentication": "genericCredentialType",
    "genericAuthType": "httpHeaderAuth",
    "options": {
      "timeout": 10000,
      "response": {
        "response": {
          "fullResponse": true,
          "neverError": true
        }
      }
    }
  },
  "id": "ops-status-get",
  "name": "GET Mosaid Ops Status",
  "type": "n8n-nodes-base.httpRequest",
  "typeVersion": 4.2,
  "credentials": {
    "httpHeaderAuth": {
      "id": "REPLACE_WITH_N8N_CREDENTIAL_ID",
      "name": "Mosaid Ops Status Key"
    }
  }
}
```

---

## 4. Evaluation logic (Code node snippet)

Alert whenever HTTP status is not `200`, `body.ok !== true`, or error queues exceed thresholds:

```javascript
const res = $input.first().json;
const status = res.statusCode ?? 0;
const body = typeof res.body === 'string' ? JSON.parse(res.body) : (res.body ?? {});

const issues = [];
if (status !== 200) {
  issues.push(`HTTP ${status} on /v1/public/ops-status`);
} else {
  if (body.ok !== true) issues.push('ops-status reports ok=false');
  if (body.issueRegister && body.issueRegister.status !== 'healthy') {
    issues.push(`issueRegister=${body.issueRegister.status}`);
  }
  for (const hb of body.heartbeats ?? []) {
    if (['backup', 'backup_check', 'health_beat'].includes(hb.job) && (hb.state === 'failed' || hb.state === 'late')) {
      issues.push(`${hb.job}: state=${hb.state} detail=${hb.detail ?? 'none'} age=${hb.ageSeconds ?? '?'}s`);
    }
  }
  if ((body.errorCounts?.lifecycleFailed ?? 0) > 0) {
    issues.push(`lifecycleFailed=${body.errorCounts.lifecycleFailed}`);
  }
  if ((body.errorCounts?.inboxStuck ?? 0) > 0) {
    issues.push(`inboxStuck=${body.errorCounts.inboxStuck}`);
  }
}

return [{
  json: {
    hasOpsIssue: issues.length > 0,
    migrations: body.migrations ?? null,
    uptimeSeconds: body.uptimeSeconds ?? null,
    summary: issues.length ? 'Alerte ops Mosaid :\n\n• ' + issues.join('\n• ') : 'OK',
  },
}];
```

---

## 5. Expected response schema (`200 OK`)

```json
{
  "ok": true,
  "checkedAt": "2026-12-07T08:00:00.000Z",
  "uptimeSeconds": 86412,
  "migrations": "1481_ops_status",
  "issueRegister": { "status": "healthy" },
  "backup": {
    "ok": true,
    "state": "ok",
    "at": "2026-12-07T02:00:12+00:00",
    "lastOkAt": "2026-12-07T02:00:12+00:00",
    "ageSeconds": 21588,
    "detail": "exit=0",
    "sizeBytes": null,
    "checksum": null,
    "check": {
      "ok": true,
      "state": "ok",
      "at": "2026-12-07T07:00:05+00:00",
      "lastOkAt": "2026-12-07T07:00:05+00:00",
      "ageSeconds": 3595,
      "detail": "exit=0"
    }
  },
  "heartbeats": [
    { "job": "backup", "ok": true, "state": "ok", "at": "...", "lastOkAt": "...", "ageSeconds": 21588, "detail": "exit=0" },
    { "job": "backup_check", "ok": true, "state": "ok", "at": "...", "lastOkAt": "...", "ageSeconds": 3595, "detail": "exit=0" },
    { "job": "purge_drive", "ok": null, "state": "unknown", "at": null, "lastOkAt": null, "ageSeconds": null, "detail": null },
    { "job": "purge_demo_requests", "ok": null, "state": "unknown", "at": null, "lastOkAt": null, "ageSeconds": null, "detail": null },
    { "job": "import_notices", "ok": null, "state": "unknown", "at": null, "lastOkAt": null, "ageSeconds": null, "detail": null },
    { "job": "health_beat", "ok": true, "state": "ok", "at": "...", "lastOkAt": "...", "ageSeconds": 120, "detail": "root_free=45% backup_free=60%" },
    { "job": "notice_reader", "ok": null, "state": "unknown", "at": null, "lastOkAt": null, "ageSeconds": null, "detail": null },
    { "job": "finance_agent", "ok": null, "state": "unknown", "at": null, "lastOkAt": null, "ageSeconds": null, "detail": null }
  ],
  "errorCounts": {
    "lifecycleFailed": 0,
    "lifecyclePending": 0,
    "inboxFailed": 0,
    "inboxStuck": 0
  },
  "serverFlags": {
    "sms": "no",
    "email": "yes",
    "ai_client": "yes",
    "inbox_reader": "no"
  }
}
```

Security invariants verified by CI:
- **Zero tenant data:** no company IDs, company names, user IDs, emails, phones, ICE, invoices, stock, payroll, or secrets ever appear in the payload.
- **No cookies, no CORS, `Cache-Control: no-store`:** strictly server-to-server.
- **Rate limit:** 60 requests / minute per IP (`429` on excess).
