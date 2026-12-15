export default [
  {
    slug: 'cloture-caisse-journaliere',
    title: 'Clôture de caisse journalière au comptoir',
    description: 'Comptez les espèces, retrouvez les mouvements de la journée et expliquez un écart de caisse. Méthode de clôture au comptoir avec un exemple en dirhams.',
    h1: 'Comment faire la clôture de caisse de fin de journée ?',
    lead: 'La clôture de caisse rapproche l’argent présent dans le tiroir des mouvements de la journée. Quelques repères partagés entre les équipes permettent de retrouver l’origine d’un écart et de commencer le lendemain avec un fonds de caisse connu.',
    crumb: 'Clôture de caisse',
    card: ['Clôture de caisse journalière', 'Compter les espèces, calculer le solde attendu et documenter les écarts.'],
    keywords: [
      { k: 'clôture de caisse', intent: 'informationnel' },
      { k: 'fonds de caisse initial', intent: 'informationnel' },
      { k: 'calcul du solde de caisse', intent: 'informationnel' },
      { k: 'écart de caisse', intent: 'informationnel' },
      { k: 'suivi des règlements au comptoir', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'ouverture', h2: '1. Confirmer le fonds de caisse initial', toc: 'Fonds de départ',
        body: `<p>À l’ouverture, identifiez le comptoir, la personne qui prend la caisse et l’heure de la relève. Comptez la monnaie et les billets disponibles pour rendre la monnaie. Si le fonds est repris de la veille, comparez-le au montant que le dernier responsable a laissé. Si vous partagez le comptoir entre deux équipes, recueillez les mêmes renseignements à chaque passage de caisse.</p>
<p>Notez toute entrée d’espèces en cours de journée, même quand elle vient d’une autre caisse ou de la banque. Indiquez son origine et gardez le justificatif avec le registre du comptoir. Si un employé ajoute de la monnaie qu’il a prise dans la caisse principale, le montant doit apparaître dans la bonne caisse à l’arrivée et à la sortie du lieu d’origine. Ainsi le dirigeant peut suivre le comptoir et consolider l’ensemble de la journée.</p>`,
      },
      {
        id: 'mouvements', h2: '2. Assurer le suivi des règlements au comptoir', toc: 'Mouvements du jour',
        body: `<p>Reprenez toutes les ventes réglées pendant la période et ventilez les paiements par mode. Pour une vente avec une partie en espèces et une partie par carte, relevez chaque fraction. Cherchez aussi les règlements en espèces d’anciennes factures. Ils augmentent le contenu du tiroir même quand la vente remonte à un autre jour.</p>
<p>Ajoutez ensuite les sorties d’espèces qui ont une pièce ou une référence. Il peut s’agir d’un remboursement client, d’une dépense payée au comptoir, d’une remise en banque ou d’un mouvement vers le coffre. Pour chaque sortie, notez le montant, l’heure, le motif et la personne qui l’a enregistrée. Rapprochez les paiements par carte de la liste de transactions du terminal, puis gardez ce résultat à part du calcul des billets et pièces. Gardez aussi à part les chèques remis au comptoir pour indiquer où ils se trouvent.</p>`,
      },
      {
        id: 'calcul', h2: '3. Faire le calcul du solde de caisse avant le comptage', toc: 'Exemple en DH',
        body: `<p>Le solde attendu est égal au fonds de départ plus les entrées d’espèces, moins les sorties d’espèces. Définissez l’heure de coupure. Les ventes qui se produisent après cette heure appartiennent au relevé suivant. Lorsque vous faites une remise en banque avant le comptage, retirez-la du solde attendu et gardez sa référence.</p>
<p>Dans cet exemple pédagogique, vous ouvrez avec <strong>800 DH</strong>. La journée apporte 3 750 DH en espèces et 2 150 DH par carte. Vous remboursez 250 DH en espèces, payez une dépense de 500 DH pour laquelle vous avez une pièce et mettez 2 000 DH de côté pour la banque. Le tiroir devrait contenir 800 + 3 750 − 250 − 500 − 2 000, soit <strong>1 800 DH</strong>. L’argent payé par carte se contrôle avec le total du terminal. Les 2 000 DH retirés du tiroir doivent rester identifiables jusqu’à leur dépôt.</p>`,
      },
      {
        id: 'comptage', h2: '4. Compter et documenter l’écart de caisse', toc: 'Écarts',
        body: `<p>Comptez les billets et pièces par coupure. Notez le nombre de chaque coupure et le montant obtenu, puis comparez avec le solde attendu. Si vous trouvez 1 780 DH dans l’exemple, l’écart est de −20 DH. Faites un second comptage si le total surprend et vérifiez les mouvements les plus faciles à confondre.</p>
<p>Reprenez les règlements mixtes et les remboursements avec le ticket ou la facture sous les yeux. Regardez si une dépense de 20 DH a été faite, si une opération a été rattachée à la mauvaise caisse ou si une vente a été enregistrée en espèces au lieu de la carte. Corrigez le mouvement identifié avec une référence et une explication. Quand la recherche ne permet pas de déterminer la cause, conservez les deux montants et transmettez la fiche au responsable qui suivra l’écart.</p>
<p>Classez les justificatifs dans l’ordre des opérations et indiquez si la caisse a été ouverte à plusieurs reprises pour remettre de la monnaie ou mettre des espèces en sécurité. Lorsqu’un écart se retrouve surtout lors des relèves, comparez les heures des deux registres. Vous pouvez identifier ainsi une opération enregistrée dans la période suivante sans modifier le comptage physique.</p>
<p>Vérifiez la continuité à la relève. Si une personne recommence le comptage, elle doit retrouver le relevé des coupures et la liste des mouvements qui ont été arrêtés à l’heure convenue.</p>`,
      },
      {
        id: 'routine', h2: '5. Fermer la journée et préparer la suivante', toc: 'Relève et revue',
        body: `<p>Gardez sur une fiche datée le fonds de départ, les entrées, les sorties, le solde attendu, le comptage, les pièces de remise et les écarts expliqués ou à revoir. Identifiez la personne qui a compté et celle qui a contrôlé. Notez séparément le montant laissé pour la prochaine ouverture et celui retiré après le comptage. Ce retrait est un mouvement supplémentaire à intégrer au passage d’une équipe à l’autre.</p>
<p>Choisissez des motifs stables pour vos écarts. À intervalles réguliers, vérifiez s’ils se concentrent sur les changements d’équipe, les remboursements ou un mode de règlement. Vous pourrez modifier une consigne précise, par exemple indiquer à quel moment enregistrer un retrait pour la banque puis vérifier deux journées plus tard si le problème revient.</p>
<p>Mosaid permet de retrouver les règlements enregistrés et les dépenses pour préparer ce rapprochement. Consultez la <a href="comptabilite-facturation-maroc.html">page facturation et règlements</a> ou <a href="inscription/">créez votre compte</a> à partir d’une journée de vente type.</p>`,
      },
    ],
    faq: [
      ['Faut-il compter chaque caisse séparément ?', 'Oui pour comprendre les mouvements de chaque comptoir. Faites les relevés avant de réunir les résultats des différents comptoirs.'],
      ['Comment traiter un retrait de monnaie à la fermeture ?', 'Notez sa destination et sa référence, puis vérifiez que le montant laissé dans la caisse correspond au fonds que doit reprendre l’équipe suivante.'],
    ],
    related: ['mentions-facture-maroc', 'cheques-lcn-portefeuille', 'delais-paiement-relance-impayes'],
    sources: ['Conseil national de la comptabilité, Code général de la normalisation comptable, tome II, poste 516 et compte de caisse 5161 — https://www.finances.gov.ma/Publication/autres/2008/2264_code_comptable_tome2def.pdf'],
  },
];
