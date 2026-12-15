export default [
  {
    slug: 'suivi-commandes-fournisseurs',
    title: 'Suivi des commandes fournisseurs, de l’achat au paiement',
    description: 'Suivez les commandes fournisseurs et les réceptions partielles. Comparez commande, quantités acceptées et facture avec un exemple chiffré en dirhams.',
    h1: 'Comment organiser le suivi des commandes fournisseurs ?',
    lead: 'Entre le bon de commande envoyé au fournisseur, la marchandise arrivée et la facture reçue, les quantités peuvent évoluer. Un même dossier permet aux achats, au magasin et à la personne qui prépare les règlements de repérer les différences avant d’agir.',
    crumb: 'Commandes fournisseurs',
    card: ['Suivi des commandes fournisseurs', 'Tenir un carnet des achats ouverts et contrôler une facture malgré une réception partielle.'],
    keywords: [
      { k: 'suivi commande fournisseur', intent: 'informationnel' },
      { k: 'tableau de suivi des achats', intent: 'informationnel' },
      { k: 'réception partielle fournisseur', intent: 'informationnel' },
      { k: 'rapprochement commande réception facture', intent: 'informationnel' },
      { k: 'logiciel de suivi des achats', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'demande', h2: '1. Partir d’une demande d’achat identifiable', toc: 'Préparer l’achat',
        body: `<p>Identifiez la personne qui demande l’achat, le dépôt ou l’atelier qui recevra, la date à laquelle la marchandise sera utilisée et la quantité nécessaire. Ajoutez le motif et le code de la référence. Un fournisseur peut avoir plusieurs désignations proches dans son catalogue. Une fiche technique ou une référence précise évite de perdre du temps quand un article n’est plus disponible.</p>
<p>Pour comparer plusieurs offres, ramenez le prix à la même unité et au même lieu de réception. Vérifiez les frais de transport, le conditionnement, la disponibilité, les délais annoncés et les conditions de retour. Une offre plus basse par carton peut coûter davantage à la pièce si le format change. Notez la date et la durée de validité de la proposition. Conservez le choix, son motif et le nom de la personne qui l’a validé avant de passer commande.</p>`,
      },
      {
        id: 'commande', h2: '2. Construire le tableau de suivi des achats', toc: 'Commandes ouvertes',
        body: `<p>Donnez au bon envoyé un numéro unique et demandez au fournisseur de le rappeler sur ses envois. Vérifiez la quantité, le prix net, l’unité, l’adresse et la date prévue ligne par ligne. Au retour de confirmation, corrigez les dates de livraison attendues et gardez la trace de tout changement accepté, surtout quand plusieurs départs sont prévus.</p>
<p>Dans votre tableau, mettez sur la même ligne la quantité commandée, reçue, acceptée, retournée et restante. Ajoutez la date promise, la prochaine relance et le responsable. Un statut simple suffit pour démarrer, par exemple à confirmer, confirmé, reçu en partie, en écart et clôturé. Affichez ce statut par ligne ou par livraison quand un bon regroupe des produits destinés à plusieurs sites. Le bureau voit ainsi quel article risque de bloquer un chantier ou une fabrication.</p>`,
      },
      {
        id: 'reception', h2: '3. Enregistrer une réception partielle fournisseur', toc: 'Réception',
        body: `<p>À l’arrivée, le magasinier retrouve le bon et relève le numéro du document du fournisseur. Il compte les unités et décrit l’état des marchandises. Si une partie doit être examinée ou repart, notez-la à part avant de la rendre disponible au dépôt. Gardez la quantité arrivée et la quantité retenue pour que les achats puissent traiter le retour ou demander un remplacement.</p>
<p>Dans un exemple pédagogique, vous commandez <strong>100 unités à 120 DH</strong>, soit 12 000 DH hors taxes. Le premier camion apporte 70 unités, dont 5 endommagées que vous mettez à part. La quantité acceptée est de 65, d’une valeur de 7 800 DH sur la même base. Il reste 35 unités à obtenir, dont 30 encore attendues et 5 à remplacer si le fournisseur confirme cette solution.</p>
<p>Transmettez au fournisseur les lignes, les photos utiles et l’action demandée. Enregistrez le nouveau délai et indiquez quelle équipe doit en tenir compte dans son planning.</p>`,
      },
      {
        id: 'facture', h2: '4. Organiser le rapprochement commande, réception et facture', toc: 'Contrôle de facture',
        body: `<p>Quand la facture arrive, comparez trois documents. Le bon fixe l’engagement à contrôler, la réception décrit ce qui a été accepté et la facture indique ce qui est demandé en paiement. Comparez le code article, la quantité, l’unité, le prix net et les frais sur chaque ligne. Si le fournisseur indique plusieurs références de livraison sur la facture, rapprochez-les des quantités acceptées dans votre dépôt.</p>
<p>Dans l’exemple, à prix égal, une facture de 12 000 DH dépasse de 4 200 DH la valeur des 65 unités acceptées. Examinez le motif avant de lancer le paiement. Il peut s’agir d’une facturation prévue à l’avance ou d’une quantité reprise par erreur. Contactez le fournisseur sur la base de l’accord prévu et consignez sa réponse, la pièce qu’il s’engage à envoyer et la décision prise par la personne chargée du règlement.</p>
<p>Rattachez la facture et les échanges au bon concerné. Lors d’un paiement partiel ou d’un avoir convenu, gardez la référence du mouvement et le montant restant à expliquer. Vous pourrez reprendre le dossier sans devoir reconstituer la commande à partir de plusieurs boîtes de réception.</p>`,
      },
      {
        id: 'revue', h2: '5. Passer en revue les commandes ouvertes chaque semaine', toc: 'Revue des achats',
        body: `<p>Triez d’abord par date promise et par impact sur votre activité. Cherchez les commandes dont le retard bloque un assemblage, une intervention ou une vente. Vérifiez toutes les dates que le fournisseur a modifiées depuis la dernière revue. Prévenez le responsable concerné au moment où vous apprenez le changement pour lui laisser le temps de revoir le planning.</p>
<p>Mesurez ensuite les écarts récurrents par fournisseur, comme les quantités manquantes, les retards ou les différences de prix. Conservez le détail par commande pour discuter de causes concrètes. Si trois commandes ont été retardées pour des raisons différentes, traitez séparément une date mal transmise, un stock indisponible et un transport reporté. Choisissez une réponse adaptée à chaque cas lors du prochain achat.</p>
<p>Un logiciel de suivi des achats peut aider à retrouver ces pièces. Voyez comment Mosaid relie commandes, réceptions et factures sur la <a href="logiciel-gestion-stock-achats.html">page achats et stock</a>, ou <a href="inscription/">créez votre compte</a> avec un cas de livraison en plusieurs fois.</p>`,
      },
    ],
    faq: [
      ['Comment suivre un fournisseur qui livre en plusieurs fois ?', 'Gardez le numéro du bon sur chaque réception et notez le reste attendu ainsi que la nouvelle date après chaque livraison acceptée.'],
      ['Où noter une différence de prix ?', 'Placez la différence sur la ligne de rapprochement avec le prix commandé, le prix facturé et la réponse du fournisseur. Joignez le document de correction s’il en fournit un.'],
    ],
    related: ['inventaire-stock-minimum', 'mentions-facture-maroc', 'delais-paiement-relance-impayes'],
    sources: ['OFPPT, Le Marketing Achat, comparaison des coûts et relation fournisseur — https://www.ofppt.ma/index.php/fr/formations-inter-entreprises/le-marketing-achat'],
  },
];
