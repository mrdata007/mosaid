# M-MP-00 Marchés publics (W10a, win half) — gaps

No Odoo reference: our own M- ids, gate 3 baselines only (`e2e/__screenshots__/marches.spec.ts`: M-MP-01 board, M-MP-02 list, M-MP-10 form, desktop + phone).

## Missing ops / fields (server)

| # | What the screen needs | Today | Effect |
|---|---|---|---|
| 1 | Amounts in words (acte d'engagement) | no op | The bordereau shows figures only (Ali's open point (a)). |
| 2 | "An approval of an older revision existed" (`checkState: 'superseded'` or `lastApprovedRev`) on `tenders.get` and `guarantees.get` | `none` after an edit | "Vérification à refaire" (rule 8) cannot be told apart from "never asked": the sentence says both. |
| 3 | `activityState`, `submittedLateEntry`, `siteVisitLocal` on `tenders.list` rows | absent | No activity clock and no late-filing mark on the card (the form shows the mark); no site visit on the card. |
| 4 | `submittedAtLocal` (Casablanca text of the filing time) on `tenders.get` | instant only | The Résultat tab shows the filed revision, not the time (the web never converts). |
| 5 | Drive link to a `tender` / `guarantee` record | `app._drive_check_link` (0064) refuses both | The portal receipt goes into the tender's folder unlinked; "Documents" opens the folder. |
| 6 | `drive_documents.list` filter by doc type | group-by only | The attach dialog uses `groupBy: doc_type` + `groupKey`. |
| 7 | `tenders.pdf` (MP1b) | not merged | No "Imprimer le bordereau" button yet. |

## W10b (built 2026-11-18): gaps

Screens: M-MP-12 (the Checker's review in Vérification: tender bid, caution, qualification), M-MP-40 cautions list / board / form with "Argent bloqué en banque", M-MP-03 Échéances, Pièces à renouveler, M-MP-90 Configuration. Gate 3 baselines: `marches.spec.ts` mp-40-list, mp-40-form, mp-03-echeances, mp-pieces, mp-90-config; `verification.spec.ts` mp-12-tender-check, mp-12-caution-check (desktop + phone).

| # | What the screen needs | Today | Effect |
|---|---|---|---|
| 8 | The snapshot the Checker approves (`text_checks.snapshot` of a `tender_bid` / `guarantee`) in `checks.get` | not sent | The review shows the bid / caution AS IT IS NOW and compares the revision asked (`subjectRev`) with the current one (`bidRev` / `rev`); a different revision blocks Approuver. Not "field X changed from A to B". |
| 9 | `rev` on `company_qualifications.list` rows | absent | A qualification check cannot tell "changed since asked"; the row as it is now is shown. |
| 10 | Bank paper picker on the caution form (`guarantees.save documentId`) | the op takes it; no picker built | The caution's bank paper is attached through Documents; the Checker sees "Aucun papier joint" or an "Ouvrir dans Documents" link. Kept simple (decision 19). |
| 11 | `guarantees.list` `checkState` per row | absent | The list / board show the status, not the check state (the form shows it). |
| 12 | Note on `guarantees.mark_called` | the op takes one | "Saisie par l'acheteur" is a confirm without a note. |
| 13 | Create a caution other than the prepared provisoire (définitive, retenue: MP3a) | `guarantees.save` = provisoire only | No "Nouveau" on Cautions. |
| 14 | Échéances first month | browser month (`?m=YYYY-MM` in the URL) | Only picks the range asked; days and hours are the server's text. |
| 15 | Pièces à renouveler colours | red = expired, orange = 30 days or less, green = later (web rule on the server's `daysLeft`) | Thresholds to confirm with Ali if he wants others. |

## Tests not run on the phone frame

- "A drop on Déposé goes back" (`marches.spec.ts`) runs on the desktop frame only: on the 390 px phone frame the board shows about one column at a time (horizontal scroll) and the frame is touch-only, so the Étude card and the Déposé column are never on screen together and a pointer drag between them cannot be played. The rule itself (`dropRefusal`) is covered by vitest at any size.

## Not yet (W10c)

Avis publiés (M-MP-05 / 06, after MI1).
