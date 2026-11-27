# Questions pour l'expert-comptable (Mosaid, 27/11/2026)

Mosaid est un logiciel de gestion pour PME marocaines (ventes, achats, stock, comptabilité). Nous voulons
confirmer quelques règles avant de les appliquer. Une réponse courte par question suffit, avec la référence
(CGNC, CGI, note circulaire) quand vous l'avez.

## Stock et TVA

1. **Valeur du stock d'une société qui récupère la TVA.** Nous valorisons le stock et le coût moyen pondéré
   (CMUP) **hors TVA récupérable** (la TVA va en 3455 TVA récupérable). Est-ce bien la règle du CGNC ? Quelle
   référence exacte ?
2. **Prorata et TVA non déductible** (CGI art. 104 et 106). Quand une partie de la TVA n'est pas déductible
   (prorata, ou achat exclu du droit à déduction), cette part doit-elle être ajoutée au coût d'achat de
   l'article en stock ?
3. **Société qui passe de TTC à HT.** Une société a démarré avec un stock valorisé TTC par erreur. Notre
   méthode : à une date donnée, retirer de la valeur du stock en main la part moyenne de TVA de chaque article
   (une écriture de réévaluation par article, l'historique n'est pas modifié). Est-ce acceptable ? Quel compte
   prend l'écart ?
4. Après ce passage, est-il acceptable que les coûts de projets passés restent valorisés TTC et les nouveaux
   HT, ou faut-il figer l'historique ?

## Remises

5. **Arrondi d'une remise.** Nous calculons le montant d'une ligne ainsi : quantité × prix unitaire × (1 − remise
   %), arrondi une seule fois au centime sur le total de la ligne (et non pas arrondir d'abord le prix unitaire
   remisé puis multiplier). Est-ce correct ?
6. Sur la facture, nous affichons : prix unitaire avant remise, % de remise, montant de la ligne. Est-ce
   conforme aux mentions obligatoires (CGI art. 145) ?
7. L'arrondi « au plus proche, 0,5 vers le haut » convient-il pour la future facture électronique DGI ?

## Questions déjà posées (toujours ouvertes)

8. **TVA selon les débits.** Une société au régime des débits : la TVA est due à la facturation et non à
   l'encaissement. Confirmez-vous que la TVA sur avances reçues suit aussi ce régime, et comment la régulariser
   à la facture finale ?
9. **Factures d'acompte.** Comment la facture finale doit-elle reprendre un acompte déjà facturé (déduction en
   HT et TVA sur la facture finale, ou avoir séparé) ?

## Espèces et déclaration

10. **Paiement en espèces au-delà des plafonds** (CGI art. 106-II : 5 000 DH TTC par jour et 50 000 DH par mois
    et par fournisseur). La TVA non déductible porte-t-elle sur la seule part qui dépasse le plafond, ou sur tout
    le montant de la facture ?
11. **Date limite de déclaration de TVA.** Nous prévoyons le 20 du mois suivant (mensuel) ou du mois suivant le
    trimestre (trimestriel). Est-ce correct pour 2026 ?

12. **Arrondi de la TVA.** Aujourd'hui la TVA est calculée et arrondie ligne par ligne, puis additionnée (même
    total sur la facture, la facture électronique et la comptabilité). Exemple : 3 lignes de 10,02 DH HT à 20 %
    donnent 3 × 2,00 = 6,00 DH de TVA, alors qu'un arrondi unique par taux donnerait 30,06 × 20 % = 6,01 DH.
    L'arrondi ligne par ligne est-il acceptable, ou faut-il arrondir une seule fois par taux sur la facture ?

Merci. Les réponses seront appliquées dans le logiciel et vérifiées par des tests.

## Questions complémentaires (après les premières réponses)

13. **Facture TTC (prix saisis TTC)** : la TVA par taux peut différer d'un centime de la formule stricte base × taux. Acceptable en attendant le validateur DGI ?
14. **Avoirs sur anciennes factures** : ils gardent l'arrondi ligne par ligne de la facture d'origine. D'accord ?
15. **Passage TTC → HT d'un stock** : nous attribuons le stock en main aux réceptions les plus récentes (dernier entré). Est-ce acceptable comme règle d'attribution ?
16. **Exercice courant ou clos** : décidé par la date de réception de chaque lot. D'accord ?
17. **Sociétés où la TVA n'a pas été récupérée en 3455** : traitement au cas par cas — quelles pièces voulez-vous ?
18. **Projets en cours (313)** : sur quelle base les ramener en HT ?
19. **Prorata définitif de fin d'année** : faut-il régulariser le coût du stock en fin d'exercice ?
