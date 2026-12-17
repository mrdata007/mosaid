export default [
  {
    slug: 'facture-avoir-retour-client',
    title: 'Facture d’avoir après un retour : calcul et exemple en DH',
    description: 'L’avoir corrige une facture émise : son numéro, la facture d’origine, les unités reprises au prix net (3 × 225 DH = 675 DH HT) et le solde client.',
    modified: '2026-12-17',
    h1: 'Comment faire une facture d’avoir après un retour client : calcul et exemple',
    lead: 'La facture d’avoir corrige une facture déjà émise : elle porte son propre numéro et sa date, renvoie à la facture d’origine et crédite le client des unités reprises, calculées au prix net. Il reste ensuite à décider du sort des articles et de ce que le client doit encore payer ou recevoir.',
    crumb: 'Facture d’avoir',
    card: ['Facture d’avoir après un retour', 'Relier retour, facture et avoir, puis calculer le solde client en dirhams.'],
    keywords: [
      { k: 'comment faire une facture d’avoir', intent: 'informationnel' },
      { k: 'avoir partiel après un retour', intent: 'informationnel' },
      { k: 'calcul du montant de l’avoir', intent: 'informationnel' },
      { k: 'imputation de l’avoir', intent: 'informationnel' },
      { k: 'gestion des avoirs clients', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'retour', h2: '1. Identifier le retour et retrouver la facture', toc: 'Pièces du retour',
        body: `<p>Demandez la référence de la facture, la date de vente et l’article qui revient. Relevez le motif et le nombre de pièces concernées. Dans le cas d’une livraison en plusieurs fois, retrouvez aussi le bon de la remise à laquelle le retour se rattache. Comparez code, unité et lot lorsqu’il existe un risque de confusion avec une autre vente du même article.</p>
<p>Au dépôt, comptez ce qui revient et notez son état. Fixez une décision distincte pour les articles sains, les articles à examiner et ceux destinés à rester à part. Regardez avec l’équipe commerciale ce qui avait été convenu, par exemple un échange, une réduction du prix ou un crédit lié au retour. Gardez ensemble les pièces et l’accord écrit pour que le bureau puisse identifier le motif de la correction.</p>
<p>Lorsque plusieurs factures du même client couvrent la période, demandez une vérification avant d’établir l’avoir. Une remise sur un article vendu lors d’une autre commande peut modifier le montant, même si les références du produit sont identiques.</p>`,
      },
      {
        id: 'document', h2: '2. Préparer un avoir partiel après un retour', toc: 'Document d’avoir',
        body: `<p>Reprenez la date et le numéro de la facture d’origine, le client et le motif. Identifiez l’avoir par son propre numéro et sa date. Sélectionnez les lignes réellement corrigées et indiquez la quantité, le prix net et le montant concernés. Si seule une partie des articles est reprise, ramenez la quantité à cette partie. Contrôlez les avoirs déjà émis sur la même facture avant d’en valider un nouveau.</p>
<p>Gardez côte à côte la facture initiale et l’avoir pour expliquer le passage du montant facturé au montant corrigé. Le Code général de la normalisation comptable, dans son tome II, distingue les avoirs émis lors des retours de marchandises et les réductions accordées après la facture. Indiquez clairement la raison qui s’applique à votre cas. Pour la TVA, la base d’imposition est définie à l’article 96 du Code général des impôts 2026. Faites contrôler le traitement de la correction à partir des deux pièces avec votre comptable.</p>`,
      },
      {
        id: 'calcul', h2: '3. Faire le calcul du montant de l’avoir au prix net', toc: 'Exemple en DH',
        body: `<p>Dans cet exemple pédagogique, une facture porte sur 12 unités. Leur prix de départ est de 250 DH hors taxes et la facture applique une remise de 10 % par unité. Le prix net devient <strong>225 DH</strong>, soit 2 700 DH hors taxes pour la ligne. Le client retourne 3 unités que vous avez décidé de reprendre. Calculez l’avoir sur les 3 unités au prix net, soit 3 × 225 DH ou <strong>675 DH hors taxes</strong>. La valeur nette de la vente après correction est de 2 025 DH hors taxes.</p>
<p>Si deux autres unités sont reprises ultérieurement au même prix, le second avoir représente 450 DH hors taxes. Les deux corrections totalisent alors 1 125 DH. Inscrivez les références des deux avoirs pour retrouver les quantités déjà créditées lorsque vous ouvrez à nouveau la facture.</p>
<p>Quand la facture comporte une remise globale ou des frais séparés, reprenez la pièce et vérifiez leur traitement avant de calculer l’avoir. La réduction réellement accordée dans la vente explique le montant remboursable ou imputable, selon l’accord. Gardez le détail du calcul, notamment la quantité et le prix net. Les montants ci-dessus illustrent le calcul hors taxes. Votre comptable peut rapprocher les totaux correspondants sur les documents réels.</p>`,
      },
      {
        id: 'solde', h2: '4. Suivre l’imputation de l’avoir et le solde à régler', toc: 'Solde client',
        body: `<p>Relevez l’état des règlements de la facture. Si elle est ouverte, appliquez l’avoir à son solde selon le traitement retenu et indiquez le montant restant sur le relevé client. Si le client l’a déjà payée, notez la décision convenue, par exemple un remboursement ou un crédit à utiliser sur une prochaine facture. Identifiez qui exécute l’opération et à quelle date il devra la contrôler.</p>
<p>Enregistrez le mouvement de règlement à sa date effective avec la référence de l’avoir. Si l’avoir est imputé plus tard sur une autre vente, gardez également la référence de cette vente pour que le client et votre équipe puissent reconstituer le solde. Vérifiez les correspondances avant d’envoyer un relevé, en particulier quand le client a plusieurs factures du même montant.</p>`,
      },
      {
        id: 'suivi', h2: '5. Relier gestion des avoirs clients et mouvements de stock', toc: 'Contrôle final',
        body: `<p>Revenez au document de retour et confirmez la destination de chaque unité. Une unité réintégrée est comptée dans le dépôt qui la reçoit. Une unité à contrôler reste repérable en attendant la décision. Lorsque le mouvement de retour a déjà été enregistré, vérifiez sa référence avant d’enregistrer une autre entrée. Un geste commercial sur une marchandise conservée par le client peut conduire à enregistrer seulement un ajustement de montant.</p>
<p>En fin de semaine, vérifiez les retours sans décision et les avoirs qui attendent un traitement dans le solde client. Pour chaque ligne, relevez le responsable, la date promise et la pièce manquante. Vous pouvez ainsi terminer le dossier lorsque les quantités, les montants et l’accord avec le client sont tous documentés.</p>
<p>Mosaid permet de rattacher un avoir à la facture d’origine et de suivre les documents de vente. Consultez la <a href="comptabilite-facturation-maroc.html">page facturation de Mosaid</a> ou <a href="inscription/">créez votre compte</a> avec une situation de retour partiel.</p>`,
      },
    ],
    faq: [
      ['Quel montant reprendre si le client avait une remise ?', 'Utilisez le prix net de la ligne facturée et vérifiez le traitement d’une remise globale avant d’établir la correction.'],
      ['Comment suivre un avoir si la facture est déjà payée ?', 'Notez le remboursement ou le crédit convenu avec le client et rapprochez ensuite sa référence du mouvement effectivement réalisé.'],
    ],
    related: ['mentions-facture-maroc', 'tva-maroc-preparer-declaration', 'inventaire-stock-minimum'],
    sources: [
      'Conseil national de la comptabilité, Code général de la normalisation comptable, tome II, poste clients 342 et avoirs liés aux retours — https://www.finances.gov.ma/Publication/autres/2008/2264_code_comptable_tome2def.pdf',
      'Direction générale des impôts, Code général des impôts 2026, article 96, base imposable à la TVA — https://www.finances.gov.ma/Publication/dgi/2025/cgi-2026-fr.pdf#page=175',
    ],
  },
];
