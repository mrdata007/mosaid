# Ventes — buttons that change data

Protocol: `BUTTONS-PROTOCOL.md`. Click log: `buttons-log.md`. Screens: `replica/screens/buttons/` (git-ignored).
Run 2026-11-18 00:02–00:12 (PC clock).

## INCIDENT

None. Every list-A click was followed by a close and a passed "nothing changed" check (§1.1). A read-only
database count at the end of phase 1 found no sale order, invoice, product, partner, payment, message or e-mail
created or changed since the run started.

**Observation for the lead (not an incident under §1.1, but a write Ali should know about):** opening
**Envoyer la facture PRO FORMA** (A2) makes Odoo render the PDF straight away and store it as **one `ir.attachment`**
(`res_model = mail.compose.message`, `res_id = 0`, created 00:05:04). It is not linked to the quote and nothing was sent.
Odoo's composer clean-up job removes lost attachments like this by itself. It was not deleted by hand (an undo is a second
write). **Envoyer par email** (A3) and any other composer that pre-attaches a PDF will do the same. If the lead
wants zero writes, A2 and A3 should come out of list A.

## ZZ-TEST records created

None. Phase 2 (trial) did not start: `mosaid-test-2.odoo.com` shows its login page (signed out), and
the protocol forbids signing in.

## Not clicked (unknown)

None met. These buttons were seen and left alone because they are not in list A (lists B/C, for the trial): Confirmer, Aperçu,
Annuler (record), Réapprovisionner, and the gear items Dupliquer, Supprimer, Saisie des revenus courus, Générer un lien de paiement,
Marquer le devis comme Envoyé, Partager.

---

## Entries

### V-03 · Créer une facture (A1)
`real · Odoo 17.0 · V-03 · state Bon de commande (to invoice) · Créer une facture` — shot `R-A1-creer-facture-dialog.jpg`
- Opens a dialog titled **Créer les factures** (the protocol expected "Créer une/des facture(s)").
  Dialog 980×263 at x 150, white, r 4px. Header p 16px, title 16.8/500/25.2 `#111827`, × on the right.
- One field: label **Créer une facture** with a `?` tooltip, then radio items (21px high, p-left 21px):
  **Facture normale** (selected by default) · **Acompte (pourcentage)** · **Acompte (montant fixe)**.
  The acompte options show amount fields when chosen. They were not chosen here, because picking a value is forbidden in the real account.
- Footer p 15.5px: **Créer une facture brouillon** (primary, 192×32, white on `#714b67`, r 4px, 14/500) · **Annuler**.
  The protocol's "Créer et afficher" button **does not exist** here in 17.0. There are only these two buttons.
- Closed with **Annuler**. State after: unchanged. No new chatter line. Check: **pass**.

### V-03-devis · Envoyer la facture PRO FORMA (A2)
`real · Odoo 17.0 · V-03-devis · state Devis · Envoyer la facture PRO FORMA` — shots `R-A2-proforma-composer.jpg`, `R-A2-proforma-stacked-partner-box.jpg`
- Opens the mail composer with dialog title **Odoo** (same composer as V-03-email):
  **Destinataires** "Abonnés au document et" + a tags input with placeholder **Ajouter des contacts à prévenir…**;
  **Sujet** `<COMPANY> Pro forma (Ref <quote n°>)`; HTML body: "Bonjour," / "Votre facture pro forma pour devis **<n°>**
  d'un montant de **<amount>** est disponible." / "N'hésitez pas à nous contacter si vous avez la moindre question." / "--" / signature.
- Attachment card: PDF icon, **Devis - <n°>.pdf**, "PDF", green ✓. On hover a dark × appears to remove it (not clicked).
  Button **📎 Pièces jointes** opens the file picker (list D, not clicked).
- Footer: **Envoyer** (primary) · **Ignorer** · **☁ Enregistrer le modèle**. A toast "En cours de chargement…" shows at the bottom right
  for about 2 s while the PDF renders.
- About 2 s later a **stacked dialog** opens on top: **Modifier : <client>**. It shows the name in large text, the fields **Email** ·
  **Téléphone** · **Mobile** (empty) and an image placeholder (camera +) on the right. Footer: **Enregistrer & Fermer** ·
  **Enregistrer & Créer** · **Ignorer**. It appears because the customer has no e-mail. Closed with **Ignorer**; the composer stays open.
- Composer closed with **×**. Nothing sent. State after: Devis (unchanged). Check: **pass**. See the Observation above (1 attachment).

### V-03 · Envoyer par email (A3)
Not opened again. It is already catalogued (V-03-email), and opening it would create the same PDF attachment as A2.

### V-03-devis · ⚙ gear and Imprimer ▸ (A5)
`real · Odoo 17.0 · V-03-devis · state Devis · gear` — shot `R-A5-order-gear-imprimer-submenu.jpg`
- Gear dropdown (tooltip **Actions**): **🖶 Imprimer ▸** · separator · **Dupliquer** · **Supprimer** · separator ·
  **Saisie des revenus courus** · **Générer un lien de paiement** · **Marquer le devis comme Envoyé** · **Partager**.
- The Imprimer submenu opens on hover, to the right: **Devis / Commande** · **Facture pro forma** · **Feuilles de temps** ·
  **Devis / Commande** (a second report with the same name) · **Bon de commande Rapport**.
- No item clicked. Closed by clicking empty control-panel space. Check: **pass**.
- "Marquer le devis comme Envoyé" is the path to the *Envoyé* state that sends no e-mail. The protocol needs it in the trial.

### V-11 · Imprimer les étiquettes (A4)
`real · Odoo 17.0 · V-11 · product form · Imprimer les étiquettes` — shot `R-A4-imprimer-etiquettes-dialog.jpg`
- Dialog **Choisir le modèle d'étiquettes**. Left side: **Quantité** (number input, value 1, focused and selected when the dialog opens);
  **Format** radio items: **Dymo** · **2 x 7 avec le prix** (default) · **4 x 7 avec le prix** · **4 x 12** · **4 x 12 avec le prix** ·
  **Étiquettes ZPL** · **Étiquettes ZPL avec prix**. Right side: label **Contenu supplémentaire** (empty field).
- Footer: **Confirmer** (primary) · **Ignorer**. A hidden **Ok** button is also in the page code.
- Closed with **Ignorer**. Check: **pass** (see the log note: the chatter was still loading when the "before" values were read).

### V-10/V-11 · Réapprovisionner
Not clicked in the real account (list B). The trial was not reached.

---

## Trial items not done (phase 2 blocked by the login page)

Every Ventes trial row of protocol §3 is still open:
- Créer une facture, run once per invoice type.
- PRO FORMA composer in the trial.
- Imprimer les étiquettes, run.
- Imprimer ▸ items and their file names.
- Aperçu / portal (Accepter & signer, Refuser).
- Confirmer · Annuler · Mettre en devis · Verrouiller.
- Réapprovisionner.
- Star, colour swatches, inline étiquettes, objectif de facturation.
- Dupliquer · Archiver · Supprimer · Partager.
- Favoris › Enregistrer la recherche.
- The config record forms (équipe, mode d'expédition, étiquette, catégorie, UdM category, variant).
- Mode sombre, Présences "Arrivée".

**Needs:** Ali signs in to `mosaid-test-2.odoo.com` in Chrome (or says which trial to use), then phase 2 is run again.
