export default [
  {
    slug: 'planifier-ordres-fabrication-atelier',
    title: 'Gestion des ordres de fabrication et des besoins en matières',
    description: 'Passez des commandes clients au planning d’atelier. Calculez les matières à réserver ou à acheter par ordre de fabrication, avec un exemple en dirhams.',
    h1: 'Gestion des ordres de fabrication et des besoins en atelier',
    lead: 'Pour tenir les dates promises, chaque ordre de fabrication doit préciser ce qui sera produit, quand les matières seront nécessaires et quand l’équipe pourra s’en servir. Calculez ces besoins avant de donner le feu vert à l’atelier.',
    crumb: 'Ordres de fabrication',
    card: ['Planifier les ordres de fabrication', 'Calculer les besoins en matières, réserver les composants et décider quoi lancer.'],
    keywords: [
      { k: 'gestion des ordres de fabrication', intent: 'commercial' },
      { k: 'planning de production en atelier', intent: 'informationnel' },
      { k: 'nomenclature de fabrication', intent: 'informationnel' },
      { k: 'calcul des besoins en matières', intent: 'informationnel' },
      { k: 'réserver les matières pour un ordre', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'ordre', h2: '1. Établir le planning de production en atelier', toc: 'Demande et planning',
        body: `<p>Partez des commandes confirmées. Remontez les étapes depuis la date d’expédition demandée. Notez les jours nécessaires pour la finition, l’assemblage et la préparation des composants. Retenez la date à laquelle les matières devront être au poste de travail. Une commande prévue pour vendredi peut nécessiter les profilés dès le mardi, même si la livraison du fournisseur est prévue le mercredi.</p>
<p>Pour chaque ordre de fabrication, indiquez le produit, la version technique, la quantité, la date de lancement visée et le poste qui doit commencer. Associez-y les commandes à servir. Si vous regroupez deux commandes dans un ordre pour limiter les changements de réglage, gardez la quantité destinée à chaque client pour savoir qui pourra être livré lorsque la série sera prête.</p>
<p>Convenez d’une règle de priorité entre les commandes, par exemple les dates promises et la disponibilité des composants. Écrivez la raison d’une exception. L’équipe pourra retrouver pourquoi un ordre a été avancé si une matière manque à un autre ordre.</p>`,
      },
      {
        id: 'nomenclature', h2: '2. Vérifier la nomenclature de fabrication', toc: 'Composants',
        body: `<p>Décrivez les composants de chaque produit, leur quantité par unité, l’unité de mesure et le moment où ils seront utilisés. Distinguez les barres, les mètres linéaires et les pièces prédécoupées selon la façon dont le dépôt les réserve. Si vous achetez du métal en longueurs standard, calculez le nombre de longueurs à prévoir à partir du rendement de découpe que vous avez vérifié à l’atelier.</p>
<p>Tenez la version de la nomenclature à côté de la date de début d’utilisation. Une pièce peut garder la même référence commerciale et recevoir un autre renfort ou une autre finition. Confirmez les substitutions avant de réserver les matières. Si la consommation courante comprend des rebuts, intégrez une hypothèse fondée sur vos relevés et notez-la pour que l’équipe puisse comparer le prévu au réel.</p>
<p>L’OFPPT présente le calcul des besoins et l’ordonnancement dans sa formation à la méthode MRP. Pour commencer à l’échelle d’une petite équipe, une liste datée des ordres et de leurs composants suffit à identifier les ruptures susceptibles de retarder une fabrication.</p>`,
      },
      {
        id: 'besoins', h2: '3. Faire le calcul des besoins en matières à la date utile', toc: 'Besoin net',
        body: `<p>Multipliez chaque quantité de composant par le nombre de produits à fabriquer. Consultez le stock du site où se fait le travail, retranchez les réservations pour d’autres ordres et ajoutez les réceptions confirmées qui seront disponibles avant le lancement. Vérifiez le délai nécessaire pour contrôler et mettre la matière en rayon. Une livraison prévue le jour même peut laisser trop peu de temps pour préparer la série.</p>
<p>Dans l’exemple, l’atelier doit fabriquer <strong>40 supports</strong> et utilise deux profilés prédécoupés par support. Il lui en faut 80. Sur les 55 profilés présents, 15 sont réservés pour une autre commande, ce qui laisse 40 unités mobilisables. Une réception de 16 autres profilés confirmée avant le lancement porte la quantité disponible prévue à 56. Le besoin à couvrir est de <strong>24 profilés</strong>. Au prix d’achat supposé de 65 DH par profilé, l’achat complémentaire coûterait <strong>1 560 DH</strong> avant les frais éventuels.</p>
<p>Si les 16 profilés attendus sont effectivement reçus et que l’autre achat doit être livré plus tard, le premier lot peut couvrir 28 supports. Les 12 supports restants nécessitent les 24 profilés complémentaires. Avant de décider de lancer deux lots, vérifiez le temps de réglage et confirmez à quelle date le client peut recevoir chaque partie.</p>`,
      },
      {
        id: 'lancement', h2: '4. Réserver les matières pour un ordre et décider du lancement', toc: 'Réservation',
        body: `<p>Une fois les quantités vérifiées, réservez-les pour l’ordre concerné et communiquez au dépôt la date à laquelle elles seront prises. Vérifiez aussi les postes et les équipes disponibles. Même lorsque la matière est prête, une opération déjà planifiée peut occuper la machine. Gardez une date réaliste pour le lot et faites confirmer l’ordre de passage par le responsable de l’atelier.</p>
<p>Si un composant manque, ouvrez une action précise. Vous pouvez acheter la quantité restante, demander un transfert entre dépôts ou, après validation technique, employer une référence de substitution. Pour un fractionnement, indiquez clairement ce que l’équipe peut lancer et ce qui reste en attente. Dans tous les cas, transmettez au service commercial la nouvelle date calculée à partir de la disponibilité confirmée.</p>
<p>Dans son enquête de décembre 2026, le HCP rapporte des difficultés d’approvisionnement signalées par des entreprises manufacturières. À votre échelle, vérifiez les composants risqués en premier lors de la réunion de planning. Identifiez chaque matière dont une rupture bloquerait plusieurs ordres et confirmez sa date de réception avec les achats.</p>`,
      },
      {
        id: 'suivi', h2: '5. Reprendre le planning à partir de ce que l’atelier a exécuté', toc: 'Suivi atelier',
        body: `<p>Enregistrez le démarrage et la fin des étapes, les consommations et les anomalies. Si la découpe a consommé plus que prévu, vérifiez ce qui reste disponible pour les autres ordres du même composant. Le responsable qui suit le stock peut alors revoir les réservations pendant que l’atelier décide si la série peut continuer.</p>
<p>À la fin d’un ordre, rapprochez le prévu et le consommé. Notez si l’écart est dû au produit, à la version, à la matière livrée ou à une erreur d’unité. Pour un écart qui se répète, corrigez la nomenclature avant de relancer une série comparable. Pour un incident ponctuel, gardez le motif et mesurez ses effets sur les dates promises. Suivez aussi les quantités réservées qui peuvent être libérées après la clôture de l’ordre.</p>
<p>Dans Mosaid, vous pouvez suivre les étapes et les matières consommées dans l’atelier. Découvrez la <a href="logiciel-gestion-production-atelier.html">page Gestion de production</a> ou <a href="inscription/">créez votre compte</a> pour voir comment suivre une fabrication entre le dépôt et le poste de travail.</p>`,
      },
    ],
    faq: [
      ['Dois-je inclure une réception fournisseur dans les matières disponibles ?', 'Intégrez-la au disponible prévisionnel seulement si sa date est confirmée et vous laisse le temps de réceptionner et préparer les matières avant l’étape qui les utilise.'],
      ['Quand faut-il revoir la nomenclature ?', 'Revoyez-la quand une version change ou qu’un même écart de consommation revient sur plusieurs fabrications comparables. Datez la version retenue pour les prochains ordres.'],
    ],
    related: ['cout-de-revient-atelier', 'suivi-commandes-fournisseurs', 'fiche-stock-par-depot'],
    sources: [
      'OFPPT, formation Gestion de la production par la méthode MRP, besoins, ordonnancement et suivi — https://www.ofppt.ma/fr/formations-inter-entreprises/gestion-de-la-production-par-la-methode-mrp',
      'OFPPT, formation Gestion de production, planification et suivi des résultats — https://newweb.ofppt.ma/fr/formations-inter-entreprises/gestion-de-production-0',
      'Haut-Commissariat au Plan, enquêtes trimestrielles de conjoncture auprès des entreprises, 4e trimestre 2026, publiées le 3 décembre 2026 — https://www.hcp.ma/file/249728/',
    ],
  },
];
