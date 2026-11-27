// French topic pages. Every statement about the product must match what a customer can use today
// (docs/seo/README.md, "What the pages may claim"). After a change: node landing/tools/seo/build.mjs
const updated = '2026-11-27';

const shot = {
  home: { src: 'img/shots/hero-fr.webp', width: 1600, height: 1000, alt: 'Écran d’accueil de Mosaid : sommes dues, trésorerie, ventes HT sur douze mois et prochaines dates des marchés publics' },
  tender: { src: 'img/shots/feat-marches-fr.webp', width: 720, height: 540, alt: 'Avis de marché public dans Mosaid avec son estimation, sa caution et le nombre de jours restants' },
  invoice: { src: 'img/shots/feat-tva-fr.webp', width: 720, height: 540, alt: 'Facture client numérotée dans Mosaid, avec le client et les lignes de facture' },
  stock: { src: 'img/shots/feat-stock-fr.webp', width: 720, height: 540, alt: 'Liste des articles en stock dans Mosaid : carreaux, ciment, robinetterie et plinthes' },
  site: { src: 'img/shots/feat-pointage-fr.webp', width: 585, height: 438, alt: 'Pointage de chantier sur téléphone : chaque ouvrier est marqué présent, en demi-journée ou absent' },
};
const fig = (name, caption) => ({ ...shot[name], caption });

export default [
  {
    file: 'logiciel-erp-maroc.html', lang: 'fr', updated, crumb: 'ERP pour PME',
    alternates: { ar: 'ar-erp.html' },
    title: 'Logiciel ERP au Maroc : système ERP pour PME | Mosaid',
    description: 'ERP Maroc : définition d’un système ERP, prix pour une PME, ERP cloud, critères de choix et ce que Mosaid couvre aujourd’hui. Essai gratuit de 30 jours.',
    h1: 'Logiciel ERP au Maroc : un seul système pour gérer votre PME',
    lead: 'Ventes, achats, stock, chantiers, atelier et marchés publics dans le même outil, en dirhams, sur ordinateur ou dans le navigateur du téléphone.',
    card: ['Logiciel ERP pour PME', 'Définition, prix et critères pour choisir un ERP au Maroc.'],
    related: ['logiciel-marches-publics-maroc.html', 'comptabilite-facturation-maroc.html', 'logiciel-gestion-stock-achats.html'],
    sections: [
      {
        id: 'definition', h2: 'Système ERP : définition', toc: 'Définition',
        body: `<p>Un système ERP, ou progiciel de gestion intégré, réunit dans une même base les opérations d’une entreprise : le devis devient commande, la livraison sort du stock, la facture attend son règlement. L’information est saisie une fois, puis reprise à chaque étape.</p>
<p>La différence avec des fichiers Excel séparés se voit quand une question arrive : qui doit encore payer, quel article manque, quel chantier consomme plus que prévu. Dans un logiciel ERP, la réponse vient des pièces déjà enregistrées.</p>`,
      },
      {
        id: 'exemple', h2: 'Système ERP : exemple dans une PME', toc: 'Exemple',
        body: `<p>Une entreprise d’aménagement reçoit une commande. Avec Mosaid, le fil se suit ainsi :</p>
<ol><li>le devis est envoyé au client, puis confirmé en commande ;</li><li>une demande de prix part chez le fournisseur et la réception entre en stock ;</li><li>le chef de chantier fait l’appel sur son téléphone et demande les matériaux ;</li><li>la facture est émise, le règlement est enregistré en espèces, par chèque ou par virement ;</li><li>le gérant voit ce qui reste à encaisser et ce qu’il doit payer.</li></ol>`,
        image: fig('home', 'L’accueil réunit les montants à encaisser, les montants dus et les prochaines échéances (données inventées pour la démonstration).'),
      },
      {
        id: 'modules', h2: 'Ce que couvre ce progiciel de gestion au Maroc', toc: 'Modules',
        body: `<p>Mosaid est un logiciel de gestion ERP au Maroc pensé pour les ateliers, les entreprises du BTP, les grossistes et les soumissionnaires. Les modules dépendent de la formule choisie.</p>
<h3>Pour toutes les formules</h3>
<ul><li><a href="comptabilite-facturation-maroc.html">Devis, factures, avoirs et règlements</a>, avec le suivi des retards ;</li><li><a href="logiciel-gestion-stock-achats.html">Achats et stock</a> : commandes fournisseurs, réceptions, dépôts, inventaires ;</li><li>contacts, documents, boîte de réception des pièces et import depuis Excel ou CSV.</li></ul>
<h3>Selon votre métier</h3>
<ul><li><a href="logiciel-gestion-production-atelier.html">Fabrication et poste d’atelier</a> ;</li><li><a href="logiciel-btp-suivi-chantier.html">Chantiers, stock de chantier et pointage</a> ;</li><li><a href="logiciel-gestion-commerciale-negoce.html">Gestion commerciale pour le négoce</a>, CRM et projets ;</li><li><a href="logiciel-marches-publics-maroc.html">Dossiers et contrats de marchés publics</a>.</li></ul>`,
      },
      {
        id: 'cloud', h2: 'ERP cloud au Maroc : rien à installer', toc: 'ERP cloud',
        body: `<p>Mosaid s’utilise en ligne. Votre équipe ouvre un navigateur sur ordinateur ou sur téléphone et se connecte ; il n’y a pas d’application à installer. Une connexion internet est nécessaire, car le logiciel ne fonctionne pas hors ligne.</p>
<p>Les opérations sensibles, comme un paiement, demandent un code PIN. Chaque personne n’accède qu’aux écrans prévus par son rôle, et les données sont sauvegardées chaque nuit.</p>`,
      },
      {
        id: 'prix', h2: 'ERP : prix au Maroc avec Mosaid', toc: 'Prix',
        body: `<p>Trois formules, en dirhams hors taxes par mois : <strong>Atelier à 249 DH</strong>, <strong>Pro à 499 DH</strong> et <strong>Marchés à 899 DH</strong>. L’abonnement annuel est facturé dix mois et le paiement se fait par trimestre, d’avance, par virement ou par chèque. La mise en route est gratuite si vous la faites vous-même, ou à 1 500 DH HT si notre équipe importe vos données et forme vos utilisateurs.</p>
<p>Le détail des modules et du nombre d’accès figure sur la <a href="tarifs.html">page des tarifs</a>.</p>`,
      },
      {
        id: 'choisir', h2: 'Quel ERP pour une PME marocaine ?', toc: 'Choisir',
        body: `<p>Avant de comparer les logiciels, écrivez les trois opérations qui vous coûtent le plus de temps, puis demandez à les voir faites avec vos propres pièces. Vérifiez ensuite :</p>
<ul><li>les montants en dirhams, la TVA et les identifiants de votre société sur les factures ;</li><li>ce que votre comptable pourra consulter ou reprendre ;</li><li>la reprise de vos clients, fournisseurs, articles et stocks ;</li><li>le prix complet : abonnement, mise en route, formation et nombre d’accès ;</li><li>ce que l’éditeur ne fait pas encore. Chez Mosaid : pas de paie, pas de tenue de comptabilité générale et pas de télédéclaration.</li></ul>`,
      },
    ],
    faq: [
      ['Quel est le meilleur ERP pour PME au Maroc ?', 'Il n’y a pas de réponse unique. Le bon choix est celui qui traite vos opérations principales sans développement particulier, que votre équipe comprend et dont le prix complet reste prévisible. Testez-le sur vos propres pièces avant de décider.'],
      ['Quel est le coût d’un ERP pour PME ?', 'Le coût comprend l’abonnement ou la licence, la mise en route, la formation et le temps de votre équipe. Chez Mosaid, l’abonnement va de 249 à 899 DH HT par mois et la mise en route est gratuite ou à 1 500 DH HT avec accompagnement.'],
      ['Mosaid convient-il comme ERP pour TPE et PME ?', 'La formule Atelier vise les petits commerces et ateliers avec cinq accès. La formule Pro (douze accès) ajoute la fabrication, les chantiers et le négoce ; la formule Marchés (vingt-cinq accès) y ajoute les marchés publics.'],
      ['Puis-je essayer cette solution ERP au Maroc avant de payer ?', 'Oui. L’essai complet dure 30 jours, sans carte bancaire. L’accès passe ensuite en lecture seule pendant 30 jours, puis il est verrouillé et vos données sont conservées.'],
    ],
  },
  {
    file: 'logiciel-marches-publics-maroc.html', lang: 'fr', updated, crumb: 'Logiciel marchés publics',
    alternates: { ar: 'ar-safaqat-oumoumia.html' },
    title: 'Logiciel marchés publics au Maroc pour soumissionnaires | Mosaid',
    description: 'Logiciel de gestion des marchés publics au Maroc : suivi des appels d’offres, pièces, cautions, bordereau des prix, attachements et décomptes.',
    h1: 'Logiciel de gestion des marchés publics au Maroc',
    lead: 'De l’avis d’appel d’offres à la réception : les pièces, les cautions, le bordereau et les décomptes de chaque marché restent dans le même dossier.',
    card: ['Logiciel marchés publics', 'Dossier d’appel d’offres, cautions, bordereau et suivi du contrat.'],
    related: ['guide-marches-publics-maroc.html', 'logiciel-btp-suivi-chantier.html', 'logiciel-erp-maroc.html'],
    sections: [
      {
        id: 'dossier', h2: 'Suivi des appels d’offres, dossier par dossier', toc: 'Appels d’offres',
        body: `<p>La gestion des appels d’offres commence par une décision : répondre ou non. Mosaid garde cette étape, puis les lots, le calendrier et la liste des pièces à fournir. Vous voyez les dates de remise à venir avant qu’elles ne vous surprennent.</p>
<ul><li>un coffre des pièces administratives, avec leur date d’expiration ;</li><li>le CPS, le règlement de consultation et l’avis rangés dans le dossier du marché ;</li><li>l’état de chaque soumission, jusqu’au résultat.</li></ul>
<p>Pour soumissionner à un marché public au Maroc, le dépôt électronique reste à faire sur le portail officiel : Mosaid enregistre que l’offre est déposée, il ne la dépose pas à votre place.</p>`,
        image: fig('tender', 'Les recommandations d’avis sont en phase pilote (données inventées pour la démonstration).'),
      },
      {
        id: 'cautions', h2: 'Cautionnement provisoire, caution définitive et mainlevée', toc: 'Cautions',
        body: `<p>Le registre des cautions indique pour chaque garantie le marché, le montant, la banque et son état : en cours, libérée ou saisie. Le cautionnement provisoire d’un marché public reste visible tant que sa libération n’est pas enregistrée.</p>
<h3>Mainlevée de caution bancaire d’un marché public au Maroc</h3>
<p>Notez la mainlevée dès sa réception : elle ne se perd plus dans un classeur.</p>
<p>Mosaid suit vos cautions ; il n’émet aucune garantie bancaire.</p>`,
      },
      {
        id: 'bordereau', h2: 'Bordereau des prix et offre', toc: 'Bordereau',
        body: `<p>Saisissez le bordereau des prix d’un marché public au Maroc ou importez-le depuis Excel, complétez vos prix unitaires, puis sortez le document en PDF. Le bordereau des prix et le détail estimatif restent rattachés au lot concerné.</p>`,
      },
      {
        id: 'execution', h2: 'Exécution : ordres de service, attachements et décomptes', toc: 'Exécution',
        body: `<p>Après l’attribution, le contrat réunit les délais, les ordres de service, les avenants, les réceptions et les attachements. Le décompte provisoire d’un marché public se prépare à partir des quantités constatées, puis conduit à la facture.</p>
<ul><li>retenue de garantie, avance et pénalités de retard sont calculées à partir des conditions que vous saisissez ;</li><li>la révision des prix se saisit en montant : Mosaid n’applique pas de formule d’index ;</li><li>pour les marchés publics, le suivi du délai de paiement donne une estimation des intérêts moratoires ;</li><li>la marge se lit par marché, à partir des dépenses enregistrées.</li></ul>
<p>Vérifiez toujours ces montants avec le CPS et le CCAG applicable à votre marché.</p>`,
      },
      {
        id: 'pilote', h2: 'IA et marchés publics : deux aides en pilote', toc: 'IA en pilote',
        body: `<p>En tant que logiciel IA pour marché public, Mosaid reste au stade du pilote, activé à la demande : des recommandations sur les avis que vous ajoutez, et un avis de l’intelligence artificielle sur un dossier d’appel d’offres. Elles ne remplacent ni la lecture du dossier ni votre décision. La veille automatique du portail ne fait pas partie de l’offre aujourd’hui.</p>`,
      },
    ],
    faq: [
      ['Mosaid dépose-t-il la soumission sur le portail des marchés publics ?', 'Non. La soumission électronique se fait sur le portail officiel avec vos propres accès. Mosaid prépare le dossier interne et enregistre le dépôt.'],
      ['Ce logiciel de marché public convient-il à une entreprise du BTP ?', 'Oui. La formule Marchés réunit les dossiers d’appel d’offres, les contrats et décomptes, les chantiers, le pointage et le stock. La gestion des appels d’offres BTP se fait donc au même endroit que le suivi des travaux.'],
      ['Combien coûte la formule Marchés ?', '899 DH hors taxes par mois pour 25 accès, avec un essai gratuit de 30 jours. Le paiement se fait par trimestre, d’avance ; l’abonnement annuel est facturé dix mois.'],
    ],
  },
  {
    file: 'guide-marches-publics-maroc.html', lang: 'fr', updated, crumb: 'Guide des marchés publics', parent: 'logiciel-marches-publics-maroc.html',
    title: 'Marchés publics au Maroc : guide et lexique | Mosaid',
    description: 'Appel d’offres, CPS, cautionnement provisoire et définitif, retenue de garantie, attachement et décompte : les mots des marchés publics au Maroc.',
    h1: 'Marchés publics au Maroc : le guide des mots à connaître',
    lead: 'Un lexique simple pour les entreprises qui soumissionnent : de l’avis d’appel d’offres à la réception définitive.',
    card: ['Guide des marchés publics', 'CPS, cautions, bordereau, attachement, décompte : le lexique.'],
    related: ['logiciel-marches-publics-maroc.html', 'logiciel-btp-suivi-chantier.html', 'comptabilite-facturation-maroc.html'],
    sections: [
      {
        id: 'cadre', h2: 'Le cadre : décret des marchés publics et CCAG', toc: 'Cadre',
        body: `<p>Le décret des marchés publics au Maroc en vigueur est le décret n° 2-22-431 du 8 mars 2023, applicable depuis le 1<sup>er</sup> septembre 2023 ; on l’appelle souvent « décret marchés publics 2023 ». L’exécution des travaux relève en outre du cahier des clauses administratives générales, le CCAG-Travaux au Maroc, et des clauses propres à chaque marché.</p>
<p>Les avis et les dossiers sont publiés sur le portail des marchés publics du Maroc, marchespublics.gov.ma, qui reste la source de référence.</p>
<p class="doc__note">Ces définitions sont simplifiées. Elles ne remplacent ni les textes en vigueur ni le dossier de votre marché : en cas de doute, c’est le texte officiel qui s’applique.</p>`,
      },
      {
        id: 'repondre', h2: 'Comment répondre à un appel d’offres au Maroc', toc: 'Répondre',
        body: `<ol><li>Lire l’avis d’appel d’offres et retirer le dossier ;</li><li>vérifier les conditions de participation, par exemple la qualification et classification des entreprises du BTP au Maroc lorsqu’elles sont exigées ;</li><li>réunir le dossier administratif d’un marché public au Maroc et le dossier technique demandés ;</li><li>constituer le cautionnement provisoire s’il est prévu ;</li><li>chiffrer l’offre financière avec le bordereau des prix ;</li><li>déposer avant la date limite, selon les modalités du dossier, y compris la soumission électronique de marché public au Maroc.</li></ol>`,
      },
      {
        id: 'avant', h2: 'Avant la remise de l’offre', toc: 'Avant l’offre',
        terms: [
          ['appel-offres', 'Appel d’offres au Maroc', 'Procédure par laquelle un maître d’ouvrage met des entreprises en concurrence et attribue le marché selon les critères annoncés dans le dossier.'],
          ['avis', 'Avis d’appel d’offres', 'Publication qui annonce la consultation : objet, acheteur, dates, estimation éventuelle et lieu de retrait du dossier.'],
          ['cps', 'CPS de marché public : définition', 'Le cahier des prescriptions spéciales fixe les clauses du marché : prestations, délais, prix, garanties et pénalités.'],
          ['bordereau', 'Bordereau des prix unitaires', 'Liste des prestations avec un prix pour chaque unité. Le détail estimatif multiplie ces prix par les quantités prévues.'],
          ['caution-provisoire', 'Cautionnement provisoire au Maroc', 'Garantie demandée au concurrent pour assurer le sérieux de son offre. Son montant figure dans le dossier et sa restitution obéit aux règles du décret.'],
        ],
      },
      {
        id: 'apres', h2: 'Après l’attribution', toc: 'Après l’attribution',
        terms: [
          ['caution-definitive', 'Cautionnement définitif', 'Le cautionnement définitif d’un marché public au Maroc est la garantie constituée par le titulaire pour assurer la bonne exécution. Elle est libérée dans les conditions prévues par les textes et le CPS.'],
          ['ordre-service', 'Ordre de service de marché public : définition', 'Décision écrite du maître d’ouvrage adressée au titulaire, par exemple pour commencer, arrêter ou reprendre les travaux.'],
          ['attachement', 'Attachement de travaux : définition', 'Constat écrit des quantités réellement exécutées. L’attachement de travaux au Maroc sert de base au décompte.'],
          ['retenue', 'Retenue de garantie', 'La retenue de garantie de travaux en marché public est une somme prélevée sur les paiements pour couvrir la réparation des défauts. Elle peut être remplacée par une caution lorsque les textes le permettent.'],
          ['revision', 'Révision des prix au Maroc', 'Ajustement du montant selon la formule et les index prévus par le marché, lorsque les prix sont révisables.'],
        ],
      },
      {
        id: 'paiement', h2: 'Paiement et réception', toc: 'Paiement et réception',
        terms: [
          ['decompte', 'Décompte provisoire et décompte définitif', 'Les décomptes provisoires établissent les acomptes au fil de l’exécution. Le décompte définitif arrête le montant total résultant de l’exécution ; lorsqu’il y a des décomptes partiels définitifs, le décompte général définitif les récapitule. On cherche souvent ce solde sous les noms de décompte final d’un marché public ou de décompte général d’un marché public.'],
          ['reception', 'Réception provisoire et définitive d’un marché public', 'La réception provisoire constate l’achèvement des travaux et ouvre le délai de garantie. La réception définitive intervient à la fin de ce délai.'],
          ['bon-commande', 'Bon de commande de marché public au Maroc', 'Procédure simplifiée pour des achats de faible montant, dans la limite fixée par la réglementation.'],
        ],
      },
    ],
    faq: [
      ['Quel est le seuil du bon de commande de marché public au Maroc ?', 'Le plafond est fixé par la réglementation des marchés publics et peut être modifié. Vérifiez le montant en vigueur dans le décret n° 2-22-431 et ses textes d’application avant de répondre.'],
      ['Où consulter les appels d’offres publics ?', 'Sur le portail officiel marchespublics.gov.ma. Mosaid ne remplace pas ce portail, et la veille automatique ne fait pas partie de l’offre aujourd’hui.'],
      ['Comment suivre ses cautions et ses décomptes ?', 'Un registre unique, tenu à chaque dépôt et à chaque mainlevée, évite les oublis. Dans Mosaid, les cautions, les attachements et les décomptes sont rattachés à leur marché.'],
    ],
  },
  {
    file: 'comptabilite-facturation-maroc.html', lang: 'fr', updated, crumb: 'Facturation et comptabilité',
    alternates: { ar: 'ar-mouhasaba-fawtara.html' },
    title: 'Logiciel de facturation au Maroc et comptabilité | Mosaid',
    description: 'Devis, factures avec ICE, IF et RC, TVA du mois, règlements et rapprochement bancaire : préparez la comptabilité marocaine de votre PME.',
    h1: 'Logiciel de facturation au Maroc, du devis au règlement',
    lead: 'Émettez vos devis et factures en dirhams, suivez les impayés et remettez à votre comptable des pièces complètes.',
    card: ['Facturation et comptabilité', 'Factures, TVA du mois, règlements et rapprochement bancaire.'],
    related: ['logiciel-gestion-commerciale-negoce.html', 'logiciel-gestion-stock-achats.html', 'logiciel-erp-maroc.html'],
    sections: [
      {
        id: 'factures', h2: 'Devis et facture au Maroc : le même fil', toc: 'Devis et factures',
        body: `<p>Un devis accepté devient commande, puis bon de livraison et facture, sans ressaisie. Les numéros se suivent sans trou, les avoirs restent liés à la facture d’origine et chaque document sort en PDF.</p>
<p>L’identifiant commun de l’entreprise (ICE), l’identifiant fiscal, le registre du commerce et la patente que vous renseignez sont imprimés sur vos factures. La liste des mentions obligatoires d’une facture au Maroc doit être confirmée avec votre comptable, selon votre activité.</p>`,
        image: fig('invoice', 'Une facture client numérotée (données inventées pour la démonstration).'),
      },
      {
        id: 'tva', h2: 'TVA au Maroc : voir le mois avant de déclarer', toc: 'TVA',
        body: `<p>Les documents de vente proposent les taux de 20 %, 10 % et 0 %. Un résumé présente la TVA du mois, collectée et déductible, par source et par taux. Il sert à contrôler les montants avec votre comptable.</p>
<p>Mosaid ne dépose pas la déclaration de TVA au Maroc : elle se fait sur les services en ligne de la Direction générale des impôts, par vous ou par votre comptable.</p>`,
      },
      {
        id: 'impayes', h2: 'Règlements, retards et relance de facture impayée', toc: 'Règlements',
        body: `<ul><li>règlements en espèces, par chèque, effet ou virement ;</li><li>liste des factures en retard, balance par ancienneté et relevé par client pour préparer chaque relance de facture impayée ;</li><li>import du relevé bancaire en CSV ou Excel, puis rapprochement bancaire ;</li><li>liste des factures fournisseurs qui dépassent les délais de paiement au Maroc, à remettre à votre comptable.</li></ul>
<p>Les relances ne partent pas automatiquement : vous contactez le client avec les chiffres sous les yeux. Pour le portefeuille de chèques et d’effets, voir la <a href="logiciel-gestion-commerciale-negoce.html">gestion commerciale</a>.</p>`,
      },
      {
        id: 'comptabilite', h2: 'Comptabilité marocaine : ce que Mosaid prépare', toc: 'Comptabilité',
        body: `<p>Mosaid rassemble les pièces et les montants dont votre comptabilité a besoin : factures de vente et d’achat, avoirs, règlements, caisse, dépenses et TVA du mois. La tenue de la comptabilité générale selon le CGNC au Maroc (plan de comptes, journaux, grand livre, bilan) reste dans le logiciel de votre comptable.</p>`,
      },
    ],
    faq: [
      ['Mosaid est-il un logiciel de comptabilité au Maroc avec le plan comptable marocain ?', 'Non, pas aujourd’hui. Mosaid couvre la facturation, les règlements, le résumé de TVA et le rapprochement bancaire. Le plan comptable marocain et les états de synthèse restent chez votre comptable.'],
      ['Mosaid est-il relié à la facturation électronique au Maroc (DGI) ?', 'Non. Mosaid n’est pas relié à la facturation électronique de la DGI. Pour la réforme, suivez les annonces officielles et demandez à votre comptable ce qui concerne votre entreprise.'],
      ['Comment choisir le meilleur logiciel de facturation au Maroc ?', 'Vérifiez la numérotation des factures, vos identifiants imprimés, la gestion des avoirs, le suivi des règlements, la reprise de vos données et le prix complet. Essayez-le avec vos propres clients.'],
    ],
  },
  {
    file: 'logiciel-gestion-stock-achats.html', lang: 'fr', updated, crumb: 'Stock et achats',
    title: 'Logiciel de gestion de stock au Maroc et achats | Mosaid',
    description: 'Gestion de stock au Maroc : dépôts, transferts, inventaires, lots et dates de péremption, commandes fournisseurs, réceptions et factures d’achat.',
    h1: 'Logiciel de gestion de stock et d’achats au Maroc',
    lead: 'Sachez ce qui est disponible, dans quel dépôt, et ce qu’il faut commander avant la rupture.',
    card: ['Stock et achats', 'Dépôts, lots, inventaires, commandes et réceptions fournisseurs.'],
    related: ['logiciel-gestion-commerciale-negoce.html', 'logiciel-gestion-production-atelier.html', 'comptabilite-facturation-maroc.html'],
    sections: [
      {
        id: 'stock', h2: 'Gestion de stock : dépôts, mouvements et inventaires', toc: 'Stock',
        body: `<p>Chaque entrée, sortie et transfert laisse une ligne dans l’historique. Vous consultez la quantité par article et par dépôt, fixez un stock minimum et lancez un inventaire quand les rayons et l’écran ne s’accordent plus. La valeur du stock se lit dans le même module.</p>`,
        image: fig('stock', 'La liste des articles en stock (données inventées pour la démonstration).'),
      },
      {
        id: 'lots', h2: 'Lots, dates de péremption et codes-barres', toc: 'Lots',
        body: `<p>Les articles suivis par lot gardent leur numéro et leur date de péremption, avec une proposition de prélèvement des lots qui expirent en premier. Les codes-barres des articles se saisissent avec une douchette ; la lecture par l’appareil photo du téléphone n’est pas proposée.</p>`,
      },
      {
        id: 'achats', h2: 'Achats : de la demande de prix à la facture fournisseur', toc: 'Achats',
        body: `<ul><li>demandes de prix et bons de commande fournisseurs ;</li><li>réception totale ou partielle, comparée à la commande ;</li><li>factures et retours fournisseurs ;</li><li>photo ou PDF joint à la facture fournisseur.</li></ul>
<p>Depuis la liste des articles sous le minimum, vous ouvrez une demande de prix déjà remplie.</p>`,
      },
      {
        id: 'demarrer', h2: 'Importer votre stock depuis Excel', toc: 'Import',
        body: `<p>Articles, fournisseurs et quantités de départ s’importent depuis un fichier Excel ou CSV, y compris un export Odoo, avec un contrôle des lignes avant validation. Vous gardez ainsi votre fichier actuel comme point de départ.</p>`,
      },
    ],
    faq: [
      ['Existe-t-il une application de gestion de stock au Maroc pour le téléphone ?', 'Mosaid s’ouvre dans le navigateur du téléphone, sans application à installer. Il faut une connexion internet.'],
      ['Mosaid gère-t-il le stock et les ventes dans le même outil ?', 'Oui, c’est un logiciel de gestion de stock et de vente : la livraison d’une commande client sort la marchandise du stock, et la facture reprend les mêmes lignes.'],
      ['Combien coûte ce logiciel de gestion de stock ?', 'Le stock et les achats sont inclus dès la formule Atelier, à 249 DH hors taxes par mois, avec un essai gratuit de 30 jours.'],
    ],
  },
  {
    file: 'logiciel-gestion-commerciale-negoce.html', lang: 'fr', updated, crumb: 'Gestion commerciale',
    title: 'Logiciel de gestion commerciale au Maroc, négoce | Mosaid',
    description: 'Gestion commerciale pour grossistes et distributeurs au Maroc : tarifs, plafonds de crédit, chèques et LCN, commerciaux, retours et CRM.',
    h1: 'Logiciel de gestion commerciale pour le négoce au Maroc',
    lead: 'Appliquez le bon tarif, contrôlez le crédit avant de livrer et suivez les chèques jusqu’à leur dépôt.',
    card: ['Gestion commerciale et négoce', 'Tarifs de gros, crédit client, chèques, LCN et CRM.'],
    related: ['logiciel-gestion-stock-achats.html', 'comptabilite-facturation-maroc.html', 'logiciel-erp-maroc.html'],
    sections: [
      {
        id: 'tarifs-clients', h2: 'Tarifs de gros, demi-gros et détail', toc: 'Tarifs',
        body: `<p>Un logiciel pour grossiste ou un logiciel de négoce doit retrouver le bon prix sans consulter un cahier. Mosaid gère des listes de prix, des prix par quantité, des prix propres à un client et des limites de remise.</p>`,
      },
      {
        id: 'credit', h2: 'Plafond de crédit client et commandes bloquées', toc: 'Crédit',
        body: `<p>Fixez pour chaque client un plafond de crédit et un retard maximum. Quand la limite est dépassée, la commande attend la décision d’une personne autorisée. Les commerciaux ne voient que leurs clients.</p>`,
      },
      {
        id: 'cheques', h2: 'Chèques et LCN au Maroc : le portefeuille à déposer', toc: 'Chèques et LCN',
        body: `<p>La lettre de change au Maroc, appelée LCN dans sa forme normalisée, et le chèque portent une grande partie des règlements entre entreprises. Le portefeuille de chèques et d’effets indique ce qui reste à déposer, prépare le bordereau de remise et garde la trace des impayés.</p>
<p>Ce portefeuille fait partie de la formule Pro. Mosaid ne se connecte pas à votre banque.</p>`,
      },
      {
        id: 'ventes', h2: 'Devis, livraisons, retours et CRM', toc: 'Ventes et CRM',
        body: `<ul><li>devis, commandes, bons de livraison, factures et avoirs ;</li><li>retours clients rattachés à la livraison ;</li><li>un CRM simple pour suivre les opportunités jusqu’à la commande ;</li><li>lots et dates de péremption, utiles à un grossiste en agroalimentaire.</li></ul>
<p>Mosaid ne calcule pas les tournées de livraison : la zone et la note de visite d’un client se saisissent sur sa fiche.</p>`,
      },
    ],
    faq: [
      ['Quel est le prix d’un logiciel de gestion commerciale au Maroc avec Mosaid ?', 'La vente, les achats et le stock démarrent à 249 DH hors taxes par mois. Les fonctions de négoce (listes de prix, crédit, chèques et LCN, commerciaux) et le CRM sont dans la formule Pro à 499 DH.'],
      ['Mosaid fonctionne-t-il sur téléphone ?', 'Oui. C’est un logiciel de gestion commerciale cloud au Maroc qui s’ouvre dans le navigateur du téléphone, avec une connexion internet.'],
      ['Peut-on reprendre ses clients et ses articles ?', 'Oui, depuis Excel ou CSV, avec les factures encore ouvertes et les règles de prix.'],
    ],
  },
  {
    file: 'logiciel-btp-suivi-chantier.html', lang: 'fr', updated, crumb: 'BTP et chantiers',
    title: 'Logiciel BTP au Maroc : suivi de chantier et pointage | Mosaid',
    description: 'Logiciel de suivi de chantier au Maroc : pointage des ouvriers sur téléphone, demandes de matériaux, stock de chantier et situations de travaux.',
    h1: 'Logiciel BTP au Maroc : suivi de chantier, pointage et situations',
    lead: 'Reliez le terrain au bureau : qui était présent, quels matériaux sont arrivés et ce qui reste à facturer.',
    card: ['BTP et suivi de chantier', 'Pointage sur téléphone, matériaux, stock et situations.'],
    related: ['logiciel-marches-publics-maroc.html', 'logiciel-gestion-stock-achats.html', 'guide-marches-publics-maroc.html'],
    sections: [
      {
        id: 'pointage', h2: 'Pointage des ouvriers sur chantier', toc: 'Pointage',
        body: `<p>L’application de pointage chantier remplace la fiche de pointage des ouvriers : le chef de chantier fait l’appel sur son téléphone, avec la photo de chaque ouvrier, puis signe avec son code PIN. Il peut ajouter un journalier sur place. Le bureau valide la feuille.</p>
<p>Mosaid compte les journées pour votre pointage du personnel de chantier. Il ne fait pas de reconnaissance faciale et ne calcule ni la paie, ni les cotisations.</p>`,
        image: fig('site', 'L’appel du jour depuis un téléphone (données inventées pour la démonstration).'),
      },
      {
        id: 'suivi', h2: 'Suivi de chantier : matériaux et stock', toc: 'Matériaux',
        body: `<p>Un logiciel BTP de suivi de chantier doit relier ce qui se passe sur place à ce que le bureau commande et facture.</p>
<ul><li>un dossier par chantier, découpé en lots ;</li><li>des demandes de matériaux envoyées depuis le terrain ;</li><li>un stock de chantier distinct du dépôt, avec les transferts ;</li><li>des projets et des feuilles de temps pour la gestion de projet BTP.</li></ul>`,
      },
      {
        id: 'situations', h2: 'Situation de travaux BTP et facturation', toc: 'Situations',
        body: `<p>La situation de travaux constate l’avancement et sert à la facture. Dans la formule Marchés, les contrats gèrent les attachements de travaux, les situations et décomptes, l’avance et la retenue de garantie, pour un client public comme pour un client privé. Les montants suivent les conditions que vous saisissez : relisez-les avec le contrat.</p>`,
      },
      {
        id: 'formules', h2: 'Quelle formule pour une entreprise de BTP ?', toc: 'Formules',
        body: `<p>La formule <strong>Pro</strong> (499 DH HT par mois) couvre les chantiers, le stock de chantier, le pointage et les devis et factures. La formule <strong>Marchés</strong> (899 DH HT) ajoute les appels d’offres, les contrats et les décomptes. Voir les <a href="tarifs.html">tarifs</a> et la page <a href="logiciel-marches-publics-maroc.html">marchés publics</a>.</p>
<p>Mosaid ne gère pas aujourd’hui les engins, le carburant ni les métrés.</p>`,
      },
    ],
    faq: [
      ['Mosaid est-il un ERP BTP au Maroc ?', 'Il réunit devis, achats, stock, chantiers, pointage et, selon la formule, marchés publics. C’est un ERP BTP au Maroc destiné aux petites et moyennes entreprises ; il ne couvre ni la paie ni les études de métré.'],
      ['Le logiciel de pointage de chantier demande-t-il un appareil spécial ?', 'Non. Un téléphone avec un navigateur et une connexion internet suffit.'],
      ['Les devis et factures servent-ils aussi aux petits chantiers privés ?', 'Oui, comme logiciel BTP de devis et facture. Les devis et factures sont inclus dans toutes les formules ; le suivi des chantiers est dans les formules Pro et Marchés.'],
    ],
  },
  {
    file: 'logiciel-gestion-production-atelier.html', lang: 'fr', updated, crumb: 'Fabrication et atelier',
    title: 'Logiciel de gestion de production pour atelier | Mosaid',
    description: 'Gestion de production au Maroc pour ateliers et petites usines : étapes de fabrication, matières consommées, coût de revient et poste d’atelier.',
    h1: 'Logiciel de gestion de production pour ateliers et petites usines',
    lead: 'Voyez quelle étape est terminée, quelles matières sont consommées et ce que coûte réellement la fabrication.',
    card: ['Fabrication et atelier', 'Étapes, matières consommées, coût de revient et écran d’atelier.'],
    related: ['logiciel-gestion-stock-achats.html', 'logiciel-erp-maroc.html', 'logiciel-gestion-commerciale-negoce.html'],
    sections: [
      {
        id: 'etapes', h2: 'Gestion de production au Maroc : des étapes claires', toc: 'Étapes',
        body: `<p>Pour chaque produit, décrivez les étapes : découpe, assemblage, finition. Une fabrication avance étape par étape ; l’atelier indique qu’une étape commence, puis qu’elle est terminée. Le bureau voit ce qui attend avant de promettre une date de livraison.</p>`,
      },
      {
        id: 'poste', h2: 'Un poste d’atelier à gros boutons et photos', toc: 'Poste d’atelier',
        body: `<p>Sur une tablette ou un téléphone partagé, chacun choisit sa photo, tape son code PIN et ouvre son travail. Les écrans de l’atelier utilisent de grands boutons et des photos. Mosaid enregistre le début et la fin des étapes, pas un compte de pièces par étape.</p>`,
      },
      {
        id: 'cout', h2: 'Calcul du prix de revient de fabrication', toc: 'Coût de revient',
        body: `<p>Les matières consommées sortent du stock et alimentent le calcul du prix de revient de fabrication. Comparez ce coût au prix du devis pour repérer les produits qui rognent votre marge.</p>`,
      },
      {
        id: 'metiers-atelier', h2: 'Menuiserie, métal, aluminium : le même besoin', toc: 'Métiers',
        body: `<p>Mosaid convient comme logiciel de gestion d’atelier pour une menuiserie, un atelier métallique ou une petite usine : devis, achats de matières, stock, fabrication et facture. Si vous cherchez un logiciel de menuiserie aluminium, notez qu’il couvre la gestion et non le dessin des ouvrages. La fabrication fait partie de la formule Pro, à 499 DH HT par mois.</p>`,
      },
    ],
    faq: [
      ['Est-ce un logiciel de menuiserie avec dessin en 3D ?', 'Non. Comme logiciel de menuiserie, Mosaid gère les devis, les matières, la fabrication et la facturation. Il ne dessine pas les ouvrages et n’optimise pas les découpes, y compris en menuiserie aluminium.'],
      ['Mosaid planifie-t-il les machines ?', 'Non. Ce n’est pas un logiciel de gestion de production industrielle avec planification. Il suit les étapes, les matières et le coût. Il ne fait ni planification de capacité ni maintenance des machines.'],
      ['Peut-on importer les articles existants ?', 'Oui, depuis Excel ou CSV, avec le stock de départ.'],
    ],
  },
  {
    file: 'ia-pour-les-entreprises.html', lang: 'fr', updated, crumb: 'IA pour les entreprises',
    title: 'IA pour les entreprises au Maroc : par où commencer | Mosaid',
    description: 'Intelligence artificielle pour les PME au Maroc : usages utiles en gestion, confidentialité des données et état réel des fonctions IA de Mosaid.',
    h1: 'IA pour les entreprises : commencer par la gestion de tous les jours',
    lead: 'Avant de parler d’intelligence artificielle, mettez vos factures, votre stock et vos échéances au même endroit. Voici les usages utiles et leurs limites.',
    card: ['IA pour les entreprises', 'Usages utiles pour une PME, limites et état réel chez Mosaid.'],
    related: ['logiciel-erp-maroc.html', 'comptabilite-facturation-maroc.html', 'logiciel-marches-publics-maroc.html'],
    sections: [
      {
        id: 'usages', h2: 'Intelligence artificielle pour les entreprises : les usages utiles', toc: 'Usages',
        body: `<ul><li><strong>Lire des pièces</strong> : proposer les montants d’une facture photographiée, qu’une personne vérifie ensuite. C’est la saisie automatique de facture.</li><li><strong>Résumer des documents longs</strong>, comme un dossier d’appel d’offres, sans remplacer sa lecture.</li><li><strong>Rédiger</strong> des courriers et des relances à relire avant envoi.</li><li><strong>Interroger ses chiffres</strong>, à condition qu’ils soient déjà complets et à jour.</li></ul>
<p>L’automatisation par l’IA dans une PME ne corrige pas des données éparpillées : un ERP ou un tableau bien tenu vient d’abord.</p>`,
      },
      {
        id: 'btp', h2: 'L’intelligence artificielle pour les entreprises de BTP', toc: 'BTP',
        body: `<p>Dans le BTP, les gains les plus concrets touchent les documents : bordereaux, bons de livraison, dossiers d’appel d’offres. Les décisions de prix, de sécurité et de réception restent humaines.</p>`,
      },
      {
        id: 'confidentialite', h2: 'ChatGPT en entreprise : la confidentialité d’abord', toc: 'Confidentialité',
        body: `<p>Avant d’envoyer un document à un outil d’IA, demandez où il est traité, combien de temps il est conservé, s’il sert à entraîner un modèle et qui y a accès. La loi 09-08 encadre les données personnelles : retirez ce qui n’est pas nécessaire et demandez conseil pour les données sensibles.</p>`,
      },
      {
        id: 'mosaid', h2: 'Où en est l’IA dans Mosaid', toc: 'Chez Mosaid',
        body: `<p>Voici l’état exact, sans promesse :</p>
<ul><li><strong>Disponible</strong> : la photo ou le PDF se joint à une facture fournisseur saisie à la main ; la boîte de réception conserve les pièces envoyées.</li><li><strong>En pilote, à la demande</strong> : un avis de l’IA sur un dossier d’appel d’offres, dans la formule Marchés.</li><li><strong>Pas activé par défaut</strong> : la lecture automatique des factures et des bons de livraison. Demandez-nous où elle en est pour votre entreprise.</li><li><strong>Pas proposé aujourd’hui</strong> : un assistant IA qui répond à vos questions, et la connexion de Mosaid à ChatGPT ou à d’autres assistants.</li></ul>
<p>Dans tous les cas, une personne relit et valide avant qu’un document, un paiement ou un mouvement de stock soit validé.</p>`,
      },
    ],
    faq: [
      ['Existe-t-il un assistant IA pour PME dans Mosaid ?', 'Pas aujourd’hui. Nous ne vendons pas d’assistant qui répond aux questions. Les fonctions disponibles et celles en pilote sont détaillées sur cette page.'],
      ['Un assistant IA de comptabilité peut-il remplacer le comptable ?', 'Non. L’IA appliquée à la comptabilité peut aider à saisir ou à classer, mais le contrôle, les déclarations et la responsabilité restent humains.'],
      ['Comment choisir une solution IA pour PME ?', 'Partez d’une tâche précise et mesurable, essayez sur vos propres documents, comptez les erreurs et vérifiez le traitement des données avant de généraliser.'],
    ],
  },
];
