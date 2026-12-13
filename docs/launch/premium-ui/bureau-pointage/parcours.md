# Pointage · Du chantier au bureau

Société TEST locale, ouvriers et chantiers fictifs. Le même jeu de données sert aux deux versions. La feuille signée et l’état du mois sont consultés sans écriture ni export réel.

| Parcours depuis son écran | FR clair | AR sombre |
|---|---|---|
| À valider → Validées | 2 → 1 | 2 → 1 |
| À valider → Validées → ouvrir une feuille | 3 → 2 | 3 → 2 |
| Appel → marquer deux ouvriers présents | 2 → 2 | 2 → 2 |

La liste des feuilles conserve le filtre et l’URL. Sur l’appel, le décompte suit les mêmes choix de présence, demi-journée et absence. Les heures, la signature et les droits restent inchangés. Les cartes du mois conservent les colonnes autorisées.

Production locale, 247,3 ko sur 250 au premier chargement. TypeScript et lint réussis. Contrôle Playwright de 48 rendus, six vues dans les huit combinaisons de langue, thème et format. Aucun débordement horizontal de page, chevauchement de ligne détecté ou défaut de contraste de texte signalé par axe-core. Les images sont destinées à la revue.

| Écran | FR clair · 1280 × 800 | AR sombre · 390 × 844 |
|---|---|---|
| Appel du jour · Deux présences | [Avant](marked-avant-1280-fr-light.png) · [Après](marked-apres-1280-fr-light.png) | [Avant](marked-avant-390-ar-dark.png) · [Après](marked-apres-390-ar-dark.png) |
| Appel du jour · Chantier | [Avant](appel-avant-1280-fr-light.png) · [Après](appel-apres-1280-fr-light.png) | [Avant](appel-avant-390-ar-dark.png) · [Après](appel-apres-390-ar-dark.png) |
| Feuilles à valider | [Avant](feuilles-avant-1280-fr-light.png) · [Après](feuilles-apres-1280-fr-light.png) | [Avant](feuilles-avant-390-ar-dark.png) · [Après](feuilles-apres-390-ar-dark.png) |
| Revue de la feuille | [Avant](detail-avant-1280-fr-light.png) · [Après](detail-apres-1280-fr-light.png) | [Avant](detail-avant-390-ar-dark.png) · [Après](detail-apres-390-ar-dark.png) |
| Nouveaux journaliers | [Avant](journaliers-avant-1280-fr-light.png) · [Après](journaliers-apres-1280-fr-light.png) | [Avant](journaliers-avant-390-ar-dark.png) · [Après](journaliers-apres-390-ar-dark.png) |
| État du mois | [Avant](mois-avant-1280-fr-light.png) · [Après](mois-apres-1280-fr-light.png) | [Avant](mois-avant-390-ar-dark.png) · [Après](mois-apres-390-ar-dark.png) |
