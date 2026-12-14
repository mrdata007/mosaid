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
      ['Puis-je être accompagné pour la mise en service ?', 'Oui. La mise en service est prévue pour chaque client : notre équipe ouvre votre société, importe vos données et forme vos utilisateurs lors d’une séance. Elle est facturée une seule fois (990, 1 990 ou 3 990 DH HT selon la formule) et offerte avec l’abonnement annuel.'],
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
    related: ['comparatifs/alternative-odoo-maroc.html', 'logiciel-erp-maroc.html', 'comptabilite-facturation-maroc.html'],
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
    <tr><td>Mise en service</td><td>Licence + installation + contrat maintenance</td><td>Jours d’intégrateur + modules localisés Maroc</td><td>Mise en service de 990 à 3 990 DH HT une seule fois (import et formation), offerte en annuel</td></tr>
    <tr><td>Coût récurrent prévisible</td><td>Licences + maintenance annuelle + serveur</td><td>Abonnements utilisateurs + hébergement + maintenance</td><td>299 / 799 / 1 499 DH HT/mois (annuel = 10 mois)</td></tr>
    <tr><td>Comptabilité générale CGNC</td><td>Oui (standard cabinets comptables)</td><td>Oui avec localisation Maroc</td><td>Non (prépare les pièces et TVA pour votre comptable)</td></tr>
  </tbody>
</table>`,
      },
      {
        id: 'choisir',
        h2: 'Comment trancher selon votre situation',
        toc: 'Comment choisir',
        body: `<ul><li><strong>Comptabilité générale en interne avec équipe comptable dédiée :</strong> un outil historique comme Sage 100 ou un Odoo déployé par un intégrateur expérimenté reste une option solide si vous avez le budget d’intégration.</li><li><strong>PME BTP, atelier, négoce ou soumissionnaire qui travaille avec une fiduciaire externe :</strong> un ERP cloud marocain comme Mosaid offre un budget connu à l’avance en dirhams (payé par virement bancaire), sans projet d’intégration de plusieurs mois.</li></ul>
<p>Consultez la <a href="tarifs.html">page des tarifs Mosaid</a> pour comparer les formules Atelier, Pro et Marchés. Pour un face-à-face détaillé avec Odoo, lisez <a href="comparatifs/alternative-odoo-maroc.html">Alternative à Odoo au Maroc</a>.</p>`,
      },
    ],
    faq: [
      ['Peut-on migrer d’un export Odoo vers Mosaid ?', 'Oui. Mosaid reconnaît les exports Excel/CSV issus d’Odoo pour reprendre vos contacts, articles et stocks initiaux.'],
      ['Les tarifs Mosaid sont-ils facturés en dirhams au Maroc ?', 'Oui : 299 DH, 799 DH ou 1 499 DH HT par mois, payés d’avance par virement bancaire, par trimestre ou par an (10 mois facturés pour un abonnement annuel).'],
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
<p>Même sans subvention, l’abonnement Mosaid démarre à <strong>299 DH HT/mois</strong> (Atelier) et <strong>799 DH HT/mois</strong> (Pro), ce qui permet de digitaliser immédiatement votre facturation, votre stock, vos chantiers et votre paie dès la semaine suivante.</p>`,
      },
    ],
    faq: [
      ['Mosaid dépose-t-il mon dossier Mowakaba auprès de Maroc PME ?', 'Non. Mosaid est éditeur du logiciel ERP ; le dépôt d’un dossier Mowakaba se fait sur le portail officiel de Maroc PME, généralement avec un consultant agréé.'],
      ['Faut-il une subvention pour équiper une PME avec Mosaid ?', 'Non. Avec des formules dès 299 DH HT/mois et 30 jours d’essai gratuit sans carte bancaire, vous pouvez démarrer immédiatement sans attendre l’instruction d’un dossier.'],
    ],
  },
  {
    file: 'comparatifs/alternative-odoo-maroc.html',
    lang: 'fr',
    extraCss,
    updated: '2026-12-08',
    parent: 'comparatifs/index.html',
    crumb: 'Alternative à Odoo au Maroc',
    title: 'Alternative à Odoo au Maroc : comparatif Mosaid',
    description: 'Alternative à Odoo pour une PME marocaine : modèle de prix, mise en service, téléphone, français et arabe, import. Et quand il vaut mieux garder Odoo.',
    h1: 'Alternative à Odoo au Maroc : Mosaid face à Odoo, point par point',
    lead: 'Vous utilisez Odoo ou vous le comparez à un autre ERP ? Voici ce qui diffère pour une PME marocaine, ce que Mosaid reprend d’un export Odoo, et les cas où Odoo reste le meilleur choix.',
    card: ['Alternative à Odoo au Maroc', 'Mosaid et Odoo comparés : prix, mise en service, terrain, langues, import. Quand garder Odoo.'],
    related: ['comparatifs/sage-100-vs-odoo-vs-erp-cloud-maroc.html', 'connecteurs.html', 'logiciel-erp-maroc.html'],
    sections: [
      {
        id: 'resume',
        h2: 'En bref : deux logiciels, deux façons de travailler',
        toc: 'En bref',
        body: `<p>Odoo est un ERP très large, que l’on assemble application par application. Mosaid est un logiciel plus étroit, pensé pour la PME marocaine qui vend, achète, gère un stock, un atelier, des chantiers ou des marchés publics, et qui fait tenir sa comptabilité générale par un comptable externe. Cette page compare les deux sans chercher à vous convaincre de changer.</p>
<p class="doc__note">Odoo est une marque d’Odoo S.A. ; Mosaid n’y est pas affilié. Les informations sur Odoo viennent de ses pages publiques, consultées le 2026-12-08, et sont citées en bas de page. Ce qui n’y est pas écrit, nous ne l’affirmons pas : la case dit alors « à vérifier auprès d’Odoo ».</p>`,
      },
      {
        id: 'tableau',
        h2: 'Mosaid et Odoo : tableau comparatif',
        toc: 'Tableau',
        body: `<table>
  <thead><tr><th scope="col">Critère</th><th scope="col">Mosaid</th><th scope="col">Odoo (pages publiques d’Odoo)</th></tr></thead>
  <tbody>
    <tr><th scope="row">Modèle de prix</th><td>Trois formules en dirhams : Atelier 299 DH, Pro 799 DH, Marchés 1 499 DH HT par mois (5, 12 et 25 comptes). Annuel sur 10 mois, paiement par trimestre d’avance.</td><td>Un prix par utilisateur et par mois, avec un plan gratuit limité à une application et des plans qui donnent accès à toutes les applications <a href="#sources">[1]</a>. Nous ne reprenons aucun montant : Odoo l’affiche dans une devise selon le pays et le prix dépend de votre nombre d’utilisateurs.</td></tr>
    <tr><th scope="row">Mise en service</th><td>Mise en service facturée une seule fois : 990, 1 990 ou 3 990 DH HT selon la formule, offerte avec l’abonnement annuel. Notre équipe ouvre votre société, importe vos données et forme vos utilisateurs. Essai de 30 jours sans carte bancaire.</td><td>Dépend du plan et de l’hébergement choisis. Odoo précise que l’hébergement Odoo.sh pour les développements spécifiques n’est pas compris dans le prix du plan <a href="#sources">[1]</a>. Le reste est à vérifier auprès d’Odoo.</td></tr>
    <tr><th scope="row">Spécificités marocaines</th><td>ICE, IF, RC et patente sur les factures, TVA à 20 %, 10 % et 0 %, portefeuille et impression de chèques et de LCN, dossiers de marchés publics (formule Marchés), fichiers de paie CNSS, AMO et IR (formules Pro et Marchés).</td><td>À vérifier auprès d’Odoo : nous n’avons pas trouvé de page publique, consultée ce jour, qui décrive la localisation marocaine, donc nous ne la décrivons pas.</td></tr>
    <tr><th scope="row">Écrans de terrain sur téléphone</th><td>Un poste d’atelier à gros boutons et photos, et le pointage sur téléphone, dans le navigateur, sans installation. Voir <a href="logiciel-gestion-production-atelier.html">atelier</a> et <a href="logiciel-btp-suivi-chantier.html">chantier</a>.</td><td>Odoo indique une application mobile Android et iOS <a href="#sources">[2]</a>. Ce qu’elle couvre pour l’atelier ou le chantier est à vérifier auprès d’Odoo.</td></tr>
    <tr><th scope="row">Français et arabe</th><td>Écrans en français et en arabe (de droite à gauche), au choix de chaque utilisateur. Les en-têtes des PDF commerciaux restent en français. <a href="comparatifs/logiciel-gestion-bilingue-arabe-francais-maroc.html">Détail ici</a>.</td><td>À vérifier auprès d’Odoo.</td></tr>
    <tr><th scope="row">Recours à un intégrateur</th><td>Aucun paramétrage de modules à faire : notre équipe importe vos fichiers lors de la mise en service (990 à 3 990 DH HT une seule fois, offerte avec l’abonnement annuel).</td><td>Dépend de l’ampleur du projet. Odoo décrit des plans avec développements spécifiques, une API externe et Odoo Studio dans son plan Custom <a href="#sources">[1]</a>.</td></tr>
    <tr><th scope="row">Reprise des données</th><td>Import guidé depuis Excel, CSV ou un export Odoo, contrôlé ligne par ligne avant validation (voir plus bas).</td><td>Sans objet pour la sortie : l’export se fait depuis Odoo, vers le fichier de votre choix.</td></tr>
    <tr><th scope="row">Comptabilité générale</th><td>Non. Mosaid prépare les pièces et le résumé de TVA pour votre comptable. Il n’est pas relié à la facturation électronique de la DGI.</td><td>À vérifier auprès d’Odoo pour le Maroc.</td></tr>
  </tbody>
</table>`,
      },
      {
        id: 'editions',
        h2: 'Les éditions d’Odoo : ce qu’Odoo en dit',
        toc: 'Éditions',
        body: `<p>Odoo présente deux éditions : Community, décrite comme open source, et Enterprise, sous licence. Odoo écrit que la Community est le cœur sur lequel l’Enterprise est construite, et que l’on peut changer d’édition à tout moment <a href="#sources">[2]</a>. Côté plans, la page des prix cite un plan gratuit limité à une application, un plan Standard avec toutes les applications, et un plan Custom qui ajoute Odoo Studio, le multi-sociétés et l’API externe, avec un hébergement sur Odoo Online, sur Odoo.sh ou sur vos serveurs <a href="#sources">[1]</a>.</p>
<p>Concrètement : si vous avez besoin d’un outil que vous modifiez profondément, Odoo vous en donne les moyens. Mosaid n’offre pas cette liberté, et ne prétend pas la remplacer.</p>`,
      },
      {
        id: 'garder-odoo',
        h2: 'Quand garder Odoo',
        toc: 'Quand garder Odoo',
        body: `<p>Mosaid n’est pas la bonne réponse à tous les cas. Gardez Odoo, ou comparez sérieusement, dans ces situations :</p>
<ul><li><strong>Comptabilité générale tenue dans l’ERP.</strong> Mosaid ne tient pas la comptabilité générale. Si votre équipe comptable veut saisir et clôturer dans le même outil, vérifiez ce qu’Odoo propose pour le Maroc.</li><li><strong>Plusieurs sociétés ou une activité internationale.</strong> Odoo cite le multi-sociétés dans son plan Custom <a href="#sources">[1]</a>. Mosaid est pensé pour une PME marocaine.</li><li><strong>Boutique en ligne.</strong> Mosaid n’a pas de site de vente en ligne. Si l’e-commerce est central, regardez la liste des applications sur odoo.com.</li><li><strong>Développements sur mesure importants.</strong> Si vos processus sont très particuliers et que vous avez un budget et un prestataire de confiance, un ERP modifiable est plus adapté.</li><li><strong>Un Odoo qui fonctionne bien.</strong> Si vos équipes l’utilisent chaque jour sans friction, un changement a un coût réel : formation, reprise, risque pendant la bascule. Ne le faites pas pour la seule économie.</li></ul>`,
      },
      {
        id: 'quand-mosaid',
        h2: 'Quand Mosaid est une alternative sensée',
        toc: 'Quand choisir Mosaid',
        body: `<p>Mosaid convient mieux quand votre priorité est un budget connu à l’avance en dirhams, un démarrage en quelques jours sans paramétrer des modules, et des écrans que l’atelier ou le chantier utilisent sur un téléphone. Il convient à une PME qui travaille avec une fiduciaire externe et dont les besoins sont la vente, les achats, le stock, la fabrication, les chantiers, les chèques et LCN, la paie ou les marchés publics. Pour le détail, lisez la page <a href="logiciel-erp-maroc.html">ERP pour PME au Maroc</a> et les <a href="tarifs.html">tarifs</a>.</p>`,
      },
      {
        id: 'migration',
        h2: 'Migrer depuis Odoo : ce que l’import reprend vraiment',
        toc: 'Migration',
        body: `<p>La reprise se fait par fichier, pas par connexion. Vous exportez vos données depuis Odoo en Excel ou CSV, puis vous les importez dans Mosaid avec l’import guidé. Chaque fichier est contrôlé ligne par ligne avant validation, dans la limite de 20 000 lignes, et une liste des rejets indique les erreurs à corriger dans votre fichier.</p>
<ul><li><strong>Ce qui s’importe :</strong> clients, fournisseurs, articles (les types d’article d’Odoo, comme stockable, service ou consommable, sont reconnus), quantités de stock de départ, factures clients encore ouvertes, règles de prix, salariés.</li><li><strong>Ce qui ne s’importe pas :</strong> tout ce qui n’est pas dans cette liste, par exemple l’historique des factures soldées, les écritures comptables, les ordres de fabrication passés ou les développements spécifiques. Mosaid n’a pas de nomenclature à recevoir.</li><li><strong>Pas de synchronisation :</strong> les deux logiciels ne restent pas reliés. Avant la bascule, comparez le nombre de fiches et le total des créances avec votre export.</li></ul>
<p>L’import par notre équipe et une séance de formation sont compris dans la mise en service : 990, 1 990 ou 3 990 DH HT selon la formule, une seule fois, offerte avec l’abonnement annuel. Détails sur la page <a href="connecteurs.html">Imports et connecteurs</a>, et méthode pas à pas dans <a href="comparatifs/quitter-excel-migration-erp-pme-maroc.html">le plan en 30 jours</a>. Gardez votre Odoo en consultation pendant le premier mois.</p>`,
      },
      {
        id: 'sources',
        h2: 'Sources sur Odoo, consultées le 2026-12-08',
        toc: 'Sources',
        body: `<ol><li><a href="https://www.odoo.com/pricing-plan" rel="noopener">Odoo, page des plans et prix</a> (odoo.com/pricing-plan), consultée le 2026-12-08 : prix par utilisateur et par mois, plan gratuit à une application, plans Standard et Custom, Odoo Studio, multi-sociétés et API externe dans Custom, hébergements Odoo Online, Odoo.sh et sur serveur, Odoo.sh non compris dans le prix du plan.</li><li><a href="https://www.odoo.com/page/editions" rel="noopener">Odoo, page des éditions</a> (odoo.com/page/editions), consultée le 2026-12-08 : éditions Community (open source) et Enterprise (sous licence), Community comme cœur de l’Enterprise, application mobile Android et iOS.</li></ol>
<p>Les prix d’Odoo changent et s’affichent dans la devise du visiteur : vérifiez-les sur la page d’Odoo avant toute décision. Odoo est une marque d’Odoo S.A. ; Mosaid n’y est pas affilié.</p>`,
      },
    ],
    faq: [
      ['Mosaid est-il une alternative à Odoo pour une PME marocaine ?', 'Oui pour une PME qui vend, achète, gère un stock, un atelier, des chantiers ou des marchés publics et fait tenir sa comptabilité générale par un comptable externe. Non si vous voulez la comptabilité générale, le multi-sociétés ou une boutique en ligne dans le même outil.'],
      ['Puis-je reprendre mes données d’Odoo dans Mosaid ?', 'Oui, par fichier. Vous exportez vos clients, fournisseurs, articles, stocks de départ et factures clients ouvertes depuis Odoo, puis vous les importez avec contrôle avant validation. Il n’y a pas de synchronisation, et l’historique soldé et les écritures comptables ne sont pas repris.'],
      ['Combien coûte Mosaid par rapport à Odoo ?', 'Mosaid coûte 299, 799 ou 1 499 DH HT par mois selon la formule, avec 5, 12 ou 25 comptes. Odoo facture par utilisateur et par mois, dans une devise qui dépend du pays : consultez sa page des prix. Nous ne comparons pas de chiffres, qui dépendent de votre nombre d’utilisateurs.'],
      ['Mosaid tient-il ma comptabilité générale ?', 'Non. Mosaid prépare les factures, les règlements et le résumé de TVA du mois pour votre comptable. Il ne tient pas la comptabilité générale et n’est pas relié à la facturation électronique de la DGI.'],
      ['Faut-il un intégrateur pour installer Mosaid ?', 'Non. Il n’y a pas de modules à assembler : notre équipe importe vos fichiers et forme vos utilisateurs lors de la mise en service (990 à 3 990 DH HT, une seule fois, offerte avec l’abonnement annuel).'],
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
  lead: 'Cinq dossiers concrets pour évaluer le coût réel d’un ERP au Maroc, quitter Excel sereinement et équiper vos équipes bilingues arabe et français.',
  card: ['Comparatifs & migration', 'Quitter Excel, Sage 100 vs Odoo vs Cloud, alternative à Odoo, bilingue AR/FR et Mowakaba.'],
  related: ['logiciel-erp-maroc.html', 'secteurs/index.html', 'maroc/index.html'],
  sections: [
    {
      id: 'dossiers',
      h2: 'Comparer avant de choisir votre ERP au Maroc',
      toc: 'Comparatifs',
      body: `<ul class="outils-grid">
  <li><a class="outils-card" href="comparatifs/quitter-excel-migration-erp-pme-maroc.html"><span class="outils-card__tag">Migration</span><strong>Quitter Excel et les cahiers en 30 jours</strong><span>Coût caché des tableurs et feuille de route d’import sans rupture.</span></a></li>
  <li><a class="outils-card" href="comparatifs/sage-100-vs-odoo-vs-erp-cloud-maroc.html"><span class="outils-card__tag">Comparatif 3 ans</span><strong>Sage 100 vs Odoo vs ERP cloud marocain</strong><span>Coût total sur 3 ans pour une PME de 5 à 100 salariés.</span></a></li>
  <li><a class="outils-card" href="comparatifs/alternative-odoo-maroc.html"><span class="outils-card__tag">Comparatif Odoo</span><strong>Alternative à Odoo au Maroc</strong><span>Mosaid et Odoo point par point, reprise d’un export Odoo, et quand garder Odoo.</span></a></li>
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
