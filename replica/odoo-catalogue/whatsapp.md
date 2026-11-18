# WhatsApp — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/whatsapp/` (git-ignored). Shared chrome: `00-global.md`. **No company data here.** ID prefix: **WA-**.
Models: `whatsapp.template`, `whatsapp.message`, `whatsapp.account`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b (WhatsApp sending = list D) + README + brief extras (no send, no template
action). Views by URL; one existing template opened by URL id (look only, no unsaved mark); one look-only new template
form left with **↺**. The account record was **not** opened (it holds the API IDs / token) and is not screenshotted.
**Never clicked:** template header **Remettre en brouillon** · **Autoriser multi** · **Aperçu**, statusbar (Brouillon · En
attente · Approuvé), the demo banner link "Click here to set up your WhatsApp Business Account", smart button *Messages*,
list drag handles, chatter buttons, account row / **Nouveau** account.

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| whatsapp.template | 6 · 0 · 0 | 6 · 0 · 0 |
| whatsapp.account | 1 · 0 · 0 | 1 · 0 · 0 |
| whatsapp.message | 0 · 0 · 0 | 0 · 0 · 0 |

**Content:** the **Odoo Demo Account** (demo mode) with its 6 approved demo templates; no message.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| WA-00 | Top menus | navbar | documented | — |
| WA-01 | Modèles list | Modèles | documented (+metrics) | WA-01-modeles-list |
| WA-10 | Template form (demo, approved) | row (URL id) | documented | WA-10-modele-form |
| WA-11 | New template form — discarded ↺ | form URL | documented | WA-11-new-modele-form |
| WA-20 | Messages WhatsApp list (empty) | Messages | documented (labels) | — |
| WA-30 | Comptes WhatsApp Business list | Configuration | documented (labels only, no screenshot) | — |
| — | Account form | — | not opened (credentials) | — |
| — | Modèles Kanban, Messages Graph | switcher | not captured | — |

---

## WA-00 Menus

Navbar: **WhatsApp** (green logo) · **Modèles** (direct) · **Messages** (direct) · **Configuration ▾** (Comptes WhatsApp
Business).

## WA-01 Modèles — `WA-01-modeles-list.jpg` (+metrics)

Nouveau · title **Modèle WhatsApp** + gear; pager `1-6 / 6`; views List\* · Kanban. Columns ☐ · ⠿ handle (`#adb5bd`) ·
**Nom** · **S'applique à** · **Créé par** (avatar) · **Statut** — green pill badge "Approuvé" (12/500 white on `#28a745`,
r 800, p 3 9.84). Rows: Payment Link / Générer le lien de paiement des ventes · Payment Receipt / Paiements · Invoice /
Pièce comptable · POS Receipt / Commandes du point de vente · Sale Order / Bon de commande · Sale Order Ship / Transfert.
**Search** — Filtres: Mes modèles | Archivé | Ajouter un filtre personnalisé. Regrouper par: Modèle · Statut · Compte |
custom group select (24 fields).

## WA-10 Template form — `WA-10-modele-form.jpg`

Breadcrumb "Modèle WhatsApp / ‹name› [Odoo Demo Account]" (ellipsis) + gear, pager `1 / 1`; smart button (WhatsApp icon)
**Messages 0**. Header: secondary **Remettre en brouillon** · primary **Autoriser multi** · secondary **Aperçu**; right
statusbar Brouillon › En attente › **Approuvé** (current). Teal info alert (⚠): "This template is part of the **WhatsApp
Demo Account**. In this demo mode: • replies are not supported • templates cannot be modified • new templates cannot be
created" + link line "Click here to set up your **WhatsApp Business Account** and enjoy all the associated features."
(**English text** in this build). Sheet: label **Nom** over a 33.6 name; left Compte (teal link) · S'applique à · Champ
téléphone (path chips "Contact › Mobile") · Catégorie ? · Utilisateurs (placeholder "Utilisateurs qui peuvent utiliser ce
modèle. Si vide, public."); right Nom du modèle (technical name) · Langue · Type d'en-tête · Rapport · Message de pied de
page. Tabs **Body** · **Buttons** · **Variables** (English tab names).
**New template** (WA-11): header only **Aperçu**; statusbar current **Brouillon**; empty Nom input; defaults S'applique à
"Contact", Champ téléphone "Mobile", Catégorie "Marketing", Langue "anglais", Type d'en-tête "Aucun"; Body placeholder
"Votre message WhatsaApp, utilisez {{1}}, {{2}} en tant que placeholders pour la variable dynamique" (Odoo's typo);
chatter Envoyer un message · Note. ☁ ↺ from the start.

## WA-20 Messages WhatsApp

No Nouveau; default facet **Semaine dernière**; views List\* · Graphique. Columns Créé le · Créé par · Envoyé à · Statut.
Empty: "Aucun message WhatsApp trouvé." **Search** — Filtres: Messages envoyés · Messages livrés · Lire les messages ·
Messages en échec | Semaine dernière · Le mois dernier · L'année dernière | Date de création ▸ | Ajouter un filtre
personnalisé. Regrouper par: Envoyé à · Statut · Modèle | custom group select (14 fields).

## WA-30 Comptes WhatsApp Business

Nouveau; pager `1-1 / 1`; no switcher. Columns **Nom** · **ID numéro de téléphone** · **ID du compte** · **App ID**.
