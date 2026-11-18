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

## Not in W10a (W10b / W10c)

Check view M-MP-12, caution form / board / check request, Échéances, Configuration (templates, qualifications), Pièces à renouveler, Avis publiés. The e2e sets the caution up and plays the Checker through the server.
