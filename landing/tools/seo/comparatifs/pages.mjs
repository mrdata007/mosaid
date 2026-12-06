// Bottom-of-funnel comparison, migration & bilingual pages under /comparatifs/ (French).
// Strictly aligned with docs/seo/README.md (factual, transparent, zero false claims).
const updated = '2026-12-06';
const extraCss = ['outils.css'];

const COMPARATIFS = [
  {
    file: 'comparatifs/quitter-excel-migration-erp-pme-maroc.html',
    lang: 'fr',
    updated,
    parent: 'comparatifs/index.html',
    crumb: 'Quitter Excel en 30 jours',
    title: 'Quitter Excel dans une PME au Maroc : plan en 30 jours | Mosaid',
    description: 'Coût caché d’Excel et des cahiers dans une PME marocaine et plan concret en 30 jours pour migrer vos clients, articles, stocks et factures sans blocage.',
    h1: 'Quitter Excel et les cahiers dans une PME marocaine : plan de migration en 30 jours',
    lead: 'Factures ressaisies, stocks inexacts, chèques oubliés : voici comment calculer le coût réel d’Excel et migrer votre équipe vers un ERP en 30 jours sans arrêter l’activité.',
    card: ['Quitter Excel en 30 jours', 'Coût caché d’Excel et feuille de route de migration étape par étape.'],
    related: ['connecteurs.html', 'modeles/index.html', 'articles/passer-excel-erp.html'],
    sections: [
      {
        id: 'cout-excel',
        h2: 'Le coût caché d’Excel et des cahiers papier',
        toc: 'Coût caché',
        body: `<p>Un tableur semble gratuit, mais dans une PME marocaine de 5 à 50 personnes il coûte cher chaque semaine : devis recopiés à la main en bons de livraison puis en factures, erreurs de prix unitaire, ruptures de stock découvertes au moment de livrer et impayés relancés trop tard.</p>
<p>Quitter Excel pour un logiciel de gestion PME Maroc commence par identifier les trois opérations qui consomment le plus d’heures au bureau.</p>`,
      },
      {
        id: 'plan-30-jours',
        h2: 'Plan de migration en 30 jours sans interruption',
        toc: 'Plan 30 jours',
        body: `<ol><li><strong>Semaine 1 (nettoyage &amp; import) :</strong> importez vos clients (avec ICE vérifié), vos fournisseurs, votre catalogue articles et vos stocks de départ depuis vos fichiers Excel actuels via l’import guidé Mosaid.</li><li><strong>Semaine 2 (ventes &amp; factures) :</strong> émettez tous les nouveaux devis, bons de livraison et factures en dirhams dans Mosaid.</li><li><strong>Semaine 3 (achats, stock &amp; chèques) :</strong> enregistrez vos réceptions fournisseurs et votre portefeuille de chèques/LCN.</li><li><strong>Semaine 4 (terrain &amp; paie) :</strong> activez le pointage sur téléphone et préparez la fin de mois avec votre comptable.</li></ol>
<p>Profitez de l’essai gratuit de 30 jours sans carte bancaire pour dérouler ce plan avec vos propres pièces. Voir aussi la page <a href="connecteurs.html">Imports Excel et connecteurs</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il tout ressaisir à la main pour quitter Excel ?', 'Non. Mosaid importe directement vos fichiers Excel ou CSV (clients, fournisseurs, articles, stocks initiaux, factures ouvertes et règles de prix) avec contrôle des lignes avant validation.'],
      ['Puis-je être accompagné pour la mise en route ?', 'Oui. La mise en route est gratuite si vous importez vous-même vos fichiers, ou facturée 1 500 DH HT si notre équipe importe vos données et forme vos utilisateurs.'],
    ],
  },
  {
    file: 'comparatifs/sage-100-vs-odoo-vs-erp-cloud-maroc.html',
    lang: 'fr',
    updated,
    parent: 'comparatifs/index.html',
    crumb: 'Sage 100 vs Odoo vs Cloud',
    title: 'Sage 100 vs Odoo vs ERP cloud Maroc : coût réel 3 ans | Mosaid',
    description: 'Comparatif ERP PME Maroc 2026 : licences Sage 100, intégration Odoo ou abonnement cloud en dirhams. Comparez le coût total sur 3 ans pour 5 à 100 salariés.',
    h1: 'Sage 100 vs Odoo vs logiciel cloud marocain : coût réel sur 3 ans',
    lead: 'Avant de choisir un ERP pour une PME marocaine de 5 à 100 salariés, comparez objectivement le coût complet sur 3 ans : licences, serveur, intégrateur, formation et maintenance.',
    card: ['Sage 100 vs Odoo vs Cloud', 'Comparatif transparent du coût réel sur 3 ans pour une PME au Maroc.'],
    related: ['logiciel-erp-maroc.html', 'comptabilite-facturation-maroc.html', 'articles/choisir-erp-pme.html'],
    sections: [
      {
        id: 'comparaison',
        h2: 'Comparatif ERP PME Maroc 2026 : trois modèles économiques',
        toc: 'Comparatif 3 ans',
        body: `<p>Au Maroc, trois grandes familles de solutions répondent aux besoins des PME :</p>
<table>
  <thead><tr><th>Critère</th><th>Logiciel installé (type Sage 100)</th><th>ERP modulaire intégré (type Odoo)</th><th>ERP cloud marocain (Mosaid)</th></tr></thead>
  <tbody>
    <tr><td>Accès terrain / téléphone</td><td>Poste local ou serveur distant à administrer</td><td>Web, paramétrage selon modules</td><td>100 % navigateur (PC + téléphone), rien à installer</td></tr>
    <tr><td>Mise en route</td><td>Licence + installation + contrat maintenance</td><td>Jours d’intégrateur + modules localisés Maroc</td><td>Gratuite en autonomie ou 1 500 DH HT accompagné</td></tr>
    <tr><td>Coût récurrent prévisible</td><td>Licences + maintenance annuelle + serveur</td><td>Abonnements utilisateurs + hébergement + maintenance</td><td>249 / 499 / 899 DH HT/mois (annuel = 10 mois)</td></tr>
    <tr><td>Comptabilité générale CGNC</td><td>Oui (standard cabinets comptables)</td><td>Oui avec localisation Maroc</td><td>Non (prépare les pièces et TVA pour votre comptable)</td></tr>
  </tbody>
</table>`,
      },
      {
        id: 'choisir',
        h2: 'Comment trancher selon votre situation',
        toc: 'Comment choisir',
        body: `<ul><li><strong>Comptabilité générale en interne avec équipe comptable dédiée :</strong> un outil historique comme Sage 100 ou un Odoo déployé par un intégrateur expérimenté reste une option solide si vous avez le budget d’intégration.</li><li><strong>PME BTP, atelier, négoce ou soumissionnaire qui travaille avec une fiduciaire externe :</strong> un ERP cloud marocain comme Mosaid offre un budget connu à l’avance en dirhams (virement ou chèque), sans projet d’intégration de plusieurs mois.</li></ul>
<p>Consultez la <a href="tarifs.html">page des tarifs Mosaid</a> pour comparer les formules Atelier, Pro et Marchés.</p>`,
      },
    ],
    faq: [
      ['Peut-on migrer d’un export Odoo vers Mosaid ?', 'Oui. Mosaid reconnaît les exports Excel/CSV issus d’Odoo pour reprendre vos contacts, articles et stocks initiaux.'],
      ['Les tarifs Mosaid sont-ils facturés en dirhams au Maroc ?', 'Oui : 249 DH, 499 DH ou 899 DH HT par mois, facturés par trimestre d’avance par virement ou chèque (10 mois facturés pour un abonnement annuel).'],
    ],
  },
  {
    file: 'comparatifs/logiciel-gestion-bilingue-arabe-francais-maroc.html',
    lang: 'fr',
    updated,
    parent: 'comparatifs/index.html',
    crumb: 'Logiciel bilingue AR / FR',
    title: 'Logiciel de gestion bilingue arabe et français Maroc | Mosaid',
    description: 'Logiciel de gestion arabe et français au Maroc : interface RTL sur téléphone et ordinateur pour les équipes terrain, et gestion en français pour le bureau.',
    h1: 'Logiciel de gestion bilingue arabe et français au Maroc : bureau et terrain',
    lead: 'Dans la majorité des PME marocaines, le bureau et le comptable travaillent en français tandis que les chefs de chantier, magasiniers ou ouvriers préfèrent l’arabe. Un seul outil réunit tout le monde.',
    card: ['Logiciel bilingue AR / FR', 'Écrans en français et en arabe RTL dans le même dossier d’entreprise.'],
    related: ['ar-erp.html', 'logiciel-btp-suivi-chantier.html', 'logiciel-cheques-lcn-maroc.html'],
    sections: [
      {
        id: 'bilingue',
        h2: 'Un même dossier, en français au bureau et en arabe sur le terrain',
        toc: 'Bureau & terrain',
        body: `<p>Un logiciel gestion arabe français Maroc évite la coupure classique entre le terrain et l’administration : chaque utilisateur choisit la langue de son interface (français ou arabe en mise en page droite-à-gauche RTL) sans dupliquer les données.</p>
<ul><li><strong>Sur le chantier ou au dépôt :</strong> le responsable consulte ses écrans en arabe marocain administratif clair, avec des chiffres occidentaux (0–9) lisibles sans confusion.</li><li><strong>Au bureau et chez la fiduciaire :</strong> le gérant et le comptable retrouvent les mêmes opérations en français, en dirhams (DH).</li><li><strong>Chèques et LCN :</strong> le module Chèques et LCN imprime le montant en chiffres et en toutes lettres en français ou en arabe sur vos formules bancaires.</li></ul>`,
      },
      {
        id: 'transparence',
        h2: 'Transparence sur l’interface et les documents imprimés',
        toc: 'Périmètre bilingue',
        body: `<p class="doc__note">À savoir avant de tester : Mosaid propose les écrans en français et en arabe (RTL), et l’impression du montant en lettres des chèques/LCN en français ou en arabe. Les en-têtes des documents commerciaux PDF (devis, factures) restent aujourd’hui en français. Consultez aussi la <a href="ar.html">version arabe du site Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Deux collègues peuvent-ils utiliser Mosaid en français et en arabe en même temps ?', 'Oui. La langue est un choix par utilisateur : le chef de chantier peut travailler en arabe sur son téléphone pendant que le bureau suit le même chantier en français.'],
      ['Peut-on imprimer un chèque en arabe depuis Mosaid ?', 'Oui. Dans les formules Pro et Marchés, l’impression calibrée de chèques et LCN propose le montant en toutes lettres en arabe ou en français.'],
    ],
  },
  {
    file: 'comparatifs/subvention-mowakaba-maroc-pme-digitalisation.html',
    lang: 'fr',
    updated,
    parent: 'comparatifs/index.html',
    crumb: 'Subvention Mowakaba 2026',
    title: 'Subvention Mowakaba Maroc PME 2026 : digitalisation ERP | Mosaid',
    description: 'Subvention Mowakaba (Maroc PME) 2026 : comment financer votre projet de digitalisation ERP TPME au Maroc, critères d’éligibilité et démarches.',
    h1: 'Subvention Mowakaba (Maroc PME) 2026 : financer votre digitalisation',
    lead: 'Le programme Mowakaba de Maroc PME accompagne les TPME marocaines dans leur transformation digitale (conseil, organisation, déploiement ERP) avec une prise en charge pouvant atteindre 80 % à 90 %.',
    card: ['Subvention Mowakaba 2026', 'Comprendre le financement Maroc PME pour digitaliser une TPME.'],
    related: ['logiciel-erp-maroc.html', 'secteurs/index.html', 'comparatifs/sage-100-vs-odoo-vs-erp-cloud-maroc.html'],
    sections: [
      {
        id: 'mowakaba',
        h2: 'Subvention Mowakaba Maroc PME 2026 : principes et éligibilité',
        toc: 'Critères Mowakaba',
        body: `<p>Porté par l’Agence nationale pour la promotion de la PME (Maroc PME), le dispositif <strong>Mowakaba</strong> soutient l’assistance technique et la transformation numérique des très petites, petites et moyennes entreprises marocaines (financement ERP digitalisation TPME Maroc) :</p>
<ul><li><strong>Prise en charge :</strong> jusqu’à 80 % du coût des prestations d’accompagnement pour les PME et jusqu’à 90 % pour les TPE, dans la limite des plafonds réglementaires définis par Maroc PME.</li><li><strong>Conditions usuelles :</strong> entreprise de droit marocain en situation régulière vis-à-vis de la DGI et de la CNSS, respectant les seuils de chiffre d’affaires de la catégorie TPME.</li><li><strong>Démarche :</strong> dépôt du dossier sur le portail officiel de Maroc PME, avec un cabinet de conseil agréé pour la phase d’assistance technique.</li></ul>`,
      },
      {
        id: 'budget-mosaid',
        h2: 'Démarrer sans attendre un dossier de subvention',
        toc: 'Démarrer vite',
        body: `<p class="doc__note">Précision transparente : Mosaid est éditeur de logiciel ERP et n’est pas un cabinet de conseil agréé Mowakaba. L’éligibilité et le taux de subvention sont décidés exclusivement par Maroc PME.</p>
<p>Même sans subvention, l’abonnement Mosaid démarre à <strong>249 DH HT/mois</strong> (Atelier) et <strong>499 DH HT/mois</strong> (Pro), ce qui permet de digitaliser immédiatement votre facturation, votre stock, vos chantiers et votre paie dès la semaine suivante.</p>`,
      },
    ],
    faq: [
      ['Mosaid dépose-t-il mon dossier Mowakaba auprès de Maroc PME ?', 'Non. Mosaid est éditeur du logiciel ERP ; le dépôt d’un dossier Mowakaba se fait sur le portail officiel de Maroc PME, généralement avec un consultant agréé.'],
      ['Faut-il une subvention pour équiper une PME avec Mosaid ?', 'Non. Avec des formules dès 249 DH HT/mois et 30 jours d’essai gratuit sans carte bancaire, vous pouvez démarrer immédiatement sans attendre l’instruction d’un dossier.'],
    ],
  },
];

const HUB = {
  file: 'comparatifs/index.html',
  lang: 'fr',
  updated,
  crumb: 'Comparatifs et migration',
  extraCss,
  title: 'Comparatifs ERP Maroc, quitter Excel et Mowakaba | Mosaid',
  description: 'Comparez les solutions ERP au Maroc : quitter Excel en 30 jours, Sage 100 vs Odoo vs ERP cloud marocain, gestion bilingue AR/FR et subvention Mowakaba 2026.',
  h1: 'Comparatifs ERP et migration pour les PME au Maroc',
  lead: 'Quatre dossiers concrets pour évaluer le coût réel d’un ERP au Maroc, quitter Excel sereinement et équiper vos équipes bilingues arabe et français.',
  card: ['Comparatifs & migration', 'Quitter Excel, Sage 100 vs Odoo vs Cloud, bilingue AR/FR et Mowakaba.'],
  related: ['logiciel-erp-maroc.html', 'secteurs/index.html', 'maroc/index.html'],
  sections: [
    {
      id: 'dossiers',
      h2: 'Comparer avant de choisir votre ERP au Maroc',
      toc: 'Comparatifs',
      body: `<ul class="outils-grid">
  <li><a class="outils-card" href="comparatifs/quitter-excel-migration-erp-pme-maroc.html"><span class="outils-card__tag">Migration</span><strong>Quitter Excel et les cahiers en 30 jours</strong><span>Coût caché des tableurs et feuille de route d’import sans rupture.</span></a></li>
  <li><a class="outils-card" href="comparatifs/sage-100-vs-odoo-vs-erp-cloud-maroc.html"><span class="outils-card__tag">Comparatif 3 ans</span><strong>Sage 100 vs Odoo vs ERP cloud marocain</strong><span>Coût total sur 3 ans pour une PME de 5 à 100 salariés.</span></a></li>
  <li><a class="outils-card" href="comparatifs/logiciel-gestion-bilingue-arabe-francais-maroc.html"><span class="outils-card__tag">Bilingue AR/FR</span><strong>Logiciel de gestion bilingue arabe et français</strong><span>Un seul outil pour le bureau en français et le terrain en arabe RTL.</span></a></li>
  <li><a class="outils-card" href="comparatifs/subvention-mowakaba-maroc-pme-digitalisation.html"><span class="outils-card__tag">Financement</span><strong>Subvention Mowakaba (Maroc PME) 2026</strong><span>Comprendre la prise en charge de la digitalisation TPME au Maroc.</span></a></li>
</ul>`,
    },
  ],
  faq: [
    ['Comment tester Mosaid face à ma solution actuelle ?', 'Demandez un essai gratuit de 30 jours sans carte bancaire et importez un échantillon de vos clients et articles Excel pour comparer sur vos propres opérations.'],
  ],
};

export default [HUB, ...COMPARATIFS];
