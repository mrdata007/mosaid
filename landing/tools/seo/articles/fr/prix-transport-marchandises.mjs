export default [
  {
    slug: 'prix-transport-marchandises',
    title: 'Calcul du prix de transport de marchandises au Maroc',
    description: 'Chiffrez un trajet routier, le retour à vide et les frais de manutention. Exemple en dirhams pour transformer un coût de transport en devis client.',
    h1: 'Comment calculer le prix de transport de marchandises ?',
    lead: 'Un trajet de 180 km facturé au client peut faire rouler le véhicule sur 360 km. Avant de proposer un prix en dirhams, chiffrez les kilomètres réellement parcourus et le temps mobilisé par la prestation.',
    crumb: 'Prix du transport',
    card: ['Calculer le prix d’un transport', 'Distance réelle, temps, retour à vide et prix du trajet proposé au client.'],
    keywords: [
      { k: 'calcul prix transport marchandises', intent: 'informationnel' },
      { k: 'coût kilométrique du transport', intent: 'informationnel' },
      { k: 'prix de transport par km', intent: 'informationnel' },
      { k: 'retour à vide', intent: 'informationnel' },
      { k: 'devis de transport de marchandises', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'mission', h2: '1. Décrire le trajet et la prestation demandés', toc: 'Demande client',
        body: `<p>Relevez le lieu d’enlèvement et celui de livraison, l’heure à laquelle la marchandise sera prête et le créneau attendu à l’arrivée. Demandez le nombre de colis ou palettes, les dimensions et le poids total. Clarifiez qui fournit la manutention à chaque extrémité. Un déchargement que votre équipe doit assurer change le temps de travail et les moyens à prévoir.</p>
<p>Demandez aussi s’il existe plusieurs destinataires, un accès difficile ou un besoin particulier, comme garder des produits à une température donnée. Dans le devis, identifiez les informations confirmées et celles que le client doit encore préciser. Notez les arrêts supplémentaires avec le temps de service à chacun. Vous pourrez ainsi distinguer le prix du trajet de celui d’une prestation différente, par exemple une livraison dans trois magasins.</p>`,
      },
      {
        id: 'kilometres', h2: '2. Estimer le coût kilométrique du transport', toc: 'Distance et coût',
        body: `<p>Calculez la distance d’approche depuis le lieu où part le véhicule, la distance chargée puis le retour prévisible. Si vous n’avez pas de chargement de retour confirmé, chiffrez un retour à vide dans le scénario de départ. Si vous optez pour un trajet mutualisé, identifiez les parties que les différentes missions partagent et répartissez les coûts communs sur une base que vous pouvez expliquer.</p>
<p>Reprenez vos relevés internes pour estimer le coût variable par kilomètre. Utilisez une période ou des trajets comparables, avec les dépenses que vous avez choisi de ranger dans ce taux, comme le carburant et l’usure variable. Gardez aussi la date de mise à jour. Comparez les kilomètres réellement parcourus sur les missions précédentes et ajustez l’hypothèse lorsque le parcours ou le type de véhicule change.</p>`,
      },
      {
        id: 'temps', h2: '3. Ajouter le temps de travail et les frais du trajet', toc: 'Temps et frais',
        body: `<p>Comptez le temps du conducteur et de l’équipe mobilisée, du départ au retour, y compris le chargement, le déchargement et l’attente prévue. Ajoutez les péages, prestations de manutention et autres frais spécifiques que votre taux au kilomètre ne couvre pas. Pour les frais fixes que vous voulez répartir, choisissez une base stable, par exemple la demi-journée mobilisée. Vérifiez le contenu du taux horaire et du taux au kilomètre pour imputer chaque charge une fois.</p>
<p>Si vous achetez le trajet à un sous-traitant, partez du prix de sa proposition datée. Ajoutez votre propre travail de coordination et les prestations que vous prenez en charge. Vérifiez les suppléments qu’il pourrait vous facturer, comme une attente hors du créneau prévu. Décrivez vos hypothèses dans le dossier interne afin de pouvoir refaire le calcul avant de confirmer le prix au client.</p>`,
      },
      {
        id: 'prix', h2: '4. Calculer le prix du transport de marchandises', toc: 'Exemple en DH',
        body: `<p>Dans un exemple pédagogique, une livraison est distante de <strong>180 km</strong> du dépôt et le retour se fait à vide. On retient 360 km à 2,50 DH de coût variable par kilomètre, soit 900 DH. Ajoutez 420 DH pour le temps du conducteur, 120 DH de péages, 160 DH de manutention et 300 DH de frais fixes imputés. Le coût estimé atteint <strong>1 900 DH</strong>. Une majoration de 20 % sur ce coût représente 380 DH, soit un forfait proposé de <strong>2 280 DH hors taxes</strong>.</p>
<p>Le prix de transport par km peut être comparé sur deux bases. Le forfait représente environ 6,33 DH par kilomètre roulé ou 12,67 DH par kilomètre de trajet chargé. Quand le client demande un prix au kilomètre, écrivez la base dans l’offre. Ces chiffres sont des hypothèses de calcul pour un trajet précis. Reprenez vos propres coûts et votre propre distance pour un devis réel.</p>`,
      },
      {
        id: 'devis', h2: '5. Présenter un devis de transport de marchandises', toc: 'Devis au client',
        body: `<p>Indiquez les adresses, le type de marchandise, les quantités, le créneau et les services inclus. Choisissez une présentation simple pour le client, par trajet, par palette ou selon une autre unité explicite. Si vous facturez par palette, notez le nombre d’unités couvert par le prix et ce qui se passe si la quantité change. Ajoutez les conditions de validité du prix, les pièces de livraison attendues et la façon de traiter une attente ou un second passage.</p>
<p>Pour une attente imprévue, relevez la durée et la cause et demandez au client une décision selon les conditions convenues. Conservez la trace du nouvel horaire lorsqu’un quai indisponible déplace la livraison. Cette information aide à relire le prix avec le client et à améliorer l’estimation de temps utilisée pour les missions suivantes.</p>`,
      },
      {
        id: 'revue', h2: '6. Revoir le calcul après la livraison', toc: 'Contrôle après trajet',
        body: `<p>Rapprochez la distance, les frais justifiés et la durée réelle de ce que vous aviez chiffré. Signalez le poste qui explique l’écart, par exemple un détour suivi lors de plusieurs livraisons au même site. Si une hypothèse se vérifie plusieurs fois, adaptez le calcul utilisé pour les devis suivants. Lorsque vous obtenez un chargement de retour récurrent, recalculez la répartition entre l’aller et le retour avant de revoir votre prix commercial.</p>
<p>Pour présenter vos postes et conserver le devis client, voyez la <a href="logiciel-gestion-commerciale-negoce.html">gestion commerciale de Mosaid</a> ou <a href="inscription/">créez votre compte</a> avec votre prochain chiffrage de prestation.</p>`,
      },
    ],
    faq: [
      ['Comment chiffrer le retour quand un chargement reste possible ?', 'Incluez les kilomètres du retour dans le scénario de base. Préparez une variante si vous avez une confirmation et une règle claire pour répartir les frais.'],
      ['Un même prix au kilomètre convient-il pour deux trajets de distance égale ?', 'Comparez aussi le temps, les péages, la manutention et l’état du retour. Ces postes peuvent justifier des forfaits différents.'],
    ],
    related: ['cout-de-revient-atelier', 'mentions-facture-maroc', 'delais-paiement-relance-impayes'],
    sources: ['OFPPT Academy, Exploitation option Transport, modules M203 et M209 sur l’opération de transport et les engagements commerciaux — https://olms.ofppt.ma/course/index.php?categoryid=1423'],
  },
];
