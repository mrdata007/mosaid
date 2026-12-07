# Restore drill on live off-site backups — 2026-12-04 (Gate #8)

Follow-up to the 2026-11-28 drill ([`restore-drill-2026-11-28.md`](./restore-drill-2026-11-28.md)), run after off-site storage (`BACKUP_REMOTE` over SFTP), snapshot-aligned backups (PR `#320`, P1-14), dated Drive manifests (PR `#321`, P1-13), and the off-site issued-number register hold (PR `#329`, P1-15) were deployed to live.

## Drill metadata

| Field | Fact recorded in `STATUS.md` (2026-12-04) |
|---|---|
| **Date / time (UTC)** | `2026-12-04T20:31:34Z` |
| **Operator** | Lead (with Ali's private age backup key `AGE_IDENTITY_FILE`) |
| **Live stack commit at drill** | `69734be1` (deployed `2026-12-04T20:30:24Z`: `#335` release gates, `#336` site demo form; no DB migration) |
| **Latest DB migration on live** | `1320` (introduced by `c8c4fd67`, deployed `2026-12-04T18:48:08Z`: `#329` P1-15 issue register, `#332` PIN reduction) |
| **Method** | `deploy/scripts/restore-drill.sh` in isolated compose project (`mosaid-drill`, own volumes, no published port; live `mosaid` stack untouched) |
| **Backup key handling** | Ali's private age key supplied for the drill run only and **removed immediately after** |

## Result

| Part | Result |
|---|---|
| **Database restore (from off-site backup)** | **PASSED** — restored cleanly up to migration **`1320`** |
| **Drive files restore & checksum verification** | **PASSED** — **`105` Drive files** checksum-matched (0 mismatches; closes the 2026-11-28 Drive export bug) |
| **API startup on restored data (`/healthz`)** | **PASSED** — API container started and reported healthy on the restored DB & Drive files |
| **Off-site issued-number register hold (`P1-15`, `#329`)** | **PASSED** — numbering was **correctly held** on the restored database (prevents duplicate invoice/document numbers after disaster recovery) |
| **Overall drill verdict** | **PASSED** (`STATUS.md`, `2026-12-04T20:31:34Z`) |

## Gaps not recorded in the 2026-12-04 session log

To keep this log strictly factual, items not captured during the 2026-12-04 session are noted explicitly rather than estimated:

1. **Exact wall-clock duration:** Individual step timings and total elapsed seconds/minutes were not logged in `STATUS.md` on 2026-12-04.
2. **Exact dump filename, archive size, and table/row totals:** Not copied into `STATUS.md` on 2026-12-04 (only the target migration `1320` and `105` Drive files count were logged).
3. **Interactive browser sign-in on restored stack:** `deploy/scripts/restore-drill.sh` validates database restore, Drive file checksums, migrations "up to date", and API `/healthz` as `erp_api` (unlocking restored company keys with `FILES_MASTER_KEY`), and does not open a browser UI session.

## Gate #8 acceptance (2026-12-07)

- **Decision (Ali, 2026-12-07):** Ali accepted the `2026-12-04` live restore drill as satisfying **R6 Gate #8** (`docs/launch/rehearsal-go-live-gate.md`) once documented in this log.
- **Automated continuous coverage:** The Docker `backup-restore` CI job also runs end-to-end backup & restore verification on every PR and `main` commit (green on `freeze-F7`, `f391f3e8`).
- **Operational note for future periodic drills:** Record start/end wall-clock timestamps, dump filename/size, and table/row counts alongside the `restore-drill.sh` output on the next scheduled quarterly restore drill.
