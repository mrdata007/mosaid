# Assistance — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/assistance/` (git-ignored). Shared chrome: `00-global.md`. **No company data here.** ID prefix: **AS-**.
Models: `helpdesk.team`, `helpdesk.ticket`, `helpdesk.sla`, `helpdesk.ticket.type`, reports `helpdesk.ticket.report.analysis`,
`helpdesk.sla.report.analysis`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README. Views by URL; one look-only new ticket form (URL `view_type=form`)
left with **↺**; the one team opened by URL id (look only, no unsaved mark).
**Never clicked:** team card **Tickets** button, counters (Ouverts · Non attribué · Urgents · Echoués · Tickets clôturés),
card ⋮, dashboard tiles and the *Objectif journalier* cells (inline edit), priority stars, statusbar stages, team form
radios / checkboxes / smart buttons (Tickets · Politiques SLA), chatter buttons.

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| helpdesk.ticket | 0 · 0 · 0 | 0 · 0 · 0 |
| helpdesk.team | 1 · 0 · 0 | 1 · 0 · 0 |

**Empty app:** one team ("Service Clientèle"), two ticket types (Question · Incident), no ticket, no SLA.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| AS-00 | Top menus | navbar | documented | — |
| AS-01 | Vue d'ensemble (dashboard band + team card, ÉCHANTILLON ribbon) | Vue d'ensemble | documented (+metrics) | AS-01-vue-ensemble |
| AS-10 | Tous les tickets list, empty over sample | Tickets › Tous les tickets | documented | AS-10-tickets-list-empty |
| AS-11 | New ticket form — discarded ↺ | Tickets › form URL | documented (+metrics) | AS-11-new-ticket-form |
| AS-12 | Mes tickets (same list, 2 facets) | Tickets › Mes tickets | documented (labels) | — |
| AS-20 | Analyse des tickets (graph, empty) | Analyse | documented (labels) | — |
| AS-21 | Analyse du statut SLA (pivot, empty) | Analyse | documented (labels) | — |
| AS-30 | Équipe form (settings-style sections) | Configuration › Équipes › row (URL id) | documented | AS-30-equipe-form |
| AS-31 | Équipes list | Configuration › Équipes | documented (labels) | — |
| AS-32 | Politiques SLA list (empty over sample) | Configuration | documented (labels) | — |
| AS-33 | Types list | Configuration | documented (labels) | — |
| — | Tickets Kanban / Activity / Pivot / Graph / Cohort | switcher | not captured (empty; anatomy = G-21 / E-03) | — |
| — | Global Paramètres | — | none: Assistance has no settings menu; per-team options live in the team form (AS-30) | — |

---

## AS-00 Menus

Navbar: **Assistance** · **Vue d'ensemble** (direct) · **Tickets ▾** (Mes tickets · Tous les tickets) · **Analyse ▾** (Analyse
des tickets · Analyse du statut SLA) · **Configuration ▾** (Équipes · Politiques SLA · Types).

## AS-01 Vue d'ensemble — `AS-01-vue-ensemble.jpg` (+metrics)

Title "Vue d'ensemble" + gear, no Nouveau, pager `1-1 / 1`, no switcher. **Dashboard band** (white, full width, sample
values while empty, diagonal purple ribbon **ÉCHANTILLON** in the top-right corner):
- left table **Mes tickets** / "Tickets ouverts": three purple-ish tiles (bg muted purple, white text): "10 Tickets" ·
  "3 Priorité Élevée" (★★ yellow top-right) · "2 Urgent" (★★★); row "Moyenne des heures ouvertes" (light grey cells
  30:00 · 10:00 · 15:00); row "Tickets en échec" (yellow `#f0c96f`-like tiles 4 · 2 · 1).
- right table **Mes performances**: rows Aujourd'hui (1 Tickets Clôturés · / % Taux De Réussite Du SLA) · Moyenne des 7
  derniers jours (yellow tiles) · Objectif journalier (85 · 85 %).
Below: team card 615 wide: name 16/500 + ⋮; teal ✉ alias line; primary **Tickets** button; right teal "Tickets clôturés"
+ count; bottom row of 4 counters (teal number over grey label, separated by vertical rules): Ouverts · Non attribué ·
Urgents · Echoués.

## AS-10 / AS-12 Tickets list — `AS-10-tickets-list-empty.jpg`

Nouveau · title **Tickets** + gear; default facet **Ouvert** (Mes tickets adds **Mes tickets**). Views: List\* · Kanban ·
Activity · Tableau croisé dynamique · Graphique · Cohort. Columns: ☐ · ID · **Priorité** (3 stars; column header shows a
sort caret) · Nom · Assigné à · Client · Activités · Echéance SLA · Étape · optional-columns toggle. Sample rows REF0001…
with coloured state dots before the stage.
Empty: **Aucun ticket trouvé. Créons-en un !** / "Pour faire avancer les choses, planifiez des activités et utilisez le
statut du ticket. Collaborez efficacement en discutant en temps réel ou par email."
**Search** — Filtres: Mes tickets · Suivi · Non assigné · Mes clients | Urgent · Priorité élevée · Priorité moyenne ·
Priorité faible | Réussite du SLA · SLA en cours · SLA en échec | Ouvert · Clôturé · Clôturé dans les 7 derniers jours ·
Clôturé dans les 30 derniers jours | Date de création ▸ | Archivé | Ajouter un filtre personnalisé. Regrouper par:
Assigné à · Équipe d'assistance · Étape · Statut · SLA · Type · Étiquettes · Priorité · Client | Date de création ▸ ·
Echéance SLA ▸ | Propriétés ▸ | custom group select (38 fields). Favoris: Enregistrer la recherche actuelle.

## AS-11 New ticket — `AS-11-new-ticket-form.jpg` (+metrics)

Breadcrumb "Tickets / Nouveau" + gear + ☁ + ↺; no header buttons; stage statusbar right: **Nouveau** (current) › En cours ›
En attente › **...** (folded stages). Sheet: title input 33.6/400 placeholder "par ex. Produit arrivé endommagé"; grey
state circle top-right; left Équipe d'assistance (default team) · Assigné à · Priorité (3 stars) · Type · Étiquettes;
right Client · Téléphone. One tab **Description** (empty editor). Chatter below (primary "Envoyer un message"-type button
at y 733).

## AS-20 / AS-21 Analyse

| ID | Title | Views | Empty state |
|---|---|---|---|
| AS-20 | Analyse des tickets | Graphique\* · Tableau croisé dynamique · Cohort | **Pas encore de données !** / "Obtenez des statistiques sur vos tickets et le temps qu'il faut pour les assigner et les résoudre." |
| AS-21 | Analyse du statut SLA | Tableau croisé dynamique\* · Graphique · Cohort | **Pas encore de données !** / "Suivez les performances de vos équipes, le taux de réussite de vos tickets et la rapidité avec laquelle vous atteignez vos accords de niveau de service (SLA)." |

## AS-30 Équipe form — `AS-30-equipe-form.jpg`

Breadcrumb "Équipes / ‹team›" + gear, pager `1 / 1`; smart buttons (control-panel centre) **Tickets 0** · **Politiques SLA
0**. Sheet: label **Nom** over a big name (33.6) + teal **FR**; description placeholder "Décrivez votre équipe à vos
collègues et clients..." + FR. Then settings-style sections (h2 22/500 + two-column setting boxes, left vertical rule):
- **Visibilité & Assignation**: Visibilité ? "Personnes auxquelles cette équipe et ces tickets seront visibles" — radios
  Utilisateurs internes invités (privé) · Tous les utilisateurs internes (société) · Tous les utilisateurs internes et les
  utilisateurs portail invités (public) + 💡 hint "Accordez à vos employés l'accès…"; Suivez tous les tickets de l'équipe
  "Recevez des notifications…" + Abonnés; ☐ Assignation automatique "Automatisez l'assignation des nouveaux tickets…".
- **Canaux**: Alias de messagerie "Créez des tickets en envoyant un email à un alias" (Alias @ domain) + Accepter les
  emails de ? (Tout le monde · Partenaires authentifiés · Abonnés seulement · Employés identifiés) · Live Chat ·
  Formulaire de site web.
- **Help Center**: Connaissances · Forum de la communauté · eLearning.
- **Suivi & Facturation du temps**: Feuilles de temps · Facturation du temps.
- **Performances**: Politiques SLA · Heures de travail ? · Évaluations des clients.
- **Self-Service**: Clôture par les clients · Clôture automatique.
- **Services après-vente**: Remboursements · Bons de réduction · Retours · Réparations · Service sur site.

## AS-31 … AS-33 Configuration lists

| ID | Title | Views | Columns | Records / empty |
|---|---|---|---|---|
| AS-31 | Équipes | List\* · Kanban | Nom · Alias de messagerie | 1 |
| AS-32 | Politiques SLA | List\* · Kanban | Nom · Équipe d'assistance · Priorité · Types · Étape cible · Dans | 0 — sample rows; "Pas de politiques SLA trouvées. Créons-en une !" / "Assurez-vous que les tickets soient traités en temps utile en utilisant des politiques SLA." |
| AS-33 | Types | List | Nom | 2 (Question · Incident) |
