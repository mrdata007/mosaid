# Tarifs Mosaid

Les pages `tarifs.html` et `ar-tarifs.html` présentent trois abonnements. Elles affichent par défaut la mensualité hors taxes. En choisissant la facturation annuelle, le visiteur voit le montant à payer pour douze mois et son équivalent mensuel arrondi au dirham.

| Formule | Utilisateurs | Crédits IA par mois | Mensuel HT | Annuel HT | Équivalent mensuel HT |
| --- | --- | ---: | ---: | ---: | ---: |
| Basic | 1 à 2 | 2 000 | 299 DH | 2 990 DH | 249 DH |
| Pro | 3 à 8 | 5 500 | 799 DH | 7 990 DH | 666 DH |
| Marchés | Illimités | 11 000 | 1 600 DH | 16 000 DH | 1 333 DH |

Deux mois sont offerts sur l’année. Le total annuel correspond à dix mensualités. Pour calculer l’équivalent mensuel, diviser le total annuel par douze, puis arrondir. La TVA de 20 % s’ajoute aux montants affichés. Le virement bancaire est disponible pour six ou douze mois payés d’avance. Pour une activation mensuelle, contacter Mosaid.

## Essai et modules

- Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire).
- تجربة مجانية لمدة 7 أيام (تشمل 200 رصيد للذكاء الاصطناعي، دون بطاقة بنكية).
- Basic couvre les ventes, les achats, le stock et la facturation UBL 2.1.
- Pro porte la mention « Le plus choisi » / « الأكثر اختياراً ». Il ajoute la comptabilité CGNC complète, la paie 2026 avec CNSS et AMO, l’OCR des factures fournisseurs, les chèques et LCN au format BAM.
- Marchés inclut Pro et le module Marchés publics complet, avec analyse des PDF CPS et RC, décomptes, cautionnements, pointage BTP et prévisions.

## Crédits IA

La facturation manuelle, l’export UBL 2.1, la paie CNSS et AMO, les chèques, les LCN et le stock consomment zéro crédit. Ces opérations restent disponibles dans les modules de la formule même lorsque le solde est épuisé.

| Usage de Mosaid IA | Niveau | Coût |
| --- | --- | ---: |
| Recherche ou brouillon | low | 1 crédit |
| Chat bilingue, OCR ou aide CGNC | medium / high | 3 crédits |
| Analyse de PDF CPS ou RC, audit de plusieurs périodes | xhigh | 22 crédits |

| Recharge prépayée | Crédits IA ajoutés | Paiement unique HT |
| --- | ---: | ---: |
| Pack Boost | 1 000 | 119 DH |
| Pack Pro | 3 000 | 349 DH |
| Pack Marchés | 8 000 | 899 DH |

## Publication et vérification

Le sélecteur utilise les boutons radio natifs et les règles de `tarifs.css`. Les cartes, le comparatif et les réponses de la FAQ doivent rester cohérents dans les deux langues. Afficher les chiffres occidentaux en direction gauche-droite dans la version arabe. Conserver le code devise ISO dans les données structurées.

Après modification des pages sources et des modèles de `tools/seo/`, exécuter depuis la racine du dépôt avec les dépendances de `web/` installées.

```sh
node landing/tools/version-assets.mjs
node landing/tools/seo/build.mjs
node landing/tools/version-assets.mjs --check
node landing/tools/seo/build.mjs --check
node landing/tools/seo/check.mjs
node landing/tools/p1-acceptance.mjs
```
