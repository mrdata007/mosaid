// Regional city pages outside Casablanca under /maroc/ (Topic #30 — 9 cities + hub, French).
const updated = '2026-12-06';
const extraCss = ['outils.css'];

const CITIES = [
  {
    slug: 'tanger',
    name: 'Tanger',
    hubs: 'Tanger Med, la zone franche (TFZ), Gzenaya et Moghogha',
    focus: 'les sous-traitants industriels, ateliers de métallerie/menuiserie, entreprises de BTP et sociétés de négoce',
    example: 'Suivi des ordres de fabrication pour un atelier à Gzenaya, facturation en dirhams avec ICE/IF/RC et portefeuille chèques/LCN pour le négoce autour de Tanger Med.',
  },
  {
    slug: 'rabat-sale-temara',
    name: 'Rabat-Salé-Témara',
    hubs: 'Rabat, Salé (Technopolis, zone industrielle de Tabriquet) et Témara (Aïn Atiq)',
    focus: 'les entreprises soumissionnaires aux marchés publics, sociétés de BTP, prestataires de services et ateliers',
    example: 'Préparation des dossiers d’appels d’offres PMMP, calcul du prix de référence (décret 2-22-431), suivi des décomptes et pointage chantier sur Rabat, Salé et Témara.',
  },
  {
    slug: 'marrakech',
    name: 'Marrakech',
    hubs: 'le quartier industriel de Sidi Ghanem, Tamansourt et la zone de Targa',
    focus: 'les ateliers de menuiserie bois/aluminium, ferronnerie, décoration, entreprises de second œuvre BTP et fournisseurs hôteliers',
    example: 'Devis sur mesure et prix de revient pour un atelier à Sidi Ghanem, suivi des chantiers d’aménagement et relances clients en dirhams.',
  },
  {
    slug: 'fes',
    name: 'Fès',
    hubs: 'les zones industrielles de Bensouda, Sidi Brahim et Dokkarat',
    focus: 'les ateliers de fabrication, grossistes en matériaux et fournitures, et PME du BTP de la région Fès-Meknès',
    example: 'Gestion de stock multi-dépôts à Bensouda ou Sidi Brahim, tarifs gros/détail, contrôle des plafonds de crédit client et suivi des LCN.',
  },
  {
    slug: 'agadir',
    name: 'Agadir',
    hubs: 'Aït Melloul, Tassila, Anza et la zone franche Souss-Massa',
    focus: 'les entreprises du BTP Souss, négociants en fournitures agricoles et industrielles, ateliers et distributeurs alimentaires',
    example: 'Stock par lots avec dates de péremption à Aït Melloul, pointage mobile des chantiers sur le Souss et paie CNSS/AMO/IR.',
  },
  {
    slug: 'kenitra',
    name: 'Kénitra',
    hubs: 'Bir Rami, l’Atlantic Free Zone (AFZ) et la zone industrielle de Kénitra',
    focus: 'les ateliers de sous-traitance, entreprises de construction, quincailleries industrielles et PME de services',
    example: 'Ordres de fabrication et achats fournisseurs à Bir Rami, devis rapides, facturation conforme CGI et suivi des règlements par chèque ou LCN.',
  },
  {
    slug: 'meknes',
    name: 'Meknès',
    hubs: 'Sidi Bouzekri, Mejjat et l’Agropolis de Meknès',
    focus: 'les négociants, PME agro-industrielles, quincailleries de matériaux et entreprises de travaux',
    example: 'Gestion des achats, dépôts multiples, lots et facturation clients en dirhams, avec accès en français au bureau et en arabe au dépôt.',
  },
  {
    slug: 'oujda',
    name: 'Oujda',
    hubs: 'la Technopole d’Oujda et la zone industrielle de l’Oriental',
    focus: 'les entreprises de BTP, soumissionnaires aux marchés publics régionaux et grossistes de l’Oriental',
    example: 'Suivi des chantiers et décomptes publics, portefeuille chèques et LCN, et import guidé de vos fichiers Excel sans déplacement sur place.',
  },
  {
    slug: 'el-jadida',
    name: 'El Jadida',
    hubs: 'Jorf Lasfar, la zone industrielle d’El Jadida et Azemmour',
    focus: 'les entreprises de travaux, ateliers de métallerie et maintenance industrielle, et négociants de Doukkala',
    example: 'Pointage des équipes terrain autour de Jorf Lasfar, suivi des commandes fournisseurs, facturation et préparation de la paie CNSS.',
  },
];

const CITY_PAGES = CITIES.map((c) => ({
  file: `maroc/logiciel-gestion-pme-${c.slug}.html`,
  lang: 'fr',
  updated,
  parent: 'maroc/index.html',
  crumb: c.name,
  title: `Logiciel gestion PME et facturation ${c.name} | Mosaid`,
  description: `Logiciel de gestion PME et facturation BTP à ${c.name} : devis, factures ICE/TVA, stock, chantiers, paie CNSS et LCN en dirhams. Essai 30 jours.`,
  h1: `Logiciel de gestion PME et facturation à ${c.name}`,
  lead: `Un ERP cloud en dirhams pour ${c.focus} à ${c.name} (${c.hubs}) : devis, factures, stock, chantiers, paie CNSS et chèques/LCN dans un seul navigateur.`,
  card: [`ERP PME à ${c.name}`, `Facturation, stock, chantiers et paie pour les PME de ${c.name}.`],
  related: ['logiciel-erp-maroc.html', 'secteurs/index.html', 'comptabilite-facturation-maroc.html'],
  sections: [
    {
      id: 'local',
      h2: `Un logiciel de gestion PME à ${c.name} sans serveur ni déplacement`,
      toc: `PME à ${c.name}`,
      body: `<p>Que votre entreprise soit implantée autour de ${c.hubs}, Mosaid fonctionne directement dans le navigateur de vos ordinateurs et téléphones : aucune installation lourde, aucun serveur à maintenir, et des mises à jour incluses.</p>
<p><strong>Exemple d’usage à ${c.name} :</strong> ${c.example}</p>`,
    },
    {
      id: 'modules-ville',
      h2: `Facturation BTP, stock, paie et marchés publics à ${c.name}`,
      toc: 'Modules inclus',
      body: `<ul><li><strong>Facturation et TVA :</strong> devis, bons de livraison, factures numérotées avec ICE/IF/RC, suivi des impayés et résumé mensuel de TVA.</li><li><strong>Achats et stock :</strong> commandes fournisseurs, réceptions, multi-dépôts, lots et inventaires.</li><li><strong>Chantiers, atelier, paie et LCN (Pro et Marchés) :</strong> pointage sur téléphone, ordres de fabrication, bulletins de salaire CNSS/AMO/IR, portefeuille et impression de chèques/LCN, et dossiers de marchés publics.</li></ul>
<p>Notre équipe accompagne votre démarrage à distance (WhatsApp, visio, import Excel) avec <strong>30 jours d’essai gratuit sans carte bancaire</strong>. Voir la <a href="tarifs.html">page des tarifs</a> (dès 299 DH HT/mois).</p>`,
    },
  ],
  faq: [
    [`Peut-on déployer Mosaid à ${c.name} sans intervention sur site ?`, `Oui. Mosaid est 100 % en ligne : notre équipe ouvre votre espace d’essai, vous aide à importer vos fichiers Excel (clients, articles, stocks) et forme vos utilisateurs à distance.`],
    ['Quels sont les tarifs pour une PME ?', 'Trois formules en dirhams HT/mois : Atelier à 299 DH, Pro à 799 DH et Marchés à 1 499 DH (abonnement annuel facturé 10 mois), après 30 jours d’essai gratuit sans carte bancaire.'],
  ],
}));


// Casablanca has its own page (not the city template): its sectors and zones are written for it.
const CASABLANCA = {
  file: 'maroc/logiciel-gestion-pme-casablanca.html',
  lang: 'fr',
  updated: '2026-12-08',
  parent: 'maroc/index.html',
  crumb: 'Casablanca',
  title: 'Logiciel gestion PME à Casablanca : atelier, BTP | Mosaid',
  description: 'Logiciel de gestion pour PME à Casablanca et autour : ateliers et métallerie, BTP, négoce multi-dépôts, imprimerie. Essai gratuit de 30 jours.',
  h1: 'Logiciel de gestion pour PME à Casablanca : ateliers, BTP, négoce et imprimerie',
  lead: 'Un ERP cloud en dirhams pour les entreprises de Casablanca et de sa périphérie : devis, factures, stock, ordres de fabrication, chantiers et chèques/LCN dans un seul navigateur.',
  card: ['ERP PME à Casablanca', 'Ateliers, BTP, négoce et imprimerie : devis, stock, fabrication et chantiers.'],
  related: ['logiciel-erp-maroc.html', 'secteurs/index.html', 'comptabilite-facturation-maroc.html'],
  sections: [
    {
      id: 'casablanca',
      h2: 'Casablanca et sa périphérie : des PME de métiers très différents',
      toc: 'Casablanca',
      body: `<p>Casablanca est la plus grande ville du Maroc et son centre économique, avec un grand port. Autour d’elle, plusieurs zones accueillent des ateliers, des entrepôts et des entreprises de services : Aïn Sebaâ et Sidi Bernoussi, deux zones industrielles de l’est de la ville, Lissasfa au sud, Bouskoura vers Nouaceur, puis Mohammedia au nord-est et Berrechid au sud, un peu plus loin.</p>
<p>Un atelier de Sidi Bernoussi, une entreprise de travaux qui conduit des chantiers dans toute la région, un négociant avec des dépôts dans deux zones et une imprimerie du centre n’ont pas les mêmes besoins. Mosaid ne propose pas un écran unique : il part de votre métier. Les sections ci-dessous disent ce qu’il fait pour chacun, et ce qu’il ne fait pas.</p>`,
    },
    {
      id: 'ateliers',
      h2: 'Ateliers de métallerie, de ferronnerie et de menuiserie',
      toc: 'Ateliers et métallerie',
      body: `<p>Pour un atelier de fabrication à Aïn Sebaâ, Sidi Bernoussi ou Bouskoura, la formule Pro contient le module Fabrication : produits fabriqués avec leurs étapes en photos, ordres de fabrication, matières déclarées depuis le téléphone de l’atelier puis validées par le bureau, et coût de la production à la clôture. Le Calculateur de devis aide à chiffrer une commande sur mesure, par exemple au poids d’acier pour une structure métallique.</p>
<p>Le détail est dans les pages <a href="secteurs/logiciel-gestion-atelier-ferronnerie-construction-metallique-maroc.html">ferronnerie et construction métallique</a>, <a href="secteurs/logiciel-gestion-ateliers-menuiserie-metallerie.html">menuiserie et métallerie</a> et <a href="logiciel-gestion-production-atelier.html">gestion de production</a>. Mosaid ne dessine pas les ouvrages et ne planifie pas les machines.</p>`,
    },
    {
      id: 'btp',
      h2: 'Entreprises de BTP : chantiers à Casablanca et dans la région',
      toc: 'BTP',
      body: `<p>Une entreprise de travaux qui a plusieurs chantiers ouverts en même temps, à Casablanca, à Mohammedia ou plus loin, a besoin de savoir où est le matériel et qui a travaillé où. Dans la formule Pro, chaque chantier a son stock, et les chefs d’équipe pointent leurs ouvriers depuis le navigateur du téléphone. Les entreprises qui répondent à des appels d’offres publics passent à la formule Marchés, qui ajoute les dossiers d’appel d’offres, les cautions, les attachements et les décomptes.</p>
<p>Voir les pages <a href="secteurs/logiciel-btp-gros-oeuvre-suivi-chantier.html">BTP gros œuvre</a> et <a href="secteurs/logiciel-btp-second-oeuvre-maroc.html">BTP second œuvre</a>. Mosaid ne fait pas de métrés sur plan ni de suivi des engins et du carburant.</p>`,
    },
    {
      id: 'negoce',
      h2: 'Négoce et distribution : plusieurs dépôts, des clients à crédit',
      toc: 'Négoce et distribution',
      body: `<p>Un négociant ou un distributeur qui garde son stock dans plusieurs emplacements, par exemple un magasin et un entrepôt en zone industrielle, suit les quantités par emplacement et les transferts entre eux. Les articles suivis par lot gardent leur date de péremption et sortent dans l’ordre des dates. La formule Pro ajoute les listes de prix, les plafonds de remise et de crédit par client, les commerciaux qui ne voient que leurs clients, et le portefeuille de chèques et de LCN.</p>
<p>Voir la page <a href="secteurs/logiciel-negoce-distribution-multi-depots-maroc.html">négoce et distribution multi-dépôts</a>, et celle des <a href="secteurs/logiciel-quincaillerie-droguerie-materiaux-maroc.html">quincailleries et matériaux</a>. Mosaid n’optimise pas les tournées de livraison.</p>`,
    },
    {
      id: 'imprimerie',
      h2: 'Imprimerie, enseignes et petite production alimentaire',
      toc: 'Imprimerie et agroalimentaire',
      body: `<p>Les ateliers d’impression et d’enseignes ont leur page : <a href="secteurs/logiciel-gestion-atelier-impression-enseignes-maroc.html">impression, enseignes et découpe</a>, avec un exemple chiffré de devis. Les petites unités agroalimentaires y trouvent aussi leur place : <a href="secteurs/logiciel-gestion-production-agroalimentaire-pme-maroc.html">lots, dates de péremption et matières premières</a>. Dans les deux cas, Mosaid ne remplace ni le logiciel de création ou de découpe, ni un outil de sécurité sanitaire.</p>`,
    },
    {
      id: 'demarrer',
      h2: 'Démarrer à Casablanca, à Mohammedia ou à Berrechid',
      toc: 'Démarrer',
      body: `<p>Mosaid fonctionne dans le navigateur de vos ordinateurs et de vos téléphones, avec des écrans disponibles en arabe pour l’atelier ou le dépôt. Notre équipe vous accompagne à distance : ouverture de votre espace d’essai, import guidé de vos fichiers Excel (clients, articles, stock), prise en main avec vos utilisateurs. Vous n’avez rien à installer.</p>
<p>Trois formules en dirhams HT par mois : Atelier à 299 DH (5 comptes), Pro à 799 DH (12 comptes, avec Fabrication et chantiers) et Marchés à 1 499 DH (25 comptes). Facturation par trimestre, d’avance, ou à l’année avec 2 mois offerts ; TVA en sus. <strong>30 jours d’essai gratuit, sans carte bancaire.</strong> Voir la <a href="tarifs.html">page des tarifs</a>.</p>`,
    },
  ],
  faq: [
    ['Faut-il être à Casablanca pour utiliser Mosaid ?', 'Non. Mosaid est entièrement en ligne et l’accompagnement se fait à distance : vous pouvez être à Casablanca, à Mohammedia, à Berrechid ou dans une autre ville.'],
    ['Quelle formule choisir pour un atelier de fabrication à Casablanca ?', 'La formule Pro, à 799 DH HT par mois, contient Fabrication et l’écran d’atelier, les chantiers, le pointage et les chèques/LCN. La formule Atelier, à 299 DH HT par mois, couvre les devis, les achats, le stock et les factures.'],
    ['Peut-on suivre plusieurs dépôts autour de Casablanca ?', 'Oui. Le stock se suit par emplacement, avec des transferts entre emplacements, des inventaires par comptage et un stock minimum par article. Les lots et les dates de péremption sont suivis pour les articles qui en ont.'],
    ['Puis-je reprendre mes fichiers Excel ?', 'Oui. Un import guidé depuis Excel, CSV ou Odoo reprend vos clients, vos articles et votre stock de départ, avec les erreurs montrées ligne par ligne avant validation. Il est gratuit.'],
  ],
};

const HUB = {
  file: 'maroc/index.html',
  lang: 'fr',
  updated,
  crumb: 'Villes et régions du Maroc',
  extraCss,
  title: 'Logiciel ERP et facturation PME partout au Maroc | Mosaid',
  description: 'Mosaid accompagne les PME partout au Maroc : Casablanca, Tanger, Rabat-Salé-Témara, Marrakech, Fès, Agadir, Kénitra, Meknès, Oujda, El Jadida. Essai 30 jours.',
  h1: 'Logiciel de gestion et facturation PME dans toutes les régions du Maroc',
  lead: '100 % en ligne et accompagné à distance, Mosaid équipe les entreprises de BTP, ateliers et négoces dans tout le Royaume, sans serveur local ni frais de déplacement.',
  card: ['Régions du Maroc', 'Tanger, Rabat, Marrakech, Fès, Agadir, Kénitra, Meknès, Oujda, El Jadida.'],
  related: ['logiciel-erp-maroc.html', 'secteurs/index.html', 'comparatifs/index.html'],
  sections: [
    {
      id: 'villes',
      h2: 'Choisissez votre ville ou région',
      toc: 'Villes',
      body: `<ul class="outils-grid">
  <li><a class="outils-card" href="maroc/logiciel-gestion-pme-casablanca.html"><span class="outils-card__tag">Casablanca</span><strong>Logiciel de gestion PME à Casablanca</strong><span>Aïn Sebaâ, Sidi Bernoussi, Lissasfa, Bouskoura, Mohammedia et Berrechid.</span></a></li>
${CITIES.map((c) => `  <li><a class="outils-card" href="maroc/logiciel-gestion-pme-${c.slug}.html"><span class="outils-card__tag">${c.name}</span><strong>Logiciel de gestion PME à ${c.name}</strong><span>${c.hubs}.</span></a></li>`).join('\n')}
</ul>`,
    },
  ],
  faq: [
    ['Mosaid est-il réservé aux entreprises de Casablanca ?', 'Non. Mosaid est un logiciel cloud accessible partout au Maroc, avec accompagnement à distance, import Excel et facturation en dirhams.'],
  ],
};

export default [HUB, CASABLANCA, ...CITY_PAGES];
