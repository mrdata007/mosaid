// Articles français 11 à 15 : factures, TVA, facturation électronique, paiements et effets. Faits vérifiés le 2026-11-27.
const CGI = 'Code général des impôts, édition 2026 — Direction Générale des Impôts — https://www.tax.gov.ma/wps/wcm/connect/08712531-1e81-4e28-a38b-2bd9edf8e09e/CGI+2026+FR.pdf?MOD=AJPERES — consulté le 2026-11-27';
const COM = 'Loi n° 15-95 formant code de commerce — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/a923fb5e-ae74-423e-b5d1-78be1d281d89/Dahir+1-96-83+code+de+commerce.pdf?MOD=AJPERES — consulté le 2026-11-27';
const CIRC = 'Note circulaire sur la loi n° 69-21 relative aux délais de paiement — ministère de l’Économie et des Finances, DGI — https://www.finances.gov.ma/Publication/depp/2023/note-circulaire734.pdf — consulté le 2026-11-27';
const SIMPL = 'Guide d’utilisation SIMPL – Délais de paiement — Direction Générale des Impôts — https://www.tax.gov.ma/wps/wcm/connect/ed4fcb09-def8-4b5f-b260-7e40e0e1ceff/Guide+SIMPL_D%C3%A9lais+de+paiement.pdf?MOD=AJPERES — consulté le 2026-11-27';
const CHALLENGE = 'Facturation électronique : les entreprises face à la grande bascule (1er juin 2026) — Challenge — https://www.challenge.ma/facturation-electronique-les-entreprises-face-a-la-grande-bascule-320792/ — consulté le 2026-11-27';
const LE360 = 'Facturation électronique : une réforme progressive pour plus de transparence (20 avril 2026) — Le360 — https://fr.le360.ma/politique/facturation-electronique-une-reforme-progressive-pour-plus-de-transparence_2YMA34TSIRFQBEYTNPOL3UTSRU/ — consulté le 2026-11-27';
const PMP = 'مدونة التجارة وفق آخر تعديلات القانون رقم 71.24 (code de commerce consolidé, version arabe, février 2026, art. 295) — Présidence du ministère public — https://www.pmp.ma/wp-content/uploads/2025/09/%D9%85%D8%AF%D9%88%D9%86%D8%A9-%D8%A7%D9%84%D8%AA%D8%AC%D8%A7%D8%B1%D8%A9-%D9%86%D8%B3%D8%AE%D8%A9-%D9%86%D9%87%D8%A7%D8%A6%D9%8A%D8%A9-2.pdf — consulté le 2026-11-27';
const AUJ ='Chèques sans provision : un nouveau traitement judiciaire en vigueur (loi n° 71-24) — Aujourd’hui le Maroc — https://aujourdhui.ma/actualite/cheques-sans-provision-un-nouveau-traitement-judiciaire-en-vigueur — consulté le 2026-11-27';
const MATIN = 'Chèques en bois : la loi portant assouplissements entre en vigueur — Le Matin — https://lematin.ma/nation/cheques-en-bois-la-loi-portant-assouplissements-entre-en-vigueur/327911 — consulté le 2026-11-27';
const LF27 = 'Loi de finances n° 60-26 pour l’année budgétaire 2027, Bulletin officiel n° 7568 bis du 11 décembre 2026, page 9549 (en arabe) — Secrétariat général du gouvernement — https://www.sgg.gov.ma/BO/AR/3111/2026/BO_7568-bis_Ar.pdf — consulté le 2026-12-23';
const LF27_TVA = LF27.replace('page 9549', 'page 9547');
const MATINEFACT = 'Facturation électronique au Maroc : la plateforme de la DGI est prête, le décret d’application attendu (10 décembre 2026) — Le Matin — https://lematin.ma/economie/facturation-electronique-au-maroc-la-plateforme-de-la-dgi-est-prete/380274 — consulté le 2026-12-23';

export default [
  {
    slug: 'mentions-facture-maroc',
    title: 'Mentions obligatoires d’une facture au Maroc : ICE, IF',
    description: 'Les mentions d’une facture au Maroc selon le CGI : vendeur, identifiant fiscal, ICE, TVA, paiement, registre du commerce et contrôles.',
    h1: 'Les mentions d’une facture au Maroc : ICE, identifiant fiscal et le reste',
    lead: 'Une mention absente peut coûter cher à votre client, qui risque de perdre sa déduction, et retarder votre paiement. Voici la liste à contrôler avant chaque envoi.',
    crumb: 'Mentions de la facture',
    card: ['Les mentions d’une facture', 'La liste de l’article 145 du CGI, le registre du commerce et un contrôle avant envoi.'],
    keywords: [
      { k: 'mentions obligatoires facture maroc cgi', intent: 'informationnel' },
      { k: 'facture conforme maroc', intent: 'informationnel' },
      { k: 'ICE facture maroc', intent: 'informationnel' },
      { k: 'mention légale facture', intent: 'informationnel' },
      { k: 'facture maroc exemple', intent: 'informationnel' },
      { k: 'numéro ICE entreprise maroc', intent: 'informationnel' },
      { k: 'article 145 du CGI', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'liste', h2: 'La liste de l’article 145', toc: 'La liste',
        body: `<p>Quelles sont les mentions obligatoires d’une facture au Maroc ? CGI en main, partez de son article 145, qui demande des factures ou mémoires pré-numérotés tirés d’une série continue, ou édités par un système informatique selon une série continue. En plus des indications commerciales habituelles, l’article 145 du CGI fait figurer :</p>
<ol><li>l’identité du vendeur ;</li><li>son numéro d’identification fiscale et le numéro d’article à la taxe professionnelle ;</li><li>la date de l’opération ;</li><li>le nom ou la raison sociale, l’adresse et l’identifiant commun de l’entreprise de l’acheteur ;</li><li>les prix, quantités et nature des marchandises, travaux ou services ;</li><li>le montant de la taxe sur la valeur ajoutée, de façon distincte, qu’elle soit ajoutée au prix ou comprise dedans ;</li><li>les références et le mode de paiement ;</li><li>les autres renseignements prescrits par les textes.</li></ol>
<p>Pour une opération exonérée ou sous régime suspensif relevant des articles visés par le code, l’indication de ce régime remplace la mention de la taxe.</p>`,
      },
      {
        id: 'identifiants', h2: 'ICE, identifiant fiscal, registre du commerce', toc: 'Identifiants',
        body: `<p>L’ICE sur facture au Maroc concerne les deux parties : le paragraphe VIII de l’article 145 impose au vendeur de porter le sien sur les factures remises à ses clients, et le paragraphe III demande celui de l’acheteur. Recueillez le numéro ICE d’une entreprise au Maroc dès l’ouverture de sa fiche client, sur un document officiel, et non au moment où la facture presse.</p>
<p>Le code de commerce ajoute une mention : toute personne immatriculée au registre du commerce indique sur ses factures, lettres, bons de commande, tarifs et autres papiers destinés aux tiers le <strong>numéro et le lieu de son immatriculation</strong>. Les succursales ajoutent leur propre référence.</p>
<p>Les contribuables qui n’ont pas la qualité de commerçant portent sur leurs documents l’identifiant fiscal et le numéro de taxe professionnelle. Les personnes physiques sous le régime de la contribution professionnelle unique ou de l’auto-entrepreneur sont écartées de l’article 145, hormis l’obligation d’adresse électronique : leur situation se vérifie à part. Les sociétés peuvent avoir d’autres mentions tenant à leur forme juridique ; confirmez-les avec votre conseil.</p>`,
      },
      {
        id: 'exemple', h2: 'Facture au Maroc : exemple commenté', toc: 'Exemple',
        body: `<p>Données entièrement inventées, à titre d’illustration :</p>
<table><thead><tr><th>Zone</th><th>Contenu</th></tr></thead><tbody><tr><td>Numéro et date</td><td>FA-2026-0147, 12 octobre 2026</td></tr><tr><td>Vendeur</td><td>Société Exemple SARL, adresse, IF, taxe professionnelle, ICE, RC et ville</td></tr><tr><td>Client</td><td>Client Démonstration, adresse, ICE</td></tr><tr><td>Ligne</td><td>40 portes intérieures, 900 DH hors taxes l’unité</td></tr><tr><td>Total hors taxes</td><td>36 000 DH</td></tr><tr><td>TVA à 20 %</td><td>7 200 DH</td></tr><tr><td>Total toutes taxes comprises</td><td>43 200 DH</td></tr><tr><td>Paiement</td><td>Virement à 60 jours, référence du compte</td></tr></tbody></table>
<p>Cet exemple n’est pas un modèle validé : le taux et les mentions dépendent de votre opération.</p>`,
      },
      {
        id: 'achats', h2: 'Côté achats : contrôler avant de payer', toc: 'Achats',
        body: `<p>Un achat auprès d’un fournisseur soumis à la taxe professionnelle doit être justifié par une facture régulière et probante, établie à votre nom, avec les mentions des paragraphes III et VIII. La taxe sur des achats non justifiés par une facture conforme à ces dispositions n’ouvre pas droit à déduction.</p>
<p>La déduction est aussi refusée dans des cas de fournisseurs défaillants ou inactifs ; l’administration publie sur son site une liste d’identifiants fiscaux concernés. Renvoyez toute pièce incomplète dès la réception, avec la mention manquante.</p>`,
      },
      {
        id: 'erreurs', h2: 'Les erreurs fréquentes et leur correction', toc: 'Erreurs',
        body: `<p>Une facture conforme au Maroc dépend d’abord de fiches exactes : chaque mention légale d’une facture doit venir d’une donnée saisie et contrôlée une seule fois. Les défauts à rechercher :</p>
<ul><li>un trou ou un doublon dans la numérotation ;</li><li>l’ICE du client absent ou recopié d’une autre fiche ;</li><li>une désignation vague, du type « fournitures diverses » ;</li><li>un total qui ne correspond pas aux lignes ;</li><li>une taxe affichée alors que l’opération n’y est pas soumise : celui qui la mentionne en devient redevable ;</li><li>une facture émise trop tard.</li></ul>
<p>Sur ce dernier point, la règle des délais de paiement entre en jeu : la facture doit être émise au plus tard le dernier jour du mois de la livraison, des travaux ou de la prestation, pour le calcul du délai. Voir <a href="articles/delais-paiement-relance-impayes.html">les délais de paiement</a>.</p>
<p>Corrigez une facture émise par un avoir lié, puis une nouvelle facture, au lieu de l’effacer. Conservez les doubles pendant les dix années prévues par le code.</p>`,
      },
      {
        id: 'mosaid', h2: 'Préremplir au lieu de retaper', toc: 'Mosaid',
        body: `<p>Dans Mosaid, l’ICE, l’identifiant fiscal, le registre du commerce et la patente que vous renseignez sont imprimés sur vos factures, et les numéros se suivent sans trou. Pour une facture réglée en espèces, contrôlez aussi le <a href="outils/calculateur-droit-de-timbre-maroc.html">droit de timbre de 0,25 %</a>. Faites valider votre modèle par votre comptable. Voir la <a href="comptabilite-facturation-maroc.html">page facturation</a>.</p>`,
      },
    ],
    faq: [
      ['Un ticket de caisse suffit-il ?', 'Pour des ventes de produits ou de marchandises par une entreprise à des particuliers, le ticket peut tenir lieu de facture. Il porte au moins la date, l’identification du vendeur, la désignation, la quantité et le prix, avec la TVA le cas échéant.'],
      ['Faut-il écrire le montant en lettres ?', 'La liste de l’article 145 ne le cite pas parmi ses mentions. C’est un usage répandu ; si vous l’ajoutez, vérifiez que les lettres et les chiffres concordent.'],
    ],
    related: ['tva-maroc-preparer-declaration', 'facturation-electronique-maroc', 'delais-paiement-relance-impayes'],
    sources: [CGI, COM, CIRC],
  },
  {
    slug: 'tva-maroc-preparer-declaration',
    title: 'TVA au Maroc : préparer les pièces avant de déclarer',
    description: 'TVA au Maroc en 2026 : taux, périodicité, échéances, relevé de déductions, paiements en espèces et contrôles à faire avant la déclaration.',
    modified: '2026-12-23',
    h1: 'TVA au Maroc : préparer les pièces avant la déclaration',
    lead: 'Le jour de la déclaration devrait servir à vérifier, pas à chercher des factures. Voici comment organiser les ventes, les achats et les paiements au fil du mois.',
    crumb: 'Préparer la TVA',
    card: ['TVA : préparer ses pièces', 'Taux 2026, échéances, relevé de déductions et liste de contrôle mensuelle.'],
    keywords: [
      { k: 'taux TVA maroc 2026', intent: 'informationnel' },
      { k: 'TVA collectée TVA déductible calcul', intent: 'informationnel' },
      { k: 'déclaration TVA maroc mensuelle', intent: 'informationnel' },
      { k: 'déclaration TVA maroc 2026', intent: 'informationnel' },
      { k: 'relevé de déductions', intent: 'informationnel' },
      { k: 'TVA déductible maroc', intent: 'informationnel' },
      { k: 'télédéclaration TVA', intent: 'transactionnel' },
    ],
    sections: [
      {
        id: 'taux', h2: 'Les taux applicables en 2026', toc: 'Taux',
        body: `<p>Le taux de TVA au Maroc en 2026 est de <strong>20 % ou 10 %</strong> selon l’article 99 du code général des impôts. La réforme engagée en 2024 a rapproché par étapes les anciens taux de ces deux niveaux, la dernière marche étant au 1er janvier 2026. Il existe aussi des exonérations, avec ou sans droit à déduction, et des régimes particuliers.</p>
<p>Ne choisissez pas un taux à partir de la facture du mois précédent : rattachez chaque famille d’articles à un taux validé par votre comptable, puis contrôlez les exceptions avant votre déclaration de TVA au Maroc en 2026.</p>`,
      },
      {
        id: 'periode', h2: 'Mensuelle ou trimestrielle', toc: 'Échéances',
        body: `<p>La déclaration de TVA au Maroc, mensuelle, est obligatoire notamment lorsque le chiffre d’affaires taxable de l’année écoulée atteint un million de dirhams. En dessous, le régime est trimestriel, tout comme pour les nouveaux contribuables pendant leur première année civile ; le régime mensuel peut être demandé avant le 31 janvier.</p>
<table><thead><tr><th>Régime</th><th>Déclaration sur papier</th><th>Déclaration électronique</th></tr></thead><tbody><tr><td>Mensuel</td><td>Avant le 20 du mois, pour le mois précédent</td><td>Avant la fin du mois, pour le mois précédent</td></tr><tr><td>Trimestriel</td><td>Avant le 20 du premier mois du trimestre suivant</td><td>Avant la fin du premier mois du trimestre suivant</td></tr></tbody></table>
<p>La taxe se verse en même temps. Le code a généralisé les déclarations électroniques aux entreprises depuis 2017, selon les modalités réglementaires : la télédéclaration de TVA est donc le cas courant. Prévoyez une date interne une semaine avant l’échéance.</p>`,
      },
      {
        id: 'collectee', h2: 'TVA collectée, TVA déductible : calcul et dates', toc: 'Calcul',
        body: `<p>En simplifiant, la taxe due correspond à la taxe exigible sur vos opérations, diminuée de la taxe déductible et d’un éventuel crédit reporté.</p>
<p><strong>Exemple inventé :</strong> TVA exigible du mois 84 000 DH, TVA déductible 51 000 DH, crédit antérieur 3 000 DH. Montant à verser : 30 000 DH. Si les déductions dépassaient la taxe exigible, le reliquat serait reporté sur la période suivante.</p>
<p>Attention aux dates. Le droit à déduction de la TVA au Maroc naît dans le mois du paiement, partiel ou total, de la facture, ou de la quittance de douane pour une importation, et s’exerce dans un délai d’un an. Une facture reçue mais non payée ne se déduit donc pas encore. Côté ventes, le fait générateur dépend de votre régime : confirmez-le avec votre comptable.</p>`,
      },
      {
        id: 'releve', h2: 'Le relevé de déductions', toc: 'Relevé',
        body: `<p>Pour justifier la TVA déductible au Maroc, la déclaration est accompagnée d’un relevé de déductions détaillé. Pour chaque ligne, rassemblez :</p>
<ul><li>la référence de la facture ;</li><li>le nom ou la raison sociale du fournisseur ;</li><li>son identifiant fiscal et son identifiant commun de l’entreprise ;</li><li>la désignation des biens, travaux ou services ;</li><li>le montant hors taxe et le montant de la taxe ;</li><li>le mode et les références de paiement.</li></ul>
<p>Si ces données sont saisies au moment du règlement, le relevé se prépare presque seul. Une pièce sans identifiant ou sans référence de paiement doit être complétée avant l’échéance. Voir <a href="articles/mentions-facture-maroc.html">les mentions d’une facture</a>.</p>`,
      },
      {
        id: 'exclusions', h2: 'Ce qui peut faire perdre la déduction', toc: 'Exclusions',
        body: `<ul><li>un achat non utilisé pour les besoins de l’exploitation ;</li><li>des exclusions prévues par la loi, par exemple les véhicules de transport de personnes hors cas admis, ou les frais de mission et de réception ;</li><li>une facture qui n’est pas conforme ;</li><li>un paiement non traçable : selon l’article 106-II, la TVA n’est pas déductible sur les achats, travaux ou services dont le montant dépasse 5 000 DH par jour et par fournisseur, dans la limite de 50 000 DH par mois et par fournisseur, lorsque le règlement n’est pas justifié par chèque barré non endossable, effet de commerce, moyen magnétique de paiement, virement bancaire, procédé électronique ou compensation documentée. À partir du 1er janvier 2027, la loi de finances 2027 ajoute le dépôt bancaire à cette liste. Les achats d’animaux vivants et de produits agricoles non transformés font exception. Faites confirmer par votre comptable la lecture de ces deux plafonds pour vos achats en espèces.</li></ul>
<p>Le code prévoit aussi des retenues à la source de TVA dans certaines situations, notamment lorsque des attestations de régularité fiscale ne sont pas présentées, et pour des prestations de services. En cas d’encaissement en espèces, pensez également au <a href="outils/calculateur-droit-de-timbre-maroc.html">droit de timbre de 0,25 %</a>. Demandez à votre comptable si vous devez retenir, ou si vous risquez de l’être.</p>`,
      },
      {
        id: 'controle', h2: 'La liste de contrôle du mois', toc: 'Contrôle',
        body: `<ol><li>La série des factures de vente est complète, avoirs compris.</li><li>Chaque achat a sa pièce, rattachée à son paiement.</li><li>Le relevé bancaire et la caisse sont rapprochés.</li><li>Les taux inhabituels et les exonérations ont un justificatif.</li><li>Les doublons de factures fournisseurs sont écartés.</li><li>Le total du mois est comparé au précédent et les écarts expliqués.</li></ol>
<p>Classez la déclaration, le reçu et les pièces ensemble, et conservez-les pendant la durée légale de dix ans.</p>`,
      },
      {
        id: 'mosaid', h2: 'Ce que Mosaid prépare, et ce qu’il ne fait pas', toc: 'Mosaid',
        body: `<p>Mosaid propose sur les ventes les taux de 20 %, 10 % et 0 %, et présente la TVA du mois collectée et déductible, par source et par taux, à vérifier avec votre comptable. Il ne dépose aucune déclaration et ce résumé ne remplace pas le relevé exigé. Voir la <a href="comptabilite-facturation-maroc.html">facturation et comptabilité</a>.</p>`,
      },
    ],
    faq: [
      ['Une période sans activité dispense-t-elle de déclarer ?', 'Ne le supposez pas. Les obligations déclaratives suivent votre inscription et votre régime : demandez à votre comptable ou au service des impôts avant l’échéance.'],
      ['Peut-on déduire une facture ancienne ?', 'Le droit à déduction doit s’exercer dans un délai qui ne dépasse pas un an à compter du mois ou du trimestre de sa naissance, c’est-à-dire du paiement. Faites vérifier les cas tardifs.'],
    ],
    related: ['mentions-facture-maroc', 'facturation-electronique-maroc', 'cheques-lcn-portefeuille'],
    sources: [CGI, LF27_TVA],
  },
  {
    slug: 'facturation-electronique-maroc',
    title: 'Facturation électronique au Maroc : où en est-on ?',
    description: 'Facturation électronique au Maroc en 2026 et 2027 : le nouveau texte de loi, le décret attendu et comment préparer votre PME.',
    modified: '2026-12-23',
    h1: 'Facturation électronique au Maroc : ce qui est officiel et comment se préparer',
    lead: 'Beaucoup de calendriers circulent. Cet article sépare ce que dit la loi, ce qui a été annoncé et ce qui reste inconnu au 23 décembre 2026.',
    crumb: 'Facturation électronique',
    card: ['Facturation électronique', 'Ce que dit la loi, ce qui est annoncé et les préparatifs utiles dès maintenant.'],
    keywords: [
      { k: 'facturation électronique maroc 2026', intent: 'informationnel' },
      { k: 'facturation électronique obligatoire maroc', intent: 'informationnel' },
      { k: 'décret facturation électronique maroc', intent: 'informationnel' },
      { k: 'facturation électronique B2B maroc', intent: 'informationnel' },
      { k: 'facture numérique maroc', intent: 'informationnel' },
      { k: 'système informatique de facturation', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'officiel', h2: 'Ce qui est inscrit dans la loi', toc: 'La loi',
        body: `<p>La loi de finances 2027 (loi n° 60-26, Bulletin officiel n° 7568 bis du 11 décembre 2026) a réécrit le paragraphe IX de l’article 145 du code général des impôts. À partir du 1er janvier 2027, ce paragraphe dit en substance :</p>
<ul><li>les contribuables soumis à l’impôt sur les sociétés, à l’impôt sur le revenu professionnel au régime du résultat net réel ou simplifié, ainsi que les assujettis à la TVA, qu’ils soient fournisseurs ou clients, <strong>peuvent</strong> utiliser un système de facturation électronique répondant aux critères techniques fixés par l’administration, pour émettre, envoyer et recevoir des factures électroniques et déclarer les événements qui les suivent ;</li><li>ce système s’applique <strong>progressivement</strong> à ceux dont le chiffre d’affaires du dernier exercice clos dépasse un montant fixé par un texte réglementaire ;</li><li>ce critère de chiffre d’affaires ne s’applique pas aux <strong>fournisseurs de l’État</strong>, des collectivités territoriales, des établissements publics et des autres personnes de droit public soumises aux textes sur les marchés publics : ces fournisseurs peuvent émettre leurs factures par ce système avant de les envoyer à ces clients, dans les conditions prévues par ces textes ;</li><li>un texte réglementaire fixe les modalités d’application.</li></ul>
<p>Dans la rédaction en vigueur jusqu’au 31 décembre 2026, les entreprises doivent se doter d’un système informatique de facturation, sans texte d’application publié à notre connaissance. La nouvelle rédaction pose le cadre, mais ne donne ni date de démarrage, ni montant, ni format de fichier. Les dates, les formats et les seuils qui rendraient la facturation électronique obligatoire au Maroc pour une catégorie donnée dépendent des textes d’application. Les personnes sous contribution professionnelle unique ou auto-entrepreneur sont exclues de l’article, hormis l’adresse électronique.</p>`,
      },
      {
        id: 'annonces', h2: 'Ce qui a été annoncé en 2026', toc: 'Annonces',
        body: `<p>Ce qui suit vient de la presse, pas d’un texte officiel. Selon Le360 (20 avril 2026, reprenant Assabah) et Challenge (1er juin 2026), le directeur général des impôts a annoncé un lancement dans le courant de 2026, de manière progressive. Les points rapportés sont les suivants :</p>
<ul><li>une première étape de facturation électronique B2B au Maroc, entre entreprises ; les ventes aux particuliers ne seraient pas concernées dans un premier temps ;</li><li>un modèle de validation préalable, où la facture passe par l’administration avant d’atteindre le client ;</li><li>un service en ligne gratuit destiné aux petites structures, et des interfaces pour les entreprises équipées d’un logiciel de gestion ;</li><li>un projet de décret transmis au Secrétariat général du gouvernement.</li></ul>
<p>Le 10 décembre 2026, Le Matin a rapporté les propos du dirigeant de X-Hub, entreprise qui participe au projet : la plateforme de la DGI serait prête et sa mise en service attendrait le décret d’application, sans date annoncée.</p>`,
      },
      {
        id: 'inconnu', h2: 'Ce qu’il ne faut pas tenir pour acquis', toc: 'Incertitudes',
        body: `<p>Au 23 décembre 2026, nous n’avons pas trouvé le décret : il ne figure pas dans les Bulletins officiels n° 7568 bis, 7569 et 7570, parus les 11, 14 et 17 décembre. Un texte peut paraître à tout moment : vérifiez avant de vous engager. Les calendriers par taille d’entreprise, les seuils, les formats et les amendes que l’on lit sur différents sites ne concordent pas entre eux ; nous ne les reprenons pas.</p>
<h3>Où suivre le sujet</h3>
<ul><li>le portail de la Direction générale des impôts ;</li><li>le Bulletin officiel, pour le décret sur la facturation électronique au Maroc et ses arrêtés ;</li><li>votre comptable ou votre fédération professionnelle.</li></ul>
<p>Pour chaque information, notez la source, la date et le statut : loi, texte publié, annonce ou commentaire.</p>`,
      },
      {
        id: 'pdf', h2: 'Un PDF suffit-il ?', toc: 'PDF',
        body: `<p>Aujourd’hui, envoyer un PDF par courriel facilite l’échange, mais dans un modèle de validation, une facture numérique au Maroc ne se résumerait pas à un document à lire : des données structurées seraient transmises et contrôlées par une machine. Ne confondez donc pas « facture envoyée par email » et dispositif conforme. Seuls les textes techniques diront ce qui est accepté.</p>`,
      },
      {
        id: 'preparer', h2: 'Se préparer sans attendre', toc: 'Se préparer',
        body: `<p>La réforme exigera surtout des données propres. Six chantiers sont utiles quelle que soit la date :</p>
<ol><li>compléter l’ICE, l’identifiant fiscal et l’adresse de chaque client professionnel ;</li><li>vérifier les identifiants de votre société ;</li><li>garantir une numérotation continue, sans doubles carnets ni fichiers parallèles ;</li><li>attribuer à chaque article une désignation, une unité et un taux de TVA ;</li><li>écrire la procédure des avoirs et des annulations ;</li><li>désigner la personne qui suivra les textes et testera l’outil.</li></ol>
<p><strong>Exemple inventé :</strong> sur 400 fiches clients professionnels, 90 n’ont pas d’ICE. En en complétant dix par semaine, l’entreprise a besoin de neuf semaines. Mieux vaut commencer par les clients facturés chaque mois.</p>
<p>La <a href="articles/mentions-facture-maroc.html">liste des mentions actuelles</a> sert de point de départ.</p>`,
      },
      {
        id: 'editeur', h2: 'Les questions à poser à un éditeur', toc: 'Éditeurs',
        body: `<p>Demandez ce qui existe aujourd’hui, ce qui est seulement prévu, sur quel texte l’éditeur s’appuie, comment il livrera les évolutions et à quel prix. Une promesse de conformité à un format dont le texte n’est pas publié mérite prudence. Vérifiez aussi que vous pourrez exporter vos données si vous changez d’outil.</p>`,
      },
      {
        id: 'mosaid', h2: 'La position de Mosaid', toc: 'Mosaid',
        body: `<p>Mosaid n’est pas relié à la facturation électronique de la DGI. Il tient aujourd’hui vos devis, factures et avoirs avec des numéros qui se suivent, et imprime les identifiants que vous renseignez. Voir la <a href="comptabilite-facturation-maroc.html">facturation au Maroc</a>.</p>`,
      },
    ],
    faq: [
      ['Mon entreprise est-elle déjà tenue de transmettre ses factures à l’administration ?', 'Au 23 décembre 2026, nous n’avons pas trouvé de texte d’application publié. La loi prévoit une application progressive, selon un chiffre d’affaires qui reste à fixer. La situation peut changer vite : confirmez-la auprès de la DGI ou de votre comptable.'],
      ['Je vends à l’État ou à une commune : suis-je concerné même si je suis petit ?', 'Le critère de chiffre d’affaires ne s’applique pas aux fournisseurs de l’État, des collectivités territoriales et des établissements publics. La loi leur permet d’émettre leurs factures par ce système, selon les textes sur les marchés publics. Les détails attendent les textes d’application.'],
      ['Faut-il changer de logiciel tout de suite ?', 'Pas pour une date annoncée sans texte. En revanche, abandonnez les factures faites à la main dans des fichiers séparés si elles empêchent une numérotation fiable et des fiches complètes.'],
    ],
    related: ['mentions-facture-maroc', 'choisir-erp-pme', 'tva-maroc-preparer-declaration'],
    sources: [LF27, CGI, MATINEFACT, CHALLENGE, LE360],
  },
  {
    slug: 'delais-paiement-relance-impayes',
    title: 'Loi 69-21 délais de paiement Maroc : 60 j, amende, relance',
    description: 'Loi 69-21 sur les délais de paiement au Maroc : 60 ou 120 jours, amende taux BAM + 0,85 %/mois, déclaration SIMPL et calendrier de relance impayé.',
    modified: '2026-12-24',
    h1: 'Délais de paiement au Maroc (loi 69-21) et relance des impayés',
    lead: 'Entre entreprises, la loi 69-21 fixe 60 jours à compter de la facture quand rien n’est convenu, et 120 jours au plus par accord ; le dépassement coûte une amende au débiteur. Voici la règle, la déclaration et un calendrier de relance pour être payé à temps.',
    crumb: 'Délais et impayés',
    card: ['Délais de paiement et impayés', 'La loi 69-21 expliquée, la déclaration et un calendrier de relance prêt à adapter.'],
    keywords: [
      { k: 'loi 69 21 délai de paiement maroc', intent: 'informationnel' },
      { k: 'délais de paiement maroc 2026', intent: 'informationnel' },
      { k: 'délais de paiement maroc déclaration', intent: 'informationnel' },
      { k: 'relance impayé client', intent: 'informationnel' },
      { k: 'relance facture impayée avant mise en demeure', intent: 'informationnel' },
      { k: 'recouvrement de créances maroc', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'regle', h2: 'Les délais entre entreprises', toc: 'Les délais',
        body: `<p>La loi 69-21 sur le délai de paiement au Maroc a modifié le code de commerce et s’applique aux factures émises à compter du 1er juillet 2023. Elle fixe :</p>
<ul><li><strong>60 jours</strong> lorsque les parties n’ont rien convenu ;</li><li><strong>120 jours au maximum</strong> lorsqu’elles conviennent d’un délai ; un délai convenu plus court doit être respecté ;</li><li>jusqu’à 180 jours pour certains secteurs, seulement lorsqu’un décret le fixe.</li></ul>
<p>Le décompte part en principe de la date de la facture, qui doit être émise au plus tard le dernier jour du mois de la livraison, des travaux ou de la prestation ; à défaut, il part de la fin de ce mois. Des règles particulières existent pour les établissements publics, à partir du service fait, et pour les transactions périodiques. Une échéance tombant un jour férié passe au premier jour ouvrable.</p>
<p>Les clients dont le chiffre d’affaires annuel ne dépasse pas 2 millions de dirhams hors taxe ne sont pas soumis à ces dispositions sur les délais. La déclaration SIMPL est détaillée dans notre <a href="guides/loi-69-21-delais-paiement-simpl-maroc.html">guide loi 69-21 et SIMPL</a>, et le montant de l’amende se simule avec le <a href="outils/calculateur-amendes-loi-69-21.html">calculateur d’amendes</a>.</p>`,
      },
      {
        id: 'amende', h2: 'L’amende et sa déclaration', toc: 'Amende',
        body: `<p>Le dépassement entraîne une amende au profit du Trésor, payée par le débiteur : ce n’est pas une somme qui revient au fournisseur. Elle correspond au taux directeur de Bank Al-Maghrib pour le premier mois de retard, puis à 0,85 % par mois ou fraction de mois supplémentaire, sur le montant toutes taxes comprises payé hors délai.</p>
<p><strong>Exemple inventé</strong> avec un taux directeur supposé de 2,5 % : 100 000 DH réglés avec trois mois de retard entamés donnent 2,5 % + 2 × 0,85 %, soit 4,2 % et 4 200 DH. Prenez le taux réellement en vigueur à la date concernée.</p>
<h3>Délais de paiement au Maroc : déclaration en 2026</h3>
<p>Les entreprises dont le chiffre d’affaires dépasse 2 millions de dirhams hors taxe déclarent par voie électronique à la DGI. Pour les délais de paiement au Maroc, 2026 est la première année où toutes ces entreprises déclarent chaque trimestre (la déclaration annuelle n’était admise, à titre transitoire, que pour 2024 et 2025 et jusqu’à 50 millions de chiffre d’affaires). Elle se dépose avant la fin du mois qui suit le trimestre, avec un état détaillé des factures et le versement de l’amende. L’état est visé par un commissaire aux comptes à partir de 50 millions de chiffre d’affaires, sinon par un expert-comptable ou un comptable agréé. La déclaration reste due sans facture en retard.</p>
<p>Le défaut ou le retard de déclaration ou de versement est sanctionné : 5 000 DH au-dessus de 2 millions et jusqu’à 10 millions, 12 500 DH jusqu’à 50 millions, puis davantage au-delà.</p>`,
      },
      {
        id: 'prevenir', h2: 'Prévenir l’impayé dès la vente', toc: 'Prévenir',
        body: `<ul><li>écrire le délai sur le devis et le bon de commande ;</li><li>vérifier la raison sociale et l’ICE ;</li><li>fixer un plafond d’encours pour les nouveaux clients ;</li><li>faire signer le bon de livraison ou le constat des travaux ;</li><li>envoyer la facture le jour même, à la bonne personne, avec une preuve d’envoi.</li></ul>
<p>Beaucoup de « retards » viennent d’une facture égarée ou contestée sur un détail. Une question posée avant l’échéance les règle tôt.</p>`,
      },
      {
        id: 'relance', h2: 'Un calendrier de relance', toc: 'Relance',
        body: `<table><thead><tr><th>Moment (exemple)</th><th>Action</th><th>Trace</th></tr></thead><tbody><tr><td>7 jours avant</td><td>Confirmer la réception et la date de règlement</td><td>Nom du contact</td></tr><tr><td>Jour 3 de retard</td><td>Appel courtois, puis courriel avec le relevé</td><td>Réponse notée</td></tr><tr><td>Jour 15</td><td>Courrier ferme, pièces jointes, date limite</td><td>Preuve d’envoi</td></tr><tr><td>Jour 30</td><td>Dirigeant à dirigeant, livraisons nouvelles à décider</td><td>Engagement écrit</td></tr><tr><td>Ensuite</td><td>Mise en demeure et avis d’un avocat</td><td>Dossier complet</td></tr></tbody></table>
<p>La relance d’un impayé client reste factuelle : numéro, date, montant restant, échéance, moyen de régler. Exemple : « Sauf erreur de notre part, la facture FA-0231 de 18 400 DH, échue le 5 octobre, reste due. Merci de nous indiquer la date du virement avant vendredi. » Téléchargez nos trois niveaux prêts à adapter dans le <a href="modeles/modele-lettre-relance-impaye.html">modèle Word de lettre de relance pour facture impayée</a>.</p>`,
      },
      {
        id: 'recouvrer', h2: 'Quand la relance ne suffit plus', toc: 'Recouvrer',
        body: `<p>Une relance de facture impayée avant mise en demeure n’a de valeur que si elle laisse une trace. Pour un recouvrement de créances au Maroc par voie judiciaire, réunissez commande, preuve de livraison, facture, échanges et effets impayés, puis consultez un avocat. N’attendez pas : le code de commerce prévoit une prescription de cinq ans pour les obligations nées du commerce, et des délais bien plus courts s’appliquent aux recours sur les <a href="articles/cheques-lcn-portefeuille.html">chèques et lettres de change</a>.</p>`,
      },
      {
        id: 'mosaid', h2: 'Voir les retards à temps', toc: 'Mosaid',
        body: `<p>Mosaid suit les règlements, la balance par ancienneté et le relevé par client, prépare vos relances d’impayés (avec envoi automatique par e-mail en option dans les paramètres) et liste pour votre comptable les factures fournisseurs qui dépassent le délai. Il ne dépose pas la déclaration SIMPL. Voir la <a href="comptabilite-facturation-maroc.html">facturation et les règlements</a> et notre <a href="guides/gestion-lcn-cheques-maroc-incidents-bam.html">guide chèque et LCN en cas de rejet</a>.</p>`,
      },
    ],
    faq: [
      ['Puis-je réclamer l’amende à mon client ?', 'Non : l’amende prévue par la loi 69-21 revient au Trésor. D’éventuelles réparations entre les parties relèvent du contrat et du juge ; demandez conseil avant de les facturer.'],
      ['Une facture contestée échappe-t-elle à l’amende ?', 'La circulaire prévoit une suspension lorsque le litige est porté devant le tribunal, jusqu’à une décision définitive ; si la facture doit finalement être payée, l’amende est due pour toute la période suspendue. Un désaccord traité à l’amiable, sans recours judiciaire, n’ouvre pas cette suspension.'],
    ],
    related: ['cheques-lcn-portefeuille', 'mentions-facture-maroc', 'attachements-decomptes-travaux'],
    sources: [CIRC, SIMPL, COM],
  },
  {
    slug: 'cheques-lcn-portefeuille',
    title: 'LCN banque au Maroc : définition, délais et impayés',
    description: 'La LCN est la lettre de change normalisée que votre banque présente à l’échéance : présentation et protêt en 5 jours ouvrables, recours de 1 à 3 ans.',
    modified: '2026-12-17',
    h1: 'LCN (lettre de change normalisée) : définition, délais en banque et impayés',
    lead: 'La LCN est la lettre de change normalisée au Maroc : un effet par lequel vous, le tireur, ordonnez à votre client, le tiré, de payer une somme fixe à une date d’échéance, et que votre banque présente à l’encaissement. Elle se présente le jour de l’échéance ou l’un des cinq jours ouvrables suivants ; si elle revient impayée, le protêt se fait dans le même délai.',
    crumb: 'Chèques et LCN',
    card: ['LCN et chèques : définition et délais', 'Ce qu’est une LCN, délais de présentation, protêt, prescription et suivi du portefeuille.'],
    keywords: [
      { k: 'lettre de change normalisée maroc', intent: 'informationnel' },
      { k: 'lettre de change impayée maroc', intent: 'informationnel' },
      { k: 'prescription lettre de change maroc', intent: 'informationnel' },
      { k: 'chèque sans provision maroc', intent: 'informationnel' },
      { k: 'validité LCN maroc', intent: 'informationnel' },
      { k: 'remplir lettre de change maroc', intent: 'informationnel' },
      { k: 'suivi des chèques et effets', intent: 'commercial' },
      { k: 'lcn banque', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'mentions', h2: 'Vérifier l’effet à la réception', toc: 'Réception',
        body: `<p>La LCN désigne la lettre de change normalisée au Maroc, le format que traitent les banques. Pour remplir une lettre de change au Maroc ou la contrôler, partez de l’article 159 du code de commerce :</p>
<ol><li>la dénomination « lettre de change » dans le texte du titre ;</li><li>l’ordre pur et simple de payer une somme déterminée ;</li><li>le nom du tiré ;</li><li>l’échéance ;</li><li>le lieu de paiement ;</li><li>le nom du bénéficiaire ;</li><li>la date et le lieu de création ;</li><li>le nom et la signature du tireur.</li></ol>
<p>Le code prévoit quelques rattrapages, par exemple une lettre sans échéance est payable à vue. Hors de ces cas, un titre incomplet ne vaut pas lettre de change. Pour un chèque, contrôlez la dénomination, la somme, le tiré, le lieu de paiement, la date et le lieu de création et la signature, sur une formule délivrée par la banque.</p>
<p>Que faire quand un chèque ou une LCN est rejeté ? Notre <a href="guides/gestion-lcn-cheques-maroc-incidents-bam.html">guide chèque et LCN : règles, rejet et recours</a> détaille les démarches. Pour tenir les échéances, partez du <a href="modeles/modele-echeancier-cheques-lcn-excel.html">modèle Excel d’échéancier chèques et LCN</a> et du <a href="modeles/modele-bordereau-remise-cheques-excel.html">modèle de bordereau de remise de chèques</a>.</p>`,
      },
      {
        id: 'dates', h2: 'Les dates à ne pas dépasser', toc: 'Délais',
        body: `<table><thead><tr><th>Règle du code de commerce</th><th>Délai</th></tr></thead><tbody><tr><td>Chèque émis et payable au Maroc : présentation</td><td>20 jours à compter de la date portée</td></tr><tr><td>Chèque émis hors du Maroc, payable au Maroc</td><td>60 jours</td></tr><tr><td>Lettre de change à date fixe : présentation</td><td>Le jour de l’échéance ou l’un des cinq jours ouvrables suivants</td></tr><tr><td>Protêt faute de paiement</td><td>Dans les cinq jours ouvrables suivant le jour de paiement</td></tr><tr><td>Action contre le tiré accepteur d’une lettre</td><td>3 ans à compter de l’échéance</td></tr><tr><td>Porteur contre endosseurs et tireur d’une lettre</td><td>1 an à compter du protêt utile ou, avec clause sans frais, de l’échéance</td></tr><tr><td>Porteur d’un chèque contre tireur et endosseurs</td><td>1 an après l’expiration du délai de présentation (6 mois avant la loi n° 71-24)</td></tr><tr><td>Porteur d’un chèque contre la banque tirée</td><td>2 ans après l’expiration du délai de présentation</td></tr></tbody></table>
<p>La validité d’une LCN au Maroc ne se résume donc pas à un seul chiffre : présentation, protêt et prescription sont trois horloges distinctes. Pour la prescription de la lettre de change au Maroc, des interruptions et exceptions existent ; faites vérifier tout dossier ancien. Les délais du chèque tiennent compte de l’article 295 tel que modifié par la loi n° 71-24, d’après le texte consolidé publié par la Présidence du ministère public en février 2026. D’anciens guides indiquent encore six mois : ils sont dépassés.</p>
<p>Un chèque reste payable à vue : présenté avant la date indiquée, il est payable le jour de la présentation.</p>`,
      },
      {
        id: 'cheque', h2: 'Le chèque après la réforme de 2026', toc: 'Réforme 2026',
        body: `<p>La loi n° 71-24, publiée au Bulletin officiel n° 7478 fin janvier 2026, a modifié le régime du chèque. D’après le code de commerce consolidé publié en février 2026 par la Présidence du ministère public (articles 316 et 325, version arabe), confirmé par la presse :</p>
<ul><li>avant les poursuites, le tireur reçoit une mise en demeure lui laissant 30 jours pour régulariser ; le ministère public peut prolonger ce délai avec l’accord du bénéficiaire ;</li><li>le paiement ou le retrait de la plainte met fin aux poursuites, après paiement d’une amende de 2 % du montant du chèque ou de l’insuffisance de provision ;</li><li>accepter ou endosser sciemment un chèque à titre de garantie est puni d’une amende de 2 % de sa valeur ;</li><li>il n’y a plus d’infraction pour défaut de provision entre époux, ascendants et descendants au premier degré, le bénéficiaire gardant la voie civile.</li></ul>
<p>La conclusion pratique : ne prenez pas de « chèque de garantie ». Pour un chèque sans provision au Maroc, conservez le justificatif de rejet remis par la banque et faites-vous conseiller sans tarder. Selon l’article 273 du code de commerce, lorsque la provision est insuffisante, la banque tirée doit proposer un paiement à hauteur de la somme disponible, et le porteur ne peut pas le refuser.</p>`,
      },
      {
        id: 'registre', h2: 'Le registre du portefeuille', toc: 'Registre',
        body: `<p>Le suivi des chèques et effets tient dans un registre à une ligne par titre :</p>
<table><thead><tr><th>Client</th><th>Type et numéro</th><th>Montant</th><th>Date à surveiller</th><th>État</th></tr></thead><tbody><tr><td>Client A (inventé)</td><td>Chèque 004512</td><td>12 500</td><td>18/10</td><td>À déposer</td></tr><tr><td>Client B (inventé)</td><td>LCN 118</td><td>46 000</td><td>30/11</td><td>En portefeuille</td></tr><tr><td>Client C (inventé)</td><td>LCN 092</td><td>8 200</td><td>15/09</td><td>Impayée, à traiter</td></tr></tbody></table>
<p>Les états possibles : reçu, en portefeuille, remis en banque, encaissé, impayé, remplacé. La facture n’est soldée qu’à l’encaissement.</p>`,
      },
      {
        id: 'routine', h2: 'La routine hebdomadaire', toc: 'Routine',
        body: `<ol><li>Compter les titres physiques et les comparer au registre.</li><li>Préparer le bordereau de remise des effets qui arrivent à échéance.</li><li>Pointer le relevé bancaire.</li><li>Traiter chaque rejet le jour même : alerte commerciale, délai de protêt, <a href="articles/delais-paiement-relance-impayes.html">relance écrite</a>.</li><li>Conserver les titres sous clé, avec un responsable désigné.</li></ol>
<p>Pour une lettre de change impayée au Maroc, notez immédiatement la date d’échéance et contactez la banque : le délai de protêt est très court.</p>`,
      },
      {
        id: 'mosaid', h2: 'Avec Mosaid', toc: 'Mosaid',
        body: `<p>Mosaid enregistre les règlements ; la formule Pro ajoute le portefeuille de chèques et d’effets et le bordereau de remise. Il ne se connecte pas à votre banque ; le relevé s’importe en CSV ou Excel pour le rapprochement. Voir le <a href="logiciel-cheques-lcn-maroc.html">module Chèques et LCN</a>.</p>`,
      },
    ],
    faq: [
      ['Un chèque présenté après vingt jours est-il perdu ?', 'Pas automatiquement : le code oblige la banque tirée à payer même après le délai de présentation, si le paiement reste possible. Mais le retard peut vous priver de certains recours. Déposez sans attendre.'],
      ['Le client peut-il faire opposition parce qu’il conteste la livraison ?', 'Pour un chèque, l’opposition n’est admise qu’en cas de perte, de vol, d’utilisation frauduleuse ou de falsification, ou de redressement ou liquidation judiciaire du porteur. Un litige commercial se traite à part.'],
    ],
    related: ['delais-paiement-relance-impayes', 'tva-maroc-preparer-declaration'],
    sources: [COM, PMP, AUJ, MATIN],
  },
];
