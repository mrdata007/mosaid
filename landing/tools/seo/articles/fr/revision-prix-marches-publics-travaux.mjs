export default [
  {
    slug: 'revision-prix-marches-publics-travaux',
    published: '2026-12-05',
    modified: '2026-12-27',
    title: 'Réviser un décompte de travaux : lire la formule du CPS',
    description: 'Méthode pas à pas pour lire la clause de révision des prix du CPS et réviser un décompte de travaux : mois de référence, index définitifs, exemple en DH.',
    h1: 'Méthode : réviser les prix d’un décompte de travaux à partir du CPS',
    lead: 'Votre chantier avance et les prix des intrants ont bougé depuis l’offre. Cet article donne la méthode de calcul de la révision des prix des marchés publics au Maroc, décompte par décompte. Les valeurs des index du mois (BAT6, TR, OA…), un calculateur et un modèle Excel sont sur notre <a href="guides/revision-prix-marches-btp-index-bat6.html">page de référence des index de révision des prix 2026</a>.',
    crumb: 'Méthode de révision d’un décompte',
    card: ['Méthode de révision d’un décompte', 'Lire la formule du CPS, choisir les mois et suivre la révision d’un décompte à l’autre.'],
    keywords: [
      { k: 'calcul révision des prix marchés publics Maroc', intent: 'informationnel' },
      { k: 'formule de révision des prix du CPS', intent: 'informationnel' },
      { k: 'index de référence du marché', intent: 'informationnel' },
      { k: 'coefficient de révision du décompte', intent: 'informationnel' },
      { k: 'suivi de la révision des prix', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'cadre', h2: '1. Identifier les textes et les pièces de votre marché', toc: 'Cadre du marché',
        body: `<p>Dans les marchés qui relèvent du décret n° 2-22-431, l’article 15 prévoit que les marchés de travaux sont passés à prix révisables. Les cahiers des charges précisent les modalités de révision et la date à partir de laquelle elle est due. Ouvrez le cahier des prescriptions spéciales, ou CPS, de votre marché et relevez la clause relative au caractère du prix. Rapprochez-la du bordereau et du calendrier d’exécution.</p>
<p>L’arrêté n° 3-302-15 fixe les conditions de calcul. Il traite de la variation de prix entre la période de référence et l’exécution des prestations. L’article 170 du décret n° 2-22-431 maintient les textes d’application antérieurs jusqu’à leur abrogation ou leur remplacement. L’avis officiel n° 185/2026 applique encore cet arrêté à une question de révision dans un marché de travaux. Vérifiez le texte et la version du CPS qui régissent votre propre dossier.</p>
<p>Notez la référence de la clause dans votre tableau. Si le marché distingue plusieurs catégories de travaux, repérez les postes qui relèvent de chaque formule avant d’estimer le décompte. Cette préparation facilite la lecture du montant révisé par le conducteur de travaux et par le maître d’ouvrage.</p>`,
      },
      {
        id: 'formule', h2: '2. Lire la formule de révision des prix du CPS', toc: 'Lire la formule',
        body: `<p>Relevez la part fixe, les coefficients et les codes d’index qui apparaissent dans la clause. La forme prévue à l’article 4 consiste à additionner la part fixe et des rapports d’index pondérés. Chaque rapport compare une valeur du mois d’exécution à la valeur du mois de référence pour la même série. Multipliez le coefficient obtenu par le montant initial hors taxes des prestations concernées. La différence entre le montant ainsi obtenu et le montant initial donne la révision à suivre.</p>
<p>Copiez les coefficients de la clause et repérez les parenthèses. Faites vérifier par un collègue la série utilisée pour le numérateur et le dénominateur. Si la clause utilise plusieurs index, gardez un champ pour chaque rapport et son poids. Pour obtenir le montant à réviser, reprenez la valeur des prestations constatées pour la période et distinguez-la du cumul antérieur. Le <a href="articles/attachements-decomptes-travaux.html">guide des attachements et décomptes</a> détaille la chaîne qui documente ces quantités.</p>`,
      },
      {
        id: 'index', h2: '3. Relever l’index de référence du marché et celui du mois', toc: 'Choisir les index',
        body: `<p>Dans le cas d’un appel d’offres à prix révisables, l’article 4 prend comme référence les valeurs du mois de la date limite de remise des offres. Le même article prévoit une référence propre aux marchés négociés. Récupérez la date dans les pièces du marché, puis cherchez la série indiquée dans les publications du ministère chargé de l’Équipement. Le portail marocain des marchés publics oriente vers ces publications, et notre <a href="guides/revision-prix-marches-btp-index-bat6.html">tableau des index 2026</a> renvoie à chaque barème officiel.</p>
<p>L’article 12 vise les index définitifs du mois de réalisation des prestations. Pour préparer le calcul, conservez le code de série, le mois, la valeur et la référence du bulletin à côté des montants. Lorsqu’un décompte couvre des prestations réalisées sur plusieurs mois, ventilez les montants par période avant de les rapprocher des index. Si la période de réalisation est discutée, comparez vos relevés aux attachements et aux instructions reçues.</p>
<p>Lorsque les valeurs définitives tardent à paraître, suivez la révision encore à traiter. L’article 12 de l’arrêté traite de la régularisation après publication : relisez-le, ainsi que l’article 14, avant toute régularisation. Gardez le statut de la valeur utilisée et la date de publication pour faciliter la revue des décomptes suivants.</p>`,
      },
      {
        id: 'calcul', h2: '4. Calculer le coefficient de révision du décompte', toc: 'Exemple en DH',
        body: `<p>Prenons un exemple pédagogique dans lequel le CPS retient une part fixe de 0,20 et donne un poids de 0,80 à un seul rapport d’index. Les prestations d’un mois représentent <strong>180 000 DH hors taxes</strong> aux prix initiaux. Supposons que l’index de référence soit de 120 et celui du mois d’exécution de 126.</p>
<ol>
<li>Divisez 126 par 120 pour obtenir un rapport de 1,05.</li>
<li>Multipliez 1,05 par 0,80, puis ajoutez 0,20. Le coefficient vaut 1,04.</li>
<li>Appliquez 1,04 à 180 000 DH. Le montant révisé atteint <strong>187 200 DH hors taxes</strong>.</li>
<li>Soustrayez le montant initial. La révision à examiner sur cette période est de <strong>7 200 DH hors taxes</strong>.</li>
</ol>
<p>Si l’index du mois valait 114 dans le même exercice, le coefficient serait de 0,96 et la révision de −7 200 DH. Cette vérification du signe vous aide à détecter rapidement un rapport inversé. Les coefficients et les valeurs sont propres à l’exemple. Reprenez la formule et les données prévues pour votre dossier.</p>`,
      },
      {
        id: 'suivi', h2: '5. Préparer le suivi de la révision des prix', toc: 'Suivi au décompte',
        body: `<p>Joignez au dossier une feuille qui reprend le mois de réalisation, la référence des attachements, la formule, les valeurs d’index et le calcul hors taxes. Marquez les montants estimés, ceux présentés au maître d’ouvrage et ceux repris sur un décompte. Lorsque le calcul s’appuie sur un index provisoire autorisé, indiquez la prochaine vérification prévue. Avant de reporter une révision sur le décompte suivant, vérifiez ce qui a déjà été porté sur les précédents.</p>
<p>Si les chiffres divergent, comparez d’abord le mois de réalisation, le montant de base et le code de série. Vérifiez ensuite la pondération et les arrondis. Pour une prestation ajoutée en cours de chantier, regardez la base de prix et les documents propres à cette prestation. Le <a href="articles/avenant-marche-public-travaux.html">guide sur les avenants de travaux</a> explique comment retrouver ces pièces.</p>
<p>Dans la formule Marchés de Mosaid, vous pouvez saisir le montant de la révision préparé pour le décompte. Découvrez le <a href="logiciel-marches-publics-maroc.html">logiciel de gestion des marchés publics</a> et le <a href="logiciel-btp-suivi-chantier.html">logiciel BTP de suivi de chantier</a>, ou <a href="inscription/">créez votre compte</a> avec un exemple de décompte de travaux.</p>`,
      },
    ],
    faq: [
      ['Quel mois utiliser pour l’index de référence ?', 'Vérifiez l’article 4 de l’arrêté et les pièces du marché. Dans un appel d’offres à prix révisables, l’article retient le mois de la date limite de remise des offres.'],
      ['Que faire si le bulletin du mois ne donne encore qu’un index provisoire ?', 'Conservez la valeur et sa référence avec son statut. Vérifiez les dispositions des articles 12 et 14 et suivez la publication des valeurs définitives pour la régularisation.'],
    ],
    related: ['lire-cps-reglement-consultation', 'attachements-decomptes-travaux', 'avenant-marche-public-travaux'],
    sources: [
      'Bulletin officiel n° 7184, décret n° 2-22-431 relatif aux marchés publics, articles 15 et 170 — https://www.ofppt.ma/sites/default/files/Decret_marches_publics_n_2_22_431_du_09_03_2023_Fr.pdf',
      'Trésorerie générale du Royaume, arrêté n° 3-302-15, articles 2 à 4, 12 et 14 — https://www.tgr.gov.ma/wps/wcm/connect/ba8d2d36-6f23-4228-9466-552f6d123291/arrete%2B3-302-15%2Brevision%2Bdes%2Bprix%2Bdes%2Bmarches.pdf?MOD=AJPERES',
      'Commission nationale de la commande publique, avis n° 185/2026 relatif aux modalités de révision dans un marché de travaux — https://www.sgg.gov.ma/Portals/0/commissions-marches/Avis_185.26_Fr.pdf',
      'Portail marocain des marchés publics, rubrique Barème d’indexation des prix — https://www.marchespublics.gov.ma/pmmp/infos.html?lang=fr',
    ],
  },
];
