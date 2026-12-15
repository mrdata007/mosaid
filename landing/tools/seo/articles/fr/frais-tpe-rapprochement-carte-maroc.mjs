export default [
  {
    slug: 'frais-tpe-rapprochement-carte-maroc',
    title: 'Frais TPE et rapprochement des paiements par carte au Maroc',
    description: 'Contrôlez les frais de votre terminal, rapprochez ventes et virements et suivez les écarts de versement par carte avec un exemple chiffré en dirhams.',
    h1: 'Comment suivre ses frais TPE au Maroc et rapprocher les versements ?',
    lead: 'Vous avez encaissé plusieurs ventes par carte, puis reçu un virement d’un autre montant. Le bon point de départ est le relevé du prestataire qui encaisse pour votre commerce. Il permet de relier les ventes, les remboursements, les frais et le versement net.',
    crumb: 'Frais TPE et paiements par carte',
    card: ['Frais TPE et versements par carte', 'Retrouver le brut encaissé, la commission et le net versé en banque.'],
    keywords: [
      { k: 'frais TPE Maroc', intent: 'informationnel' },
      { k: 'rapprochement des paiements par carte', intent: 'informationnel' },
      { k: 'commission TPE commerçant', intent: 'informationnel' },
      { k: 'calcul du versement net', intent: 'informationnel' },
      { k: 'logiciel de rapprochement bancaire', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'pieces', h2: '1. Rassembler les trois relevés du même périmètre', toc: 'Les relevés',
        body: `<p>Réunissez le relevé des paiements par carte de votre point de vente, le détail de remise du prestataire et le relevé bancaire. Le premier identifie les transactions enregistrées au comptoir, le deuxième décrit celles regroupées pour un versement, le troisième montre le crédit reçu. Gardez la référence de la remise ou du lot lorsqu’elle est disponible pour la rechercher dans les trois documents.</p>
<p>Notez le magasin, le terminal concerné et la période couverte. Quand une entreprise exploite plusieurs terminaux, un crédit bancaire peut couvrir plusieurs lots. Une remise peut aussi être payée en plusieurs virements selon le contrat. Enregistrez les dates de vente, de transmission et de versement dans des champs distincts. Vous pourrez rechercher une vente du vendredi dans un versement reçu plus tard sans mélanger les journées commerciales.</p>
<p>Lorsque le relevé couvre aussi des paiements en ligne, identifiez leur canal avant de calculer le total du comptoir. Associez le numéro de commande à la transaction lorsque le client règle plusieurs articles en une seule fois.</p>`,
      },
      {
        id: 'tarifs', h2: '2. Retrouver la commission TPE du commerçant', toc: 'Frais et contrat',
        body: `<p>Ouvrez la grille tarifaire attachée à votre contrat et notez les postes réellement facturés. Repérez les montants prélevés sur un versement, tels qu’une commission sur les transactions du lot, et ceux débités à part, tels qu’un abonnement si le contrat en prévoit un. Vérifiez leur périodicité et le compte bancaire concerné. Pour une nouvelle offre, comparez les mêmes volumes et types de transactions sur une période semblable.</p>
<p>En juillet 2026, Bank Al-Maghrib et le Conseil de la concurrence ont publié un communiqué conjoint sur l’ouverture du marché de l’encaissement par carte et la révision des plafonds d’interchange annoncée pour octobre 2026. Pour connaître les frais appliqués à votre commerce, appuyez-vous sur votre contrat et sur le détail de rémunération établi par votre prestataire. Stockez la version de la grille et sa date d’effet afin de comprendre une différence entre deux remises.</p>`,
      },
      {
        id: 'calcul', h2: '3. Faire le calcul du versement net d’une remise', toc: 'Exemple en DH',
        body: `<p>Pour chaque remise, additionnez les ventes qui y sont incluses, puis retranchez les remboursements et autres déductions qui y figurent. Ajoutez les éventuels crédits d’ajustement constatés. Mettez à part les frais débités séparément sur le compte. Votre tableau doit aboutir au montant à chercher sur le relevé bancaire et permettre de refaire le calcul à partir des pièces.</p>
<p>Dans cet exemple pédagogique, les ventes d’une remise totalisent <strong>8 400 DH</strong>. Le prestataire y inclut un remboursement de 400 DH et prélève 96 DH de frais. Le versement attendu est de 8 400 − 400 − 96, soit <strong>7 904 DH</strong>. Si le relevé bancaire affiche deux virements associés à cette remise, de 6 000 DH et de 1 904 DH, le total y correspond. Conservez ensemble les références des deux virements et celle de la remise.</p>
<p>Supposez également qu’un abonnement mensuel de 120 DH soit débité sur une ligne propre. Rapprochez ce débit de la facture d’abonnement. Si vous analysez le coût total du service sur le mois, ajoutez-le aux frais prélevés sur les versements du mois, puis comparez le total à la même période de ventes.</p>`,
      },
      {
        id: 'ecarts', h2: '4. Expliquer les écarts lors du rapprochement des paiements par carte', toc: 'Traiter les écarts',
        body: `<p>Quand le montant reçu diffère, commencez par vérifier le périmètre. Comparez le terminal, la devise, les dates et les identifiants de lots. Un remboursement peut être déduit lors d’une remise ultérieure. Notez la transaction d’origine et la référence du remboursement afin de suivre l’opération au moment où elle atteint effectivement votre compte.</p>
<p>Examinez ensuite les écarts de date. Si une remise est confirmée et que son virement reste attendu, vérifiez le calendrier de versement prévu au contrat. Gardez l’écart ouvert jusqu’à réception ou réponse du prestataire. Si une commission diffère de ce que vous aviez prévu, comparez le type de transaction et la date d’application de la grille avant de demander une explication. Joignez à votre demande les références de remise et de virement, les dates et les montants que vous avez calculés.</p>
<p>Dans un fichier partagé, donnez à chaque écart un responsable et une prochaine date de revue. Une ligne encore en attente d’information garde ainsi son historique quand la personne qui la suit change.</p>`,
      },
      {
        id: 'routine', h2: '5. Choisir une routine pour le comptoir et la banque', toc: 'Revue périodique',
        body: `<p>À la fermeture, rapprochez les ventes enregistrées par carte du rapport du terminal. Lors de la revue bancaire, repartez des remises et des versements. Cela donne deux points de contrôle sur les mêmes transactions. Une vente que le magasin a saisie avec le mauvais mode de paiement apparaît au premier contrôle. Une remise encaissée en deux temps se résout à la lecture du relevé bancaire et des pièces correspondantes.</p>
<p>Pour comparer les frais d’un mois à l’autre, gardez le même périmètre de terminaux et de canaux et distinguez commissions variables et frais fixes. Si le coût évolue, vérifiez si les volumes, la répartition des paiements ou la grille ont changé. Archivez les explications avec le contrat pour que le dirigeant sache quoi regarder au prochain renouvellement.</p>
<p>Si vous cherchez un logiciel de rapprochement bancaire, Mosaid permet d’importer un relevé en CSV ou Excel et de le rapprocher des règlements enregistrés. Retrouvez la <a href="comptabilite-facturation-maroc.html">page facturation et règlements</a> ou <a href="inscription/">créez votre compte</a> à partir d’un exemple de versement.</p>`,
      },
    ],
    faq: [
      ['Où retrouver les frais débités séparément ?', 'Cherchez la ligne correspondante sur le relevé bancaire et rattachez-la à la facture ou au relevé du prestataire. Comptez ces frais dans votre revue mensuelle des coûts.'],
      ['Que faire si un virement regroupe plusieurs terminaux ?', 'Reprenez le détail de versement, identifiez les remises et leurs terminaux, puis additionnez-les avant de les rapprocher de la ligne bancaire.'],
    ],
    related: ['cloture-caisse-journaliere', 'plan-tresorerie-pme', 'cheques-lcn-portefeuille'],
    sources: [
      'Bank Al-Maghrib et Conseil de la concurrence, communiqué conjoint du 10 juillet 2026 sur le marché du paiement électronique par carte — https://conseil-concurrence.ma/communique-conjoint-du-conseil-de-la-concurrence-et-de-bank-al-maghrib/',
      'Conseil national de la comptabilité, Code général de la normalisation comptable, tome II, banques (5141) et frais et commissions sur services bancaires (61473) — https://www.finances.gov.ma/Publication/autres/2008/2264_code_comptable_tome2def.pdf',
    ],
  },
];
