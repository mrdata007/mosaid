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
<p>Notre équipe accompagne votre démarrage à distance (WhatsApp, visio, import Excel) avec <strong>30 jours d’essai gratuit sans carte bancaire</strong>. Voir la <a href="tarifs.html">page des tarifs</a> (dès 249 DH HT/mois).</p>`,
    },
  ],
  faq: [
    [`Peut-on déployer Mosaid à ${c.name} sans intervention sur site ?`, `Oui. Mosaid est 100 % en ligne : notre équipe ouvre votre espace d’essai, vous aide à importer vos fichiers Excel (clients, articles, stocks) et forme vos utilisateurs à distance.`],
    ['Quels sont les tarifs pour une PME ?', 'Trois formules en dirhams HT/mois : Atelier à 249 DH, Pro à 499 DH et Marchés à 899 DH (abonnement annuel facturé 10 mois), après 30 jours d’essai gratuit sans carte bancaire.'],
  ],
}));

const HUB = {
  file: 'maroc/index.html',
  lang: 'fr',
  updated,
  crumb: 'Villes et régions du Maroc',
  extraCss,
  title: 'Logiciel ERP et facturation PME partout au Maroc | Mosaid',
  description: 'Mosaid accompagne les PME partout au Maroc : Tanger, Rabat-Salé-Témara, Marrakech, Fès, Agadir, Kénitra, Meknès, Oujda et El Jadida. Essai gratuit 30 jours.',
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
${CITIES.map((c) => `  <li><a class="outils-card" href="maroc/logiciel-gestion-pme-${c.slug}.html"><span class="outils-card__tag">${c.name}</span><strong>Logiciel de gestion PME à ${c.name}</strong><span>${c.hubs}.</span></a></li>`).join('\n')}
</ul>`,
    },
  ],
  faq: [
    ['Mosaid est-il réservé aux entreprises de Casablanca ?', 'Non. Mosaid est un logiciel cloud accessible partout au Maroc, avec accompagnement à distance, import Excel et facturation en dirhams.'],
  ],
};

export default [HUB, ...CITY_PAGES];
