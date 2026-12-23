export default [
  {
    slug: 'retenue-source-prestations-services-maroc',
    title: 'Retenue à la source sur les prestations de services en 2027',
    description: 'Pour une PME marocaine, vérifiez la retenue annoncée par le client, rapprochez la facture et le règlement, puis réunissez les justificatifs. Exemple en DH.',
    modified: '2026-12-23',
    h1: 'Retenue à la source sur les prestations de services au Maroc',
    lead: 'Votre client vous annonce un versement inférieur à la facture en raison d’une retenue à la source. Identifiez l’impôt concerné, vérifiez la base du calcul et rapprochez le montant retenu du virement. Le calendrier fiscal prévoit une nouvelle étape en janvier 2027 pour certaines entreprises clientes.',
    crumb: 'Retenue à la source',
    card: ['Retenue à la source sur les services', 'Vérifier la retenue annoncée et rapprocher le net reçu de la facture.'],
    keywords: [
      { k: 'retenue à la source prestations de services Maroc', intent: 'informationnel' },
      { k: 'retenue à la source IS', intent: 'informationnel' },
      { k: 'retenue à la source de TVA sur les services', intent: 'informationnel' },
      { k: 'calcul du net encaissé', intent: 'informationnel' },
      { k: 'suivi des règlements de prestations', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'qualification', h2: '1. Vérifier la prestation et le profil du client', toc: 'Qualifier la facture',
        body: `<p>Commencez par réunir le contrat, la commande, la facture et le nom de l’entité qui règle. Indiquez le statut fiscal de votre société et décrivez le service fourni. Une désignation comme « prestation mensuelle » suffit rarement à expliquer le traitement à votre comptable. Joignez la description détaillée ou le livrable lorsque la qualification dépend du contenu de la mission.</p>
<p>En matière d’impôt sur les sociétés, l’article 157 du Code général des impôts s’articule avec l’article 15 bis pour certaines rémunérations allouées à des tiers, dont les honoraires, commissions et courtages. Le traitement dépend aussi du statut du bénéficiaire et de la catégorie du payeur. Demandez à la personne qui prépare le règlement d’identifier le texte et l’impôt qu’elle applique. Vérifiez avec votre comptable si la situation de votre société et la prestation facturée entrent dans ce cadre.</p>
<p>Lorsque le même client travaille avec plusieurs de vos établissements ou sociétés, associez la réponse au nom exact du fournisseur qui a émis la facture. Gardez aussi l’entité débitrice visible, notamment si un groupe centralise les paiements de plusieurs filiales.</p>`,
      },
      {
        id: 'calendrier', h2: '2. Lire le calendrier de la retenue à la source d’IS', toc: 'Échéance 2027',
        body: `<p>La loi de finances n° 50-25 pour 2026 a élargi le champ de la retenue sur certaines rémunérations dues à des personnes morales. La DGI présente une application aux établissements de crédit et assimilés, aux assureurs et aux réassureurs à compter du 1er juillet 2026. Pour les autres entreprises qui paient les rémunérations visées, le calendrier commence le même jour avec celles dont le chiffre d’affaires atteint <strong>500 millions de DH hors TVA</strong> au dernier exercice clos.</p>
<p>À l’étape du <strong>1er janvier 2027</strong>, le calendrier issu de cette loi prévoit un chiffre d’affaires du payeur d’au moins <strong>350 millions de DH hors TVA</strong> au dernier exercice clos pour l’extension à cette catégorie d’entreprises. C’est le chiffre d’affaires de l’entreprise cliente qui sert pour ce seuil. Demandez une confirmation au service qui prépare le règlement. Enregistrez la date de paiement, de mise à disposition ou d’inscription en compte retenue pour l’opération et vérifiez les dispositions applicables à cette date.</p>`,
      },
      {
        id: 'tva', h2: '3. Vérifier la retenue à la source de TVA sur les services', toc: 'Contrôle de la TVA',
        body: `<p>L’article 117-V du Code général des impôts traite de la retenue de TVA pour certaines prestations. Pour l’examiner, identifiez le service dans la liste fixée par voie réglementaire, relevez la catégorie du client et vérifiez les pièces prévues pour votre situation. La DGI explique que la loi de finances 2026 a étendu ce mécanisme à certains paiements versés à des personnes morales assujetties. Le même client peut donc retenir une partie de la TVA en plus de l’IS : les cas et les taux sont dans notre <a href="guides/tva-maroc-2026-retenue-source-timbre.html">guide de la retenue de TVA</a>.</p>
<p>Dans votre feuille de contrôle, créez un champ distinct pour l’IS et un pour la TVA. Le premier permet de suivre la rémunération hors TVA prise pour base, et le second permet de rapprocher une éventuelle retenue du montant de TVA. Inscrivez le montant annoncé par le client, le détail de la base et la personne qui a confirmé le traitement. Lorsqu’une facture comporte plusieurs natures de services, vérifiez les lignes concernées avec le comptable avant de calculer le montant de l’encaissement prévu.</p>`,
      },
      {
        id: 'exemple', h2: '4. Faire le calcul du net encaissé', toc: 'Exemple en DH',
        body: `<p>Dans cet exemple, votre société facture des honoraires de <strong>20 000 DH hors TVA</strong>. La facture présente 4 000 DH de TVA et un total de 24 000 DH. Le client et le comptable confirment, pour cette opération, une retenue à la source d’IS au taux de 5 % prévu pour les rémunérations visées par la DGI. Le montant retenu est de 1 000 DH sur les honoraires hors TVA. Avec cette seule retenue dans l’exemple, le virement attendu s’élève à <strong>23 000 DH</strong>. Le client peut aussi retenir de la TVA sur la même facture : le virement est alors plus faible, et les deux retenues se justifient séparément.</p>
<p>Si le relevé bancaire affiche 22 750 DH, la retenue confirmée explique 1 000 DH sur les 1 250 DH d’écart avec la facture. Il reste 250 DH à examiner avec le client. Comparez l’avis de règlement et le virement, puis demandez si le client a fractionné le paiement, affecté un avoir ou retenu une autre somme. Conservez le montant de la facture, le virement et le montant justifié dans des champs séparés pour permettre au comptable de suivre chaque élément.</p>`,
      },
      {
        id: 'pieces', h2: '5. Réunir les pièces qui expliquent le règlement', toc: 'Justificatifs',
        body: `<p>Rassemblez la facture, la confirmation écrite du client sur la retenue et les pièces de règlement. Demandez le justificatif qui permet de rattacher le prélèvement à votre société et à la facture. Notez l’impôt visé, le montant, la date retenue et le nom de l’entité qui a effectué l’opération. Si le client règle plusieurs factures en un seul virement, demandez une ventilation par référence.</p>
<p>Pour une facture traitée en deux fois, donnez à chaque règlement sa date et son montant. Joignez le justificatif relatif à la somme couverte par chaque règlement quand vous le recevez. Lors de la revue de fin de mois, isolez les écarts encore ouverts et attribuez leur suivi à la personne qui peut solliciter la pièce ou l’explication. Votre comptable dispose ainsi d’une base claire pour examiner l’imputation de la retenue d’IS et traiter la TVA le cas échéant.</p>`,
      },
      {
        id: 'suivi', h2: '6. Organiser le suivi des règlements de prestations', toc: 'Suivre les encaissements',
        body: `<p>Pour chaque facture attendue, gardez un montant brut, un net estimé et la date prévue du virement. À réception, remplacez l’estimation par les montants confirmés et attribuez une action au solde à expliquer. Faites circuler la même situation entre l’administration des ventes et la personne chargée de la trésorerie. Si une retenue est attendue sur plusieurs factures d’un même client, conservez le détail pour chacune.</p>
<p>Mosaid vous aide à retrouver vos factures et les règlements enregistrés au moment de préparer ce dossier. Consultez la <a href="comptabilite-facturation-maroc.html">page facturation et règlements de Mosaid</a> ou <a href="inscription/">créez votre compte</a> pour parcourir le suivi d’une facture de prestation.</p>`,
      },
    ],
    faq: [
      ['Le seuil prévu pour janvier 2027 correspond-il au chiffre d’affaires de ma PME ?', 'Pour l’extension progressive décrite par la loi de finances 2026, le seuil s’apprécie chez l’entreprise cliente qui paie les rémunérations visées. Vérifiez aussi la prestation, le statut du bénéficiaire et la date de l’opération.'],
      ['Quelle pièce demander si le versement est inférieur au montant facturé ?', 'Demandez le détail du règlement et le justificatif de la retenue indiquant la facture, la nature de l’impôt, la base retenue et le montant. Rapprochez-les du virement.'],
    ],
    related: ['tva-maroc-preparer-declaration', 'mentions-facture-maroc', 'plan-tresorerie-pme'],
    sources: [
      'Bulletin officiel n° 7465 bis, loi de finances n° 50-25 pour 2026, article 7 — https://www.finances.gov.ma/Publication/db/2025/BO_7465-bis_fr.pdf#page=33',
      'Direction générale des impôts, note synthétique sur la loi de finances 2026, partie VI, prestations rendues par certaines personnes morales — https://www.finances.gov.ma/Publication/dgi/2025/note-synthetique-mesures-fiscalesLF20265.pdf#page=17',
      'Direction générale des impôts, Code général des impôts 2026, articles 15 bis, 19-IV, 117-V et 157 — https://www.finances.gov.ma/Publication/dgi/2025/CGI-2026-FR.pdf',
    ],
  },
];
