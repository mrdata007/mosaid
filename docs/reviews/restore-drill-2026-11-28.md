# Restore drill on live backups — 2026-11-28 (lead)

Run on the live server in a separate compose project (`mosaid-drill`, own volumes, no port, INBOX_READER=off),
reading the live backup copies read-only (`/root/drill-override.yml`). Ali copied the age key for the run; the
script shreds it at the end (checked: gone). Live stack untouched.

## Result

| Part | Result |
|---|---|
| Database (newest dump mosaid-20261128T134510Z, 15.8 MB, age-encrypted) | **PASSED**: sha256 ok, restored as erp_migrator, row counts match dump = DB: **261 tables, 236,951 rows**, last migration 0761 |
| Drive files (60 files) | **FAILED**: 57 ok, 3 `restore_mismatch` (face photos, format backup-v1) |
| API start on restored data, /healthz | not reached (stops at the files step) |

The 3 failing files are in test companies only (Mon Atelier (copie test) a1382db7, Atelier Bois Agadir (test
workshop) b83afe6f, Bureau d'Études Nour (test services) 7f6653d1). Real Mon Atelier: no failing file.

## Findings

1. **No off-site backup.** `BACKUP_REMOTE=/backup/offsite-later`: the "backup box" copy is a folder in the same
   `mosaid_backups` volume on the same disk (613 MB). If the server or its disk is lost, data and backups are
   lost together. Needs an off-site rclone target (e.g. a storage box) — costs money, Ali's yes.
2. **Drive export keeps stale copies of replaced files.** `api/src/files/backup.ts` export is incremental by
   size ("a file already in the copy with the expected size is not written again"). The 3 face photos were
   replaced on live (2026-11-26 13:37, 253 bytes) after their first export (40-byte blobs, 11:33/12:35); the
   manifest carries the new sha256, the copy keeps the old blob -> restore_mismatch. Fix: re-export when the
   manifest sha256 (or the stored file's mtime/size) differs from the previous manifest entry, and make the
   nightly backup fail loudly when a copied file does not verify. Add a test: replace a file under the same id,
   export twice, restore -> sha matches.
3. The nightly backup reports "done, all steps ok" in both cases: neither problem is visible in the alerts.

## Next

- Ali: yes/no on an off-site storage target.
- Fix finding 2 (small PR, api/src/files/backup.ts + test), then re-run the drill (needs the age key again) up
  to the API /healthz step.
