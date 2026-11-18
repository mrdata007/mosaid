# M-CH-00 Vérification (Checker) — Mosaid only

No Odoo reference: gates 1 and 2 do not apply (no `.json` spec, no reference image). Gate 3 only: our own
baselines with invented data, `e2e/verification.spec.ts` (`e2e/__screenshots__/verification.spec.ts/`).
The screens use the Odoo look of the app (control panel, `o-list` table, `o-sheet` form sheet, `o-statusbar`,
`o-form-banner`, `o-badge` with the Mosaid status shapes).

| Id | Screen | Route | Ops | Baseline |
|---|---|---|---|---|
| M-CH-01 | À vérifier: waiting checks, oldest first; filters Type / Âge / Demandé par (in the URL) | `/a/verification/attente` | `checks.waiting` | `verification-list` |
| M-CH-02 | Review: vendor bill without a file (asked vs now, lines, "Sans pièce", contentChanged) | `?c=<checkId>` | `checks.get` (+ the waiting row = what was asked) | `verification-bill`, `verification-reject-dialog`, `verification-self-refused` |
| M-CH-03 | Review: worker identity (name, CIN, CNSS asked vs now; face; ID photo closed) | `?c=<checkId>` | `checks.get`, `workers.identity_check` | `verification-worker` |
| M-CH-04 | Review: customer / supplier card (ICE 15 digits, RC, IF, address), first invoice of a customer | `?c=<checkId>` | `customers.get`, `suppliers.get`, `invoices.get` | (unit tests) |
| M-CH-05 | Review: a subject type this version does not know ("Type non pris en charge"), company legal details (not readable yet) | `?c=<checkId>` | `checks.get` (subjectType read as any text) | `verification-unknown` |
| M-CH-06 | Approuver / Refuser (reason required, 500 max); refusals in French (self-approval 403, already decided, network = same decision again) | — | `checks.decide` | (in M-CH-02) |
| M-CH-07 | Historique: the checks decided from this tab, read again, read only | `/a/verification/historique` | `checks.get` | — |
| M-CH-08 | Systray counter (text.check only) | navbar | `checks.waiting` | in `verification-list` |

## Gaps (missing ops / fields; nothing drawn as a stub)

- **No list of decided checks** (`checks.history` or a `status` filter on `checks.waiting`): Historique shows only
  the decisions taken from this tab since it was opened (kept in memory, 50 at most; browser storage is for
  screen preferences only).
- **Bill file preview**: `checks.get.bill` has `fileAttached` but no file id, and the Checker has no read right on
  the file: a file attached after the request is said in words, no "open in a new tab" link.
- **Worker ID photo**: closed until the RH-folder fix (verdict C2a §8: one photo through the waiting check). The
  face loads from `/v1/files/<id>` of `facePhotoPath` (empty box if the server refuses it).
- **Partner snapshot**: `checks.get` gives no snapshot for customer / supplier / invoice checks: the card is shown as
  it is now ("Vous voyez la fiche telle qu'elle est maintenant").
- **RC (registre de commerce)**: no field in the database (`PartnerLegal` has ICE and taxId = IF only).
- **company_legal**: no read op for the company's legal details: nothing to decide on this screen.
- **The reason of a refusal** is sent (`note`) but `checks.get` does not return it: not shown in Historique.
- The replica build does not show the tile on the home grid (the catalogue's 33 tiles only); direct links work.
