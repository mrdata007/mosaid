export default [
  {
    slug: 'passer-excel-logiciel-facturation',
    title: 'Quitter Excel pour un logiciel de facturation au Maroc',
    description: 'Méthode simple pour quitter Excel et passer à un logiciel de facturation au Maroc sans perdre votre historique : nettoyage, import et démarrage.',
    h1: 'Quitter Excel pour un logiciel de facturation : méthode de migration pour PME',
    lead: 'Beaucoup de PME marocaines démarrent leur facturation sur Excel. Tant qu’il y a dix factures par mois, cela tient. Dès que l’activité grandit, les erreurs de numérotation, les doublons et les impayés oubliés coûtent plus cher qu’un logiciel.',
    crumb: 'Quitter Excel pour la facturation',
    card: ['Quitter Excel pour un logiciel de facturation', 'Étapes concrètes pour migrer vos clients, articles et soldes sans bloquer vos ventes.'],
    keywords: [
      { k: 'quitter excel pour facturer', intent: 'commercial' },
      { k: 'migration excel logiciel facturation', intent: 'commercial' },
      { k: 'limites facturation sur excel', intent: 'informationnel' },
      { k: 'importer fichier clients facturation', intent: 'informationnel' },
      { k: 'reprendre soldes clients en cours d’année', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'limites', h2: '1. Les limites facturation sur Excel qui freinent une PME', toc: 'Limites d’Excel',
        body: `<p>Excel est un excellent tableur, mais il n’a jamais été conçu comme système de facturation. Les limites facturation sur Excel apparaissent dès que le volume augmente ou que deux personnes facturent en même temps :</p>
<ul><li><strong>Numérotation fragile</strong> : un fichier dupliqué au mauvais moment crée un doublon ou un trou dans la séquence des factures ;</li><li><strong>Erreurs de formules</strong> : une ligne insérée hors de la zone de somme fausse le total HT ou la TVA sans alerte ;</li><li><strong>Aucun lien avec les règlements</strong> : pour savoir qui n’a pas payé depuis 60 jours, il faut croiser manuellement un dossier de PDF et un tableau de suivi ;</li><li><strong>Historique éclaté</strong> : retrouver le dernier prix vendu à un client ou la liste des avoirs émis demande de fouiller des dizaines de fichiers.</li></ul>`,
      },
      {
        id: 'nettoyer', h2: '2. Préparer et importer fichier clients facturation proprement', toc: 'Préparer les données',
        body: `<p>Avant de quitter Excel pour facturer dans un outil dédié, consacrez deux heures à nettoyer vos deux listes de base : vos clients et vos articles.</p>
<p>Pour importer fichier clients facturation sans doublons, regroupez vos contacts dans un seul tableau avec des colonnes simples : raison sociale, ICE, adresse, ville, téléphone, e-mail et délai de paiement habituel. Supprimez les doublons orthographiques (par exemple « Ste Atlas » et « Société Atlas SARL ») qui fausseraient vos relevés clients.</p>
<p>Faites le même tri pour votre catalogue produits ou services : référence, désignation claire, unité (pièce, m², forfait, kg), prix de vente HT et taux de TVA par défaut.</p>`,
      },
      {
        id: 'date-bascule', h2: '3. Reprendre soldes clients en cours d’année sans tout ressaisir', toc: 'Date de bascule',
        body: `<p>Beaucoup de dirigeants pensent qu’il faut attendre le 1er janvier pour changer d’outil. C’est faux : vous pouvez basculer au début de n’importe quel mois. La clé consiste à fixer une date de coupure claire, par exemple le 1er du mois suivant.</p>
<p>Inutile de ressaisir les centaines de factures déjà payées des mois précédents : gardez-les archivées dans vos dossiers. Pour reprendre soldes clients en cours d’année, il suffit de reporter dans le nouveau logiciel les factures encore ouvertes (non payées ou partiellement payées) à la date de coupure, et de régler votre compteur sur le numéro suivant immédiatement votre dernière facture Excel.</p>`,
      },
      {
        id: 'formation', h2: '4. Former l’équipe sur les cinq gestes du quotidien', toc: 'Démarrage équipe',
        body: `<p>Une migration excel logiciel facturation réussit quand toute l’équipe abandonne l’ancien modèle Excel le même jour. Si une personne continue à envoyer des factures depuis son ordinateur pendant que l’autre utilise le logiciel, vous recréez des doublons.</p>
<p>Montrez à chaque utilisateur les cinq gestes simples : créer un devis, le transformer en bon de livraison puis en facture, enregistrer un règlement, émettre un avoir et consulter le relevé d’un client. Au bout d’une semaine, les habitudes sont prises et le gain de temps est immédiat.</p>`,
      },
      {
        id: 'premier-mois', h2: '5. Contrôler le premier mois avec votre comptable', toc: 'Contrôle mensuel',
        body: `<p>À la fin du premier mois, exportez la liste des factures émises, des avoirs et le résumé de TVA pour les comparer avec vos encaissements bancaires et les transmettre à votre comptable. Vérifiez avec lui que la continuité de numérotation entre l’ancien fichier Excel et le nouveau logiciel est parfaitement claire.</p>
<p>Mosaid permet d’importer vos clients et articles depuis Excel et de démarrer rapidement. Découvrez notre <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc</a>, consultez la page <a href="connecteurs.html">import Excel</a> ou <a href="inscription/">créez votre compte</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il attendre le début de l’année pour quitter Excel ?', 'Non. Vous pouvez démarrer au 1er de n’importe quel mois en continuant simplement votre numérotation de factures à partir du dernier numéro émis sur Excel.'],
      ['Dois-je ressaisir tout mon historique de factures payées ?', 'Non. Conservez vos anciens PDF et fichiers Excel archivés, et ne reprenez que vos clients actifs, vos articles et les factures encore impayées à la date de bascule.'],
      ['Combien de temps prend la migration depuis Excel ?', 'Pour une PME avec un fichier clients et un catalogue produits déjà existants, le nettoyage et l’import prennent généralement une demi-journée à une journée.'],
    ],
    related: ['choisir-logiciel-facturation-maroc', 'numerotation-factures-maroc', 'passer-excel-erp'],
    sources: [
      'Direction générale des impôts, Code général des impôts 2026, article 145 (tenue de la facturation et continuité de numérotation) — https://www.finances.gov.ma/Publication/dgi/2025/cgi-2026-fr.pdf',
    ],
  },
];
