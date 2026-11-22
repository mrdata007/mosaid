# Mosaid — Questions de suivi pour l'expert-comptable

Merci pour votre revue des 17 points du 20 novembre. Vos réponses ont été intégrées dans Mosaid. En particulier :
- stock passé en comptabilité une fois par mois par défaut ;
- TVA au décaissement effectif ;
- plafond espèces ;
- codes d'exonération art. 91 / 92 / 94 ;
- écriture d'à-nouveaux numérotée ;
- RAS de TVA à l'encaissement ;
- écritures non modifiables (extourne uniquement).

Quelques points ne correspondent pas à la liste CGNC ou aux textes publiés que nous avons pu consulter. Nous avons besoin de votre avis avant de mettre la comptabilité en service pour la société pilote.

---

## Plan de comptes et ouverture

**1. Compte 8900 / 8901.** La liste CGNC publiée s'arrête, en classe 8, aux comptes de résultat (8100 à 8800). Nous n'y trouvons ni 8900, ni 8901 / 8902. Nous avons créé un compte technique `8900 Bilan d'ouverture`, hors liasse. Il doit être soldé à 0,00 : sinon une alerte s'affiche et la clôture du premier exercice est bloquée. Est-ce acceptable ainsi, ou préférez-vous un autre numéro ?

**2. Écriture d'à-nouveaux.** À la clôture, Mosaid passe une écriture qui solde tous les comptes de bilan au dernier jour de l'exercice. Il passe ensuite une écriture d'ouverture numérotée au journal AN, le premier jour de l'exercice suivant, avec le détail par tiers, sans compte pivot 8901 / 8902. Cette forme vous convient-elle pour le contrôle fiscal et pour l'export Simpl-IS ?

**3. Écarts de caisse.** Vous citez 6585 / 7585 ou 6586 / 7586. Dans notre liste :
- 6585 = créances devenues irrécouvrables ;
- 7586 = dons, libéralités et lots reçus ;
- 6588 / 7588 = autres charges / produits non courants des exercices antérieurs.

Comme vous le conseillez, nous passons l'écart en 3497 / 4497. Quels comptes définitifs faut-il proposer ensuite ?

---

## TVA

**4. Plafond espèces (art. 106-II).** Les plafonds de 5 000 DH TTC par jour et de 50 000 DH par mois, par fournisseur, sont paramétrés. Au-delà de ces plafonds, quelle TVA est perdue ?
- seulement celle de la fraction excédentaire (votre réponse, notre réglage par défaut) ;
- ou la totalité de la TVA des paiements concernés (lecture d'autres sources).

Les dépenses en espèces sans fournisseur identifié sont déjà non déductibles.

**5. Cadeaux (art. 106-I).** Vous indiquez un seuil de 100 MAD TTC par cadeau. Une source publiée dit que ce seuil vaut pour l'IS et non pour la TVA. Lequel retenir ? Merci de valider aussi la liste des catégories à cocher « TVA non déductible ».

**6. RAS de TVA : champ d'application.** D'après un guide publié sur l'article 117 :
- **IV** = biens d'équipement et travaux, 100 % seulement sans attestation de régularité fiscale, l'État et les organismes soumis aux marchés publics étant exclus ;
- **V-a** = État et organismes publics, 75 %, prestations de services listées ;
- **V-b** = clients privés, sur des prestations rendues par des personnes physiques ;
- **V-c** = grandes entreprises, à partir du 1er juillet 2026.

Sur un marché de **travaux**, la ligne « retenue à la source » d'un décompte est-elle bien une RAS de TVA ? Mosaid n'applique aucun taux : il enregistre le montant, la date et la référence de l'attestation.

**7. RAS de TVA : côté payeur.** La société pilote doit-elle elle-même retenir la TVA de ses fournisseurs (art. 117-IV, fournisseur sans attestation) ? Ce cas n'est pas prévu dans cette version.

**8. Relevé des déductions Simpl-TVA.** Vous annoncez 8 champs et en listez 12. Nous avons repris les 12 et ajouté le nom du fournisseur. Pouvez-vous nous transmettre :
- le cahier des charges du fichier, ou un fichier XML d'exemple ;
- la table des modes de paiement 1 à 7.

En attendant, le relevé s'exporte en CSV.

**9. Avances clients.** Voici comment Mosaid traite une avance aujourd'hui :
- la TVA est déclarée à l'encaissement, au taux saisi sur le paiement, par un compte de régularisation `34582` ;
- elle est annulée lors de l'imputation de l'avance sur la facture ;
- l'avance figure en 4421 à chaque fin de mois (virement automatique 3421 → 4421, extourné le lendemain), et non le jour même.

Est-ce suffisant ?

**10. Stock.** Par défaut, Mosaid passe une écriture de variation par mois, à la clôture du mois (31xx contre 6114 / 6124x / 7132x), calculée sur le stock valorisé au CMUP. L'inventaire permanent reste une option par dossier. D'accord ?

**11. Dépenses et date de déduction.** Dans Mosaid, une dépense est toujours payée le jour même (caisse ou banque) ; une facture non payée est une facture fournisseur. La TVA d'une dépense est donc déduite à sa date. Pour les chèques et LCN, la TVA est déduite à la date de débit en banque. La tolérance « remise dans le même mois » est une option, désactivée par défaut. D'accord ?

**12. Pénalités et retenue de garantie.**
- **Pénalités :** la TVA de la part compensée par la pénalité est déclarée le jour du premier règlement du décompte.
- **Retenue de garantie :** passée en 3423 pour le montant TTC retenu, avec la TVA déclarée à l'encaissement de la retenue.

Ces deux traitements vous conviennent-ils ? Pour une destruction de marchandises, souhaitez-vous que Mosaid enregistre la référence du PV d'huissier ?

---

## Comptes par défaut

**13. Remises fournisseurs hors achats de marchandises ou de matières.** Pour une remise obtenue sur un loyer (6131), un transport (6142) ou une immobilisation, quel compte utiliser : 6129 par défaut, le compte d'origine, ou 6139 / 6149 ?

**14. Compte par défaut des dépenses.** Vous proposez 61251, qui est « achats de fournitures non stockables (eau, électricité) » dans notre liste. Une dépense dont la catégorie n'est pas encore rattachée y apparaîtrait comme de l'eau ou de l'électricité. Confirmez-vous ce compte, ou préférez-vous bloquer la validation tant que la catégorie n'a pas de compte ?

---

## Validation

**15. Accord écrit.** Comme vous l'avez proposé, nous vous enverrons :
- le plan de comptes ;
- la matrice des schémas d'écritures (débit / crédit pour chaque opération), avec vos points 5, 6, 7, 15, 16 et 17 intégrés.

Pouvez-vous nous donner votre **accord écrit** sur ces deux documents ? La comptabilité ne sera mise en service pour la société pilote qu'après cet accord.

Merci beaucoup.
