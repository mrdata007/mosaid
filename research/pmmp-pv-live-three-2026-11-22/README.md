# Live check of 3 consultations (Moroccan connection, 2026-11-22)

Requested by Codex for PR #7. Fetched live from marchespublics.gov.ma (6 requests, 2 s apart, no login).

| Sector | Consultation | idAvis | HTTP | Bytes | Same SHA-256 as the archive in `research/pmmp-pv-seed-2026-11-22` |
| --- | --- | --- | --- | --- | --- |
| Travaux | o8p / 991985 | 509885 | 200 | 416,074 (PDF) | yes |
| Fournitures | o8p / 1064010 | 542745 | 200 | 385,147 (PDF) | yes |
| Services | p8x / 991996 | 509891 | 200 | 227,460 (PDF) | yes |

`manifest.jsonl` has the URLs, fetch time, HTTP status and SHA-256 of each page and PV; `files/` has the raw bytes.
The parser was not run here: the live PVs are byte-identical to the archived ones, so the archive replay results apply.
