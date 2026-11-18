# Discussion — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/discussion/` (git-ignored — they show user names and message text). Shared chrome: `00-global.md`.
**No personal data here.** ID prefix: **DI-**. Models: `discuss.channel`, `discuss.channel.member`, `mail.message`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README "Views that write by themselves" + brief extras (no message
posted, no composer). Mailboxes opened by URL (`active_id=mail.box_inbox / box_starred / box_history`).
**Never clicked / opened:** any channel or direct-message thread (opening a thread marks it as seen = writes
`discuss.channel.member`), *Démarrer une réunion* (creates a meeting channel), *Tout marquer comme lu*, *Tout
enlever des favoris*, the **+** next to Canaux / Messages directs (create/join), *Quitter* on a channel card, channel
cards themselves (card click joins/opens the channel), the 🔍 thread search, the systray messaging menu.

## Incidents: none

**Counts** (`search_count`; all · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| discuss.channel | 34 · 0 · 0 | 34 · 0 · 0 |
| discuss.channel.member | 63 · 0 · 0 | 63 · 0 · 0 |
| mail.message | 66798 · 0 · 0 | 66798 · 0 · 0 |

## Checklist

| ID | Screen / state | Path | Status | Screens (+metrics) |
|---|---|---|---|---|
| DI-00 | Top menus | navbar | documented — **no top menus** (app name only) | — |
| DI-01 | Discuss: sidebar + Boîte de réception (empty state) | Discussion | documented (+metrics) | DI-01-inbox-empty |
| DI-02 | Favoris (empty state) | sidebar | documented | DI-02-favoris-empty |
| DI-03 | Historique (message list) | sidebar | documented (+metrics) | DI-03-historique |
| DI-10 | Canaux publics kanban | ⚙ next to CANAUX | documented | DI-10-canaux-kanban |
| DI-11 | New channel form — discarded ↺ | Canaux publics › Nouveau | documented (+metrics) | DI-11-new-canal-form |
| — | Channel / chat thread, composer, call/meeting view | — | not opened: marks as seen; composer forbidden | — |
| — | Existing channel form | — | not opened: card click = join/open | — |

---

## DI-01 Discuss main — `DI-01-inbox-empty.jpg` (+metrics)

- Client action, full height under the navbar, **no control panel**. Navbar shows the app name only (no menus).
- **Sidebar** 300 wide, white, right border `#d8dadd`, p-top 16: primary button **Démarrer une réunion** (162×32,
  centred); mailboxes (29 high, icon + label 14/400): 📥 **Boîte de réception** · ☆ **Favoris** · ↺ **Historique**;
  active item bg `#e7e9ed`. Then collapsible categories (chevron ∨ + caps label 13/700): **CANAUX** (⚙ and + icons on
  the right) — channel rows 46 high, 30×30 avatar r4 (coloured # tile) + name 14/500; **MESSAGES DIRECTS** (+) —
  avatar with a small presence badge (green dot online, grey "?" unknown). 14 rows in total; own scrollbar.
- **Thread header** 48 high (b-bottom `#d8dadd`): mailbox icon + name 17.5/500 `#111827`; right: link-style button
  **Tout marquer comme lu** (14/500, `#374151`) + 🔍.
- **Empty inbox:** centred bold italic "Félicitations, votre boîte de réception est vide" and italic "Les nouveaux
  messages s'afficheront ici." (text `#374151` at 76 %).

## DI-02 Favoris — `DI-02-favoris-empty.jpg`

Header ☆ **Favoris**, right button **Tout enlever des favoris** + 🔍. Empty: bold italic "Pas de message mis en
favoris" / italic "Vous pouvez marquer n'importe quel message comme 'Favori', il apparaîtra dans cet onglet."

## DI-03 Historique — `DI-03-historique.jpg` (+metrics)

Header ↺ **Historique** + 🔍 only. Message list scrolled to the newest at the bottom. **Date separator**: centred
label 14/700 (`#374151` 76 %) between two hairlines, e.g. "19 juin 2026". **Message**: 36×36 avatar (r4, letter tile)
· author bold · " - il y a 4 mois" (13/400 `#7c7f89`) · "le <record ref>" teal link 13/400 · body below (14/400;
subject in italics "Sujet : …" then the text). Consecutive messages from the same author repeat the header here.

## DI-10 Canaux publics — `DI-10-canaux-kanban.jpg`

Breadcrumb "Discussion / Canaux publics" + gear (Importer des enregistrements · Feuille de calcul), Nouveau, search,
pager `1-2 / 2`. **Kanban only** (no switcher). Card 405×100 (m 4 8): 50×50 channel avatar left, "#name" 15.4/500
`#111827`, description below (muted), secondary button **Quitter** (66×32, bottom right) when the user is a member;
no button otherwise. Search dropdown: Filtres *Archivé* · Ajouter un filtre personnalisé; Regrouper par: custom only
(fields Abonnement automatique · Actif · Autoriser le chargement public · Compte WhatsApp Business · Créé le/par ·
Départements RH · Groupe autorisé · Message associé · Mis à jour le/par · Mode d'affichage par défaut · Nom · Numéro de
téléphone · Partenaire WhatsApp · Type de canal · URL du serveur SFU · UUID · UUID du canal SFU); Favoris.

## DI-11 New channel form — `DI-11-new-canal-form.jpg` (+metrics)

Breadcrumb "Discussion / Canaux publics / Nouveau" + gear + ☁ ↺. Sheet: label **Nom du groupe** (14/500) above a big
input prefixed "#" (33.6/400, placeholder "par ex. assistance", teal underline when focused); **Description**
(placeholder "Sujets discutés dans ce groupe..."); image 90×90 top-right (camera-plus placeholder). Tabs
**Confidentialité** (Groupe autorisé = "Types d'utilisateur / Utilisateur interne" · Abonner automatiquement les
groupes ? · Abonnement automatique des départements ?) · **Membres**. No chatter. Discarded with ↺.
