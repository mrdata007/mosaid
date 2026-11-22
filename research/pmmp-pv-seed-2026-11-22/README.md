# PMMP award PV archive — 100 consultations (2026-11-22)

Official "extrait de PV" documents from marchespublics.gov.ma, fetched on 2026-11-22 from a Moroccan
connection (Ali's computer), for the PV history / priors seed of `codex/marches-pv-costing` (PR #4).
Public pages only. No login, no credentials, nothing from any Mosaid server. **Not for merge into main.**

## What is here

| File | Content |
| --- | --- |
| `manifest.jsonl` | One line per consultation: `org`, `ref`, `consultationUrl`, `listPage`, `fetchedAt`, `detailSha256` (the consultation page), `files[]` (`url`, `idAvis`, `kind`, `bytes`, `sha256`, `file`) |
| `files/<sha256>.html` | The public consultation detail page, raw bytes as served (100) |
| `files/<sha256>.pdf\|.docx\|.doc` | The PV extract, raw bytes as served (95 PDF, 4 DOCX, 1 DOC) |
| `keys.txt` | The 100 `org:ref:listPage` keys |
| `fetch.py` | The script that fetched them (stdlib only) |

Sample: search "Annonce d'extrait de PV" (95,858 results on 2026-11-22), 50 results/page.
Page 1 = the 50 newest (Nov 2026); page 300 = 50 from earlier in 2026. Every file's name is its SHA-256.

## What the real portal looks like (differs from the importer's assumptions)

1. **The PV link is not labelled "extrait … PV".** On the consultation page
   (`page=entreprise.EntrepriseDetailsConsultation&refConsultation=…&orgAcronyme=…`) the extract is under
   *Téléchargement › Avis de publicité* as **"Fichier joint - Avis complémentaire en ligne"**, URL
   `page=entreprise.EntrepriseDownloadAvisJAL&refConsultation=…&orgAcronyme=…&idAvis=<n>`.
   `harvestPv`'s `exhibitLabel` regex in `api/src/notices/pv.ts` will not match it. The page also carries a
   second `EntrepriseDownloadAvisJAL` link with an **empty `idAvis`** that returns an HTML page, not a document. Skip it.
2. **The PDFs are mostly scans** (an image per page, no text layer; `pdftotext` returns nothing), so the
   bid table needs OCR (French; some may be Arabic). Amounts appear as e.g. `32 359 096,32 Dhs TTC`.
3. **Some extracts are Word files** (`.docx` / old `.doc`), served as `application/octet-stream`.
   The importer only expects PDF or HTML.
4. The download response is `application/octet-stream` with a `Content-Disposition` filename. Detect the type by magic bytes.
5. No `EntrepriseSuiviConsultation` results page was needed: the detail page links the extract directly.
6. One request in 100 got a connection reset; a single retry worked.

## Not checked

- No file was OCR'd or parsed here. Whether each one has a full bid table (vs. an "infructueux" notice) is not verified.
- The detail pages may contain PRADO page state; they are kept byte-for-byte for parser tests.
