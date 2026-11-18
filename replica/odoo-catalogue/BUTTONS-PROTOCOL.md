# Buttons that change data — safety protocol and exact list

Supervisor: Fable (delegated by Ali, 2026-11-17: "do it … DO NOT BREAK ANYTHING"). Runner: one Opus agent, one browser tab at a time.
Goal: document what each data-changing button of **Ventes** and **Comptabilité** does (dialog, fields, buttons, toast, new state, new buttons, chatter line) without writing anything in Ali's live company.

Two places, two rule sets. **When in doubt, the stricter one applies and the button goes to the trial.**

| | REAL `mon-atelier1.odoo.com` (Odoo 17.0, Ali's live company) | TRIAL `mosaid-test-2.odoo.com` (throwaway, newer Odoo) |
|---|---|---|
| Allowed | look; open the dialogs of list A; close them without confirming | click the buttons of lists B and C **on records the agent created itself** |
| Never | any click of lists B, C, D; any typing into a record | list D; anything on a record the agent did not create |

## 0. Rules for both accounts

1. **Read the host in the address bar before every click that is not plain navigation.** Write it in the log line. If it is not the host you expect, stop.
2. **The two accounts are never open in the same phase.** Phase 1 = real account only (list A). Close that tab. Phase 2 = trial only. Never go back to the real account in the same run.
3. Never sign in, never type a password, never accept terms. Session expired or a login page = stop and report.
4. Never touch other tabs, browser settings, downloads, or files on the PC. A button that opens the Windows file picker is not clicked (list D).
5. Close dialogs only with **Annuler**, **Ignorer**, **Fermer** or the **×**. Never press Enter inside a dialog (Enter = the primary button). No keyboard shortcuts (no Alt keys, no Ctrl+S, no Ctrl+K actions).
6. One try per button. If the result is not what this file says to expect, stop that item and write what happened; do not experiment.
7. A confirmation box ("Êtes-vous sûr…", "Confirmation") in the real account: screenshot, then **Annuler**.
8. Notes hold no customer names, amounts, phone numbers, addresses or bank details. Screenshots go to `replica/screens/buttons/` (git-ignored).

## 1. REAL account — what may be done

### 1.1 Before and after every list-A click (the "nothing changed" check)

Before: note the record's URL id, the statusbar state, the text of the newest chatter line, the smart-button counts, and that the form shows **no unsaved mark** (no ☁ / ↺ icons next to the breadcrumb).
After closing the dialog: the same five things must be identical, and the list's pager total (`1-80 / N`) must be the same as before the session.
**If anything differs: STOP the whole run.** Do not try to undo it (an undo is a second write). Write an `INCIDENT` block at the top of the output file: time, record id (id only), button, what changed. The lead tells Ali in the morning.

### 1.2 Auto-save

Odoo 17 saves a changed form by itself when you leave it (menu, breadcrumb, pager, closing the tab, clicking a header button). So in the real account:
- **Never type, paste, pick a value, tick a box, drag anything or clear a field in a record, a line, a list cell or a settings page.** Not even to "try and discard".
- If the unsaved mark ever appears: click **↺ Ignorer les changements** first, check the mark is gone, then stop and report. Never click ☁, never navigate away with the mark showing.
- "Nouveau" may be opened to look at the empty form (already catalogued); leave it with ↺ / the breadcrumb only while it is untouched.
- Inside a list-A dialog you may **not** type either. Look, screenshot, open its dropdowns to read the options (without choosing one), close.

### 1.3 List A — may be opened in the real account, then closed without confirming

Only on a record whose state fits (given beside it). Each opens a temporary dialog; nothing is created until its primary button is pressed — **which is never pressed here**.

| # | Where | Button | Expect | Close with | Never press |
|---|---|---|---|---|---|
| A1 | Ventes › order in state *Bon de commande* that still shows the button | **Créer une facture** | dialog "Créer les factures" (17.0 wording), radio choices | Annuler | Créer une facture brouillon |
| ~~A2~~ | — | ~~Envoyer la facture PRO FORMA~~ | **removed 2026-11-18 → trial only** (see §1.3b) | — | — |
| ~~A3~~ | — | ~~Envoyer par email~~ and **every button that opens an e-mail composer** | **removed 2026-11-18 → trial only** (see §1.3b) | — | — |
| A4 | Ventes › Produits › product form | **Imprimer les étiquettes** | dialog to choose label format and quantity | Ignorer / Annuler | Confirmer / Imprimer |
| A5 | Any list or form | **Imprimer ▸**, **Actions ▸**, **⚙ gear** — open the dropdown and read its items | a dropdown | click outside | **any item in it** |
| A6 | Any form | activity clock in a list row, followers icon | popover / dropdown (read) | click outside | Planifier, Ajouter des abonnés, ×, pencil |
| A7 | Comptabilité dashboard | card **⋮** menu | dropdown (already catalogued) | click outside | any item that is not a plain list link |

Not in list A on purpose (they look harmless but write, cost, or are money): **Aperçu** (creates a share token on the record), **Partager**, **Générer un lien de paiement**, clicking a report inside *Imprimer* (stores a PDF on posted invoices), **Enregistrer un paiement**, **Avoir** (already captured once — not again), **Réapprovisionner**, **Dates de verrouillage**, **Rapprocher** actions, **Exporter**. All go to the trial.

### 1.3b Rulings after the phase-1 review (Fable, 2026-11-18)

Log checked against this protocol: every real-account click was a list-A button or a look-only "Nouveau" (§1.2), each followed by a close and a passed check; no list B, C or D label; the run stopped correctly at the trial's login page. Verdict: **phase 1 respected the protocol; no business record was created or changed; nothing was sent.**

1. **E-mail composers leave list A.** Opening one makes Odoo 17 render the PDF and store it as a temporary attachment (`res_model mail.compose.message`, `res_id 0`) before anything is pressed. That is a write. From now on *Envoyer la facture PRO FORMA*, *Envoyer par email*, *Envoyer & Imprimer* and any button whose dialog shows a pre-attached PDF are **list B in the real account** (trial only).
2. **The temporary attachment(s) already made are accepted and left alone.** One from A2 in this run; the earlier catalogue session that opened *Envoyer par email* (V-03-email, attachment card shown) very probably made one more. They are linked to no quote, visible on no record, and were not sent. Nobody deletes them by hand (an undo is a second write); Odoo's own clean-up is expected to remove them — **to be confirmed by one read-only count the next time a real-account session is authorised**, not assumed.
3. **Generic rule added: a dialog that already shows a generated file, number or reference when it opens has written something.** Close it, log it as an observation, do not open that kind again in the real account.
4. **Read-only database counts are allowed, and only these:** `search_count` (and `search_read` of `id`, `create_date`, `write_date`, `res_model` only) on the session already open, to prove nothing changed. No other method call, ever, in the real account. (The phase-1 count was outside the written protocol; it is accepted after the fact because it reads only.)
5. **The check must read a loaded page:** wait until the chatter shows its messages before the "before" read (A4's first read saw 0 messages because it was early).
6. **The click log is written at the time of each click**, not rebuilt afterwards (phase-1 times marked ≈ were rebuilt). In phase 2 a line without a clock time is a protocol fault.
7. **No more "Nouveau" on accounting documents in the real account** (it was within §1.2 and discarded cleanly, but a new accounting form is dirty from the first moment; the look is captured, there is nothing more to gain).
8. **Phase 1 is closed.** The real account is not opened again for this job. Everything left is phase 2 (trial), which waits for Ali to sign in to `mosaid-test-2` himself.

**For Ali (a note, not an incident):** nothing in your company was changed or sent. Looking at the "send pro-forma" window made your ERP keep one hidden temporary PDF of one quote (probably two, counting yesterday's look at "send by e-mail"); it is attached to nothing and the ERP clears such files by itself. We stopped opening those windows in your real account.

### 1.4 Lists B, C — FORBIDDEN in the real account (they act on click or are money)

- **B, document workflow:** Confirmer · Annuler (the record button) · Mettre en devis · Remettre en brouillon · Valider · Comptabiliser · Comptabiliser toutes les écritures · Enregistrer un paiement · Créer le paiement · Avoir / Extourner · Annuler le lettrage · Rapprocher / Valider (bank) · Envoyer & Imprimer · Envoyer · Marquer comme envoyé · Verrouiller / Déverrouiller · Réapprovisionner · Numériser le document · Transformer en facture / note de crédit · Aperçu · Partager · Générer un lien de paiement · clicking a statusbar step · Dates de verrouillage.
- **C, record and screen edits:** Enregistrer (☁) · Dupliquer · Supprimer · Archiver / Désarchiver · star / favori · colour swatches · kanban drag and drop · row drag handle · any inline list edit (Étiquettes, objectif de facturation…) · boolean toggles in lists · kanban quick create · Publier (note) · Planifier / Marquer comme fait (activity) · Suivre / Se désabonner · add or remove a follower · Favoris › Enregistrer la recherche · any Paramètres tick or Enregistrer · Mode sombre · Présences "Arrivée" / "Départ" · Importer des enregistrements.

### 1.5 Unknown buttons

A button, link-button, icon or menu item that is **not named in list A** is forbidden in the real account, whatever it looks like. Write its label and where it is under "Not clicked (unknown)" and try it in the trial.

## 2. TRIAL account — what may be done

Version: read it once (Paramètres, bottom of the page, or the user menu) and **write the Odoo version on every screen entry**. The trial is a newer Odoo than Ali's 17.0: its results document *behaviour* (states, dialogs, toasts, wording); the pixel reference stays the real account's 17.0 screens. Mark every difference from 17.0 that you can see.

1. **Only records the agent created in this trial**, all named with the prefix `ZZ-TEST` (customer `ZZ-TEST Client 1`, product `ZZ-TEST Produit 1`, …). Demo customers get **no e-mail address and no phone**. Keep a table of every record created (type, name, id) at the top of the output file. Do not edit the company, the admin user, or anything the sign-up created.
2. Lists B and C may be clicked on those records, one button at a time: screenshot before, click, screenshot of the dialog / toast / new state, note new buttons, statusbar, smart buttons and the chatter tracking line.
3. **E-mail: nothing is sent tonight.** Open the composer, document it, close with ×. To reach the "sent" states use the paths that send nothing: *Marquer comme envoyé* (Actions menu) for a quote; on an invoice's send dialog untick **E-mail** and keep only print / download if the version offers it. If no such path exists, write "state not reached (needs a sent e-mail)" — Ali decides in the morning. (The brief allows sending to the trial's own user; the supervisor keeps it off without Ali present, since sending e-mail is one of his reserved decisions.)
4. Typing is allowed only in `ZZ-TEST` records and in dialogs opened from them; amounts are small round numbers (100, 250).

### List D — FORBIDDEN in both accounts, always

- Anything with a card, IBAN, bank login or payment page: **Connecter la banque**, Synchronisation en ligne, Fournisseurs de paiement **Installer / Activer**, "Payer maintenant" on a portal page, the upgrade / subscription badge and "Acheter", any "Acheter des crédits" (SMS, courrier postal, numérisation) and anything that would spend such credits (*Envoyer par la poste*, *Numériser le document* in the trial too).
- Sending to the outside: an e-mail to any address, SMS, WhatsApp, e-signature requests, electronic invoicing to an authority or network.
- People and access: inviting or creating users, changing a password, e-mail or 2-step setting, API keys, connecting Google / Outlook / any outside account.
- Platform: Studio, installing or uninstalling apps (in the trial: only if a scope button cannot exist without the app, one app, noted), deleting or duplicating the database, changing the company's legal or fiscal settings in the real account, softphone.
- The Windows file picker: Charger, Importer un fichier, the paperclip, "Télécharger" buttons that open it.
- Mass actions on a selection of more than the agent's own `ZZ-TEST` rows.

## 3. Scope — the exact list (from the "not opened / not clicked" notes)

**Ventes** (`ventes.md` lines 62–64 and the notes at V-01, V-03, V-06, V-10, V-23, V-26):

| Item | Real | Trial |
|---|---|---|
| Créer une facture (wizard) | A1 open + Annuler | run it: draft invoice from a `ZZ-TEST` order, each invoice-type choice |
| Envoyer la facture PRO FORMA | done once (A2, before its removal) — **not again** | composer only, nothing sent |
| Imprimer les étiquettes | A4 open + close | run it |
| Imprimer ▸ items (quote / order PDF) | A5 dropdown only | click each item, note the file name pattern |
| Aperçu (portal preview) | no | yes, on a `ZZ-TEST` quote: page, Accepter & signer dialog (do not sign with a real name: `ZZ TEST`), Refuser, feedback box; never a payment button |
| Confirmer · Annuler · Mettre en devis · Verrouiller | no | yes: every state and the Annuler confirmation dialog |
| Réapprovisionner | no | yes if the product is storable; dialog fields, then Annuler; confirm once on `ZZ-TEST Produit` and note what is created |
| Star (favori), colour swatches (équipes), étiquettes inline edit, objectif de facturation inline edit | no | yes |
| Dupliquer · Archiver · Supprimer (gear) · Partager | no | yes, on `ZZ-TEST` records (note each confirmation dialog) |
| Favoris › Enregistrer la recherche (Partagé / default tick) | no | yes |
| Record forms not opened (équipe, mode d'expédition, étiquette, catégorie, UdM category, variant) | open and look only (no typing) | create one `ZZ-TEST` of each to see save, validation errors and required-field marks |
| Fournisseurs de paiement **Installer** | no | **no (list D)** — card only |
| Mode sombre, Présences "Arrivée" | no | yes (switch back after) |
| Studio, upgrade badge, softphone, paperclip | no | no (list D) |

**Comptabilité** (`comptabilite.md` lines 64–78, 92, 187, 198, 288):

| Item | Real | Trial |
|---|---|---|
| Enregistrer un paiement | no | yes on a `ZZ-TEST` posted invoice: dialog fields, partial amount, full amount, resulting ribbon / payment state / chatter line |
| Confirmer · Remettre en brouillon · Annuler (invoice, bill) | no | yes, every state |
| Avoir → Extourner / Extourner et créer une facture | no (dialog already captured) | yes |
| Envoyer & Imprimer | no | dialog only; print-only path if offered; nothing e-mailed |
| Aperçu (invoice portal) | no | yes; never "Payer" |
| Annuler le lettrage (payment info popover) | no | yes |
| Créer manuellement (bill), Nouvelle transaction (bank), Pièce comptable (misc.) | open the empty form and look only (no typing) | create `ZZ-TEST` ones, post them |
| Comptabiliser toutes les écritures | no | yes, when only `ZZ-TEST` drafts exist |
| Rapprocher | no | yes with a hand-made `ZZ-TEST` transaction: match, validate, undo |
| Dates de verrouillage | no | open, document, **Annuler**; set once then clear and note the dialogs |
| Gear: Dupliquer · Supprimer · Transformer en facture / note de crédit · Générer un lien de paiement · Partager | no | yes, except following a payment link to any pay page |
| Charger, Importer un fichier (file pickers), Connecter la banque, Numériser le document | no | **no (list D)** |

## 4. Output and review

- Files: `replica/odoo-catalogue/buttons-ventes.md`, `buttons-comptabilite.md`. One entry per button: `account (real / trial) · Odoo version · screen id · record state before · button · what appeared (title, fields, buttons, toast text and colour) · state after · new buttons / smart buttons · chatter line · how it was closed · "nothing changed" check: pass / n-a`.
- First section of each file: `INCIDENT` (or "none"), the list of `ZZ-TEST` records created, the list "Not clicked (unknown)".
- A click log `replica/odoo-catalogue/buttons-log.md`: one line per non-navigation click — time, host, screen id, button label, result. This is what the supervisor checks against this protocol: every real-account line must be a list-A button followed by a close and a passed check; every trial line must be on a `ZZ-TEST` record; no list-D label anywhere.
- Stop conditions (stop the whole run, report): any `INCIDENT`; a login page; a payment or card page; the host is not one of the two; the same unexpected result twice.
