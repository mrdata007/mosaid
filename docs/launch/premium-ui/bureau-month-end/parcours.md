# Comptabilité · Fin de mois

Comparaisons sur la branche de #625, avec la même société TEST et les mêmes enregistrements fictifs. Aucune écriture enregistrée et aucune période clôturée pendant la revue. La déclaration de TVA et ses confirmations restent réservées à Full Stack.

| Parcours depuis le journal | FR clair | AR sombre |
|---|---|---|
| Afficher le journal des ventes (VT) | 2 → 1 | 2 → 1 |
| Filtrer puis ouvrir l’écriture VT n° 7 | 3 → 2 | 3 → 2 |
| Ouvrir une écriture déjà visible | 1 → 1 | 1 → 1 |

Les raccourcis reprennent la sélection des journaux lorsque la liste en compte au plus cinq. Au-delà, le sélecteur conserve tous les choix. Les contrôles d’accès et la plage de dates restent ceux de #625.

Playwright sur Chrome et axe-core ont contrôlé les paires ci-dessous. La vérification du journal des ventes a également couvert les huit combinaisons du français et de l’arabe, des thèmes clair et sombre, et des deux formats. La même écriture s’est ouverte dans les huit cas. Les montants et les dates proviennent des composants existants.

Les captures servent à la revue visuelle. Les références de tests ne sont pas modifiées.

| Écran | FR clair · 1280 × 800 | AR sombre · 390 × 844 |
|---|---|---|
| Journal et filtre par journal | [Avant](journal-avant-1280-fr-light.png) · [Après](journal-apres-1280-fr-light.png) | [Avant](journal-avant-390-ar-dark.png) · [Après](journal-apres-390-ar-dark.png) |
| Tableau de bord des journaux | [Avant](journaux-avant-1280-fr-light.png) · [Après](journaux-apres-1280-fr-light.png) | [Avant](journaux-avant-390-ar-dark.png) · [Après](journaux-apres-390-ar-dark.png) |
| Balance générale | [Avant](balance-avant-1280-fr-light.png) · [Après](balance-apres-1280-fr-light.png) | [Avant](balance-avant-390-ar-dark.png) · [Après](balance-apres-390-ar-dark.png) |
| Grand livre | [Avant](livre-avant-1280-fr-light.png) · [Après](livre-apres-1280-fr-light.png) | [Avant](livre-avant-390-ar-dark.png) · [Après](livre-apres-390-ar-dark.png) |
| Détail d’une écriture | [Avant](ecriture-avant-1280-fr-light.png) · [Après](ecriture-apres-1280-fr-light.png) | [Avant](ecriture-avant-390-ar-dark.png) · [Après](ecriture-apres-390-ar-dark.png) |
| Nouvelle écriture | [Avant](saisie-avant-1280-fr-light.png) · [Après](saisie-apres-1280-fr-light.png) | [Avant](saisie-avant-390-ar-dark.png) · [Après](saisie-apres-390-ar-dark.png) |
| Clôture de période | [Avant](cloture-avant-1280-fr-light.png) · [Après](cloture-apres-1280-fr-light.png) | [Avant](cloture-avant-390-ar-dark.png) · [Après](cloture-apres-390-ar-dark.png) |
| Bilan | [Avant](bilan-avant-1280-fr-light.png) · [Après](bilan-apres-1280-fr-light.png) | [Avant](bilan-avant-390-ar-dark.png) · [Après](bilan-apres-390-ar-dark.png) |
| Compte de produits et charges | [Avant](cpc-avant-1280-fr-light.png) · [Après](cpc-apres-1280-fr-light.png) | [Avant](cpc-avant-390-ar-dark.png) · [Après](cpc-apres-390-ar-dark.png) |
| Rapprochement sans relevé | [Avant](banque-avant-1280-fr-light.png) · [Après](banque-apres-1280-fr-light.png) | [Avant](banque-avant-390-ar-dark.png) · [Après](banque-apres-390-ar-dark.png) |
