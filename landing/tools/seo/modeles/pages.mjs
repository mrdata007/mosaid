// Free downloadable Excel (.xlsx) templates under /modeles/ (French).
// Generated workbooks live in landing/modeles/files/ (built by build-xlsx.mjs).
// The template pages of the SEO plan step 3 (attachement, décompte, BPDE, acompte, avoir, remise de chèques, relance) are
// in documents.mjs.
import { TEMPLATE_PAGES } from './documents.mjs';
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
    modified: '2026-12-23',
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
        body: `<ul><li><strong>Identifiants de votre entreprise :</strong> raison sociale, adresse, ICE (15 chiffres), identifiant fiscal (IF), registre du commerce (RC) et taxe professionnelle (patente).</li><li><strong>Identifiants du client :</strong> raison sociale, adresse et ICE client (obligatoire en B2B).</li><li><strong>Numérotation continue :</strong> série chronologique sans rupture ni doublon (ex. FA-2026-0001).</li><li><strong>Détail fiscal :</strong> date, désignation, quantité, prix unitaire HT, taux de TVA, montant de TVA, total TTC et mode de règlement (avec, selon votre régime, un droit de timbre de 0,25 % en cas de paiement en espèces : voir notre <a href="outils/calculateur-droit-de-timbre-maroc.html">calculateur du droit de timbre</a>).</li></ul>
<p>Dès que votre volume dépasse quelques factures par mois, Excel ne protège plus la <a href="articles/numerotation-factures-maroc.html">numérotation continue</a> ni le suivi des impayés (pour annuler une facture émise, utilisez notre <a href="modeles/modele-facture-avoir-excel.html">modèle Excel de facture d’avoir</a>). Le <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc Mosaid</a> transforme vos devis en commandes, bons de livraison et factures PDF sans ressaisie.</p>`,
      },
    ],
    faq: [
      ['Ce modèle Excel de facture est-il gratuit et sans inscription ?', 'Oui. Vous pouvez télécharger le fichier .xlsx directement, sans créer de compte ni laisser votre adresse e-mail.'],
      ['Quels taux de TVA figurent dans le modèle 2026 ?', 'Depuis le 1er janvier 2026, les taux sont 20 % et 10 %, et 0 % pour une opération exonérée. Le classeur garde aussi 14 % et 7 % pour les factures datées d’avant 2026, et vous pouvez adapter le taux ligne par ligne. Le taux applicable dépend de l’opération : vérifiez-le avec votre comptable.'],
      ['Pourquoi passer d’un modèle Excel à un logiciel de facturation ?', 'Un tableur ne bloque pas les doublons de numéros, ne suit pas automatiquement les relances d’impayés et oblige à ressaisir les devis en bons de livraison puis en factures.'],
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
<p>Ce tableau suivi chèques et LCN Excel Maroc évite d’oublier une remise en banque ou une échéance fournisseur. Pour préparer le dépôt au guichet, téléchargez aussi notre <a href="modeles/modele-bordereau-remise-cheques-excel.html">modèle Excel de bordereau de remise de chèques</a>, et pour relire un montant en lettres avant d’écrire un chèque, utilisez notre <a href="outils/convertisseur-montant-lettres-ice-tva.html">convertisseur montant en lettres FR / AR</a>.</p>`,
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

const card = (href, tag, name, text) => `  <li><a class="outils-card" href="${href}"><span class="outils-card__tag">${tag}</span><strong>${name}</strong><span>${text}</span></a></li>`;

const HUB = {
  file: 'modeles/index.html',
  lang: 'fr',
  updated: '2026-12-27',
  crumb: 'Modèles Excel et Word gratuits',
  extraCss,
  title: 'Modèles Excel et Word gratuits pour PME au Maroc | Mosaid',
  description: 'Modèles gratuits au Maroc : facture, acompte, avoir, attachement, décompte, BPDE, avenant travaux Word, remise de chèques, relance, pointage et stock.',
  h1: 'Modèles Excel et Word gratuits pour les PME au Maroc',
  lead: 'Des modèles Excel gratuits pour PME au Maroc (.xlsx, formules actives) et deux modèles Word (.docx), sans inscription, conçus pour les entreprises marocaines de BTP, ateliers et négoce, chacun avec un exemple chiffré en dirhams.',
  card: ['Modèles Excel et Word gratuits', 'Factures, acompte, avoir, avenant, BTP, BPDE, chèques, relance, pointage et stock.'],
  related: ['outils/index.html', 'logiciel-erp-maroc.html', 'comptabilite-facturation-maroc.html'],
  sections: [
    {
      id: 'catalogue',
      h2: 'Téléchargez le modèle adapté à votre besoin',
      toc: 'Modèles',
      body: `<p>Chaque fichier Excel s’ouvre dans Microsoft Excel, LibreOffice Calc ou Google Sheets, sans macro ni inscription ; les modèles Word s’ouvrent dans Microsoft Word ou LibreOffice Writer.</p>
<h3>Facturation et encaissements</h3>
<ul class="outils-grid">
${[
  card('modeles/modele-facture-devis-maroc-excel.html', 'Facturation 2026', 'Modèle facture et devis Maroc', 'Reprend les mentions de l’article 145 du CGI : ICE, IF, RC, patente, numérotation, TVA modifiable.'),
  card('modeles/modele-facture-acompte-excel.html', 'Facturation 2026', 'Facture d’acompte et facture de solde', 'Acompte HT, TVA et TTC, puis déduction automatique sur la facture de solde.'),
  card('modeles/modele-facture-avoir-excel.html', 'Facturation', 'Facture d’avoir', 'Quantités retournées, HT, TVA et TTC à déduire, liés à la facture d’origine.'),
  card('modeles/modele-lettre-relance-impaye.html', 'Impayés', 'Lettre de relance pour impayé (Word)', 'Relance amiable, deuxième relance et mise en demeure, prêtes à compléter.'),
  card('modeles/modele-bordereau-remise-cheques-excel.html', 'Trésorerie', 'Bordereau de remise de chèques', 'Liste des chèques remis en banque, nombre et total de la remise.'),
  card('modeles/modele-echeancier-cheques-lcn-excel.html', 'Trésorerie', 'Échéancier chèques et LCN (reçus &amp; émis)', 'En coffre, remis en banque, impayés et total portefeuille.'),
  card('outils/calculateur-droit-de-timbre-maroc.html', 'Fiscalité 2026', 'Droit de timbre sur les paiements en espèces', 'Calculateur 0,25 % et registre Excel mensuel des encaissements en espèces.'),
].join('\n')}
</ul>
<h3>BTP et marchés publics</h3>
<ul class="outils-grid">
${[
  card('modeles/modele-avenant-marche-public.html', 'BTP &amp; CCAG-T', 'Modèle d’avenant (travaux supplémentaires, Word)', 'Trame complète prête à copier ou télécharger (.docx), art. 12 et 55 du CCAG-T.'),
  card('modeles/modele-attachement-travaux-excel.html', 'BTP &amp; CCAG-T', 'Attachement de travaux', 'Quantités du mois et cumulées, % exécuté, métré et valeur en dirhams.'),
  card('modeles/modele-situation-travaux-decompte-btp-excel.html', 'BTP &amp; CCAG-T', 'Décompte provisoire (situation de travaux)', 'Cumul HT, TVA, retenue de garantie plafonnée à 7 % et acompte à payer.'),
  card('modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html', 'Marchés publics', 'Bordereau des prix-détail estimatif (BPDE)', 'Prix total par poste, HT, TVA, TTC, contrôle et checklist du dossier.'),
  card('modeles/modele-feuille-pointage-ouvriers-excel.html', 'Chantier &amp; Atelier', 'Feuille de pointage ouvriers et heures sup', 'Jours normaux, demi-journées, HS +25 % / +50 % et brut estimé.'),
].join('\n')}
</ul>
<h3>Stock et négoce</h3>
<ul class="outils-grid">
${card('modeles/pack-bon-livraison-commande-fiche-stock-excel.html', 'Stock &amp; Négoce', 'Pack BL, bon de commande et fiche de stock', '3 onglets prêts à imprimer avec alerte de stock minimum.')}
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

export default [HUB, ...MODELES, ...TEMPLATE_PAGES];
