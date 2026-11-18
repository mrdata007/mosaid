# V-03-email "Envoyer par email" composer, Aperçu (journey J12), Imprimer — gaps (plan Block 2 V9)

**No e-mail is ever sent.** "Envoyer par email" stays a stub (sending needs Ali's OK and a mail service): the pilot
build does not draw it; in the replica build it opens the composer **as a preview**, filled from the record (subject,
the reference's template text with the number and the server's total, the PDF as the attachment card), with
**Envoyer** and **Enregistrer le modèle** inert. The attachment card opens the server's PDF (made on click).

**Aperçu** = the document as the customer would see it, **inside the app only** (`/a/ventes/<action>/<id>/apercu`,
signed in, no public link, no token): the record's lines and server totals, the server's mark on a draft
(`DRAFT_MARK` "BROUILLON — sans valeur", no number) or a cancelled document (`ANNULÉ`), Télécharger / Imprimer
(the server PDF, made on click only: a quote PDF is a new file each time). J12 was never captured: the page is
Mosaid's own layout (no gate 1 / 2; gate 3 baselines `e2e/__screenshots__/ventes-apercu.spec.ts`). The PDF itself
is not embedded in the page: the CSP (`frame-ancestors 'none'`, `default-src 'self'`, no `blob:` frames) forbids
framing `/v1/files`; changing it is a security decision for the lead.

**Imprimer** (record gear, V-03-gear) = the server PDF (`quote` / `order` kind) in a tab opened inside the click.
Before V9 the PDF hung on "Aperçu".

Gate 2 (`npm run e2e:replica`, 2026-11-18). Letters = accepted reasons of plan W-D4b §3.

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-03-dialog-envoyer-par-email | pass | 5.8 % | 11.8 % | whole: the form behind the backdrop (draft "Nouveau" vs the reference's numbered draft S00965 (a), systray (b)); title "Mosaid" vs "Odoo" (e) |

Geometry of the composer read from the JPEG (no metrics file): `--o-email-*` in `odoo-metrics.css`, marked
`provisional` — the cataloguer measures V-03-email later.

## Differences

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Dialog title | "Odoo" | "Mosaid" | (e) |
| Subject / attachment of a draft | "MON ATELIER Devis (Ref S00965)", "Devis - S00965.pdf" | "Atelier Démo Devis", "Devis - brouillon.pdf" | our drafts have no number until sent (server rule) |
| Destinataires tags input, Charger le modèle | live | inert | (c) no mail, no templates |
| Envoyer, Enregistrer le modèle | live | stubs (replica build only) | no e-mail before Ali's OK and a mail service |
| Cloud icon | filled | our outline drawing | (d) |
| Stacked "Modifier : <client>" dialog (customer without e-mail) | opens first | not drawn | (c) nothing is sent, so no e-mail address is asked |
| Pilot build | — | composer not reachable; Imprimer / Aperçu carry the PDF | plan |

## Missing ops (V9; route kinds, not registry ops — audit V9-5 … V9-7, plus batch)

| Element | Contract needed |
|---|---|
| "Envoyer la facture PRO FORMA" (V-03, V-03-devis, V-04) | route kind `proforma` in `PDF_DOCUMENT_KINDS`; same read rule as `quote` / `order` (sales.view); title "Facture pro forma", **no FA number, no number consumed**, a "sans valeur de facture" line, never the live-invoice footer; file id as `order` (hash of the content). Legal wording: accountant. |
| V-01-select / C-11 "Imprimer" on many rows | one combined PDF: `POST /v1/documents/:kind/batch { ids: uuid[] ≤ 50 }` -> `{ fileId, bytes }` (one file, documents in the given order, the same mark / number rules per document). One tab per row is eaten by popup blockers, so the web does not loop. |
| Sending ("Envoyer", "Envoyer & Imprimer") | a mail service + an op `documents.send { kind, id, to[], subject, body }` (sales.manage, writes the chatter) — needs Ali's OK first. |
| Customer portal (public Aperçu, Accepter et signer, Refuser) | a token table + a public route (REVIEW STOP, its own plan). Accepter / Refuser are drawn inert on the preview of a sent quote in the replica build only. |
| A-01 / A-03 Imprimer (Achats), C-11 "Arrêter la présente facture à la somme de" | route kinds `purchase_order` / `rfq`; amount-in-words helper in `api/src/pdf` (audit V9-6, V9-7: Achats / Comptabilité steps). |
