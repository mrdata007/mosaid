// Free downloadable Excel (.xlsx) templates under /modeles/ (French).
// Generated workbooks live in landing/modeles/files/ (built by build-xlsx.mjs).
const updated = '2026-12-06';
const extraCss = ['outils.css'];

const dlBox = (file, label, details) => `<div class="calc">
  <p><strong>${label}</strong> — ${details}</p>
  <p class="calc__disclaimer">Estimation indicative, à vérifier avec votre comptable. Ce modèle est un point de départ à adapter à votre situation.</p>
  <div class="calc__actions">
    <a class="btn btn--primary btn--lg" href="modeles/files/${file}" download>Télécharger le fichier Excel (.xlsx)</a>
    <a class="btn btn--ghost btn--lg" href="inscription/" data-cta="signup">Essayer Mosaid 7 jours</a>
  </div>
</div>`;

const MODELES = [
  {
    file: 'modeles/modele-facture-devis-maroc-excel.html',
    lang: 'fr',
    updated,
    parent: 'modeles/index.html',
    crumb: 'Modèle facture et devis Maroc',
    extraCss,
    title: 'Modèle facture et devis Maroc 2026 Excel gratuit | Mosaid',
    description: 'Téléchargez gratuitement notre modèle de facture et devis Maroc 2026 sur Excel : il reprend les mentions de l’article 145 du CGI (ICE, IF, RC, patente).',
    h1: 'Modèles de facture et devis Maroc 2026 (Excel)',
    lead: 'Un classeur Excel prêt à l’emploi avec deux onglets (Facture et Devis) qui reprend les mentions de l’article 145 du CGI : ICE, IF, RC, patente, numérotation continue et taux de TVA modifiable ligne par ligne.',
    card: ['Modèle facture et devis Maroc', 'Classeur Excel 2026 avec ICE, IF, RC, taux de TVA modifiable et totaux automatiques.'],
    related: ['comptabilite-facturation-maroc.html', 'outils/convertisseur-montant-lettres-ice-tva.html', 'articles/mentions-facture-maroc.html'],
    sections: [
      {
        id: 'telecharger',
        h2: 'Télécharger le modèle Excel facture et devis 2026',
        toc: 'Télécharger',
        body: `${dlBox('modele-facture-devis-maroc-2026.xlsx', 'modele-facture-devis-maroc-2026.xlsx', '2 onglets (Facture + Devis), formules automatiques HT / TVA / TTC, prêt à imprimer en A4.')}
<p>Ce modèle facture Maroc Excel gratuit calcule automatiquement chaque ligne HT, la ventilation de TVA (taux modifiable ligne par ligne) et le total TTC en dirhams. Pour convertir le total en toutes lettres en français ou en arabe, utilisez notre <a href="outils/convertisseur-montant-lettres-ice-tva.html">convertisseur montant en lettres et vérificateur ICE</a>.</p>`,
      },
      {
        id: 'mentions',
        h2: 'Mentions obligatoires d’une facture au Maroc (article 145 du CGI)',
        toc: 'Mentions obligatoires',
        body: `<ul><li><strong>Identifiants de votre entreprise :</strong> raison sociale, adresse, ICE (15 chiffres), identifiant fiscal (IF), registre du commerce (RC) et taxe professionnelle (patente).</li><li><strong>Identifiants du client :</strong> raison sociale, adresse et ICE client (obligatoire en B2B).</li><li><strong>Numérotation continue :</strong> série chronologique sans rupture ni doublon (ex. FA-2026-0001).</li><li><strong>Détail fiscal :</strong> date, désignation, quantité, prix unitaire HT, taux de TVA, montant de TVA, total TTC et mode de règlement (avec droit de timbre de 0,25 % en cas de paiement en espèces).</li></ul>
<p>Dès que votre volume dépasse quelques factures par mois, Excel ne protège plus la numérotation continue ni le suivi des impayés. Le <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc Mosaid</a> transforme vos devis en commandes, bons de livraison et factures PDF sans ressaisie.</p>`,
      },
    ],
    faq: [
      ['Ce modèle Excel de facture est-il gratuit et sans inscription ?', 'Oui. Vous pouvez télécharger le fichier .xlsx directement, sans créer de compte ni laisser votre adresse e-mail.'],
      ['Quels taux de TVA figurent dans le modèle 2026 ?', 'Le classeur propose les taux les plus courants (20 %, 14 %, 10 %, 7 %, 0 %) et vous pouvez adapter le taux ligne par ligne. Le taux applicable dépend de l’opération : vérifiez-le avec votre comptable.'],
      ['Pourquoi passer d’un modèle Excel à un logiciel de facturation ?', 'Un tableur ne bloque pas les doublons de numéros, ne suit pas automatiquement les relances d’impayés et oblige à ressaisir les devis en bons de livraison puis en factures.'],
    ],
  },
  {
    file: 'modeles/modele-situation-travaux-decompte-btp-excel.html',
    lang: 'fr',
    updated,
    parent: 'modeles/index.html',
    crumb: 'Situation de travaux et décompte BTP',
    extraCss,
    title: 'Modèle situation de travaux et décompte BTP Excel | Mosaid',
    description: 'Téléchargez notre modèle Excel d’attachement, situation de travaux et décompte provisoire BTP au Maroc : quantités cumulées, TVA 20 % et retenue de garantie 7 %.',
    h1: 'Modèle Excel d’attachement, situation de travaux et décompte provisoire BTP',
    lead: 'Suivez vos quantités exécutées cumulées, vos déductions antérieures, la TVA à 20 % et le plafond de retenue de garantie de 7 % (CCAG-T) sur chaque décompte provisoire.',
    card: ['Situation de travaux & décompte BTP', 'Modèle Excel avec cumul, période, TVA 20 % et plafond RG 7 %.'],
    related: ['logiciel-btp-suivi-chantier.html', 'outils/calculateur-retenue-garantie-btp.html', 'articles/attachements-decomptes-travaux.html'],
    sections: [
      {
        id: 'telecharger',
        h2: 'Télécharger le modèle Excel de décompte provisoire BTP',
        toc: 'Télécharger',
        body: `${dlBox('modele-situation-travaux-decompte-btp.xlsx', 'modele-situation-travaux-decompte-btp.xlsx', 'Formules automatiques cumul HT, période HT, TVA, retenue de garantie 10 % plafonnée à 7 % (taux dans des cellules modifiables) et net à payer.')}
<p>Ce modèle décompte provisoire BTP et situation de travaux Excel au Maroc vous permet d’aligner les quantités du chantier avec les montants facturés au maître d’ouvrage. Pour simuler plusieurs décomptes successifs en ligne, essayez aussi notre <a href="outils/calculateur-retenue-garantie-btp.html">calculateur de retenue de garantie 7 % BTP</a>.</p>`,
      },
      {
        id: 'utilisation',
        h2: 'Comment remplir une situation de travaux sans erreur de cumul',
        toc: 'Mode d’emploi',
        body: `<ol><li>Renseignez en haut de feuille le montant total TTC du marché et la retenue de garantie déjà prélevée sur les décomptes précédents.</li><li>Saisissez par ligne les quantités antérieures et les quantités exécutées sur la période.</li><li>Le fichier calcule automatiquement le cumul HT, le montant de la période, la TVA à 20 %, la retenue de garantie plafonnée à 7 % et le net à payer.</li></ol>
<p>Si votre marché est à prix révisables, calculez la révision du mois avec nos <a href="guides/revision-prix-marches-btp-index-bat6.html">index de révision des prix 2026 et le calculateur</a>, puis reportez le montant sur le décompte.</p>
<p>Pour suivre vos chantiers, vos attachements et vos décomptes sans multiplier les onglets Excel, découvrez le <a href="logiciel-btp-suivi-chantier.html">logiciel de suivi de chantier BTP Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['La formule de retenue de garantie s’arrête-t-elle automatiquement à 7 % ?', 'Oui. La cellule de retenue de garantie compare 10 % du décompte de la période avec le reliquat restant avant d’atteindre 7 % du montant du marché.'],
      ['Puis-je utiliser ce modèle pour des marchés privés comme publics ?', 'Oui. Vous pouvez ajuster les taux ou les lignes de travaux selon votre contrat ou votre CPS.'],
    ],
  },
  {
    file: 'modeles/modele-feuille-pointage-ouvriers-excel.html',
    lang: 'fr',
    updated,
    parent: 'modeles/index.html',
    crumb: 'Feuille de pointage ouvriers',
    extraCss,
    title: 'Modèle feuille de pointage ouvriers Excel Maroc | Mosaid',
    description: 'Téléchargez gratuitement notre feuille de pointage mensuelle Excel au Maroc (chantier ou atelier) : jours, demi-journées et heures supplémentaires.',
    h1: 'Modèle Excel de feuille de pointage ouvriers (chantier et atelier)',
    lead: 'Suivez chaque mois les journées normales, demi-journées et heures supplémentaires majorées (+25 % et +50 %) de vos équipes sur chantier ou en atelier au Maroc.',
    card: ['Feuille de pointage ouvriers Excel', 'Journées, demi-journées, heures supplémentaires +25 %/+50 % et brut estimé.'],
    related: ['logiciel-btp-suivi-chantier.html', 'logiciel-paie-maroc.html', 'outils/simulateur-salaire-net-brut-maroc.html'],
    sections: [
      {
        id: 'telecharger',
        h2: 'Télécharger la feuille de pointage mensuelle Excel',
        toc: 'Télécharger',
        body: `${dlBox('modele-feuille-pointage-ouvriers.xlsx', 'modele-feuille-pointage-ouvriers.xlsx', 'Suivi mensuel par ouvrier : jours, demi-journées, heures sup +25 % / +50 % et total brut estimé.')}
<p>Cette feuille de pointage mensuelle Excel au Maroc facilite le pointage chantier BTP et atelier avant la préparation de la paie. Pour passer du brut au net (CNSS, AMO, IR 2026), utilisez notre <a href="outils/simulateur-salaire-net-brut-maroc.html">simulateur de salaire net / brut Maroc 2026</a>.</p>`,
      },
      {
        id: 'terrain',
        h2: 'Passer de la feuille papier au pointage sur téléphone',
        toc: 'Pointage mobile',
        body: `<p>Sur un chantier, les feuilles papier arrivent souvent en retard ou incomplètes en fin de quinzaine. Dans Mosaid, le chef de chantier fait l’appel sur son téléphone avec son code PIN, puis le bureau valide les journées pour préparer les bulletins dans le <a href="logiciel-paie-maroc.html">module Paie</a> (inclus dans Pro et Marchés, sans reconnaissance faciale ni badgeuse).</p>`,
      },
    ],
    faq: [
      ['Quelles majorations d’heures supplémentaires sont intégrées ?', 'Le modèle prévoit deux colonnes : +25 % pour les heures supplémentaires de jour et +50 % pour celles de nuit. Les majorations pour jours de repos ou fériés ne sont pas calculées : vérifiez-les dans le Code du travail ou avec votre comptable. Les coefficients sont des cellules modifiables.'],
      ['Ce fichier calcule-t-il les cotisations CNSS et l’IR ?', 'Il calcule le brut estimé à partir des journées et heures pointées. Pour la CNSS, l’AMO et l’IR, utilisez le simulateur de salaire 2026 ou le module Paie de Mosaid.'],
    ],
  },
  {
    file: 'modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html',
    lang: 'fr',
    updated,
    parent: 'modeles/index.html',
    crumb: 'BPDE et checklist marchés publics',
    extraCss,
    title: 'Modèle bordereau des prix (BPDE) et checklist Maroc | Mosaid',
    description: 'Téléchargez notre modèle Excel de bordereau des prix-détail estimatif (BPDE) et la checklist du dossier administratif (arrêté 1689-23 / marchés publics Maroc).',
    h1: 'Modèle Excel de bordereau des prix (BPDE) et checklist dossier administratif',
    lead: 'Préparez votre offre financière sur Excel (BPDE avec totaux HT, TVA 20 % et TTC) et contrôlez les pièces de votre dossier administratif avant dépôt sur marchespublics.gov.ma.',
    card: ['Modèle BPDE & checklist PMMP', 'Bordereau des prix-détail estimatif Excel + checklist dossier administratif.'],
    related: ['logiciel-marches-publics-maroc.html', 'outils/simulateur-prix-reference-marches-publics.html', 'articles/bordereau-prix-offre-financiere.html'],
    sections: [
      {
        id: 'telecharger',
        h2: 'Télécharger le modèle BPDE et la checklist dossier administratif',
        toc: 'Télécharger',
        body: `${dlBox('modele-bpde-dossier-marches-publics.xlsx', 'modele-bpde-dossier-marches-publics.xlsx', '2 onglets : Bordereau des prix-détail estimatif (BPDE) calculé + Checklist des pièces du dossier administratif (arrêté 1689-23).')}
<p>Ce modèle bordereau des prix Excel Maroc vous aide à vérifier chaque prix unitaire avant de recopier votre offre sur le portail PMMP. Pensez à tester votre positionnement avec notre <a href="outils/simulateur-prix-reference-marches-publics.html">simulateur de prix de référence (décret 2-22-431)</a>.</p>`,
      },
      {
        id: 'verification',
        h2: 'Vérifier les pièces avant la date limite de dépôt',
        toc: 'Checklist',
        body: `<p>Un oubli d’attestation fiscale, de caution provisoire ou de signature électronique entraîne l’écartement du pli. L’onglet checklist dossier administratif récapitule les pièces usuelles exigées par le règlement de consultation (RC) : vérifiez toujours les exigences propres à chaque appel d’offres.</p>
<p>Pour centraliser vos dossiers d’appels d’offres, vos cautions et vos bordereaux, découvrez le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Ce fichier remplace-t-il le BPDE officiel du maître d’ouvrage ?', 'Non. Le BPDE officiel fourni dans le dossier d’appel d’offres sur marchespublics.gov.ma fait toujours foi : ce modèle sert à chiffrer, vérifier vos totaux et contrôler vos pièces en interne.'],
      ['La checklist couvre-t-elle l’arrêté 1689-23 ?', 'Elle reprend les grandes pièces usuelles du dossier administratif et technique ; relisez systématiquement le règlement de consultation (RC) de votre marché pour les pièces spécifiques.'],
    ],
  },
  {
    file: 'modeles/modele-echeancier-cheques-lcn-excel.html',
    lang: 'fr',
    updated,
    parent: 'modeles/index.html',
    crumb: 'Échéancier chèques et LCN',
    extraCss,
    title: 'Modèle Excel échéancier chèques et LCN au Maroc | Mosaid',
    description: 'Téléchargez gratuitement notre tableau Excel de suivi des chèques et LCN au Maroc : titres reçus et émis, dates d’échéance, remises en banque et impayés.',
    h1: 'Modèle Excel d’échéancier chèques et LCN (en coffre, remise et impayés)',
    lead: 'Suivez dans un seul tableau Excel vos chèques et lettres de change normalisées (LCN) reçus des clients ou émis aux fournisseurs, par date d’échéance et par statut.',
    card: ['Échéancier chèques & LCN Excel', 'Tableau de suivi des chèques et LCN reçus/émis par échéance et statut.'],
    related: ['logiciel-cheques-lcn-maroc.html', 'articles/cheques-lcn-portefeuille.html', 'guides/gestion-lcn-cheques-maroc-incidents-bam.html'],
    sections: [
      {
        id: 'telecharger',
        h2: 'Télécharger le tableau de suivi chèques et LCN Excel',
        toc: 'Télécharger',
        body: `${dlBox('modele-echeancier-cheques-lcn.xlsx', 'modele-echeancier-cheques-lcn.xlsx', 'Suivi des chèques et LCN reçus et émis : numéro, partenaire, échéance, montant en DH et statut.')}
<p>Ce tableau suivi chèques et LCN Excel Maroc évite d’oublier une remise en banque ou une échéance fournisseur. Pour relire un montant en lettres avant d’écrire un chèque, utilisez notre <a href="outils/convertisseur-montant-lettres-ice-tva.html">convertisseur montant en lettres FR / AR</a>.</p>`,
      },
      {
        id: 'automatiser',
        h2: 'Quand le portefeuille dépasse quelques dizaines de titres',
        toc: 'Passer à Mosaid',
        body: `<p>Dans le négoce et le BTP, un fichier Excel finit vite par désynchroniser le portefeuille avec le solde réel des clients et fournisseurs. Le <a href="logiciel-cheques-lcn-maroc.html">module Chèques et LCN de Mosaid</a> relie chaque titre aux factures réglées, prépare les bordereaux de remise, suit les carnets feuille par feuille et imprime sur vos formules bancaires (en français ou en arabe).</p>`,
      },
    ],
    faq: [
      ['Ce modèle suit-il à la fois les chèques clients et les chèques fournisseurs ?', 'Oui. La colonne Sens distingue les titres reçus (clients) et émis (fournisseurs) avec leur date d’échéance et leur statut.'],
      ['Mosaid gère-t-il l’escompte de LCN ?', 'Non, l’escompte et l’endossement de LCN ne font pas partie de l’offre actuelle de Mosaid. Le module couvre le portefeuille reçu et émis, les bordereaux de remise, les impayés, les carnets et l’impression calibrée.'],
    ],
  },
  {
    file: 'modeles/pack-bon-livraison-commande-fiche-stock-excel.html',
    lang: 'fr',
    updated,
    parent: 'modeles/index.html',
    crumb: 'Pack BL, bon de commande et stock',
    extraCss,
    title: 'Modèle bon de livraison, commande et stock Excel | Mosaid',
    description: 'Téléchargez notre pack Excel gratuit pour PME au Maroc : modèle de bon de livraison (BL), bon de commande fournisseur (BC) et fiche de stock multi-dépôts.',
    h1: 'Pack modèles bon de livraison (BL), bon de commande et fiche de stock',
    lead: 'Trois onglets Excel prêts à l’emploi pour les entreprises de négoce et les ateliers au Maroc : bon de livraison client, bon de commande fournisseur et fiche de stock avec alerte de stock minimum.',
    card: ['Pack BL, BC & fiche de stock', '3 onglets Excel : bon de livraison, bon de commande et fiche de stock.'],
    related: ['logiciel-gestion-stock-achats.html', 'logiciel-gestion-commerciale-negoce.html', 'articles/fiche-stock-par-depot.html'],
    sections: [
      {
        id: 'telecharger',
        h2: 'Télécharger le pack Excel BL, BC et fiche de stock',
        toc: 'Télécharger',
        body: `${dlBox('pack-bl-bc-fiche-stock-maroc.xlsx', 'pack-bl-bc-fiche-stock-maroc.xlsx', '3 onglets prêts à imprimer : Bon de livraison (BL), Bon de commande (BC) avec TVA 20 %, et Fiche de stock avec alerte automatique.')}
<p>Ce pack réunit un modèle bon de livraison Maroc, un bon de commande chiffré et une fiche de stock Excel gratuit avec formule d’alerte dès que la quantité disponible passe sous votre stock minimum.</p>`,
      },
      {
        id: 'stock-temps-reel',
        h2: 'Relier vos livraisons à votre stock sans double saisie',
        toc: 'Stock en temps réel',
        body: `<p>Sur tableur, chaque bon de livraison doit être reporté à la main dans la fiche de stock puis dans la facture. Dans le <a href="logiciel-gestion-stock-achats.html">logiciel de gestion de stock et d’achats Mosaid</a>, la validation d’un BL sort automatiquement les quantités du bon dépôt et prépare la facture correspondante.</p>`,
      },
    ],
    faq: [
      ['La fiche de stock gère-t-elle plusieurs dépôts ?', 'Oui, une colonne Dépôt identifie chaque mouvement (entrée, sortie ou réception). Pour un vrai stock multi-dépôts avec transferts, lots et inventaires, utilisez Mosaid.'],
      ['Puis-je importer mes fichiers Excel dans Mosaid plus tard ?', 'Oui. Mosaid intègre un import guidé depuis Excel ou CSV pour vos articles, clients, fournisseurs et quantités de départ.'],
    ],
  },
];

const HUB = {
  file: 'modeles/index.html',
  lang: 'fr',
  updated,
  crumb: 'Modèles Excel gratuits',
  extraCss,
  title: 'Modèles Excel gratuits pour PME au Maroc (2026) | Mosaid',
  description: '6 modèles Excel gratuits prêts à l’emploi pour PME au Maroc : facture et devis 2026, décompte BTP, pointage ouvriers, BPDE, échéancier chèques/LCN et stock.',
  h1: 'Modèles Excel gratuits pour les PME au Maroc',
  lead: 'Six classeurs Excel (.xlsx) avec formules prêtes à l’emploi, sans inscription, conçus pour les entreprises marocaines de BTP, ateliers et négoce.',
  card: ['Modèles Excel gratuits', '6 fichiers .xlsx Maroc : factures, BTP, pointage, BPDE, chèques/LCN et stock.'],
  related: ['outils/index.html', 'logiciel-erp-maroc.html', 'comptabilite-facturation-maroc.html'],
  sections: [
    {
      id: 'catalogue',
      h2: 'Téléchargez le modèle adapté à votre besoin',
      toc: 'Modèles Excel',
      body: `<p>Chaque fichier s’ouvre directement dans Microsoft Excel, LibreOffice Calc ou Google Sheets, sans macro ni inscription.</p>
<ul class="outils-grid">
  <li><a class="outils-card" href="modeles/modele-facture-devis-maroc-excel.html"><span class="outils-card__tag">Facturation 2026</span><strong>Modèle facture et devis Maroc</strong><span>Reprend les mentions de l’article 145 du CGI : ICE, IF, RC, patente, numérotation, TVA modifiable.</span></a></li>
  <li><a class="outils-card" href="modeles/modele-situation-travaux-decompte-btp-excel.html"><span class="outils-card__tag">BTP &amp; CCAG-T</span><strong>Situation de travaux et décompte provisoire</strong><span>Quantités cumulées, période, TVA 20 % et plafond RG 7 %.</span></a></li>
  <li><a class="outils-card" href="modeles/modele-feuille-pointage-ouvriers-excel.html"><span class="outils-card__tag">Chantier &amp; Atelier</span><strong>Feuille de pointage ouvriers et heures sup</strong><span>Jours normaux, demi-journées, HS +25 % / +50 % et brut estimé.</span></a></li>
  <li><a class="outils-card" href="modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html"><span class="outils-card__tag">Marchés publics</span><strong>Bordereau des prix (BPDE) &amp; checklist admin</strong><span>Détail estimatif calculé + liste de contrôle arrêté 1689-23.</span></a></li>
  <li><a class="outils-card" href="modeles/modele-echeancier-cheques-lcn-excel.html"><span class="outils-card__tag">Trésorerie</span><strong>Échéancier chèques et LCN (reçus &amp; émis)</strong><span>En coffre, remis en banque, impayés et total portefeuille.</span></a></li>
  <li><a class="outils-card" href="modeles/pack-bon-livraison-commande-fiche-stock-excel.html"><span class="outils-card__tag">Stock &amp; Négoce</span><strong>Pack BL, bon de commande et fiche de stock</strong><span>3 onglets prêts à imprimer avec alerte de stock minimum.</span></a></li>
</ul>`,
    },
    {
      id: 'quitter-excel',
      h2: 'Quand Excel ne suffit plus pour piloter votre PME',
      toc: 'Passer à un ERP',
      body: `<p>Excel est idéal pour démarrer, mais devient fragile dès que plusieurs personnes éditent des devis, sortent du stock ou suivent des règlements. Mosaid reprend vos fichiers Excel clients, articles et stocks en quelques minutes pour tout centraliser dans un seul outil en dirhams.</p>`,
    },
  ],
  faq: [
    ['Les fichiers Excel contiennent-ils des macros ?', 'Non. Tous les modèles sont des fichiers .xlsx standards avec des formules classiques, sans macro, compatibles Excel, LibreOffice et Google Sheets.'],
    ['Faut-il laisser son e-mail pour télécharger un modèle ?', 'Non. Le téléchargement est immédiat et gratuit sur chaque page.'],
  ],
};

export default [HUB, ...MODELES];
