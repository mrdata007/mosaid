export default [
  {
    slug: 'bon-livraison-client',
    title: 'Comment faire un bon de livraison client ?',
    description: 'Préparez un bon de livraison client, suivez les quantités remises et le reliquat, et enregistrez les réserves. Exemple de livraison partielle en DH.',
    h1: 'Comment faire un bon de livraison pour une commande client ?',
    lead: 'Quand une commande part en plusieurs fois, le bon de livraison permet au magasin, au client et à la facturation de s’appuyer sur les quantités de chaque remise. Il se prépare avant le départ et se complète avec le résultat de la réception.',
    crumb: 'Bon de livraison client',
    card: ['Faire un bon de livraison', 'Documenter chaque remise et calculer le reste à livrer quand la commande est fractionnée.'],
    keywords: [
      { k: 'comment faire un bon de livraison', intent: 'informationnel' },
      { k: 'bon de livraison client', intent: 'informationnel' },
      { k: 'bon de livraison partielle', intent: 'informationnel' },
      { k: 'reste à livrer', intent: 'informationnel' },
      { k: 'logiciel de gestion des bons de livraison', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'preparer', h2: '1. Partir de la commande confirmée', toc: 'Préparation',
        body: `<p>Avant de préparer les colis, relevez le numéro de commande, l’adresse exacte de livraison, le contact sur place et la date prévue. Appelez le client si la commande mentionne une adresse de facturation et plusieurs sites de réception. Affectez chaque ligne au bon départ. Une même commande peut regrouper des pièces à remettre à un atelier et d’autres à envoyer sur un chantier.</p>
<p>Pour chaque référence, reprenez l’unité convenue et la quantité à expédier pour cette remise. Si une palette contient plusieurs cartons, précisez combien d’unités elle regroupe lorsque le client vérifie les quantités à la pièce. Joignez, si nécessaire, le détail des colis ou les numéros de lots. Gardez la différence entre le volume prévu au départ et ce qui reste à préparer au dépôt.</p>
<p>Communiquez le nombre de colis et le créneau au destinataire avant le départ. Si le site exige un point de remise ou une personne précise à l’arrivée, inscrivez ces renseignements dans la consigne de livraison.</p>`,
      },
      {
        id: 'document', h2: '2. Remplir un bon de livraison client', toc: 'Le document',
        body: `<p>Attribuez un numéro et une date au bon. Faites figurer la référence de commande, les coordonnées du fournisseur et du destinataire, l’adresse de remise et les articles. Pour chaque ligne, précisez la désignation, l’unité et la quantité à remettre. Ajoutez des emplacements pour la quantité acceptée, les réserves et le nom de la personne qui réceptionne. Prévoyez une place pour la date de remise et sa signature ou la confirmation écrite convenue.</p>
<p>Décidez qui met à jour les quantités au départ et qui saisit le résultat de la remise. Le magasinier confirme le chargement, tandis que le bureau ou le livreur reprend le résultat constaté sur place. Lorsqu’une personne corrige un chiffre de préparation après le départ, gardez la quantité initialement expédiée et le résultat final pour comprendre l’écart. Joignez la copie retournée par le destinataire à la commande.</p>`,
      },
      {
        id: 'partielle', h2: '3. Émettre un bon de livraison partielle et calculer le reliquat', toc: 'Exemple en DH',
        body: `<p>Prenons une commande de 100 pièces à 45 DH hors taxes, soit <strong>4 500 DH</strong>. Vous préparez 60 pièces pour le premier départ. Le client en accepte 58 et refuse 2 pièces abîmées. Sur ce premier bon, notez 60 remises au contrôle, 58 acceptées et 2 refusées. Le reste à livrer est de 42 pièces si les 2 refusées sont à remplacer. Enregistrez leur retour ou leur mise à part quand vous les récupérez.</p>
<p>Si vos conditions prévoient de facturer les quantités acceptées, la première remise représente 58 × 45 DH, soit <strong>2 610 DH hors taxes</strong>. La seconde remise de 42 pièces, si elle est acceptée en totalité, représente 1 890 DH. Reliez le second bon à la même commande et gardez chaque quantité datée. Les deux valeurs réunies ramènent le suivi aux 4 500 DH de départ.</p>
<p>Si le client renonce aux 2 pièces au lieu de demander un remplacement, conservez sa confirmation et mettez à jour le reliquat attendu avant de préparer la seconde livraison.</p>`,
      },
      {
        id: 'reserves', h2: '4. Consigner les réserves à la réception', toc: 'Réserves',
        body: `<p>Quand la réception révèle un défaut, demandez un relevé précis. « Deux pièces fendues du colis 3 » est plus utile que « problème de livraison ». Indiquez la ligne, la quantité et ce que le client décide d’accepter. Lorsqu’une photo ou un numéro de colis aide à identifier ce qui s’est passé, associez-le au bon. La personne qui traite l’écart peut ainsi distinguer un article de mauvaise référence d’un colis abîmé.</p>
<p>Fixez ensuite une date de reprise, de remplacement ou de réponse, et indiquez le nom de la personne chargée de prévenir le client. Si le destinataire ne peut pas vérifier le contenu sur place, notez ce qui a été contrôlé et convenez d’un suivi écrit. Quand un bon signé manque au retour, demandez une confirmation en rappelant la date, le site et les quantités concernées.</p>`,
      },
      {
        id: 'facturer', h2: '5. Rapprocher la remise, le stock et la facture', toc: 'Contrôle au bureau',
        body: `<p>À la fin de la journée, listez les bons revenus et ceux encore en attente de confirmation. Comparez les lignes acceptées aux quantités prévues sur la commande. Vérifiez que le dépôt a une trace du départ, du retour éventuel et de l’emplacement de tout article endommagé. Si l’écart vient d’une erreur de saisie, rattachez la correction au document d’origine pour éviter de compter une deuxième sortie.</p>
<p>Avant la facturation, relisez la règle de facturation convenue avec le client. Vérifiez les quantités déjà facturées et rattachez la nouvelle facture au bon ou aux bons concernés. Lorsqu’un service client demande où en est une commande, le registre doit lui permettre de donner trois chiffres précis. Il pourra indiquer la quantité confirmée pour la prochaine tournée, celle déjà acceptée et celle en attente d’une décision de remplacement.</p>
<p>Si vous cherchez un logiciel de gestion des bons de livraison, Mosaid permet de relier ses commandes, livraisons et factures. Consultez la <a href="logiciel-gestion-commerciale-negoce.html">page ventes et négoce</a> ou <a href="inscription/">créez votre compte</a> sur un exemple de remise partielle.</p>`,
      },
    ],
    faq: [
      ['Peut-on suivre plusieurs livraisons sur la même commande ?', 'Oui. Attribuez un numéro distinct à chaque remise et rattachez-le à la commande. Retenez les quantités acceptées de chaque bon pour calculer le reliquat.'],
      ['Où garder le détail des marchandises refusées ?', 'Notez-le sur le bon avec le motif et les quantités. Gardez une trace du retour ou de la mise à part de ces marchandises et de la réponse attendue.'],
    ],
    related: ['mentions-facture-maroc', 'inventaire-stock-minimum', 'delais-paiement-relance-impayes'],
    sources: ['OFPPT Academy, logistique, modules M312 et M314 sur la préparation de commandes et l’expédition — https://olms.ofppt.ma/course/index.php?categoryid=2473&lang=fr'],
  },
];
