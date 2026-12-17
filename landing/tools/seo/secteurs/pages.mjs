// Trade & vertical landing pages under /secteurs/ (French).
// Strictly aligned with docs/seo/README.md honest-scope rules (no false claims on métrés, 3D CAD, fleet/fuel/GPS).
import metiers from './metiers.mjs';
const updated = '2026-12-06';
const extraCss = ['outils.css'];

const SECTEURS = [
  {
    file: 'secteurs/logiciel-btp-second-oeuvre-maroc.html',
    lang: 'fr',
    updated,
    parent: 'secteurs/index.html',
    crumb: 'BTP second œuvre',
    title: 'Logiciel BTP second œuvre Maroc : devis et chantier | Mosaid',
    description: 'Logiciel BTP second œuvre au Maroc (plâtrerie, peinture, carrelage, électricité, plomberie, étanchéité) : devis rapides, suivi mobile et stock chantier.',
    h1: 'Logiciel BTP second œuvre au Maroc : devis rapides et suivi de chantier',
    lead: 'Conçu pour les entreprises de plâtrerie, peinture, carrelage, électricité, plomberie et étanchéité : chiffrez vos devis travaux, suivez le pointage sur téléphone et maîtrisez vos consommations.',
    card: ['BTP second œuvre', 'Devis travaux, pointage mobile, matériaux et facturation par chantier.'],
    related: ['logiciel-btp-suivi-chantier.html', 'outils/calculateur-devis-marge-btp-atelier.html', 'modeles/modele-feuille-pointage-ouvriers-excel.html'],
    sections: [
      {
        id: 'devis-second-oeuvre',
        h2: 'Devis travaux électricité, plomberie, peinture et carrelage',
        toc: 'Devis rapides',
        body: `<p>En second œuvre, la réactivité sur le devis fait souvent la différence. Avec Mosaid, vous structurez vos articles, vos prix unitaires et vos marges pour éditer rapidement un devis travaux électricité, plomberie, plâtrerie ou peinture en dirhams, puis le transformer en commande et facture sans ressaisie.</p>
<p>Vous pouvez tester un chiffrage rapide dès maintenant avec notre <a href="outils/calculateur-devis-marge-btp-atelier.html">calculateur de devis travaux et marge nette</a>.</p>`,
      },
      {
        id: 'terrain',
        h2: 'Pointage mobile et stock par chantier',
        toc: 'Terrain et stock',
        body: `<ul><li><strong>Pointage sur téléphone :</strong> votre chef d’équipe pointe les ouvriers en quelques secondes avec son code PIN, sans appareil dédié.</li><li><strong>Demandes de matériaux :</strong> les besoins du chantier remontent directement au dépôt ou aux achats.</li><li><strong>Facturation et paie :</strong> dans la formule Pro (799 DH HT/mois), vous suivez les chantiers, les chèques/LCN et la paie CNSS/AMO/IR au même endroit.</li></ul>
<p class="doc__note">Mosaid ne fait pas de métrés sur plan ni de suivi carburant/engins. Voir aussi notre page <a href="logiciel-btp-suivi-chantier.html">Chantiers et BTP</a>.</p>`,
      },
    ],
    faq: [
      ['Quelle formule convient à une entreprise de second œuvre ?', 'La formule Pro (799 DH HT/mois, 3 à 8 utilisateurs) inclut les chantiers, le pointage mobile, les stocks de chantier, les devis/factures, les chèques/LCN et la paie.'],
      ['Les chefs d’équipe peuvent-ils pointer depuis leur téléphone ?', 'Oui, dans le navigateur du téléphone avec une connexion internet, sans application à télécharger.'],
    ],
  },
  {
    file: 'secteurs/logiciel-btp-gros-oeuvre-suivi-chantier.html',
    lang: 'fr',
    updated,
    parent: 'secteurs/index.html',
    crumb: 'BTP gros œuvre',
    title: 'Logiciel BTP gros œuvre Maroc : chantier et décomptes | Mosaid',
    description: 'Logiciel BTP gros œuvre au Maroc : suivi de chantier, pointage des ouvriers, stock de chantier, situations de travaux, décomptes et retenue de garantie 7 %.',
    h1: 'Logiciel BTP gros œuvre et suivi de chantier au Maroc',
    lead: 'Pilotez vos chantiers de gros œuvre et génie civil : main-d’œuvre pointée sur le terrain, achats matériaux, situations de travaux, décomptes et retenue de garantie.',
    card: ['BTP gros œuvre & décomptes', 'Pointage, achats chantier, situations, décomptes et retenue de garantie.'],
    related: ['logiciel-marches-publics-maroc.html', 'outils/calculateur-retenue-garantie-btp.html', 'modeles/modele-situation-travaux-decompte-btp-excel.html'],
    sections: [
      {
        id: 'marge-chantier',
        h2: 'Contrôler la main-d’œuvre, les matériaux et les factures sous-traitants',
        toc: 'Contrôle chantier',
        body: `<p>Un logiciel suivi de chantier BTP Maroc pour le gros œuvre doit relier trois flux : les journées d’ouvriers pointées chaque matin, les livraisons de béton/acier/agrégats sur chaque chantier et les factures des fournisseurs et sous-traitants.</p>
<p>Chaque chantier dispose de son propre dossier, de son stock dédié et du suivi de ses dépenses face aux montants facturés.</p>`,
      },
      {
        id: 'decomptes-rg',
        h2: 'Gestion chantier décomptes et retenue de garantie',
        toc: 'Décomptes & RG',
        body: `<p>Dans la formule <strong>Marchés</strong> (1 600 DH HT/mois), vous gérez vos appels d’offres, vos cautions bancaires, vos attachements, vos situations de travaux et vos décomptes avec avance et retenue de garantie (7 % CCAG-T).</p>
<p>Testez nos outils gratuits : <a href="outils/calculateur-retenue-garantie-btp.html">calculateur de retenue de garantie 7 % BTP</a> et <a href="modeles/modele-situation-travaux-decompte-btp-excel.html">modèle Excel de décompte provisoire BTP</a>.</p>
<p class="doc__note">Limites actuelles : Mosaid ne couvre pas les études de métrés sur plan ni la gestion de parc d’engins et de carburant.</p>`,
      },
    ],
    faq: [
      ['Mosaid remplace-t-il un logiciel de métrés ?', 'Non. Mosaid ne réalise pas les métrés sur plan ; il prend le relais sur les devis, les bordereaux, le suivi de chantier, le pointage, les achats et les décomptes.'],
      ['Peut-on suivre plusieurs chantiers en parallèle ?', 'Oui. Chaque chantier a son stock, ses demandes de matériaux, ses feuilles de pointage et son suivi financier distinct.'],
    ],
  },
  {
    file: 'secteurs/logiciel-gestion-ateliers-menuiserie-metallerie.html',
    lang: 'fr',
    updated,
    parent: 'secteurs/index.html',
    crumb: 'Ateliers et menuiserie',
    title: 'Logiciel menuiserie aluminium, bois et métallerie Maroc | Mosaid',
    description: 'Logiciel de gestion d’atelier au Maroc (menuiserie aluminium ou bois, métallerie, mobilier, enseignes) : ordres de fabrication, stock matières et prix de revient.',
    h1: 'Logiciel de gestion pour ateliers (menuiserie, métallerie, mobilier)',
    lead: 'Pilotez votre atelier de fabrication au Maroc : devis sur mesure, ordres de fabrication, consommations de matières premières, chutes et calcul du prix de revient.',
    card: ['Ateliers & menuiserie', 'Ordres de fabrication, stock profilés/bois, chutes et prix de revient.'],
    related: ['logiciel-gestion-production-atelier.html', 'secteurs/logiciel-gestion-atelier-ferronnerie-construction-metallique-maroc.html', 'secteurs/logiciel-gestion-atelier-impression-enseignes-maroc.html', 'outils/calculateur-devis-marge-btp-atelier.html', 'articles/cout-de-revient-atelier.html'],
    sections: [
      {
        id: 'atelier-fabrication',
        h2: 'Logiciel menuiserie aluminium bois Maroc et métallerie',
        toc: 'Fabrication',
        body: `<p>Conçu comme logiciel gestion atelier fabrication et métallerie, Mosaid relie le devis client à l’ordre de fabrication : vous savez exactement quels profilés, panneaux, tôles ou accessoires sortent du stock pour chaque commande, et vous suivez l’avancement étape par étape.</p>
<p>Pour estimer un devis avec pourcentage de chutes avant de lancer la fabrication, essayez notre <a href="outils/calculateur-devis-marge-btp-atelier.html">calculateur de devis et marge atelier</a>.</p>`,
      },
      {
        id: 'cout-revient',
        h2: 'Maîtriser votre prix de revient et vos chutes',
        toc: 'Prix de revient',
        body: `<p>En rapprochant la matière réellement consommée, la main-d’œuvre et les achats dédiés à une commande, vous lisez le prix de revient réel et vos marges sur chaque série.</p>
<p class="doc__note">Précision importante : Mosaid ne remplace pas un logiciel de dessin 3D ou d’optimisation de coupe DAO ; il gère vos devis, commandes, ordres de fabrication, stocks, factures et paie. Voir la page <a href="logiciel-gestion-production-atelier.html">Fabrication et atelier</a>.</p>`,
      },
    ],
    faq: [
      ['Mosaid fait-il du dessin 3D ou du calepinage de coupe ?', 'Non. Mosaid est un ERP de gestion d’atelier (devis, stock, ordres de fabrication, prix de revient, facturation, paie), pas un logiciel de CAO/DAO 3D.'],
      ['Quelle formule choisir pour un atelier de fabrication ?', 'La formule Basic (299 DH HT/mois) couvre devis, factures, achats et stock ; la formule Pro (799 DH HT/mois) ajoute les ordres de fabrication, le poste d’atelier, la paie et les chèques/LCN.'],
    ],
  },
  {
    file: 'secteurs/logiciel-quincaillerie-droguerie-materiaux-maroc.html',
    lang: 'fr',
    updated,
    parent: 'secteurs/index.html',
    crumb: 'Quincaillerie et matériaux',
    title: 'Logiciel gestion quincaillerie et matériaux Maroc | Mosaid',
    description: 'Logiciel de gestion pour quincaillerie, droguerie et négoce de matériaux de construction au Maroc : catalogue, tarifs gros/détail, crédit client, BL partiels et LCN.',
    h1: 'Logiciel de gestion pour quincaillerie, droguerie et matériaux de construction',
    lead: 'Gérez des milliers de références, appliquez les bons tarifs entrepreneurs, contrôlez les plafonds de crédit client, enchaînez les bons de livraison partiels et suivez vos LCN.',
    card: ['Quincaillerie & matériaux', 'Catalogue articles, crédit client, BL partiels, stock et portefeuille LCN.'],
    related: ['logiciel-gestion-commerciale-negoce.html', 'logiciel-cheques-lcn-maroc.html', 'modeles/pack-bon-livraison-commande-fiche-stock-excel.html'],
    sections: [
      {
        id: 'catalogue-credit',
        h2: 'Logiciel gestion quincaillerie Maroc : tarifs et plafonds de crédit',
        toc: 'Tarifs & crédit',
        body: `<p>En droguerie et négoce de matériaux de construction, les clients entrepreneurs commandent par tranches et règlent souvent par chèque ou LCN. Mosaid gère vos listes de prix (détail, demi-gros, gros, tarifs par client), bloque les commandes au-delà du plafond de crédit autorisé et suit chaque livraison partielle jusqu’à la facture finale.</p>`,
      },
      {
        id: 'stock-lcn',
        h2: 'Stock, douchette code-barres et suivi des LCN',
        toc: 'Stock & LCN',
        body: `<ul><li><strong>Stock et alertes :</strong> suivi des quantités par dépôt, inventaires et commandes fournisseurs dès qu’un article passe sous le minimum.</li><li><strong>Codes-barres :</strong> saisie rapide à la douchette sur ordinateur (sans lecture par caméra téléphone).</li><li><strong>Portefeuille chèques et LCN :</strong> suivi des échéances, bordereaux de remise en banque et alertes d’impayés (formules Pro et Marchés).</li></ul>
<p>Importez votre catalogue actuel depuis Excel ou CSV en quelques minutes. Voir aussi notre <a href="logiciel-gestion-commerciale-negoce.html">page Ventes et négoce</a>.</p>`,
      },
    ],
    faq: [
      ['Puis-je regrouper plusieurs bons de livraison sur une même facture ?', 'Oui. Mosaid suit les livraisons partielles d’une commande et lie les bons de livraison à la facturation et aux relevés clients.'],
      ['Comment importer mes milliers de références depuis Excel ?', 'Mosaid inclut un import guidé Excel/CSV avec vérification des lignes avant validation pour reprendre vos articles, prix, clients et stocks initiaux.'],
    ],
  },
  {
    file: 'secteurs/logiciel-negoce-distribution-multi-depots-maroc.html',
    lang: 'fr',
    updated,
    parent: 'secteurs/index.html',
    crumb: 'Négoce et distribution',
    title: 'Logiciel négoce et distribution multi-dépôts Maroc | Mosaid',
    description: 'Logiciel de gestion commerciale pour négoce, distribution alimentaire et fournitures électriques ou sanitaires au Maroc : multi-dépôts, lots, achats et marges.',
    h1: 'Logiciel négoce, distribution alimentaire et fournitures (multi-dépôts)',
    lead: 'Pilotez vos achats, vos transferts entre dépôts, vos lots et dates de péremption, vos commerciaux et vos marges dans un seul ERP en dirhams.',
    card: ['Négoce & distribution', 'Stock multi-dépôts, lots/péremption, achats, commerciaux et crédit client.'],
    related: ['logiciel-gestion-stock-achats.html', 'logiciel-gestion-commerciale-negoce.html', 'articles/cout-importation-rendu-depot-maroc.html'],
    sections: [
      {
        id: 'multi-depots',
        h2: 'Gestion stock multi-dépôts, lots et dates de péremption',
        toc: 'Multi-dépôts & lots',
        body: `<p>Un grossiste en distribution alimentaire ou en fournitures électriques et sanitaires doit savoir instantanément ce qui est disponible dans chaque entrepôt. Mosaid assure la gestion stock multi-dépôts, les transferts inter-dépôts, le suivi des lots avec dates de péremption (proposition des lots expirant en premier) et les inventaires.</p>`,
      },
      {
        id: 'achats-marges',
        h2: 'Achats fournisseurs, commerciaux et suivi des marges',
        toc: 'Achats & ventes',
        body: `<p>De la demande de prix fournisseur jusqu’à la réception partielle et au rapprochement de la facture d’achat, vous suivez vos coûts et vos marges commerciales. Chaque commercial ne voit que son portefeuille clients, avec contrôle des remises maximales et des encours.</p>
<p class="doc__note">Note : Mosaid ne calcule pas l’optimisation automatique des tournées de livraison ; la zone et les notes de visite se renseignent sur chaque fiche client. Voir notre article sur le <a href="articles/cout-importation-rendu-depot-maroc.html">coût de revient rendu dépôt au Maroc</a>.</p>`,
      },
    ],
    faq: [
      ['Mosaid gère-t-il les dates de péremption pour la distribution alimentaire ?', 'Oui. Les articles suivis par lot enregistrent leur numéro de lot et leur date d’expiration, avec proposition de sortie des lots qui expirent en premier.'],
      ['Les commerciaux peuvent-ils accéder à leurs clients sur le terrain ?', 'Oui, depuis le navigateur de leur téléphone (avec connexion internet), en ne voyant que leurs propres clients selon les droits définis par le gérant.'],
    ],
  },
  {
    file: 'secteurs/logiciel-gestion-pme-transport-logistique-maroc.html',
    lang: 'fr',
    updated,
    parent: 'secteurs/index.html',
    crumb: 'Transport et logistique',
    title: 'Logiciel gestion PME transport et logistique Maroc | Mosaid',
    description: 'Facturation transport au Maroc, suivi clients et impayés, chèques/LCN, achats et paie des chauffeurs (CNSS/AMO/IR) pour PME de transport de 3 à 30 véhicules.',
    h1: 'Logiciel de gestion pour PME de transport et logistique au Maroc',
    lead: 'Centralisez votre facturation transport en dirhams, vos relevés clients, vos achats d’entretien, vos chèques/LCN et la paie CNSS de vos chauffeurs — en toute transparence sur le périmètre.',
    card: ['Transport & logistique', 'Facturation transport, encaissements, LCN, dépenses et paie chauffeurs.'],
    related: ['comptabilite-facturation-maroc.html', 'logiciel-paie-maroc.html', 'articles/prix-transport-marchandises.html'],
    sections: [
      {
        id: 'facturation-transport',
        h2: 'Facturation transport Maroc, impayés et paie des chauffeurs',
        toc: 'Ce que Mosaid couvre',
        body: `<p>Pour une PME de transport de marchandises (3 à 30 véhicules), la trésorerie se joue sur la rapidité de facturation et le suivi des délais de règlement. Mosaid couvre aujourd’hui :</p>
<ul><li><strong>Facturation transport Maroc :</strong> devis, commandes, factures numérotées avec ICE/IF/RC, TVA et relevés par client donneur d’ordre.</li><li><strong>Encaissements et LCN :</strong> suivi des factures en retard, portefeuille chèques et LCN, rapprochement bancaire par import CSV/Excel.</li><li><strong>Achats et dépenses :</strong> saisie des factures fournisseurs (pièces, réparations, pneus, prestataires) avec pièce jointe PDF ou photo.</li><li><strong>Paie des chauffeurs (Pro et Marchés) :</strong> bulletins de salaire, retenues CNSS/AMO/IR, acomptes et préparation Damancom e-BDS.</li></ul>`,
      },
      {
        id: 'limites-transport',
        h2: 'Périmètre transparent : ce que Mosaid ne fait pas aujourd’hui',
        toc: 'Limites actuelles',
        body: `<p class="doc__note">Pour éviter toute mauvaise surprise : Mosaid n’est pas un logiciel télématique de gestion de flotte. Il ne gère pas aujourd’hui la géolocalisation GPS, le suivi kilométrique automatique, les carnets carburant/entretien par immatriculation ni l’optimisation des tournées. Si votre priorité est la facturation, les impayés, les LCN et la paie de vos équipes, essayez Mosaid. Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire).</p>
<p>Consultez aussi notre article pratique sur le <a href="articles/prix-transport-marchandises.html">calcul du prix de transport de marchandises au Maroc</a>.</p>`,
      },
    ],
    faq: [
      ['Mosaid inclut-il un module de gestion de flotte camions ou carburant ?', 'Non, pas aujourd’hui. Mosaid couvre la gestion commerciale et financière de votre société de transport (facturation, clients, impayés, LCN, achats fournisseurs et paie CNSS des chauffeurs), sans suivi GPS ni carnet carburant par véhicule.'],
      ['Puis-je suivre la paie de mes chauffeurs et préparer Damancom ?', 'Oui, dès la formule Pro (799 DH HT/mois) : bulletins mensuels, acomptes, retenues CNSS/AMO/IR et export du fichier BDS pour Damancom.'],
    ],
  },
];

const HUB = {
  file: 'secteurs/index.html',
  lang: 'fr',
  updated,
  crumb: 'Secteurs et métiers',
  extraCss,
  title: 'Logiciel ERP par secteur au Maroc : BTP, atelier, négoce | Mosaid',
  description: 'Découvrez comment Mosaid s’adapte à votre métier au Maroc : BTP, ateliers, ferronnerie, enseignes, agroalimentaire, quincaillerie, négoce et transport.',
  h1: 'Un logiciel de gestion adapté à votre secteur au Maroc',
  lead: 'Choisissez votre métier pour voir exactement ce que Mosaid couvre aujourd’hui pour vos devis, vos chantiers, votre atelier, votre stock, votre paie et vos encaissements.',
  card: ['Secteurs & métiers Maroc', 'BTP second/gros œuvre, ateliers, quincaillerie, négoce et transport.'],
  related: ['logiciel-erp-maroc.html', 'outils/index.html', 'modeles/index.html'],
  sections: [
    {
      id: 'metiers',
      h2: 'Neuf secteurs d’activité au Maroc',
      toc: 'Secteurs',
      body: `<ul class="outils-grid">
  <li><a class="outils-card" href="secteurs/logiciel-btp-second-oeuvre-maroc.html"><span class="outils-card__tag">BTP Second œuvre</span><strong>Plâtrerie, peinture, électricité, plomberie</strong><span>Devis rapides, pointage mobile sur téléphone et suivi matériaux.</span></a></li>
  <li><a class="outils-card" href="secteurs/logiciel-btp-gros-oeuvre-suivi-chantier.html"><span class="outils-card__tag">BTP Gros œuvre</span><strong>Suivi de chantier, décomptes et RG 7 %</strong><span>Main-d’œuvre, achats chantier, situations de travaux et marchés publics.</span></a></li>
  <li><a class="outils-card" href="secteurs/logiciel-gestion-ateliers-menuiserie-metallerie.html"><span class="outils-card__tag">Ateliers</span><strong>Menuiserie alu/bois, métallerie, mobilier</strong><span>Ordres de fabrication, consommations matières, chutes et prix de revient.</span></a></li>
  <li><a class="outils-card" href="secteurs/logiciel-gestion-atelier-ferronnerie-construction-metallique-maroc.html"><span class="outils-card__tag">Ferronnerie</span><strong>Ferronnerie et construction métallique</strong><span>Devis au poids, achats de profilés, ordres de fabrication et pose.</span></a></li>
  <li><a class="outils-card" href="secteurs/logiciel-gestion-atelier-impression-enseignes-maroc.html"><span class="outils-card__tag">Enseignes</span><strong>Impression, enseignes et découpe</strong><span>Devis rapides, matières, étapes d’atelier, pose et facturation.</span></a></li>
  <li><a class="outils-card" href="secteurs/logiciel-gestion-production-agroalimentaire-pme-maroc.html"><span class="outils-card__tag">Agroalimentaire</span><strong>Petite industrie agroalimentaire</strong><span>Lots, dates de péremption, matières premières et prix de revient.</span></a></li>
  <li><a class="outils-card" href="secteurs/logiciel-quincaillerie-droguerie-materiaux-maroc.html"><span class="outils-card__tag">Matériaux</span><strong>Quincaillerie, droguerie et négoce BTP</strong><span>Tarifs gros/détail, plafonds de crédit client, BL partiels et LCN.</span></a></li>
  <li><a class="outils-card" href="secteurs/logiciel-negoce-distribution-multi-depots-maroc.html"><span class="outils-card__tag">Distribution</span><strong>Négoce alimentaire et fournitures</strong><span>Stock multi-dépôts, lots et dates de péremption, achats et commerciaux.</span></a></li>
  <li><a class="outils-card" href="secteurs/logiciel-gestion-pme-transport-logistique-maroc.html"><span class="outils-card__tag">Transport</span><strong>PME de transport et logistique</strong><span>Facturation transport, impayés, LCN, dépenses et paie chauffeurs.</span></a></li>
</ul>`,
    },
  ],
  faq: [
    ['Puis-je tester Mosaid avec les données de mon secteur ?', 'Oui. L’essai gratuit de 7 jours sans carte bancaire permet d’importer vos propres clients, articles et stocks depuis Excel.'],
  ],
};

export default [HUB, ...SECTEURS, ...metiers];
