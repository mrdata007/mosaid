export default [
  {
    slug: 'facture-proforma-devis-maroc',
    title: 'Facture proforma et devis au Maroc : quelles différences ?',
    description: 'Différences entre devis et facture proforma au Maroc : valeur juridique, mentions utiles, cas d’usage (banque, import, crédit) et passage en facture définitive.',
    h1: 'Facture proforma et devis au Maroc : différences, valeur et passage en facture',
    lead: 'Beaucoup de clients au Maroc demandent une « proforma » là où d’autres parlent de « devis ». Savoir quand utiliser chaque document évite les erreurs comptables et accélère la validation de vos ventes.',
    crumb: 'Proforma et devis',
    card: ['Facture proforma et devis au Maroc', 'Quand utiliser un devis ou une proforma et comment passer en facture définitive.'],
    keywords: [
      { k: 'facture proforma au maroc', intent: 'informationnel' },
      { k: 'différence devis et facture proforma', intent: 'informationnel' },
      { k: 'valeur comptable facture proforma', intent: 'informationnel' },
      { k: 'transformer proforma en facture', intent: 'informationnel' },
      { k: 'mentions facture proforma', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'difference', h2: '1. Différence devis et facture proforma dans la pratique', toc: 'Différences',
        body: `<p>Sur le plan commercial, le devis et la facture proforma au Maroc remplissent un rôle proche : présenter au client le détail des articles ou prestations, les quantités, les prix unitaires, la TVA et le total TTC avant qu’il ne s’engage.</p>
<p>La différence devis et facture proforma tient surtout à l’usage :</p>
<ul><li><strong>Le devis</strong> est une proposition commerciale qui engage le vendeur pendant sa durée de validité (par exemple 15 ou 30 jours). Une fois signé avec la mention « bon pour accord », il sert de contrat simple entre les deux parties.</li><li><strong>La facture proforma</strong> reprend la mise en page exacte d’une future facture, mais avec la mention très visible « Facture proforma ». Elle est souvent demandée par un client pour obtenir un accord interne, monter un dossier de crédit bancaire ou de leasing, ou préparer une formalité douanière à l’import-export.</li></ul>`,
      },
      {
        id: 'valeur-comptable', h2: '2. Quelle est la valeur comptable facture proforma ?', toc: 'Valeur comptable',
        body: `<p>La règle est sans ambiguïté : la valeur comptable facture proforma est nulle. Une proforma n’est pas une facture définitive, ne constate pas une vente réalisée, ne crée pas de créance exigible et ne doit jamais être enregistrée dans le journal des ventes ni dans la déclaration de TVA.</p>
<p>De même, un client ne peut pas utiliser une facture proforma pour déduire la TVA ou justifier une charge en comptabilité. Pour éviter toute confusion chez votre fiduciaire, ne classez jamais vos proformas dans le même classeur que vos factures définitives et ne les numérotez pas dans la séquence des factures.</p>`,
      },
      {
        id: 'mentions', h2: '3. Les mentions facture proforma à ne pas oublier', toc: 'Mentions utiles',
        body: `<p>Pour qu’une proforma soit acceptée du premier coup par une banque, un service achats ou un transitaire, soignez les mentions facture proforma suivantes :</p>
<ul><li>le titre explicite <strong>« Facture proforma »</strong> (jamais « Facture » tout court) ;</li><li>un numéro propre à la série des devis ou proformas (par exemple <code>PRO-2026-0042</code>) et la date d’émission ;</li><li>vos coordonnées complètes (raison sociale, adresse, ICE, IF, RC) et celles du client ;</li><li>la désignation précise des produits ou services, les quantités, les prix unitaires HT, le taux de TVA et le total TTC en dirhams (ou en devises pour l’export) ;</li><li>la durée de validité de l’offre, les délais de livraison et les conditions de règlement (acompte, virement, chèque, LCN).</li></ul>`,
      },
      {
        id: 'conversion', h2: '4. Transformer proforma en facture définitive sans ressaisie', toc: 'Passage en facture',
        body: `<p>Une fois que le client valide la commande et que la livraison ou la prestation a lieu, vous devez transformer proforma en facture définitive. C’est uniquement cette facture finale qui reçoit un numéro dans votre <a href="articles/numerotation-factures-maroc.html">séquence chronologique de facturation</a>.</p>
<p>Si le client a modifié une quantité ou négocié une remise entre la proforma et la livraison, ajustez la commande avant de valider la facture définitive afin que le bon de livraison et la facture correspondent exactement à ce qui a été remis.</p>`,
      },
      {
        id: 'outil', h2: '5. Gérer devis, proformas et factures dans un seul outil', toc: 'Organisation',
        body: `<p>Lorsqu’on prépare ses proformas dans Word ou Excel, le risque classique est d’oublier de changer le titre ou le numéro lors du passage en facture, ce qui crée des pièces invalides ou des doublons.</p>
<p>Avec un <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc</a> comme Mosaid, vos devis et proformas restent séparés de vos factures validées. Dès que le client confirme, vous convertissez le document en commande, en bon de livraison puis en facture numérotée en un clic. Vous pouvez <a href="inscription/">créer votre compte</a> pour tester ce flux sur vos propres modèles.</p>`,
      },
    ],
    faq: [
      ['Un client peut-il payer sur la base d’une facture proforma ?', 'Un client peut verser un acompte après accord sur une proforma, mais vous devez alors émettre une facture d’acompte numérotée, puis la facture définitive à la livraison.'],
      ['La facture proforma doit-elle suivre la numérotation des factures ?', 'Non. Elle doit avoir sa propre numérotation (de type PRO- ou DEV-) pour ne jamais créer de trou dans la séquence officielle des factures.'],
      ['Peut-on modifier une facture proforma après l’avoir envoyée ?', 'Oui. Comme elle n’a pas de valeur comptable, vous pouvez envoyer une version révisée au client en indiquant clairement la nouvelle date ou un indice de révision.'],
    ],
    related: ['mentions-facture-maroc', 'numerotation-factures-maroc', 'facture-acompte-maroc'],
    sources: [
      'Direction générale des impôts, Code général des impôts 2026, article 145 (facturation des opérations réalisées) — https://www.finances.gov.ma/Publication/dgi/2025/cgi-2026-fr.pdf',
    ],
  },
];
