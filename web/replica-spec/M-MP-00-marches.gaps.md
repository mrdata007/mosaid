# M-MP-00 Marchés publics (W10a, win half) — gaps

No Odoo reference: our own M- ids, gate 3 baselines only (`e2e/__screenshots__/marches.spec.ts`: M-MP-01 board, M-MP-02 list, M-MP-10 form, desktop + phone).

## Missing ops / fields (server)

| # | What the screen needs | Today | Effect |
|---|---|---|---|
| 1 | Amounts in words (acte d'engagement) | **served (MP1b, 0103)**: printed by the server on the bordereau PDF | The web shows no words of its own; they are on "Imprimer le bordereau". |
| 2 | "An approval of an older revision existed" on `tenders.get` and `guarantees.get` | **served (0103 `checkRedo`)** | Résumé "Vérification à refaire (modifiée depuis l'approbation)" vs "Pas encore demandée"; the "prêt à déposer ?" list and the tender / caution banners say "à refaire" (the cautions line only when every caution still to check is one; mixed = "pas encore vérifiée"). |
| 3 | `activityState`, `submittedLateEntry`, `siteVisitLocal` on `tenders.list` rows | **served (0103)** | Card: activity clock, "Visite" (server text), orange "Dépôt saisi en retard". List: Activités column; stage badge "Déposé (saisi en retard)"; Visite des lieux and Dépôt tardif as optional columns (hidden by default). |
| 4 | `submittedAtLocal` on `tenders.get` | **served (0103)** | Résultat "Déposée le" = the server's text re-written for the eye (no conversion), plus the receipt link. |
| 5 | Drive link to a `tender` / `guarantee` record | **served (0103 `_drive_check_link`)** | The portal receipt (late filing: required; filing in time: optional, only with drive.upload) is created in the tender's folder LINKED to the tender. The caution's bank paper: see #10. |
| 6 | `drive_documents.list` filter by doc type | group-by only (not in MP1b) | The attach dialog uses `groupBy: doc_type` + `groupKey`. |
| 7 | `tenders.pdf` (MP1b) | **served**: `POST /v1/documents/tender/:id/pdf` | "Imprimer le bordereau" on the tender form (every reader, tenders.view): the server's PDF in a new tab (read / print), like the other PDFs' Imprimer. No in-app Aperçu page (the bordereau has lots and per-rate VAT the shared preview does not draw). |

## W10b (built 2026-11-18): gaps

Screens: M-MP-12 (the Checker's review in Vérification: tender bid, caution, qualification), M-MP-40 cautions list / board / form with "Argent bloqué en banque", M-MP-03 Échéances, Pièces à renouveler, M-MP-90 Configuration. Gate 3 baselines: `marches.spec.ts` mp-40-list, mp-40-form, mp-03-echeances, mp-pieces, mp-90-config; `verification.spec.ts` mp-12-tender-check, mp-12-caution-check (desktop + phone).

| # | What the screen needs | Today | Effect |
|---|---|---|---|
| 8 | The snapshot the Checker approves (`text_checks.snapshot` of a `tender_bid` / `guarantee`) in `checks.get` | not sent | The review shows the bid / caution AS IT IS NOW and compares the revision asked (`subjectRev`) with the current one (`bidRev` / `rev`); a different revision blocks Approuver. Not "field X changed from A to B". |
| 9 | `rev` on `company_qualifications.list` rows | **served (0103)** | The qualification check compares the revision asked with the row's, like the bid and the caution. All three send `checks.decide expectedRev` = the check's `subjectRev`; a 409 `stale` says "Ce dossier a changé depuis l'ouverture — rechargez et vérifiez à nouveau.", locks the buttons (no Réessayer) and reads the check again. |
| 10 | Bank paper on the caution form (`guarantees.save documentId`) | **built (MP1b)**: upload only | "Joindre / Remplacer le papier de la banque" (tenders.manage + drive.upload, caution à constituer or active): the file goes into the tender's Drive folder linked to the caution, then `guarantees.save documentId`; "Papier de la banque" smart button opens it. Picking a document already in Drive is not offered (kept simple). A caution without a tender folder says so. |
| 11 | `guarantees.list` `checkState` per row | absent | The list / board show the status, not the check state (the form shows it). |
| 12 | Note on `guarantees.mark_called` | the op takes one | "Saisie par l'acheteur" is a confirm without a note. |
| 13 | Create a caution other than the prepared provisoire (définitive, retenue: MP3a) | `guarantees.save` = provisoire only | No "Nouveau" on Cautions. |
| 14 | Échéances first month | browser month (`?m=YYYY-MM` in the URL) | Only picks the range asked; days and hours are the server's text. |
| 15 | Pièces à renouveler colours | red = expired, orange = 30 days or less, green = later (web rule on the server's `daysLeft`) | Thresholds to confirm with Ali if he wants others. |

## Tests not run on the phone frame

- "A drop on Déposé goes back" (`marches.spec.ts`) runs on the desktop frame only: on the 390 px phone frame the board shows about one column at a time (horizontal scroll) and the frame is touch-only, so the Étude card and the Déposé column are never on screen together and a pointer drag between them cannot be played. The rule itself (`dropRefusal`) is covered by vitest at any size.

## Not yet (W10c)

Avis publiés (M-MP-05 / 06, after MI1).
