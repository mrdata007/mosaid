# Live check of 3 consultations (Moroccan connection, 2026-11-22)

Requested by Codex for PR #7. Fetched live from marchespublics.gov.ma (6 requests, 2 s apart, no login).

| Sector | Consultation | idAvis | HTTP | Bytes | Same SHA-256 as the archive in `research/pmmp-pv-seed-2026-11-22` |
| --- | --- | --- | --- | --- | --- |
| Travaux | o8p / 991985 | 509885 | 200 | 416,074 (PDF) | yes |
| Fournitures | o8p / 1064010 | 542745 | 200 | 385,147 (PDF) | yes |
| Services | p8x / 991996 | 509891 | 200 | 227,460 (PDF) | yes |

`manifest.jsonl` has the URLs, fetch time, HTTP status and SHA-256 of each page and PV; `files/` has the raw bytes.
The parser was not run here: the live PVs are byte-identical to the archived ones, so the archive replay results apply.

## Reproduce the three checks

From the research checkout, use Python 3.10 or newer to verify the saved receipts and raw bytes offline.

```sh
checks=research/pmmp-pv-live-three-2026-11-22
python "$checks/pmmp-live-three.py" --archive "$checks" --output pmmp-results --hash-only
```

To check the winners, amounts, bidder counts and Article 44 results as well, omit `--hash-only`. Use a Python 3.12 environment with the procurement service installed from `services/procurement-intelligence` at `00c5634d`, and Tesseract with its French and Arabic language packs. The Services PV publishes a reference of 227,640.00 MAD. The Travaux PV supplies the estimate for an independent calculation of 3,857,573.25 MAD. [Parser used for the replay](https://github.com/mrdata007/mosaid/tree/00c5634db9457457e515b875a43ae8d8e9a4a12d/services/procurement-intelligence)

For a fresh capture from a Moroccan connection, omit `--archive` and choose a new output directory. The runner invokes the original collector for the three consultation keys with a two-second interval. It saves the raw pages, PDFs and fetch manifest under `capture/`. Both modes write `result.json` and exit with an error if a check fails. Each HTML page is verified against its own fetch receipt because PRADO page state can change between visits.
