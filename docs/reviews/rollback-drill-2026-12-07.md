# Rollback drill (Gate #10) — 2026-12-07

Rehearsed on a throwaway AWS EC2 `c7i.4xlarge` (`eu-west-3`, isolated synthetic stack `mosaid-rb`, local Caddy certs, throwaway age backup key and fake remote box — zero live access, terminated immediately after).

| Field | Value |
|---|---|
| Date / lead | 2026-12-07 / Gemini Neon (lead) |
| Version running before rollback | `freeze-F7` (`f391f3e8ad6721c849d4f27d0e1d615c34cdc3fd`) |
| Tag rolled back to (from `--list`) | `prev-20261207T153708` = `freeze-F6` (`21b7b5620e52a08f3ddff0905df2604e06bcf885`) |
| Newest migration applied (`/healthz` `migrations` + F7 additive migration) | `1480_self_signup` + F7 additive `1459_site_posts` (`public.site_posts` verified present `t`) |

## Steps (recorded UTC clock times)

| # | Step | Clock (UTC) | Result |
|---|---|---|---|
| Setup | Build & start `freeze-F6` (`21b7b562`), initialize off-site register, seed synthetic demo company; upgrade to `freeze-F7` (`f391f3e8`) via `deploy/mosaid.sh up` (snapshots F6 images as `prev-20261207T153708`, applies `1459_site_posts`) | 15:35:38 – 15:38:02 | **PASS** — `healthz` `{"ok":true,"migrations":"1480_self_signup","issueRegister":{"status":"healthy"}}`, `public.site_posts=t` |
| 0 | `deploy/mosaid.sh rollback --list` + `deploy/mosaid.sh rollback --dry-run prev-20261207T153708` | 15:38:02 | **PASS** — listed `prev-20261207T153708`; dry-run exit `0`, printed plan, changed nothing |
| 1 | Start stopwatch. Run `deploy/mosaid.sh rollback prev-20261207T153708` | 15:38:02 | Started |
| 2 | Step 1/3 backup finished without error | 15:38:02 – ~15:38:10 | **PASS** — encrypted DB + Drive snapshot written to fake off-site box |
| 3 | Step 2/3 `api`, `admin-api`, `web` up on `prev-20261207T153708` (no migrate ran) | ~15:38:10 – ~15:38:35 | **PASS** |
| 4 | Step 3/3 smoke test all `ok`, `ROLLBACK-OK` printed | ~15:38:35 – 15:38:43 | **PASS** — 36/36 checks `SMOKE TEST OK`, printed `ROLLBACK-OK tag=prev-20261207T153708` |
| 5 | Stop stopwatch. Total rollback time (target: ≤ 10 min) | 15:38:43 | **41 seconds** (well under 10-min target) |
| 6 | Check running tags: `docker compose -p mosaid-rb ps --format '{{.Service}} {{.Image}}'` | 15:38:43 | **PASS** — `api`, `admin-api` on `mosaid-api:prev-20261207T153708`; `web` on `mosaid-web:prev-20261207T153708` |
| 7 | Functional checks on rolled-back F6 against F7 database | 15:38:43 – 15:38:50 | **PASS** — `app` HTTP `200`, `site` HTTP `200`, F7-only `/v1/public/site-posts` HTTP `404` (confirming F6 code active), `seed-trade workshop` synthetic company created cleanly on F7 schema, `POST /v1/web/enrol` HTTP `200` + `POST /v1/web/pin` HTTP `200` against F7 DB (note: subsequent `/v1/op/*` curl calls returned `401` because `POST /v1/web/pin` sets PIN without issuing a session until `/v1/web/login`) |
| 8 | `GET /healthz` + DB schema check while rolled back to F6 | 15:38:50 | **PASS** — `{"ok":true,"migrations":"1480_self_signup","issueRegister":{"status":"healthy"}}`, `public.site_posts` still `t` (schema untouched) |
| 9 | Go forward again: `deploy/mosaid.sh restart` + `deploy/mosaid.sh smoke` | 15:38:50 – 15:39:30 | **PASS** — **40 seconds**, `restart` exit `0`, 36/36 `SMOKE TEST OK`, `/v1/public/site-posts` HTTP `200`, `healthz` healthy |

## Verdict

| Field | Value |
|---|---|
| Passed (all steps, time under target, previous F6 images run cleanly on F7 schema, forward recovery verified) | **yes** |
| Time to roll back (step 5) / time to go forward (step 9) | **41 s / 40 s** |
| Signed (lead) | Gemini Neon (2026-12-07) |
