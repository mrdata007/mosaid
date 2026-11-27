# Réponses aux questions comptables et fiscales — Mosaid

**Date :** 27/11/2026  
**Logiciel :** Mosaid (gestion PME marocaines : ventes, achats, stock, comptabilité)  
**Objet :** Confirmation des règles comptables, fiscales (CGNC, CGI 2026, doctrine DGI) et normes de facturation électronique (UBL 2.1 / EN 16931) avant implémentation et validation finale par l'expert-comptable.

---

## 1. Stock et TVA

### 1.1. Valeur du stock d'une société qui récupère la TVA (HT et CMUP)
**Réponse : Oui, c'est la règle du CGNC.**

Le coût d'acquisition des stocks exclut les taxes légalement récupérables (la TVA déductible est comptabilisée en `3455`) et inclut le prix d'achat net des RRR commerciaux, les droits de douane, les taxes non récupérables et les frais accessoires directement attribuables (transport, transit, assurance). Pour les biens interchangeables, le **CMUP** (après chaque entrée ou par période de stockage) et le **FIFO (PEPS)** sont les deux seules méthodes admises.

* **Références :** CGNC (*Méthodes d'évaluation — Évaluation des stocks* et Classe 3) ; Loi n° 9-88 (art. 5 et 14).

### 1.2. Prorata et TVA non déductible (CGI art. 104 et 106)
**Réponse : Oui, elle s'ajoute au coût d'achat en stock.**

Toute fraction de TVA non récupérable (qu'elle provienne d'une exclusion du droit à déduction de l'art. 106 ou de l'application du prorata de l'art. 104) constitue une taxe non récupérable et doit être incorporée au coût d'entrée de l'article en stock.

* **Références :** CGNC (*Méthodes d'évaluation — Coût d'acquisition*) ; CGI 2026, art. 104, 105 et 106.

### 1.3. Société qui passe de TTC à HT (correction d'erreur)
**Réponse : Ne pas réécrire l'historique est conforme, mais le calcul par « part moyenne » est risqué.**

Le CGNC interdit de modifier rétroactivement les écritures passées (toute correction d'erreur doit laisser lisible l'enregistrement initial erroné, et le bilan d'ouverture est intangible). En revanche, appliquer une **part moyenne de TVA** est risqué en contrôle fiscal si le stock mélange des articles à 20 %, 10 % et exonérés : il faut retirer la **TVA réelle par article/taux** avec un état justificatif détaillé.

* **Compte d'écart :**
  * Si la TVA avait déjà été portée en `3455` (seule la valorisation du stock était surévaluée en TTC) : créditer le compte de stock (`311`/`312`) par le débit de la **variation de stocks** (`6114` / `6124`) pour la quote-part de l'exercice en cours, ou du compte **`6588` (Autres charges non courantes des exercices antérieurs)** pour la quote-part issue d'un exercice clos, avec mention à l'ETIC.
  * Si la TVA n'avait jamais été comptabilisée en `3455` : l'écriture de régularisation fiscale doit être validée au cas par cas par l'expert-comptable.
* **Références :** CGNC (*Principe d'intangibilité du bilan d'ouverture*, règles de correction d'erreurs, comptes `6114`/`6124` et `6588`).

### 1.4. Coûts de projets passés en TTC vs nouveaux en HT
**Réponse : Figer l'historique comptable est obligatoire.**

En comptabilité générale, les exercices clos ne sont jamais retraités (intangibilité du bilan d'ouverture). En suivi analytique de projets, conserver les anciens projets clos en TTC et valoriser les nouveaux en HT est acceptable à condition d'afficher un **marqueur clair de date de bascule (« valorisé TTC »)** pour éviter de fausser les comparaisons de marges.

* **Exception :** Les **projets encore en cours** à la clôture inscrits à l'actif (`313` Produits en cours) doivent être ramenés en HT comme le stock, avec mention en ETIC.
* **Références :** CGNC (*Principe de permanence des méthodes* et *Intangibilité du bilan d'ouverture*).

---

## 2. Remises

### 2.1. Arrondi d'une remise sur le total de la ligne
**Réponse : Oui, c'est la bonne méthode.**

Calculer le montant net de ligne selon la formule :

$$\text{Montant net ligne} = \text{arrondi}_{2}\!\left(\text{quantité} \times \text{prix unitaire} \times \left(1 - \text{remise}\%\right)\right)$$

Arrondir une seule fois à 2 décimales sur le montant net de la ligne évite les dérives d'arrondi cumulatives sur les grandes quantités. Cette logique correspond exactement à l'ordre de calcul des standards **UBL 2.1 / EN 16931**, où le prix unitaire peut garder plus de 2 décimales tandis que le montant net de ligne est arrondi au centime.

* **Références :** Usages comptables CGNC ; règles de calcul UBL 2.1 / EN 16931.

### 2.2. Affichage sur la facture (PU avant remise, % de remise, montant ligne)
**Réponse : Oui, conforme à l'art. 145-III du CGI.**

Cet affichage satisfait l'exigence de détail des prix unitaires, quantités et montants, sous réserve que la facture porte toutes les autres mentions obligatoires :
* Numérotation continue et date ;
* Identité et identifiants du vendeur (IF, TP, RC + ville du tribunal, ICE) ;
* Identité et **ICE du client professionnel** ;
* Total HT, **taux et montant de TVA ventilés par taux**, total TTC et modalités de paiement.

Les remises figurant **sur la facture** viennent directement en diminution de la base HT et n'entrent pas dans la déclaration annuelle de l'article 151 (qui ne concerne que les RRR accordés **après facturation**).

* **Références :** CGI 2026, art. 145-III, 145-VIII, 119 et 151 ; Code de commerce, art. 49.

### 2.3. Arrondi « au plus proche, 0,5 vers le haut » pour la facture électronique DGI
**Réponse : Oui, c'est le standard attendu.**

Le décret d'application fixant les spécifications techniques définitives de la DGI n'est pas encore publié au Bulletin officiel fin 2026, mais les formats annoncés pour la plateforme *clearance* marocaine sont **UBL 2.1** et **UN/CEFACT CII**. Les profils de validation associés (EN 16931 / Peppol BIS Billing 3.0) appliquent par défaut l'arrondi commercial **round half-up (0,5 vers le haut)** à 2 décimales.

* **Références :** Spécifications annoncées DGI (UBL 2.1 / CII) ; EN 16931 / Peppol BIS Billing 3.0.

---

## 3. Questions déjà posées (toujours ouvertes)

### 3.1. TVA selon les débits et avances reçues
**Réponse : Attention — les avances encaissées avant facturation restent taxables à l'encaissement.**

L'option pour le régime des débits rend la TVA exigible à la facturation (inscription au débit du compte client), **mais ne reporte jamais l'exigibilité des sommes encaissées avant facturation**. L'article 95 du CGI prévoit expressément qu'en cas d'option pour les débits, *les encaissements partiels et les livraisons antérieurs au débit restent taxables*.

* **Régularisation à la facture finale :** La TVA est déclarée dès l'encaissement de l'avance (enregistrée au crédit du compte `4421` *Clients – avances et acomptes reçus*, idéalement appuyée par une facture d'acompte). Lors de la facture finale, l'acompte déjà taxé est déduit en HT et en TVA (avec référence à la facture d'acompte) afin que seule la **TVA sur le solde** devienne exigible au débit.
* **Références :** CGI 2026, art. 95 ; Note circulaire n° 717 (Tome 2).

### 3.2. Factures d'acompte
**Réponse : Déduction directe en HT et TVA sur la facture finale (pas d'avoir séparé).**

La facture d'avoir sert à annuler ou rectifier une facture (retour, erreur, RRR hors facture), non à solder un acompte. La pratique conforme consiste à établir la **facture finale pour le total de l'opération**, puis à y **déduire explicitement l'acompte déjà facturé** (en rappelant son numéro et sa date, avec ventilation **HT et TVA par taux**) pour afficher un **Net HT**, une **TVA nette sur le solde** et un **Net à payer TTC**. En comptabilité, l'acompte est soldé par virement du `4421` au crédit du `3421`.

* **Références :** CGI 2026, art. 95 et 145-III ; CGNC (compte `4421`).

---

## 4. Espèces et déclaration

### 4.1. Paiement en espèces au-delà des plafonds (CGI art. 106-II)
**Réponse : Seule la part qui dépasse le plafond est non déductible.**

L'article 106-II du CGI (en miroir de l'article 11-II pour l'IS/IR) limite la déduction de la TVA réglée en espèces *dans la limite de 5 000 DH TTC par jour et par fournisseur, sans dépasser 50 000 DH TTC par mois et par fournisseur*. Selon la doctrine administrative (**Note circulaire n° 726**), ces seuils fonctionnent comme des **plafonds** : la TVA reste déductible à hauteur de 5 000 DH TTC/jour (et 50 000 DH TTC/mois), et **seule la fraction excédentaire** est exclue du droit à déduction.

> **Rappel logiciel :** Surveiller également le seuil distinct de **20 000 DH par transaction** (CGI art. 193), qui expose le **vendeur** à une amende de **6 %** en cas d'encaissement en espèces (hors cas admis : chèque impayé justifié, versement direct sur compte bancaire du fournisseur, animaux vivants ou produits agricoles non transformés hors commerçants).

* **Références :** CGI 2026, art. 106-II, art. 11-II et art. 193 ; Note circulaire DGI n° 726.

### 4.2. Date limite de déclaration de TVA en 2026
**Réponse : Attention — fin du mois suivant en télédéclaration (et non le 20).**

Le délai « avant le 20 » des articles 110 et 111 ne vise que le dépôt papier. Pour la **télédéclaration et le télépaiement** prévus à l'article 155 du CGI (SIMPL-TVA, obligatoires pour les sociétés), la date limite légale est fixée **avant l'expiration du mois suivant** :
* **Régime mensuel :** dernier jour du mois suivant ;
* **Régime trimestriel :** dernier jour de janvier, avril, juillet et octobre.

Dans Mosaid, la date limite légale doit donc être paramétrée en **fin de mois** (le 20 pouvant servir uniquement de rappel interne optionnel).

* **Références :** CGI 2026, art. 110, 111 et 155 ; Calendrier fiscal DGI 2026.

### 4.3. Arrondi de la TVA (ligne par ligne vs une seule fois par taux)
**Réponse : Passer à l'arrondi unique par taux.**

Si l'arrondi ligne par ligne reste pratiqué aujourd'hui en facturation classique, il constitue une cause classique de rejet en facturation électronique normalisée (**UBL 2.1 / EN 16931**). La règle **BR-CO-17** (et **PEPPOL-EN16931-R004**) impose de calculer la TVA **une seule fois par taux sur le total des bases HT de ce taux** :

$$\text{BT-117} = \text{arrondi}_{2}\!\left(\text{BT-116} \times \text{taux}\right)$$

Sur une facture comportant de nombreuses lignes, l'écart cumulé entre l'arrondi ligne par ligne et l'arrondi par taux peut dépasser la tolérance du validateur XML et bloquer le *clearance*.

* **Recommandation Mosaid :** Arrondir chaque **montant net HT de ligne** à 2 décimales, additionner les bases HT **par taux**, puis calculer et arrondir la TVA **une seule fois par taux**.
* **Références :** CGI 2026, art. 145-III (ventilation par taux) ; UBL 2.1 / EN 16931 (règles `BT-116`, `BT-117`, `BR-CO-17`, `PEPPOL-EN16931-R004`).