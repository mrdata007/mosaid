export default [
  {
    slug: 'numerotation-factures-maroc',
    title: 'Numérotation des factures au Maroc : règles et erreurs',
    description: 'Comment numéroter vos factures au Maroc sans trou ni doublon (CGI art. 145) : séquence chronologique, préfixes annuels, avoirs et gestion des annulations.',
    modified: '2026-12-24',
    h1: 'Numérotation des factures au Maroc : règles, chronologie et erreurs à éviter',
    lead: 'Une numérotation propre protège votre entreprise en cas de contrôle fiscal et simplifie le rapprochement avec vos clients. Voici les règles pratiques à appliquer dès le premier jour de l’exercice.',
    crumb: 'Numérotation des factures',
    card: ['Numérotation des factures au Maroc', 'Séquence continue, préfixes par année, avoirs et gestion des erreurs.'],
    keywords: [
      { k: 'numérotation des factures au maroc', intent: 'informationnel' },
      { k: 'séquence chronologique facture', intent: 'informationnel' },
      { k: 'trou dans la numérotation facture', intent: 'informationnel' },
      { k: 'annuler une facture déjà numérotée', intent: 'informationnel' },
      { k: 'préfixe numéro de facture', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'regle-base', h2: '1. Pourquoi la séquence chronologique facture est obligatoire', toc: 'Règle de base',
        body: `<p>Au Maroc, la numérotation des factures au Maroc obéit à une règle simple et stricte issue de l’article 145 du Code général des impôts : chaque facture doit porter un numéro d’ordre unique, basé sur une séquence chronologique continue, sans rupture ni doublon.</p>
<p>Cette exigence permet à l’administration fiscale et à votre comptable de vérifier qu’aucune vente n’a été dissimulée ou supprimée après coup. Une facture datée du 15 mars ne doit donc pas porter un numéro inférieur à une facture datée du 12 mars dans la même série.</p>
<p>En pratique, tant qu’un document reste à l’état de brouillon, il ne reçoit pas encore de numéro définitif. Le numéro est attribué uniquement au moment où la facture est validée et prête à être remise au client.</p>`,
      },
      {
        id: 'format', h2: '2. Choisir un préfixe numéro de facture lisible', toc: 'Format et préfixes',
        body: `<p>La loi n’impose pas un format unique, mais un bon préfixe numéro de facture évite les confusions d’une année sur l’autre et entre types de documents. Les formats les plus clairs pour une PME marocaine sont :</p>
<ul><li><strong>Année + compteur</strong> : <code>FA-2026-0001</code>, <code>FA-2026-0002</code>, remis à 0001 au début de chaque nouvel exercice ;</li><li><strong>Année et mois + compteur</strong> : <code>2026-04-0001</code>, utile si vous émettez plusieurs centaines de factures par mois ;</li><li><strong>Séries distinctes par nature</strong> : <code>FA-</code> pour les factures de vente, <code>AV-</code> pour les avoirs, <code>DEV-</code> pour les devis et <code>BL-</code> pour les bons de livraison.</li></ul>
<p>Si vous avez plusieurs agences ou points de vente, vous pouvez utiliser un préfixe par site (par exemple <code>CASA-2026-0001</code> et <code>TNG-2026-0001</code>), à condition que chaque série reste strictement continue et documentée auprès de votre comptable.</p>`,
      },
      {
        id: 'erreurs', h2: '3. Que faire en cas de trou dans la numérotation facture ?', toc: 'Trous et doublons',
        body: `<p>Un trou dans la numérotation facture arrive presque toujours lorsqu’on facture sur Word ou Excel : deux commerciaux utilisent le même modèle en même temps, ou quelqu’un supprime un fichier après une erreur de saisie. Résultat : on passe du numéro 142 au numéro 144, ou deux clients différents reçoivent la facture 142.</p>
<p>Si vous constatez un doublon, ne modifiez pas silencieusement une facture déjà envoyée au client. Émettez un avoir pour annuler la pièce erronée, puis établissez une nouvelle facture avec le prochain numéro disponible, et informez le client par écrit. Si un numéro a été sauté par erreur dans un fichier manuel, consignez l’explication dans une note transmise à votre comptable avant la clôture de la période.</p>`,
      },
      {
        id: 'annulation', h2: '4. Comment annuler une facture déjà numérotée', toc: 'Annulation',
        body: `<p>Une règle d’or en comptabilité marocaine : on ne supprime jamais une facture validée. Pour annuler une facture déjà numérotée (erreur de client, changement de prix, commande annulée après émission), la seule procédure propre consiste à émettre une <a href="articles/facture-avoir-retour-client.html">facture d’avoir</a> (voir aussi notre <a href="modeles/modele-facture-avoir-excel.html">modèle Excel de facture d’avoir gratuit</a>) du même montant, en mentionnant clairement la référence et la date de la facture initiale.</p>
<p>Les deux documents restent archivés ensemble. Le solde du client revient à zéro, la TVA collectée est ajustée sur la période concernée selon les règles confirmées avec votre comptable, et la piste d’audit reste parfaitement intacte.</p>`,
      },
      {
        id: 'automatiser', h2: '5. Sécuriser la numérotation avec un logiciel dédié', toc: 'Automatisation',
        body: `<p>Dès que plusieurs personnes préparent des devis ou des factures, la numérotation manuelle devient une source permanente d’erreurs. Un <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc</a> attribue automatiquement le numéro suivant lors de la validation, verrouille la facture contre toute suppression et gère une série dédiée pour les avoirs.</p>
<p>Avant de changer d’exercice comptable, vérifiez simplement que votre compteur annuel est prêt pour la nouvelle année et que toutes les factures brouillons de décembre ont été soit validées, soit supprimées tant qu’elles n’avaient pas de numéro. Pour tester ce fonctionnement sur vos documents, vous pouvez <a href="inscription/">créer votre compte Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Peut-on recommencer la numérotation à 1 chaque année ?', 'Oui, à condition d’inclure l’année dans le préfixe (par exemple FA-2026-0001 puis FA-2027-0001) afin que chaque numéro reste unique sur toute la vie de l’entreprise.'],
      ['Les devis et bons de livraison suivent-ils la même série que les factures ?', 'Non. Les devis, bons de livraison, factures et avoirs doivent chacun avoir leur propre séquence pour éviter les trous dans la série des factures.'],
      ['Faut-il garder une facture annulée par un avoir ?', 'Oui. La facture d’origine et son avoir doivent être conservés ensemble pendant le délai légal de conservation des pièces comptables au Maroc.'],
    ],
    related: ['mentions-facture-maroc', 'facture-avoir-retour-client', 'choisir-logiciel-facturation-maroc'],
    sources: [
      'Direction générale des impôts, Code général des impôts 2026, article 145 (obligations de facturation et numérotation) — https://www.finances.gov.ma/Publication/dgi/2025/cgi-2026-fr.pdf',
      'Loi n° 9-88 relative aux obligations comptables des commerçants, conservation des pièces justificatives — Bulletin officiel du Royaume du Maroc',
    ],
  },
];
