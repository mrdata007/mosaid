# Comptabilité commerciale · Bureau

Sur la liste des factures, le total comptabilisé et le montant restant dû sont visibles dès l’ouverture. « En retard » utilise le filtre de recherche existant. Sans accès aux règlements, les raccourcis portent sur le statut de la pièce. Les avoirs ont aussi leurs propres statuts.

| Parcours depuis la liste des factures clients | FR ordinateur | AR téléphone |
|---|---|---|
| Voir les factures en retard | 2 → 1 | 2 → 1 |
| Ouvrir la facture échue depuis la liste non filtrée en passant par le filtre | 3 → 2 | 3 → 2 |
| Ouvrir une facture déjà visible | 1 → 1 | 1 → 1 |

Recette sur une société TEST locale avec des données fictives, sur le socle initial `6df42156`. Les deux vues après modification des paiements ont été actualisées sur `8b05d847`. Le premier parcours sélectionne la même pièce FA-2026-0005 et écarte FA-2026-0003 dans les deux langues. Les captures sont des illustrations de revue. Les références Playwright restent sur GitHub.

Dans Paiements, passer de « Annulé » à « Comptabilisé » prend un clic. Les trois paiements comptabilisés totalisent 19 000,00 DH. Le chèque annulé de 1 500,00 DH est exclu. Si « Virement » est actif, les deux virements restent sélectionnés pour un total de 13 000,00 DH. Le récapitulatif et le pied de liste reprennent le total envoyé par le serveur.

Les listes et fiches commerciales utilisent le cadre Bureau. Le changement du composant partagé est limité à ces vues dans Comptabilité. Les rapports de suivi, relances, échéanciers, carnets, comptes et lettres utilisent des styles locaux. Le tableau de bord, les écritures, le grand livre, la TVA, le rapprochement et la clôture restent hors périmètre. Aucune modification du calcul des montants, des habilitations ou des appels serveur.

| Écran | FR clair · 1280 × 800 | AR sombre · 390 × 844 |
|---|---|---|
| Factures clients | [Avant](factures-avant-1280-fr-light.png) · [Après](factures-apres-1280-fr-light.png) | [Avant](factures-avant-390-ar-dark.png) · [Après](factures-apres-390-ar-dark.png) |
| Facture échue | [Avant](invoice-avant-1280-fr-light.png) · [Après](invoice-apres-1280-fr-light.png) | [Avant](invoice-avant-390-ar-dark.png) · [Après](invoice-apres-390-ar-dark.png) |
| Paiements clients | [Avant](paiements-avant-1280-fr-light.png) · [Après](paiements-apres-1280-fr-light.png) | [Avant](paiements-avant-390-ar-dark.png) · [Après](paiements-apres-390-ar-dark.png) |
| Relances | [Avant](relances-avant-1280-fr-light.png) · [Après](relances-apres-1280-fr-light.png) | [Avant](relances-avant-390-ar-dark.png) · [Après](relances-apres-390-ar-dark.png) |
| Balance âgée des clients | [Avant](balance-clients-avant-1280-fr-light.png) · [Après](balance-clients-apres-1280-fr-light.png) | [Avant](balance-clients-avant-390-ar-dark.png) · [Après](balance-clients-apres-390-ar-dark.png) |
| Comptes bancaires | [Avant](comptes-bancaires-avant-1280-fr-light.png) · [Après](comptes-bancaires-apres-1280-fr-light.png) | [Avant](comptes-bancaires-avant-390-ar-dark.png) · [Après](comptes-bancaires-apres-390-ar-dark.png) |
| Relevé client | [Avant](releve-client-avant-1280-fr-light.png) · [Après](releve-client-apres-1280-fr-light.png) | [Avant](releve-client-avant-390-ar-dark.png) · [Après](releve-client-apres-390-ar-dark.png) |
