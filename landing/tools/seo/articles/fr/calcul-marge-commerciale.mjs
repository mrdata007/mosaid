export default [
  {
    slug: 'calcul-marge-commerciale',
    title: 'Calcul de la marge commerciale et du prix de vente',
    description: 'Calculez la marge commerciale d’un produit en dirhams, distinguez taux de marge et taux de marque et fixez une remise maximale qui préserve votre marge.',
    h1: 'Comment calculer la marge commerciale avant une remise ?',
    lead: 'En négoce, une remise apparemment faible peut absorber une bonne part de la marge. Partez du coût d’achat réel d’une référence, puis calculez ce qui reste au prix net que votre commercial propose.',
    crumb: 'Marge commerciale',
    card: ['Calculer sa marge commerciale', 'Coût par unité, prix plancher et effet d’une remise sur une vente de gros.'],
    keywords: [
      { k: 'calcul marge commerciale', intent: 'informationnel' },
      { k: 'coût d’achat unitaire', intent: 'informationnel' },
      { k: 'différence entre taux de marge et taux de marque', intent: 'informationnel' },
      { k: 'calcul de remise maximale', intent: 'informationnel' },
      { k: 'gestion des tarifs de gros', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'cout-achat', h2: '1. Retrouver le coût d’achat unitaire', toc: 'Coût d’achat',
        body: `<p>Choisissez une référence, une unité de vente et un lot d’achat dont vous connaissez le prix net. Un carton acheté et des pièces vendues constituent deux unités. Si le carton contient 20 pièces, divisez son coût par 20 avant de le comparer au prix de vente d’une pièce. Gardez le même calcul pour les paliers de demi-gros et les commandes de détail.</p>
<p>Partez du prix d’achat après les réductions acquises. Ajoutez les frais d’approche que vous rattachez aux marchandises, comme le fret qui amène le lot à votre dépôt. Si un même trajet dessert plusieurs références, répartissez les frais sur un critère régulier, par exemple le poids pour un transport facturé au poids. Enregistrez la méthode à côté du calcul pour pouvoir refaire la comparaison au prochain arrivage.</p>
<p>Utilisez des chiffres hors taxes pour l’exemple de gestion ci-dessous et demandez à votre comptable quels coûts retenir dans votre situation. Datez le coût retenu. Un prix de fournisseur reçu ce matin aide à fixer le tarif des ventes à venir, tandis que le coût du lot sorti renseigne la marge des ventes déjà livrées.</p>`,
      },
      {
        id: 'taux', h2: '2. La différence entre taux de marge et taux de marque', toc: 'Deux pourcentages',
        body: `<p>Pour une marchandise revendue, soustrayez le coût d’achat au prix de vente net. Vous obtenez une marge en dirhams par unité. Le prix net tient compte des remises sur la vente. Multipliez le résultat par la quantité vendue pour obtenir la marge de la ligne lorsque le prix et le coût unitaires sont identiques sur toutes les unités.</p>
<ul>
<li>Le <strong>taux de marge</strong> mesure la marge en proportion du coût d’achat. Divisez la marge par le coût et multipliez par 100.</li>
<li>Le <strong>taux de marque</strong> mesure la marge en proportion du prix de vente net. Divisez la marge par le prix net et multipliez par 100.</li>
</ul>
<p>Indiquez le dénominateur dans la grille de prix. Le responsable peut vouloir garder 20 DH sur 100 DH de vente et le commercial comprendre qu’il peut simplement ajouter 20 % au coût. Faites un essai avec un produit réel et validez ensemble le prix qui correspond à l’objectif.</p>`,
      },
      {
        id: 'exemple', h2: '3. Calcul de la marge commerciale sur 40 unités', toc: 'Exemple en DH',
        body: `<p>Dans cet exemple pédagogique, une unité achetée 72 DH absorbe 6 DH de fret. Elle revient à <strong>78 DH</strong>. Au tarif de 104 DH, la marge vaut 26 DH par unité, soit 33,33 % du coût ou 25 % du prix de vente. Sur 40 unités, la marge atteint 1 040 DH.</p>
<p>Le client demande 10 % de remise sur les 40 unités. Le prix net descend à 93,60 DH et la marge à 15,60 DH par unité. Le taux de marque tombe à environ 16,67 %. Au total, la vente apporte 3 744 DH de chiffre d’affaires et 624 DH de marge sur un coût de 3 120 DH. Les 416 DH de remise ont réduit la marge initiale de 40 %. Ces chiffres illustrent le calcul, avec des prix supposés hors taxes.</p>
<p>Si le dépôt doit en plus organiser une livraison au client, calculez son effet dans une ligne distincte pour connaître la contribution de la commande après ce service. Cette étape aide à discuter avec le client d’un enlèvement sur place ou d’un forfait de livraison.</p>`,
      },
      {
        id: 'plancher', h2: '4. Calcul de la remise maximale à partir du prix plancher', toc: 'Prix plancher',
        body: `<p>Avec un objectif de 20 % du prix de vente, divisez 78 DH par 0,80. Le prix plancher ressort à 97,50 DH. Sur le tarif de 104 DH, vous pouvez donc retirer 6,50 DH par unité, soit 6,25 %. Si votre politique fixe un minimum en dirhams, ajoutez simplement ce minimum au coût. Avec 18 DH de marge minimale, le plancher serait de 96 DH.</p>
<p>Lorsque deux conditions s’appliquent, retenez le plancher le plus élevé et arrondissez le prix net dans le sens qui conserve votre objectif. Regardez aussi les remises cumulées. Une réduction de volume ajoutée à un tarif client déjà négocié doit être testée sur le prix réellement proposé. Faites remonter au responsable un prix sous le plancher avec la quantité, le motif et la date de validité souhaitée.</p>`,
      },
      {
        id: 'tarifs', h2: '5. Appliquer le calcul à la gestion des tarifs de gros', toc: 'Tarifs et suivi',
        body: `<p>Réunissez dans une grille la référence, le coût daté, le conditionnement, les paliers et le prix plancher. Fixez une date de revue. À chaque changement important de coût, contrôlez les commandes en cours et les devis encore ouverts avant d’appliquer le nouveau tarif. Pour un client régulier, vérifiez aussi les frais qui accompagnent la vente, comme les livraisons spécifiques et les reprises convenues.</p>
<p>En fin de mois, additionnez les marges en dirhams de vos lignes de vente, après prise en compte des retours qui affectent vos chiffres. Pour mesurer la marge moyenne sur le chiffre d’affaires, divisez la somme des marges par la somme des ventes nettes. Ainsi une petite vente et une grosse commande pèsent chacune selon leur montant. Repérez les références qui demandent une nouvelle négociation fournisseur ou un nouveau palier de prix.</p>
<p>Dans Mosaid, vous pouvez gérer des prix par quantité, des tarifs par client et des limites de remise. Explorez la <a href="logiciel-gestion-commerciale-negoce.html">gestion commerciale pour le négoce</a> ou <a href="inscription/">créez votre compte</a> avec une grille que vous utilisez déjà.</p>`,
      },
    ],
    faq: [
      ['Quel prix faut-il prendre quand je fais une remise ?', 'Prenez le prix unitaire réellement vendu après les réductions applicables à la ligne. Comparez-le au coût de la même unité.'],
      ['Comment calculer un prix pour une marge de 20 % sur la vente ?', 'Divisez le coût unitaire par 0,80. Écrivez « 20 % du prix de vente » dans le calcul pour garder une base de comparaison claire.'],
    ],
    related: ['cout-de-revient-atelier', 'inventaire-stock-minimum', 'mentions-facture-maroc'],
    sources: ['Conseil national de la comptabilité, Code général de la normalisation comptable, tome II, achats revendus et marge brute — https://www.finances.gov.ma/Publication/autres/2008/2264_code_comptable_tome2def.pdf'],
  },
];
