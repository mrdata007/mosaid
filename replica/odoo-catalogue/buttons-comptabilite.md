# Comptabilité — buttons that change data

Protocol: `BUTTONS-PROTOCOL.md`. Click log: `buttons-log.md`. Screens: `replica/screens/buttons/` (git-ignored).
Run 2026-11-18 00:02–00:12 (PC clock).

## INCIDENT

None. In the real account every check passed, and 0 account.move / account.payment records were created or changed since the run started.
See the attachment observation in `buttons-ventes.md` (it comes from Ventes A2, not from Comptabilité).

## ZZ-TEST records created

None. Phase 2 (trial) did not start: `mosaid-test-2.odoo.com` shows its login page, and the protocol forbids signing in.

## Not clicked (unknown)

None met. These were seen and left alone (lists B/C): Envoyer & Imprimer, Aperçu, Avoir, Remettre en brouillon, Publier, Confirmer,
Charger (file picker, list D), and the gear items Dupliquer · Supprimer · Générer un lien de paiement · Partager · Transformer en facture/note de crédit.

---

## Entries

### C-11 · ⚙ gear and Imprimer ▸ on a posted invoice (A5)
`real · Odoo 17.0 · C-11 · Comptabilisé / En paiement · gear` — shot `R-A5-invoice-gear-imprimer-submenu.jpg`
- Gear dropdown: **🖶 Imprimer ▸** · **Dupliquer** · **Supprimer** · **Générer un lien de paiement** · **Partager** ·
  **Transformer en facture/note de crédit**.
- Imprimer submenu (on hover): **Factures clients** · **Factures sans paiement** · **Feuilles de temps**.
- No item clicked. Closed on empty control-panel space. Check: **pass** (id, state, 7 chatter messages + newest hash, smart button "1 Bons de commande", no unsaved mark).

### C-30 · Pièces comptables › Nouveau (look only, §1.2): the "Pièce comptable (misc.)" scope row
`real · Odoo 17.0 · C-30-new · new record · Nouveau` — shot `R-C30-new-piece-comptable-form.jpg`
- Breadcrumb "Pièces comptables / **Pièce comptable brouillon MISC/<year>/<month>/0001**" + gear + ☁ + ↺. The unsaved mark
  shows at once on a new record. Header button **Publier** (primary). Statusbar **Brouillon › Comptabilisé**.
- The title is the proposed sequence name, in large editable text, with the cursor in it. Left: **Référence** and this database's custom fields
  (**Arréter la presente facture à la somme de**, **N° Commande**, **Bon Livraison N° :**). Right: **Date comptable** (today) ·
  **Journal** (Miscellaneous Operations).
- Tabs: **Écritures comptables** (columns Compte · Partenaire · Libellé · Distribution analytique · Débit · Crédit · Grilles de taxes,
  link **Ajouter une ligne**) · **Autres informations**.
- Left with **↺ Ignorer les changements**. Back on the list, the pager is unchanged and 0 moves were created. Check: **pass**.
- In this 17.0 the primary button on a draft misc. entry reads **Publier** (French wording), not "Comptabiliser".

### C-20/C-21 · Factures fournisseurs › Nouveau (look only): the "Créer manuellement (bill)" scope row
`real · Odoo 17.0 · C-21-new · new record · Nouveau` — shot `R-C21-new-vendor-bill-form.jpg`
- This is the same form as the dashboard's **Créer manuellement**. Breadcrumb "**Facture brouillon BILL/<year>/<month>/0001**" + gear + ☁ + ↺.
  Header button **Confirmer**. Statusbar **Brouillon › Comptabilisé**. Subtitle **Facture fournisseur**.
- Left: **Fournisseur** · **Référence de la facture** · **Saisie automatique ?** (placeholder "Sélectionnez un bon de commande ou une
  ancienne facture") · the 3 custom fields. Right: **Date de facturation** (empty) · **Date comptable** (today) ·
  **Référence du paiement ?** · **Compte bancaire destinataire ?** · **Date d'échéance** (today) **ou** *Conditions de paiement* ·
  **Journal** (Vendor Bills).
- Tabs: **Lignes de facture** · **Écritures comptables** · **Autres informations**. Line columns:
  Produit · Libellé · Unité · Compte · Distribution analytique · Quantité · UdM · Prix · Hors taxes.
- Left with ↺. Pager `1-17 / 17` unchanged. Check: **pass**.

### Bank › Nouvelle transaction
Not opened in the real account. It opens the bank-reconciliation widget with a new inline line (C-38 already shows this), and the
widget's actions are list B. The trial was not reached.

---

## Trial items not done (phase 2 blocked by the login page)

- Enregistrer un paiement (partial and full).
- Confirmer · Remettre en brouillon · Annuler (invoice, bill).
- Avoir → Extourner / Extourner et créer une facture.
- Envoyer & Imprimer (print-only path).
- Aperçu (invoice portal).
- Annuler le lettrage.
- ZZ-TEST bill, bank transaction and misc. entry, each posted.
- Comptabiliser toutes les écritures.
- Rapprocher (match, validate, undo).
- Dates de verrouillage.
- Gear items Dupliquer · Supprimer · Transformer en facture/note de crédit · Générer un lien de paiement · Partager.

**Needs:** Ali signs in to `mosaid-test-2.odoo.com` in Chrome, then phase 2 is run again.
