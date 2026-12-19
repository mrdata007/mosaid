export default [
  {
    slug: 'facture-acompte-maroc',
    title: 'Facture d’acompte au Maroc : TVA et déduction sur le solde',
    description: 'Quand émettre une facture d’acompte au Maroc, comment traiter la TVA sur les encaissements et comment déduire l’acompte sur la facture finale. Exemple en DH.',
    h1: 'Facture d’acompte au Maroc : émission, TVA et déduction sur le solde',
    lead: 'Dans le BTP, l’aménagement, l’atelier ou les prestations de services, demander une avance à la commande protège votre trésorerie. Encore faut-il la facturer proprement et la déduire sans erreur sur le solde.',
    crumb: 'Facture d’acompte',
    card: ['Facture d’acompte au Maroc', 'Quand l’émettre, comment calculer la TVA et déduire l’avance sur le solde.'],
    keywords: [
      { k: 'facture d’acompte au maroc', intent: 'informationnel' },
      { k: 'tva sur acompte encaissé', intent: 'informationnel' },
      { k: 'déduire un acompte sur facture finale', intent: 'informationnel' },
      { k: 'facture de solde après acompte', intent: 'informationnel' },
      { k: 'exemple facture acompte dirhams', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'definition', h2: '1. Quand émettre une facture d’acompte au Maroc ?', toc: 'Définition',
        body: `<p>Une facture d’acompte au Maroc constate un paiement partiel versé par le client avant la livraison complète des marchandises ou l’achèvement de la prestation. Elle s’appuie sur un devis accepté ou un bon de commande signé qui précise le pourcentage d’avance convenu (souvent 30 % à 50 % à la commande).</p>
<p>Contrairement à un simple reçu de caisse, la facture d’acompte porte un numéro dans votre séquence chronologique de facturation, mentionne vos identifiants légaux (ICE, IF, RC) et ceux du client, et renvoie explicitement au numéro du devis ou de la commande.</p>
<p>Émettre une facture d’acompte claire évite les malentendus avec le client au moment du règlement final et donne à votre comptable la pièce justificative correspondant à l’encaissement reçu sur votre relevé bancaire.</p>`,
      },
      {
        id: 'tva', h2: '2. Comment fonctionne la TVA sur acompte encaissé ?', toc: 'TVA sur acompte',
        body: `<p>Au Maroc, le régime de droit commun en matière de TVA est le régime des encaissements (article 95 du Code général des impôts). Concrètement, dès que vous encaissez un acompte, la TVA correspondante devient exigible au titre du mois ou du trimestre de l’encaissement, même si les travaux ou la livraison n’ont pas encore commencé.</p>
<p>C’est pourquoi la TVA sur acompte encaissé doit apparaître clairement sur la facture d’acompte au taux applicable à l’opération (par exemple 20 %). Si votre entreprise a opté pour le régime des débits, vérifiez avec votre comptable le traitement exact applicable à vos factures d’avance.</p>
<p>En suivant vos encaissements d’acomptes mois par mois, vous évitez les régularisations brutales lors de la préparation de votre <a href="articles/tva-maroc-preparer-declaration.html">déclaration de TVA</a>.</p>`,
      },
      {
        id: 'exemple', h2: '3. Exemple facture acompte dirhams et facture de solde', toc: 'Exemple en DH',
        body: `<p>Prenons un exemple facture acompte dirhams pour un atelier qui signe un devis de <strong>100 000 DH HT</strong> (TVA 20 %, soit 120 000 DH TTC) avec un acompte de 30 % à la commande :</p>
<ul><li><strong>Facture d’acompte n° FA-2026-0110</strong> : acompte de 30 % sur devis DEV-2026-045 : 30 000 DH HT + 6 000 DH de TVA = <strong>36 000 DH TTC</strong>. Le client règle 36 000 DH par virement.</li><li><strong>Facture de solde n° FA-2026-0148</strong> (à la livraison) : détail complet des prestations pour 100 000 DH HT, puis ligne de déduction « Acompte déjà facturé (FA-2026-0110) » pour -30 000 DH HT.</li><li><strong>Net à payer sur la facture de solde</strong> : 70 000 DH HT + 14 000 DH de TVA = <strong>84 000 DH TTC</strong>.</li></ul>
<p>Au total, le client a bien payé 36 000 + 84 000 = 120 000 DH TTC, et la TVA collectée totale est de 6 000 + 14 000 = 20 000 DH, sans aucun double comptage.</p>`,
      },
      {
        id: 'deduction', h2: '4. Déduire un acompte sur facture finale sans erreur', toc: 'Facture de solde',
        body: `<p>L’erreur la plus fréquente consiste à facturer la totalité des 120 000 DH TTC sur la facture de solde sans déduire l’acompte déjà facturé, ce qui double le chiffre d’affaires et la TVA collectée sur la partie d’avance. Pour déduire un acompte sur facture finale proprement, la facture de solde après acompte doit toujours indiquer le numéro et la date de la facture d’acompte déduite.</p>
<p>Si le projet comporte plusieurs taux de TVA (par exemple une partie à 20 % et une partie à 10 %), ventilez l’acompte par taux dès le départ pour que la déduction sur le solde reste exacte ligne par ligne.</p>`,
      },
      {
        id: 'suivi', h2: '5. Suivre acomptes et soldes dans un logiciel de facturation', toc: 'Suivi logiciel',
        body: `<p>Sur un tableur, retrouver quel client a versé un acompte trois mois plus tôt et vérifier s’il a bien été déduit sur la facture finale demande une vigilance constante. Un <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc</a> relie le devis, la facture d’acompte et la facture de solde dans le même dossier client.</p>
<p>Vous voyez immédiatement le montant commandé, l’avance encaissée et le reste à facturer. Dans Mosaid, la facture d’acompte est disponible : depuis le bon de commande, vous facturez l’avance en pourcentage ou en montant TTC, et les factures suivantes du même bon de commande la déduisent automatiquement. Pour essayer ce suivi des règlements, <a href="inscription/">créez votre compte</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il émettre une facture pour un acompte reçu en espèces ou par chèque ?', 'Oui. Quel que soit le mode de règlement, un acompte encaissé sur une commande donne lieu à une facture d’acompte numérotée, qui sert de justificatif pour le client et pour la TVA.'],
      ['Que faire si la commande est annulée après encaissement de l’acompte ?', 'Si vous remboursez l’acompte au client, émettez une facture d’avoir liée à la facture d’acompte afin d’annuler le montant et d’ajuster la TVA avec votre comptable.'],
      ['Peut-on demander plusieurs acomptes sur un même devis ?', 'Oui, notamment sur les chantiers ou fabrications longues. Chaque acompte fait l’objet d’une facture numérotée, et toutes les avances sont ensuite listées et déduites sur la facture de solde.'],
    ],
    related: ['mentions-facture-maroc', 'tva-maroc-preparer-declaration', 'devis-travaux-maroc'],
    sources: [
      'Direction générale des impôts, Code général des impôts 2026, article 95 (fait générateur de la TVA — régime des encaissements) — https://www.finances.gov.ma/Publication/dgi/2025/cgi-2026-fr.pdf',
      'Direction générale des impôts, Code général des impôts 2026, article 145 (mentions des factures) — https://www.finances.gov.ma/Publication/dgi/2025/cgi-2026-fr.pdf',
    ],
  },
];
