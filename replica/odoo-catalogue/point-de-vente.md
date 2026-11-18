# Point de vente — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 575** (Chrome info bar shown; see README).
Screens + metrics in `replica/screens/point-de-vente/` (git-ignored). Shared chrome: `00-global.md`. **No company
data here.** ID prefix: **PV-**. Models: `pos.config`, `pos.session`, `pos.order`, `pos.payment`,
`pos.payment.method`, `pos.bill`, `pos.category`, `pos.printer`, `pos.combo`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README + brief extras (never start a session, never open the register).
Views by URL; the only session form opened by URL id (read only).
**Never clicked:** **Continuer la vente** (dashboard card and session form — opens the register), card ⋮ items (Vue:
Commandes · Sessions · Analyse: Commandes · Éditer), session statusbar / *Fermer*, smart buttons, chatter, the
settings banner link *Cliquez ici pour fermer votre session*, *+ Nouvelle boutique*, settings fields, *Imprimer* in
the report dialogs. No "Nouveau" form opened (product / payment method / config new forms belong to Ventes /
Comptabilité style already catalogued; a new PoS config would offer "open session").

## Incidents: none

Note: the two Analyse menu items **Détails des ventes** and **Rapport de session** open report wizards (dialogs) on
click. Rapport de session was closed with **Annuler**; Détails des ventes was left by navigating away (dialog closed
with the action; nothing typed, nothing printed; a wizard is only stored when its button is pressed). Counts after:
unchanged.

**Counts** (`search_count`; all · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| pos.order | 0 · 0 · 0 | 0 · 0 · 0 |
| pos.session | 1 · 0 · 0 | 1 · 0 · 0 |
| pos.config | 1 · 0 · 0 | 1 · 0 · 0 |
| pos.payment | 0 · 0 · 0 | 0 · 0 · 0 |

**Almost empty app:** one shop with one session open since 2023 ("À fermer"), 0 orders, 0 payments.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| PV-00 | Top menus | navbar | documented (labels) | — |
| PV-01 | Tableau de bord (shop kanban) + card ⋮ | Tableau de bord | documented (+metrics) | PV-01-tableau-de-bord |
| PV-10 | Commandes (empty over sample rows) | Commandes › Commandes | documented | PV-10-commandes-empty |
| PV-11 | Sessions list | Commandes › Sessions | documented | PV-11-sessions-list |
| PV-12 | Session form (En cours) | row (URL id) | documented (+metrics) | PV-12-session-form |
| PV-13 | Paiements (empty, group-by Mode de paiement) | Commandes › Paiements | documented | PV-13-paiements-empty |
| PV-14 | Imprimantes de préparation (empty) | Commandes › Imprimantes de préparation | documented | PV-14-imprimantes-empty |
| PV-20 | Produits kanban (empty state over samples, facet Disponible dans le PdV) | Produits › Produits | documented | PV-20-produits-empty |
| PV-21 | Choix de combo (empty) | Produits › Combos de produits | documented | PV-21-combos-empty |
| PV-30 | Analyse des ventes (graph, empty) | Analyse › Commandes | documented | PV-30-analyse-commandes-empty |
| PV-31 | *Détails des ventes* wizard | Analyse › Détails des ventes | documented | PV-31-details-ventes-dialog |
| PV-32 | *Rapport de session* wizard — Annuler | Analyse › Rapport de session | documented | PV-32-rapport-session-dialog |
| PV-40 | Modes de paiement | Configuration | documented | PV-40-modes-paiement |
| PV-41 | Pièces/billets | Configuration | documented | PV-41-pieces-billets |
| PV-42 | Liste de points de vente | Configuration › Point de vente | documented | PV-42-points-de-vente-list |
| PV-43 | Catégories de produits du PdV (empty) | Configuration › Produits | documented | PV-43-categories-empty |
| PV-90 | Paramètres › Point de vente | Configuration › Paramètres | documented (labels) | PV-90-parametres |
| — | Commandes › Clients, Variantes de produit, Attributs | — | not captured: shared Contacts / product views (contacts.md, ventes.md) | — |
| — | POS register UI, open/close session | — | forbidden by brief | — |

---

## PV-00 Menus

Navbar: **Point de vente** · **Tableau de bord** (direct) · **Commandes ▾** (Commandes · Sessions · Paiements ·
Imprimantes de préparation · Clients) · **Produits ▾** (Produits · Variantes de produit · Combos de produits) ·
**Analyse ▾** (Commandes · Détails des ventes · Rapport de session) · **Configuration ▾** (Paramètres · Modes de
paiement · Pièces/billets · Point de vente · `#`Produits: Catégories de produits du PdV · Attributs).

## PV-01 Tableau de bord — `PV-01-tableau-de-bord.jpg` (+metrics)

Title "Point de vente" + gear, no Nouveau, pager `1-1 / 1`, views Kanban · List. Card 616×174: shop name bold; small
red badge **À fermer** (10.5/400 on `#d44c59`); primary **Continuer la vente**; user avatar bottom-right; ⋮ menu with
two columns: `#`Vue Commandes · Sessions | `#`Analyse Commandes | footer link Éditer. Search: Archivé · custom.

## PV-10 … PV-14 Commandes menu

| ID | Title | Views | Columns | Empty state |
|---|---|---|---|---|
| PV-10 | Commandes | List · Kanban · Pivot | Réf. de la commande · Session · Date · Point de Vente · Numéro de reçu · Client · Employé · Total · Statut (badges) | folder-with-face illustration, "Aucune commande trouvée" / "Pour enregistrer de nouvelles commandes, commencez une nouvelle session." |
| PV-11 | Sessions (no Nouveau) | List · Kanban | ID de session (bold) · Point de Vente · Ouvert par (avatar) · Date d'ouverture · Date de clôture · Statut (green pill **En cours**) | — (1 row) |
| PV-13 | Paiements (no Nouveau) | List · Kanban | Date · Mode de paiement · Ordre · Montant; default group-by facet **Mode de paiement** | same as PV-10 |
| PV-14 | Imprimantes de préparation | List · Kanban | Nom de l'imprimante · Périphérique IoT · Catégories de produit imprimées | "Ajouter une nouvelle imprimante de commande dans le restaurant" + two explanatory paragraphs |

## PV-12 Session form — `PV-12-session-form.jpg` (+metrics)

Breadcrumb "Sessions / POS/00001" + gear (empty). Smart buttons centred: 🧺 **Commandes 0** · $ **Paiements 0,00** ·
≡ **Écritures comptables** · ≡ **Caisse**. Header: secondary **Continuer la vente**; statusbar **En cours** ›
Contrôle à la fermeture › Fermée & Comptabilisée. Sheet: name h1; labels at **400** weight (not 500) — Ouvert par ·
Point de Vente (teal links) · Pièce comptable · Date d'ouverture · Solde initial "0,00 DH". Chatter with an overdue
activity (red "162 jours de retard :").

## PV-20 / PV-21 Produits

Produits: kanban (views Kanban · List · Activity) with default facet **Disponible dans le PdV**; empty state "Créer
un nouveau produit" over sample product cards (camera placeholder, ★, "N Variantes", Prix, Disponible). Choix de
combo: list Nom · Prix du pro… · Nombre…; empty, no illustration.

## PV-30 … PV-32 Analyse

- *Analyse des ventes*: views Graphique (bar) · Pivot; greyed toolbar; "Pas encore de données !" / "Créer une
  nouvelle commande Point de Vente".
- *Détails des ventes* dialog: Date de début (auto-selected) · Date de fin · inline list **Point de Vente** (row with
  ✕, *Ajouter une ligne*); footer primary **Imprimer** · **Annuler**.
- *Rapport de session* dialog: one field **Session PdV** (select); footer **Imprimer** · **Annuler**.

## PV-40 … PV-43 Configuration lists

| ID | Title | Columns | Rows |
|---|---|---|---|
| PV-40 | Modes de paiement (List · Kanban) | ⠿ · Mode · Journal · Point de Vente (pill) | 3 (Espèces · Banque · Compte client) |
| PV-41 | Pièces/billets | Nom · Valeur de la pièce/billet (right, 4 decimals) · Point de vente (pill) | 15 (0.01 … ) |
| PV-42 | Liste de points de vente | Point de Vente | 1 |
| PV-43 | Catégories de produits du PdV (List · Kanban) | Catégorie de produit du PdV | 0 — "Définir une nouvelle catégorie" / "Les catégories sont utilisées pour parcourir vos produits à travers l'interface tactile." |

## PV-90 Paramètres › Point de vente — `PV-90-parametres.jpg`

Top band (beige `#f8e5c2`-ish): **Point de vente** [shop select ▾] + teal **+ Nouvelle boutique**; warning band "Une
session est en cours sur ce Point de Vente. Certains paramètres ne peuvent être modifiés qu'après la fermeture de la
session." + link **Cliquez ici pour fermer votre session**. Blocks and settings: **Mode restaurant** (Est un
bar/restaurant) · **Paiement** (Modes de paiement + pills + → Modes de paiement · Valider automatique de la commande ·
Arrondi des paiements en espèces · Fixer l'écart maximum · Pourboires) · **Interface du PdV** (Catégorie de départ ·
Plusieurs employés par session · Limiter les catégories · Barres de défilement larges · Marges & Coûts · Partager les
commandes ouvertes · PdV sécurisé) · **Comptabilité** (Taxe de vente par défaut · Compte temporaire par défaut · Taxes
flexibles · Journaux par défaut: Commandes · Factures) · **Ventes** (Équipe commerciale · Produit d'acompte) ·
**Tarif** (Listes de prix flexibles · Contrôle des prix · Prix des produits: Prix hors taxes / Montant toutes taxes
comprises · Remises appliquées à la ligne · Remises globales · Promotions, bons de réduction, cartes-cadeaux et
programmes de fidélité) · **Factures & Reçus** (En-tête & pied de page personnalisés · Impression automatique du reçu
· Utiliser un code QR sur le ticket · Générer un code sur le ticket · WhatsApp activé) · **Terminaux de paiement**
(Adyen · Stripe · Vantiv (US & Canada) · Six · PayTM · Ingenico (BENELUX) · Worldline (BENELUX)) · **Périphériques
connectés** (Imprimante ePos · Affichage client · IoT Box · Imprimantes de préparation · Écran de préparation) ·
**Inventaire** (Type d'opération · Autoriser l'expédition ultérieure · Codes-barres · Nomenclature des codes-barres).
