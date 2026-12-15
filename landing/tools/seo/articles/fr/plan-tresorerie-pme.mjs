export default [
  {
    slug: 'plan-tresorerie-pme',
    title: 'Plan de trésorerie prévisionnel pour une PME',
    description: 'Projetez vos encaissements et vos dépenses par semaine, calculez votre solde prévisionnel en dirhams et préparez une réponse aux décalages de paiement.',
    h1: 'Comment faire un plan de trésorerie prévisionnel pour sa PME ?',
    lead: 'Quand des règlements clients arrivent après les achats et les autres dépenses, une commande rentable peut créer un manque de liquidités. Un plan de trésorerie prévisionnel indique la semaine où le solde risque de se creuser et le montant à couvrir.',
    crumb: 'Plan de trésorerie',
    card: ['Faire un plan de trésorerie', 'Projeter les entrées et sorties d’argent et mesurer l’effet d’un paiement décalé.'],
    keywords: [
      { k: 'plan de trésorerie prévisionnel', intent: 'informationnel' },
      { k: 'tableau de trésorerie hebdomadaire', intent: 'informationnel' },
      { k: 'calcul du solde prévisionnel', intent: 'informationnel' },
      { k: 'prévision des encaissements', intent: 'informationnel' },
      { k: 'suivi de trésorerie PME', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'solde', h2: '1. Dater le solde de départ', toc: 'Point de départ',
        body: `<p>Relevez les montants disponibles au début du premier jour suivi. Rapprochez les comptes bancaires des dernières opérations connues et comptez les espèces en caisse. Si vous tenez plusieurs caisses, faites le relevé par site avant de consolider. Utilisez la même date et la même heure de référence pour éviter qu’un dépôt à la banque soit compté dans les deux soldes.</p>
<p>Ouvrez un tableau de trésorerie hebdomadaire avec une colonne par semaine. Dans une période tendue, passez au jour le jour pour vérifier l’ordre des mouvements. Un virement attendu vendredi peut laisser le compte à découvert le mardi. Si votre prévision s’étend sur plusieurs mois, gardez les semaines pour la période la plus proche et regroupez les flux plus lointains par mois.</p>
<p>Gardez une liste à part pour les sommes dont la disponibilité reste à confirmer. Notez par exemple la date prévue d’encaissement d’un chèque en cours. Lorsqu’un transfert entre deux de vos propres comptes bouge la disponibilité sur un compte sans changer le solde global, tracez l’opération des deux côtés.</p>`,
      },
      {
        id: 'entrees', h2: '2. Faire la prévision des encaissements', toc: 'Entrées',
        body: `<p>Partez des factures encore ouvertes. Pour chacune, notez le montant restant, l’échéance et la date à laquelle vous pensez disposer de l’argent. Un client peut vous confirmer qu’il fera un virement la semaine suivante. Gardez cette information avec la facture et utilisez-la pour la prévision. Scindez un règlement prévu en plusieurs fois en autant de lignes datées.</p>
<p>Identifiez les entrées confirmées, probables et incertaines. Un acompte attendu après validation du client et un règlement déjà ordonné demandent un suivi différent. Évitez de compter le même montant à la commande, à la facturation puis à l’encaissement. Dans les ventes au comptant, partez des entrées attendues en caisse ou en banque et de leurs dates de disponibilité.</p>`,
      },
      {
        id: 'sorties', h2: '3. Positionner les décaissements et les engagements', toc: 'Sorties',
        body: `<p>Listez les factures fournisseurs, les commandes engagées, les dépenses récurrentes et les remboursements prévus. Reprenez les montants qui sortiront effectivement du compte ou de la caisse, avec les frais connus. Pour les versements fiscaux ou sociaux, reportez les dates et montants confirmés par votre comptable. Cette ligne du tableau sert à réserver les fonds à temps.</p>
<p>Pour une livraison importante, rapprochez la date de demande d’acompte du calendrier d’achat. Dans un atelier qui commande sa matière première au lancement de la série, le paiement de la matière peut précéder de plusieurs semaines le règlement de la prestation. Attribuez chaque sortie à un responsable qui tient à jour la date prévue et indique si une modification a été confirmée avec le fournisseur.</p>`,
      },
      {
        id: 'calcul', h2: '4. Faire le calcul du solde prévisionnel', toc: 'Exemple en DH',
        body: `<p>Partez du solde d’ouverture, ajoutez les entrées, puis soustrayez les sorties. Le solde de fin devient le solde d’ouverture de la période suivante. Voici un exemple pédagogique en DH pour une PME qui achète son stock avant d’encaisser une grosse vente.</p>
<table><thead><tr><th scope="col">DH</th><th scope="col">Sem. 1</th><th scope="col">Sem. 2</th><th scope="col">Sem. 3</th></tr></thead><tbody>
<tr><th scope="row">Début</th><td>24 000</td><td>18 000</td><td>12 000</td></tr>
<tr><th scope="row">Entrées</th><td>10 000</td><td>28 000</td><td>0</td></tr>
<tr><th scope="row">Sorties</th><td>16 000</td><td>34 000</td><td>5 000</td></tr>
<tr><th scope="row">Fin</th><td>18 000</td><td>12 000</td><td>7 000</td></tr>
</tbody></table>
<p>Si les 28 000 DH arrivent en semaine 3, la clôture de la semaine 2 tombe à <strong>−16 000 DH</strong>. La clôture de la semaine 3 revient à 7 000 DH. Pour examiner une réponse, supposez qu’un fournisseur accepte de déplacer 20 000 DH de la semaine 2 à la semaine 3, après l’encaissement. Le solde de la semaine 2 passe alors à 4 000 DH et celui de la semaine 3 reste à 7 000 DH. Il faut encore vérifier les jours exacts et obtenir l’accord du fournisseur avant de changer l’hypothèse.</p>`,
      },
      {
        id: 'mise-a-jour', h2: '5. Organiser le suivi de trésorerie de la PME', toc: 'Revue hebdomadaire',
        body: `<p>Consacrez un court rendez-vous chaque semaine à la prévision. Comparez les mouvements passés au relevé, marquez les montants effectivement réglés et expliquez les écarts de montant ou de date. Reportez les mouvements toujours ouverts à la date prévue la plus récente. Conservez une copie datée du scénario précédent pour savoir quand un décalage est apparu.</p>
<p>Au moment de rapprocher les chiffres, reprenez aussi les dépenses réglées en plusieurs fois. Un loyer déjà payé sort du prévisionnel. Une facture réglée en partie garde une ligne pour le reste à payer. Si une même sortie a été reportée trois fois, demandez une date ferme et notez si d’autres dépenses en dépendent. Vous pouvez ajouter une colonne « confirmé le » pour savoir à quand remonte le dernier échange avec le client ou le fournisseur.</p>
<p>Quand une semaine risque de passer sous votre réserve habituelle, assignez une action datée. Le responsable commercial vérifie l’entrée incertaine, les achats confirment ce qui peut être fractionné et le dirigeant suit la décision. Testez les conséquences sur les semaines suivantes. Une entrée reçue plus tard peut théoriquement couvrir le mois et laisser entre-temps une facture sans provision.</p>
<p>Vous pouvez vous appuyer sur les factures et règlements suivis dans Mosaid pour préparer vos hypothèses. Découvrez la <a href="comptabilite-facturation-maroc.html">page Mosaid facturation et règlements</a> ou <a href="inscription/">créez votre compte</a> pour voir comment retrouver les échéances.</p>`,
      },
    ],
    faq: [
      ['À quelle fréquence faut-il remettre le tableau à jour ?', 'Une revue chaque semaine fournit un rythme de départ. Rapprochez-le plus souvent quand les soldes prévus sont serrés ou lorsqu’une entrée importante change de date.'],
      ['Que faire des recettes encore incertaines ?', 'Notez leur origine et la date de décision attendue. Testez un scénario qui les reporte afin de voir à quel moment vous devrez agir si elles tardent.'],
    ],
    related: ['delais-paiement-relance-impayes', 'cheques-lcn-portefeuille', 'tva-maroc-preparer-declaration'],
    sources: ['Maroc PME, Stratégie de développement et optimisation financière, gestion du besoin en fonds de roulement, de la trésorerie et du recouvrement — https://marocpme.gov.ma/mowakaba-tpme/strategie-de-developpement-optimisation-financiere/'],
  },
];
