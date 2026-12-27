// French topic pages. Every statement about the product must match what a customer can use today
// (docs/seo/README.md, "What the pages may claim"). After a change: node landing/tools/seo/build.mjs
const updated = '2026-12-02';

import { fig } from './shots.mjs';
import { enrichMoney } from './fr-money.mjs';
import { enrichBuy } from './fr-buy.mjs';

export default enrichBuy(enrichMoney([
  {
    file: 'logiciel-erp-maroc.html', lang: 'fr', updated: '2026-12-06', crumb: 'ERP pour PME',
    alternates: { ar: 'ar-erp.html', en: 'erp-software-morocco.html' },
    title: 'Logiciel ERP au Maroc : système ERP pour PME | Mosaid',
    description: 'ERP Maroc : définition d’un système ERP, prix pour une PME, ERP cloud, critères de choix et ce que Mosaid couvre aujourd’hui. Essai gratuit de 7 jours.',
    h1: 'Logiciel ERP au Maroc : un seul système pour gérer votre PME',
    lead: 'Ventes, achats, stock, chantiers, atelier et marchés publics dans le même outil, en dirhams, sur ordinateur ou dans le navigateur du téléphone.',
    card: ['Logiciel ERP pour PME', 'Définition, prix et critères pour choisir un ERP au Maroc.'],
    related: ['logiciel-marches-publics-maroc.html', 'comptabilite-facturation-maroc.html', 'logiciel-gestion-stock-achats.html'],
    sections: [
      {
        id: 'definition', h2: 'Système ERP : définition', toc: 'Définition',
        body: `<p>Un système ERP (ou logiciel ERP, définition courante du progiciel de gestion intégré) réunit dans une même base les opérations d’une entreprise : le devis devient commande, la livraison sort du stock, la facture attend son règlement. L’information est saisie une fois, puis reprise à chaque étape.</p>
<p>La différence avec des fichiers Excel séparés se voit quand une question arrive : qui doit encore payer, quel article manque, quel chantier consomme plus que prévu. Dans un système ERP au Maroc adapté aux réalités locales (souvent recherché sous le nom d’ERP system Maroc ou d’ERP PME Maroc), la réponse vient des pièces déjà enregistrées.</p>`,
      },
      {
        id: 'exemple', h2: 'Système ERP : exemple dans une PME', toc: 'Exemple',
        body: `<p>Pour un logiciel ERP, exemple concret dans une entreprise d’aménagement qui reçoit une commande : avec Mosaid, le fil se suit ainsi :</p>
<ol><li>le devis est envoyé au client, puis confirmé en commande ;</li><li>une demande de prix part chez le fournisseur et la réception entre en stock ;</li><li>le chef de chantier fait l’appel sur son téléphone et demande les matériaux ;</li><li>la facture est émise, le règlement est enregistré en espèces, par chèque ou par virement ;</li><li>le gérant voit ce qui reste à encaisser et ce qu’il doit payer.</li></ol>`,
        image: fig('home', 'L’accueil réunit les montants à encaisser, les montants dus et les prochaines échéances (Données fictives).'),
      },
      {
        id: 'modules', h2: 'Ce que couvre ce progiciel de gestion au Maroc', toc: 'Modules',
        body: `<p>Mosaid est un logiciel de gestion ERP au Maroc pensé pour les ateliers, les entreprises du BTP, les grossistes et les soumissionnaires. Les modules dépendent de la formule choisie.</p>
<h3>Pour toutes les formules</h3>
<ul><li><a href="comptabilite-facturation-maroc.html">Devis, factures, avoirs et règlements</a>, avec le suivi des retards ;</li><li><a href="logiciel-gestion-stock-achats.html">Achats et stock</a> : commandes fournisseurs, réceptions, dépôts, inventaires ;</li><li>contacts, documents, boîte de réception des pièces et import depuis Excel ou CSV.</li></ul>
<h3>Selon votre métier (Pro et Marchés)</h3>
<ul><li><a href="logiciel-gestion-commerciale-negoce.html">Ventes et gestion commerciale pour le négoce</a>, projets et suivi des opportunités dans le même système ERP et CRM ;</li><li><a href="logiciel-cheques-lcn-maroc.html">Portefeuille et impression de chèques et de LCN</a> ;</li><li><a href="logiciel-paie-maroc.html">Paie</a> : bulletins, retenues CNSS/AMO/IR, virements et écriture comptable ;</li><li><a href="logiciel-btp-suivi-chantier.html">Chantiers, stock de chantier et pointage</a> ;</li><li><a href="logiciel-gestion-production-atelier.html">Fabrication et poste d’atelier</a> ;</li><li><a href="logiciel-marches-publics-maroc.html">Dossiers et contrats de marchés publics</a> (formule Marchés).</li></ul>`,
      },
      {
        id: 'cloud', h2: 'ERP cloud au Maroc : rien à installer', toc: 'ERP cloud',
        body: `<p>Mosaid est un ERP SaaS au Maroc qui s’utilise en ligne. Votre équipe ouvre un navigateur sur ordinateur ou sur téléphone et se connecte ; il n’y a pas d’application à installer. Une connexion internet est nécessaire, car le logiciel ne fonctionne pas hors ligne.</p>
<p>Les opérations sensibles, comme un paiement, demandent un code PIN. Chaque personne n’accède qu’aux écrans prévus par son rôle, et les données sont sauvegardées chaque nuit.</p>`,
      },
      {
        id: 'prix', h2: 'ERP : prix au Maroc avec Mosaid', toc: 'Prix',
        body: `<p>Choisissez entre trois formules mensuelles. Basic à 299 DH HT, Pro à 799 DH HT et Marchés à 1 600 DH HT par mois. Prix en DH HT, TVA 20 % en sus. Chaque abonnement inclut des Crédits IA. L’abonnement annuel offre 2 mois. Pour une activation mensuelle, contactez Mosaid. Le virement bancaire est disponible pour 6 ou 12 mois payés d’avance.</p>
<p>Le détail des modules et du nombre d’accès figure sur la <a href="tarifs.html">page des tarifs</a>.</p>`,
      },
      {
        id: 'choisir', h2: 'Quel ERP pour une PME marocaine ?', toc: 'Choisir',
        body: `<p>Avant de comparer les logiciels, écrivez les trois opérations qui vous coûtent le plus de temps, puis demandez à les voir faites avec vos propres pièces. Vérifiez ensuite :</p>
<ul><li>les montants en dirhams, la TVA et les identifiants de votre société sur les factures ;</li><li>ce que votre comptable pourra consulter ou reprendre ;</li><li>la reprise de vos clients, fournisseurs, articles et stocks ;</li><li>le prix complet : abonnement, mise en route, formation et nombre d’accès ;</li><li>ce que l’éditeur ne fait pas encore. Mosaid ne propose pas de connexion bancaire directe ni de télédéclaration automatique.</li></ul>`,
      },
    ],
    faq: [
      ['Quel est le meilleur ERP pour PME au Maroc ?', 'Il n’y a pas de réponse unique. Le bon choix est celui qui traite vos opérations principales sans développement particulier, que votre équipe comprend et dont le prix complet reste prévisible. Testez-le sur vos propres pièces avant de décider.'],
      ['Quel est le coût d’un ERP pour PME ?', 'Le coût dépend des fonctions et de la taille de l’équipe. Mosaid propose Basic à 299 DH HT, Pro à 799 DH HT et Marchés à 1 600 DH HT par mois. La TVA de 20 % s’ajoute à la facture.'],
      ['Mosaid convient-il comme ERP pour TPE et PME ?', 'Basic couvre 1 à 2 utilisateurs. Pro couvre 3 à 8 utilisateurs et ajoute la comptabilité CGNC, la paie, les chantiers et la fabrication. Marchés inclut les marchés publics et un nombre illimité d’utilisateurs.'],
      ['Puis-je essayer cette solution ERP au Maroc avant de payer ?', 'Oui. L’essai de 7 jours inclut 200 Crédits IA, sans carte bancaire. Sans abonnement, l’accès passe ensuite en lecture seule pendant trente jours. Vos données sont conservées.'],
    ],
  },
  {
    file: 'logiciel-marches-publics-maroc.html', signupFormule: 'marches', lang: 'fr', updated, modified: '2026-12-24', crumb: 'Logiciel marchés publics',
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
        image: fig('tender', 'Les recommandations d’avis sont en phase pilote (Données fictives).'),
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
        body: `<p>Saisissez le bordereau des prix d’un marché public au Maroc ou importez-le depuis Excel, complétez vos prix unitaires, puis sortez le document en PDF. Le bordereau des prix et le détail estimatif restent rattachés au lot concerné. Pour préparer ou contrôler votre offre en amont, téléchargez notre <a href="modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html">modèle Excel de BPDE gratuit</a>.</p>`,
      },
      {
        id: 'execution', h2: 'Exécution : ordres de service, attachements et décomptes', toc: 'Exécution',
        body: `<p>Après l’attribution, le contrat réunit les délais, les <a href="articles/ordre-de-service-marche-public-maroc.html">ordres de service</a>, les <a href="articles/avenant-marche-public-travaux.html">avenants de marché public</a>, les réceptions et les attachements. Le décompte provisoire d’un marché public se prépare à partir des quantités constatées, puis conduit à la facture.</p>
<ul><li>retenue de garantie, <a href="articles/avance-marche-public-maroc.html">avance</a> et pénalités de retard sont calculées à partir des conditions que vous saisissez ;</li><li>la révision des prix se saisit en montant : Mosaid n’applique pas de formule d’index (pour préparer ce montant, voir nos <a href="guides/revision-prix-marches-btp-index-bat6.html">index de révision des prix et calculateur</a>) ;</li><li>pour les marchés publics, le suivi du délai de paiement donne une estimation des <a href="articles/interets-moratoires-delai-paiement-marche-public.html">intérêts moratoires</a> ;</li><li>la marge se lit par marché, à partir des dépenses enregistrées.</li></ul>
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
      ['Combien coûte la formule Marchés ?', 'Marchés coûte 1 600 DH HT par mois ou 16 000 DH HT par an pour un nombre illimité d’utilisateurs. Le forfait inclut 11 000 Crédits IA par mois. L’essai de 7 jours inclut 200 Crédits IA, sans carte bancaire.'],
    ],
  },
  {
    file: 'guide-marches-publics-maroc.html', lang: 'fr', updated, modified: '2026-12-27', crumb: 'Guide des marchés publics', parent: 'logiciel-marches-publics-maroc.html',
    title: 'Marchés publics Maroc : guide, CCAG-T et lexique | Mosaid',
    description: 'Décret 2-22-431 et CCAG-Travaux 2016 au Maroc : appel d’offres, CPS, BPDE, cautions, retenue de garantie, attachement, avenant et décompte expliqués.',
    h1: 'Marchés publics au Maroc : le guide des mots à connaître (décret 2-22-431 et CCAG-T)',
    lead: 'Un lexique simple pour les entreprises qui soumissionnent : de l’avis d’appel d’offres à la réception définitive.',
    card: ['Guide des marchés publics', 'CPS, cautions, bordereau, attachement, décompte : le lexique.'],
    related: ['logiciel-marches-publics-maroc.html', 'logiciel-btp-suivi-chantier.html', 'comptabilite-facturation-maroc.html'],
    sections: [
      {
        id: 'cadre', h2: 'Le cadre : décret des marchés publics et CCAG', toc: 'Cadre',
        body: `<p>Le décret des marchés publics au Maroc en vigueur est le décret n° 2-22-431 du 8 mars 2023, applicable depuis le 1<sup>er</sup> septembre 2023 ; on l’appelle souvent « décret marchés publics 2023 » (voir aussi notre <a href="guides/marches-publics-tpme-offre-basse-enregistrement.html">guide marchés réservés TPME 30 % et offre basse</a>). L’exécution des travaux relève en outre du cahier des clauses administratives générales, le <a href="guides/ccag-travaux-maroc.html">CCAG-Travaux au Maroc (CCAG-T 2016, décret n° 2-14-394)</a>, et des clauses propres à chaque marché. Pour les marchés d’études et de maîtrise d’œuvre, consultez notre article sur le <a href="articles/ccag-emo-maroc.html">CCAG-EMO au Maroc</a>.</p>
<p>Les avis et les dossiers sont publiés sur le portail des marchés publics du Maroc, marchespublics.gov.ma, qui reste la source de référence.</p>
<p class="doc__note">Ces définitions sont simplifiées. Elles ne remplacent ni les textes en vigueur ni le dossier de votre marché : en cas de doute, c’est le texte officiel qui s’applique.</p>`,
      },
      {
        id: 'repondre', h2: 'Comment répondre à un appel d’offres au Maroc', toc: 'Répondre',
        body: `<ol><li>Lire l’avis d’appel d’offres et retirer le dossier ;</li><li>vérifier les conditions de participation, par exemple la qualification et classification des entreprises du BTP au Maroc lorsqu’elles sont exigées, ou préparer un <a href="articles/groupement-entreprises-marche-public-maroc.html">groupement d’entreprises</a> ou une <a href="articles/sous-traitance-marche-public-maroc.html">sous-traitance</a> dans les limites du décret ;</li><li>réunir le dossier administratif d’un marché public au Maroc et le dossier technique demandés ;</li><li>constituer le cautionnement provisoire s’il est prévu ;</li><li>chiffrer l’offre financière avec le bordereau des prix ;</li><li>déposer avant la date limite, selon les modalités du dossier, y compris la soumission électronique de marché public au Maroc.</li></ol>`,
      },
      {
        id: 'avant', h2: 'Avant la remise de l’offre', toc: 'Avant l’offre',
        terms: [
          ['appel-offres', 'Appel d’offres au Maroc', 'Procédure par laquelle un maître d’ouvrage met des entreprises en concurrence et attribue le marché selon les critères annoncés dans le dossier.'],
          ['avis', 'Avis d’appel d’offres', 'Publication qui annonce la consultation : objet, acheteur, dates, estimation éventuelle et lieu de retrait du dossier.'],
          ['cps', 'CPS de marché public : définition', 'Le cahier des prescriptions spéciales fixe les clauses du marché : prestations, délais, prix, garanties et pénalités.'],
          ['bordereau', 'Bordereau des prix unitaires', 'Liste des prestations avec un prix pour chaque unité. Le détail estimatif multiplie ces prix par les quantités prévues. Méthode et exemple : <a href="articles/bordereau-prix-offre-financiere.html">bordereau des prix (BPDE) et offre financière</a> et <a href="modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html">modèle Excel BPDE gratuit</a>.'],
          ['caution-provisoire', 'Cautionnement provisoire au Maroc', 'Garantie demandée au concurrent pour assurer le sérieux de son offre. Son montant figure dans le dossier et sa restitution obéit aux règles du décret. Voir <a href="articles/cautionnement-provisoire.html">le cautionnement provisoire : montant et mainlevée</a>.'],
        ],
      },
      {
        id: 'apres', h2: 'Après l’attribution', toc: 'Après l’attribution',
        terms: [
          ['caution-definitive', 'Cautionnement définitif', 'Le cautionnement définitif d’un marché public au Maroc est la garantie constituée par le titulaire pour assurer la bonne exécution. Elle est libérée dans les conditions prévues par les textes et le CPS. Taux et calcul : <a href="articles/caution-definitive-retenue-garantie.html">caution définitive et retenue de garantie</a>.'],
          ['ordre-service', 'Ordre de service de marché public : définition', 'Décision écrite du maître d’ouvrage adressée au titulaire, par exemple pour commencer, arrêter ou reprendre les travaux. Types, délais et réserves : <a href="articles/ordre-de-service-marche-public-maroc.html">ordre de service (OS) en marché public</a>.'],
          ['attachement', 'Attachement de travaux : définition', 'Constat écrit des quantités réellement exécutées. L’attachement de travaux au Maroc sert de base au décompte. Exemple et modèle : <a href="articles/attachements-decomptes-travaux.html">attachement des travaux et décompte</a>.'],
          ['retenue', 'Retenue de garantie', 'La retenue de garantie de travaux en marché public est une somme prélevée sur les paiements pour couvrir la réparation des défauts. Elle peut être remplacée par une caution lorsque les textes le permettent.'],
          ['revision', 'Révision des prix au Maroc', 'Ajustement du montant selon la formule et les index prévus par le marché, lorsque les prix sont révisables. Les valeurs des index du mois et un calculateur sont sur notre page <a href="guides/revision-prix-marches-btp-index-bat6.html">barème d’indexation et index de révision des prix 2026</a>. En cas de travaux imprévus ou <a href="articles/travaux-hors-bordereau-marche-public.html">travaux hors bordereau</a>, voir <a href="articles/avenant-marche-public-travaux.html">avenant de marché public au Maroc</a> et notre <a href="modeles/modele-avenant-marche-public.html">modèle d’avenant Word</a>.'],
        ],
      },
      {
        id: 'paiement', h2: 'Paiement et réception', toc: 'Paiement et réception',
        terms: [
          ['decompte', 'Décompte provisoire et décompte définitif', 'Les décomptes provisoires établissent les acomptes au fil de l’exécution, avec le remboursement de l’<a href="articles/avance-marche-public-maroc.html">avance sur marché public</a> le cas échéant. Le décompte définitif arrête le montant total résultant de l’exécution ; lorsqu’il y a des décomptes partiels définitifs, le décompte général définitif les récapitule. On cherche souvent ce solde sous les noms de décompte final d’un marché public ou de décompte général d’un marché public. En cas de retard de paiement, voir <a href="articles/interets-moratoires-delai-paiement-marche-public.html">délai de paiement et intérêts moratoires</a>.'],
          ['reception', 'Réception provisoire et définitive d’un marché public', 'La réception provisoire constate l’achèvement des travaux et ouvre le délai de garantie. La réception définitive intervient à la fin de ce délai. Voir <a href="articles/penalites-retard-reception-travaux.html">pénalités de retard et réception des travaux</a>, et en cas d’interruption ou de rupture : <a href="articles/ajournement-resiliation-marche-public-travaux.html">ajournement et résiliation d’un marché de travaux</a>.'],
          ['bon-commande', 'Bon de commande de marché public au Maroc', 'Procédure simplifiée pour des achats de faible montant, dans la limite fixée par la réglementation. Voir le détail : <a href="articles/bon-de-commande-public.html">bon de commande public au Maroc : seuil et procédure</a>.'],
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
    file: 'comptabilite-facturation-maroc.html', lang: 'fr', updated: '2026-12-07', crumb: 'Facturation et comptabilité',
    alternates: { ar: 'ar-mouhasaba-fawtara.html' },
    title: 'Logiciel de facturation au Maroc et comptabilité | Mosaid',
    description: 'Logiciel de devis et facture en ligne au Maroc : factures avec ICE, IF et RC, TVA du mois, bons de livraison, règlements et rapprochement bancaire.',
    h1: 'Logiciel de facturation au Maroc, du devis au règlement',
    lead: 'Émettez vos devis et factures en dirhams avec un système de facturation au Maroc simple à prendre en main, suivez les impayés et remettez à votre comptable des pièces complètes.',
    card: ['Logiciel de facturation Maroc', 'Devis, factures, TVA du mois, règlements et rapprochement bancaire.'],
    related: ['logiciel-gestion-commerciale-negoce.html', 'logiciel-gestion-stock-achats.html', 'logiciel-erp-maroc.html'],
    sections: [
      {
        id: 'factures', h2: 'Devis et facture au Maroc : le même fil', toc: 'Devis et factures',
        body: `<p>Pensé comme un logiciel de devis et facture en ligne et un logiciel de facturation avec bon de livraison, Mosaid transforme un devis accepté en commande, puis en bon de livraison et en facture, sans ressaisie. Les numéros se suivent sans trou, les avoirs restent liés à la facture d’origine et chaque document sort en PDF prêt à envoyer.</p>
<p>L’identifiant commun de l’entreprise (ICE), l’identifiant fiscal (IF), le registre du commerce (RC) et la patente que vous renseignez sont imprimés automatiquement sur chaque facture marocaine. Les mentions habituelles d’une facture au Maroc sont à confirmer avec votre comptable, selon votre activité et votre régime fiscal.</p>
<p>Cette application de facturation au Maroc s’utilise directement dans le navigateur de votre ordinateur ou de votre téléphone, pour une facturation en ligne au Maroc sans installation lourde ni sauvegarde manuelle.</p>`,
        image: fig('invoice', 'Une facture client numérotée (Données fictives).'),
      },
      {
        id: 'avoirs-acomptes', h2: 'Avoirs, acomptes, remises et facturation partielle', toc: 'Avoirs et acomptes',
        body: `<p>Dans le quotidien d’une PME marocaine, une vente ne se résume pas toujours à une seule facture payée comptant. Mosaid couvre les cas réels du négoce, des services et du BTP :</p>
<ul><li><strong>Factures d’acompte</strong> : disponibles. Depuis un bon de commande client, émettez une facture d’acompte en pourcentage ou en montant TTC ; les factures suivantes du même bon de commande déduisent automatiquement l’acompte validé ;</li><li><strong>Avoirs clients</strong> : corrigez une erreur de prix, appliquez une remise après facturation ou enregistrez un retour marchandise sans jamais supprimer la facture initiale ;</li><li><strong>Livraisons partielles</strong> : facturez uniquement ce qui a été livré, ou regroupez plusieurs bons de livraison sur une même facture mensuelle ;</li><li><strong>Remises et tarifs</strong> : appliquez des remises par ligne ou par document et conservez l’historique exact du prix net facturé à chaque client.</li></ul>`,
      },
      {
        id: 'tva', h2: 'TVA au Maroc : voir le mois avant de déclarer', toc: 'TVA',
        body: `<p>Les documents de vente proposent les taux de TVA courants au Maroc (20 %, 10 % et 0 %). Un résumé présente la TVA du mois, collectée et déductible, ventilée par source et par taux. Il sert à contrôler les montants et repérer une pièce manquante avant la clôture avec votre comptable.</p>
<p>Mosaid ne dépose pas la déclaration de TVA au Maroc : elle se fait sur les services en ligne de la Direction générale des impôts (SIMPL-TVA), par vous ou par votre comptable.</p>`,
      },
      {
        id: 'impayes', h2: 'Règlements, retards et relance de facture impayée', toc: 'Règlements',
        body: `<ul><li>règlements en espèces, par chèque, lettre de change (LCN) ou virement bancaire, avec suivi des paiements partiels ;</li><li>liste des factures en retard, balance par ancienneté et relevé par client pour préparer chaque relance de facture impayée ;</li><li>import du relevé bancaire en CSV ou Excel, puis rapprochement bancaire ligne par ligne ;</li><li>liste des factures fournisseurs qui dépassent les délais de paiement au Maroc (loi 69-21), à remettre à votre comptable.</li></ul>
<p>Par défaut, Mosaid prépare les relances des factures en retard et chacune part sur votre clic, avec les chiffres exacts sous les yeux. Si le gérant choisit l’envoi automatique par e-mail dans les paramètres, les relances partent seules aux étapes de retard qu’il fixe (en jours), avec la facture en PDF jointe s’il le souhaite. Pour le portefeuille de chèques et d’effets, voir la <a href="logiciel-cheques-lcn-maroc.html">gestion des chèques et LCN</a> et la <a href="logiciel-gestion-commerciale-negoce.html">gestion commerciale</a>.</p>`,
      },
      {
        id: 'comptabilite', h2: 'Comptabilité marocaine : ce que Mosaid prépare', toc: 'Comptabilité',
        body: `<p>Mosaid rassemble les pièces et les montants dont votre comptabilité a besoin : factures de vente et d’achat, avoirs, règlements, caisse, dépenses et résumé de TVA du mois. Vous évitez les classeurs incomplets et les échanges de dernière minute en fin de trimestre.</p>
<p>Les formules Pro et Marchés permettent de tenir la comptabilité générale selon le CGNC au Maroc. Votre comptable peut contrôler les écritures et vous accompagner pour les déclarations.</p>`,
      },
      {
        id: 'ressources', h2: 'Guides pratiques sur la facturation au Maroc', toc: 'Guides pratiques',
        body: `<p>Pour approfondir vos obligations et structurer votre cycle de vente, consultez nos dossiers dédiés :</p>
<ul><li><a href="articles/choisir-logiciel-facturation-maroc.html">Comment choisir un logiciel de facturation au Maroc pour une PME</a> ;</li><li><a href="articles/numerotation-factures-maroc.html">Numérotation des factures au Maroc : règles et erreurs à éviter</a> ;</li><li><a href="articles/mentions-facture-maroc.html">Les mentions habituelles d’une facture au Maroc (ICE, IF, RC)</a> ;</li><li><a href="articles/facture-acompte-maroc.html">Facture d’acompte au Maroc : émission, TVA et déduction sur le solde</a> ;</li><li><a href="articles/facture-proforma-devis-maroc.html">Facture proforma et devis au Maroc : différences et passage en facture</a> ;</li><li><a href="articles/passer-excel-logiciel-facturation.html">Quitter Excel pour un logiciel de facturation : méthode de migration</a> ;</li><li><a href="articles/facture-avoir-retour-client.html">Comment faire une facture d’avoir après un retour client</a> ;</li><li><a href="outils/calculateur-droit-de-timbre-maroc.html">Calculateur du taux de droit de timbre 0,25 % sur espèces (CGI 2026)</a> ;</li><li><a href="guides/facturation-electronique-maroc-2026-2027.html">Facturation électronique au Maroc 2026–2027 : guide DGI</a>.</li></ul>`,
      },
    ],
    faq: [
      ['Mosaid est-il un logiciel de comptabilité au Maroc avec le plan comptable marocain ?', 'Oui. Les formules Pro et Marchés incluent la comptabilité complète selon le CGNC et le plan comptable marocain. Basic couvre la facturation, les achats et le stock.'],
      ['Mosaid est-il relié à la facturation électronique au Maroc (DGI) ?', 'Non. Mosaid n’est pas relié à la facturation électronique de la DGI. Pour la réforme, suivez les annonces officielles et demandez à votre comptable ce qui concerne votre entreprise.'],
      ['Comment choisir le meilleur logiciel de facturation au Maroc ?', 'Vérifiez la numérotation des factures, vos identifiants imprimés (ICE, IF, RC), la gestion des avoirs, le suivi des règlements, la reprise de vos données et le prix complet. Essayez-le avec vos propres clients.'],
      ['Peut-on transformer un devis en bon de livraison puis en facture sans ressaisie ?', 'Oui. Un devis accepté devient une commande, puis un ou plusieurs bons de livraison et une facture, en conservant les articles, quantités, prix nets et taux de TVA.'],
      ['Comment gérer les impayés et les paiements partiels ?', 'Chaque règlement (espèces, chèque, LCN ou virement) s’impute sur une ou plusieurs factures. La balance par ancienneté et le relevé client montrent immédiatement ce qui reste dû.'],
    ],
  },
  {
    file: 'logiciel-gestion-stock-achats.html', lang: 'fr', updated, crumb: 'Achats et stock',
    alternates: { ar: 'ar-moushtarayat-makhzoun.html' },
    title: 'Logiciel de gestion de stock au Maroc et achats | Mosaid',
    description: 'Gestion de stock au Maroc : dépôts, transferts, inventaires, lots et dates de péremption, commandes fournisseurs, réceptions et factures d’achat.',
    h1: 'Logiciel de gestion de stock et d’achats au Maroc',
    lead: 'Sachez ce qui est disponible, dans quel dépôt, et ce qu’il faut commander avant la rupture.',
    card: ['Achats et stock', 'Dépôts, lots, inventaires, commandes et réceptions fournisseurs.'],
    related: ['logiciel-gestion-commerciale-negoce.html', 'logiciel-gestion-production-atelier.html', 'comptabilite-facturation-maroc.html'],
    sections: [
      {
        id: 'stock', h2: 'Gestion de stock : dépôts, mouvements et inventaires', toc: 'Stock',
        body: `<p>Chaque entrée, sortie et transfert laisse une ligne dans l’historique. Vous consultez la quantité par article et par dépôt, fixez un stock minimum et lancez un inventaire quand les rayons et l’écran ne s’accordent plus. La valeur du stock se lit dans le même module.</p>`,
        image: fig('stock', 'La liste des articles en stock (Données fictives).'),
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
      ['Combien coûte ce logiciel de gestion de stock ?', 'Le stock et les achats sont inclus dès la formule Basic, à 299 DH hors taxes par mois, avec un essai gratuit de 7 jours.'],
    ],
  },
  {
    file: 'logiciel-gestion-commerciale-negoce.html', lang: 'fr', updated: '2026-12-06', crumb: 'Ventes et négoce',
    alternates: { ar: 'ar-mabiate-tijara.html' },
    title: 'Logiciel de gestion commerciale au Maroc, négoce | Mosaid',
    description: 'Gestion commerciale au Maroc pour PME et grossistes : devis, bons de livraison, factures, tarifs, plafonds de crédit, chèques et LCN, retours et CRM.',
    h1: 'Ventes et gestion commerciale pour le négoce au Maroc',
    lead: 'Du devis à l’encaissement : appliquez le bon tarif, contrôlez le crédit avant de livrer et suivez vos factures et règlements.',
    card: ['Ventes et gestion commerciale', 'Devis, factures, tarifs de gros, crédit client, retours et CRM.'],
    related: ['logiciel-cheques-lcn-maroc.html', 'logiciel-gestion-stock-achats.html', 'comptabilite-facturation-maroc.html'],
    sections: [
      {
        id: 'tarifs-clients', h2: 'Tarifs de gros, demi-gros et détail', toc: 'Tarifs',
        body: `<p>Un logiciel pour grossiste ou un logiciel de négoce doit retrouver le bon prix sans consulter un cahier. Pour la gestion commerciale au Maroc et la gestion d’entreprise au Maroc au quotidien, Mosaid gère des listes de prix, des prix par quantité, des prix propres à un client et des limites de remise.</p>`,
      },
      {
        id: 'credit', h2: 'Plafond de crédit client et commandes bloquées', toc: 'Crédit',
        body: `<p>Fixez pour chaque client un plafond de crédit et un retard maximum. Quand la limite est dépassée, la commande attend la décision d’une personne autorisée. Les commerciaux ne voient que leurs clients.</p>`,
      },
      {
        id: 'cheques', h2: 'Chèques et LCN au Maroc : le portefeuille à déposer', toc: 'Chèques et LCN',
        body: `<p>La lettre de change au Maroc, appelée LCN dans sa forme normalisée, et le chèque portent une grande partie des règlements entre entreprises. Le portefeuille de chèques et d’effets indique ce qui reste à déposer, prépare le bordereau de remise et garde la trace des impayés. Voir la page dédiée <a href="logiciel-cheques-lcn-maroc.html">Chèques et LCN</a>.</p>
<p>Ce portefeuille fait partie des formules Pro et Marchés. Mosaid ne se connecte pas à votre banque.</p>`,
      },
      {
        id: 'ventes', h2: 'Devis, livraisons, retours et CRM', toc: 'Ventes et CRM',
        body: `<p>Mosaid réunit votre logiciel de devis et votre logiciel de bon de livraison dans la même chaîne commerciale :</p>
<ul><li>devis, commandes, bons de livraison, factures numérotées et avoirs en dirhams ;</li><li>suivi des impayés, balance par ancienneté et relevés clients ;</li><li>retours clients rattachés à la livraison ;</li><li>un CRM simple pour suivre les opportunités jusqu’à la commande ;</li><li>lots et dates de péremption, utiles à un grossiste en agroalimentaire.</li></ul>
<p>Mosaid ne calcule pas les tournées de livraison : la zone et la note de visite d’un client se saisissent sur sa fiche.</p>`,
      },
    ],
    faq: [
      ['Quel est le prix d’un logiciel de gestion commerciale au Maroc avec Mosaid ?', 'La vente, les achats et le stock démarrent à 299 DH hors taxes par mois. Les fonctions de négoce (listes de prix, crédit, chèques et LCN, commerciaux) et le CRM sont dans la formule Pro à 799 DH.'],
      ['Mosaid fonctionne-t-il sur téléphone ?', 'Oui. C’est un logiciel de gestion commerciale cloud au Maroc qui s’ouvre dans le navigateur du téléphone, avec une connexion internet.'],
      ['Peut-on reprendre ses clients et ses articles ?', 'Oui, depuis Excel ou CSV, avec les factures encore ouvertes et les règles de prix.'],
    ],
  },
  {
    file: 'logiciel-btp-suivi-chantier.html', lang: 'fr', updated: '2026-12-06', crumb: 'Chantiers et BTP',
    alternates: { ar: 'ar-awrach-btp.html' },
    title: 'Logiciel BTP au Maroc : suivi de chantier et pointage | Mosaid',
    description: 'Logiciel de suivi de chantier au Maroc : pointage des ouvriers sur téléphone, demandes de matériaux, stock de chantier et situations de travaux.',
    h1: 'Logiciel BTP au Maroc : suivi de chantier, pointage et situations',
    lead: 'Reliez le terrain au bureau : qui était présent, quels matériaux sont arrivés et ce qui reste à facturer.',
    card: ['Chantiers et BTP', 'Pointage sur téléphone, matériaux, stock de chantier et situations.'],
    related: ['logiciel-marches-publics-maroc.html', 'logiciel-paie-maroc.html', 'logiciel-gestion-stock-achats.html'],
    sections: [
      {
        id: 'pointage', h2: 'Pointage des ouvriers sur chantier', toc: 'Pointage',
        body: `<p>L’application de pointage chantier remplace la fiche de pointage des ouvriers : le chef de chantier fait l’appel sur son téléphone, avec la photo de chaque ouvrier, puis signe avec son code PIN. Il peut ajouter un journalier sur place. Le bureau valide la feuille.</p>
<p>Mosaid compte les journées pour votre pointage du personnel de chantier et ne fait pas de reconnaissance faciale. Les bulletins de salaire sont préparés dans le module <a href="logiciel-paie-maroc.html">Paie</a>, inclus dans les formules Pro et Marchés.</p>`,
        image: fig('site', 'L’appel du jour depuis un téléphone (Données fictives).'),
      },
      {
        id: 'suivi', h2: 'Suivi de chantier : matériaux et stock', toc: 'Matériaux',
        body: `<p>Un logiciel BTP de suivi de chantier doit relier ce qui se passe sur place à ce que le bureau commande et facture.</p>
<ul><li>un dossier par chantier, découpé en lots ;</li><li>des demandes de matériaux envoyées depuis le terrain ;</li><li>un stock de chantier distinct du dépôt, avec les transferts ;</li><li>des projets et des feuilles de temps pour la gestion de projet BTP.</li></ul>`,
      },
      {
        id: 'situations', h2: 'Situation de travaux BTP et facturation', toc: 'Situations',
        body: `<p>La situation de travaux constate l’avancement et sert à la facture. Utilisé comme logiciel de devis et facture BTP et logiciel de devis et facture bâtiment, Mosaid couvre les devis et factures dans toutes les formules. Dans la formule Marchés, les contrats gèrent les attachements de travaux, les situations et décomptes, l’avance et la retenue de garantie, pour un client public comme pour un client privé. Les montants suivent les conditions que vous saisissez : relisez-les avec le contrat.</p>`,
      },
      {
        id: 'formules', h2: 'Quelle formule pour une entreprise de BTP ?', toc: 'Formules',
        body: `<p>La formule <strong>Pro</strong> (799 DH HT par mois) couvre les chantiers, le stock de chantier, le pointage, la paie et les devis et factures. La formule <strong>Marchés</strong> (1 600 DH HT) ajoute les appels d’offres, les contrats et les décomptes. Voir les <a href="tarifs.html">tarifs</a> et la page <a href="logiciel-marches-publics-maroc.html">marchés publics</a>.</p>
<p>Mosaid ne gère pas aujourd’hui les engins, le carburant ni les métrés.</p>`,
      },
    ],
    faq: [
      ['Mosaid est-il un ERP BTP au Maroc ?', 'Il réunit devis, achats, stock, chantiers, pointage, paie et, selon la formule, marchés publics. C’est un ERP BTP au Maroc destiné aux petites et moyennes entreprises ; il ne couvre ni les engins ni les études de métré.'],
      ['Le logiciel de pointage de chantier demande-t-il un appareil spécial ?', 'Non. Un téléphone avec un navigateur et une connexion internet suffit.'],
      ['Les devis et factures servent-ils aussi aux petits chantiers privés ?', 'Oui, comme logiciel BTP de devis et facture. Les devis et factures sont inclus dans toutes les formules ; le suivi des chantiers est dans les formules Pro et Marchés.'],
    ],
  },
  {
    file: 'logiciel-gestion-production-atelier.html', lang: 'fr', updated, crumb: 'Fabrication et atelier',
    extraCss: ['outils.css'],
    alternates: { ar: 'ar-tasnii-warcha.html' },
    title: 'Logiciel GPAO Maroc : gestion de production atelier',
    description: 'Logiciel de gestion de production pour atelier au Maroc : ordres de fabrication, poste d’atelier, stock et coût de revient en DH. Dès 799 DH HT par mois.',
    h1: 'Logiciel de gestion de production pour ateliers et petites usines au Maroc',
    lead: 'Lancez un ordre de fabrication, laissez l’atelier pointer ses étapes et ses matières sur un téléphone, puis lisez ce que la commande a vraiment coûté, en dirhams.',
    card: ['Fabrication et atelier', 'Ordres de fabrication, poste d’atelier, matières et coût de revient.'],
    related: ['logiciel-gestion-stock-achats.html', 'logiciel-erp-maroc.html', 'articles/cout-de-revient-atelier.html'],
    sections: [
      {
        id: 'produits', h2: 'Produits fabriqués et étapes de travail', toc: 'Produits et étapes',
        body: `<p>Un logiciel GPAO Maroc de grande usine demande des mois de paramétrage. Pour la gestion de production Maroc d’un atelier, le point de départ est plus simple : la liste de ce que vous fabriquez et, pour chaque produit, ses étapes dans l’ordre (par exemple découpe, soudure, finition). Chaque étape a un nom et une photo, parce que l’écran de l’atelier montre des images plutôt que des mots.</p>
<p>Chaque produit fabriqué peut être relié à un article de stock : à la clôture d’un ordre, la quantité produite entre dans ce stock. Une étape que vous retirez n’est jamais supprimée : elle est désactivée et ses minutes déjà enregistrées restent.</p>`,
      },
      {
        id: 'matieres', h2: 'Matières : pas de nomenclature figée, des consommations réelles', toc: 'Matières',
        body: `<p>Mosaid n’a pas de table de nomenclature (BOM) : vous ne décrivez pas à l’avance « 1 porte = tant de kilos de profilé ». Les matières d’un ordre sont les lignes réellement consommées. L’atelier propose une ligne depuis le téléphone (l’article, la quantité sur un pavé numérique, « utilisé » ou « retourné au stock »). Le bureau la valide dans l’écran « Consommations à valider », en corrigeant la quantité si besoin, ou la rejette. Il peut aussi saisir lui-même une ligne, validée tout de suite.</p>
<p>Seule la validation fait sortir la matière du stock, valorisée au coût moyen pondéré. Une ligne validée peut être annulée avec un motif. Pour les articles suivis par lot, vous choisissez le lot dont la matière est sortie.</p>
<p>L’avantage est que le coût reflète ce qui a été consommé, chutes comprises. Le revers est qu’il n’y a pas de calcul automatique des besoins en matière avant le lancement : voir plus bas « Ce que Mosaid ne fait pas ».</p>`,
      },
      {
        id: 'ordres', h2: 'Ordres de fabrication pour une PME', toc: 'Ordres de fabrication',
        body: `<p>Un ordre de fabrication PME se crée en quelques champs : le produit, la quantité, le dépôt où l’atelier prend ses matières et, si besoin, le projet ou chantier concerné. Les ordres s’affichent en liste ou en tableau par état :</p>
<ul><li><strong>en cours</strong> : l’atelier travaille dessus ;</li><li><strong>fait</strong> : l’ordre est clôturé, la quantité réellement produite entre en stock ;</li><li><strong>annulé</strong> : l’ordre lancé par erreur est annulé avec un motif, tant qu’aucune matière n’a été validée dessus (sinon, annulez d’abord la ligne).</li></ul>
<p>Un ordre peut être marqué « anormal », puis l’anomalie levée. L’écran « Atelier en direct » montre les ordres ouverts, les étapes dans l’ordre et qui travaille sur quelle étape en ce moment. L’écran de vue d’ensemble d’un ordre donne les minutes par étape et par employé.</p>`,
      },
      {
        id: 'poste', h2: 'Un poste d’atelier à gros boutons et photos', toc: 'Poste d’atelier',
        body: `<p>Sur un téléphone ou une tablette partagés à l’atelier, chacun touche son visage, puis voit son travail : les ordres ouverts, leurs étapes (à faire, en cours, terminée) et de gros boutons avec une icône et un mot court : commencer, pause, reprendre, terminé. Pour la matière, l’ouvrier cherche l’article par sa photo, tape la quantité et envoie.</p>
<p>Cet écran ne montre aucun prix, aucun coût et aucune quantité en stock. Après une minute sans toucher l’écran, il revient au choix du visage, pour qu’un autre puisse prendre le téléphone. Si une étape a déjà été pointée sur un autre téléphone, l’écran le dit au lieu de l’enregistrer deux fois. Mosaid enregistre le début et la fin des étapes, pas un compte de pièces par étape.</p>`,
      },
      {
        id: 'stock', h2: 'Sortie de matières, rebut et produits finis', toc: 'Stock et rebut',
        body: `<p>Le stock suit le travail sans ressaisie. La matière sort à la validation des consommations. Le produit fini entre en stock à la clôture de l’ordre, dans le dépôt choisi par défaut ou un autre. Pour un produit suivi par lot, la clôture demande le numéro de lot et, si vous en avez besoin, la date de péremption.</p>
<p>Le rebut a son propre écran : une mise au rebut sort la quantité du stock utilisable et exige un motif. Les chutes et pièces ratées ne restent donc pas dans vos quantités disponibles.</p>`,
      },
      {
        id: 'cout', h2: 'Coût de revient atelier : calcul du prix de revient de fabrication', toc: 'Coût de revient',
        body: `<p>Le coût de revient d’atelier d’un ordre clôturé est la somme de deux choses :</p>
<ul><li>les <strong>matières</strong> validées sur l’ordre, au coût moyen pondéré du stock, moins celles retournées au stock ;</li><li>la <strong>main-d’œuvre</strong> : les minutes pointées par chaque employé sur chaque étape, multipliées par son coût horaire, que vous saisissez dans sa fiche. Le coût horaire est copié au moment du pointage : changer un salaire plus tard ne réécrit pas les ordres passés.</li></ul>
<p>Les minutes sont figées à la clôture. Si un employé travaille sur deux ordres en même temps, son temps est partagé à parts égales entre eux. Le coût de revient n’inclut pas de frais généraux : loyer, électricité et amortissement des machines restent à ajouter par vous dans votre prix de vente. Les montants de main-d’œuvre et la valeur du produit fini ne sont visibles que par les personnes qui ont le droit de voir les coûts.</p>
<p>Si vous clôturez un ordre sans aucune matière ni minute enregistrée, Mosaid refuse de stocker le produit à 0 DH. Il vous demande de saisir le coût total, qui est marqué comme saisi à la main. Pour aller plus loin, lisez l’article <a href="articles/cout-de-revient-atelier.html">Calculer le coût de revient d’un atelier</a>.</p>`,
      },
      {
        id: 'exemple', h2: 'Exemple chiffré : 10 portes métalliques', toc: 'Exemple en DH',
        body: `<p>Voici un ordre de fabrication de 10 portes métalliques, avec des <strong>chiffres inventés</strong> pour l’exemple.</p>
<table><thead><tr><th scope="col">Poste</th><th scope="col">Calcul</th><th scope="col">Montant</th></tr></thead><tbody><tr><th scope="row">Profilés acier</th><td>180 kg à 12 DH</td><td>2 160 DH</td></tr><tr><th scope="row">Tôle</th><td>60 kg à 10 DH</td><td>600 DH</td></tr><tr><th scope="row">Serrures et quincaillerie</th><td>10 à 85 DH</td><td>850 DH</td></tr><tr><th scope="row">Peinture</th><td>4 pots à 120 DH</td><td>480 DH</td></tr><tr><th scope="row">Total matières</th><td></td><td>4 090 DH</td></tr><tr><th scope="row">Découpe</th><td>6 h à 40 DH</td><td>240 DH</td></tr><tr><th scope="row">Soudure</th><td>14 h à 55 DH</td><td>770 DH</td></tr><tr><th scope="row">Finition</th><td>8 h à 45 DH</td><td>360 DH</td></tr><tr><th scope="row">Total main-d’œuvre</th><td>28 h</td><td>1 370 DH</td></tr><tr><th scope="row">Coût de revient de l’ordre</th><td></td><td>5 460 DH</td></tr></tbody></table>
<p>À la clôture, les 10 portes entrent en stock pour 5 460 DH, soit 546 DH l’unité. Le devis était à 780 DH HT la porte, soit 7 800 DH HT. Il reste 2 340 DH avant frais généraux, environ 30 % du prix de vente. Si le coût réel de l’ordre suivant monte à 650 DH la porte, vous le voyez avant de refaire le même devis. Pour le calcul de la marge, voir l’article <a href="articles/calcul-marge-commerciale.html">Calcul de la marge commerciale</a>.</p>`,
      },
      {
        id: 'metiers-atelier', h2: 'Quels ateliers peuvent l’utiliser ?', toc: 'Métiers',
        body: `<p>Le besoin est le même dans beaucoup de petites unités de production : des étapes à suivre, des matières à sortir du stock et un coût à connaître. Comme logiciel gestion atelier et ERP de petite usine au Maroc, Mosaid sert pour :</p>
<ul><li><strong>menuiserie aluminium et bois</strong> : devis, profilés et vitrages en stock, étapes de coupe, d’assemblage et de pose ;</li><li><strong>métallerie et ferronnerie</strong> : portes, grilles et structures, avec le suivi des heures de soudure et de finition ;</li><li><strong>enseignes et impression</strong> : support, impression, découpe, pose, avec les consommables sortis du stock ;</li><li><strong>emballage</strong> : cartons, films et étiquettes en stock, ordres de série courte ;</li><li><strong>petite agroalimentaire</strong> : matières suivies par lot et produit fini enregistré avec son lot et sa date de péremption.</li></ul>
<p>Ce sont des exemples de métiers, pas des références clients. Essayez avec un de vos produits réels pendant les 7 jours d’essai.</p>`,
      },
      {
        id: 'liens', h2: 'Relié aux achats, à la facturation, aux LCN et à la paie', toc: 'Reliée au reste',
        body: `<p>La fabrication n’est pas un îlot. Les matières viennent de vos <a href="logiciel-gestion-stock-achats.html">achats et de votre stock</a> : une réception fournisseur alimente le stock que l’atelier consomme. Le devis accepté et la <a href="comptabilite-facturation-maroc.html">facture du client</a> restent dans la même base que l’ordre. Les chèques et les LCN reçus en règlement se suivent dans le <a href="logiciel-cheques-lcn-maroc.html">portefeuille de chèques et LCN</a>. La <a href="logiciel-paie-maroc.html">paie</a> est un module distinct de la même formule.</p>
<p>Ces modules partagent les mêmes articles, clients et fournisseurs. Pour choisir l’ensemble, lisez aussi <a href="articles/choisir-erp-pme.html">Comment choisir un ERP pour une PME</a> et <a href="articles/planifier-ordres-fabrication-atelier.html">Planifier les ordres de fabrication d’un atelier</a>.</p>`,
      },
      {
        id: 'limites', h2: 'Ce que Mosaid ne fait pas', toc: 'Limites',
        body: `<p>Soyons clairs avant que vous testiez. Mosaid ne fait ni dessin ni DAO/CAO : il ne dessine pas vos ouvrages et n’optimise pas les découpes. Il ne pilote pas de machine à commande numérique. Il ne fait ni planification de capacité, ni calcul des besoins en matière (MRP), ni maintenance des machines, ni compte de pièces par étape. Il n’y a pas de nomenclature : un produit fabriqué n’est pas une recette qui calcule à l’avance les matières d’un ordre. Les frais généraux ne sont pas répartis automatiquement.</p>
<p>Les formules Pro et Marchés incluent la comptabilité CGNC. Mosaid n’est pas relié à la facturation électronique de la DGI. Ce n’est pas un logiciel de gestion de production industrielle. Si vous avez besoin d’une GPAO complète, d’une planification fine ou d’un pilotage de machines, il vous faudra un autre outil.</p>`,
      },
    ],
    faq: [
      ['Mosaid est-il un logiciel GPAO complet ?', 'Non. C’est un outil de gestion de production pour atelier et petite usine : produits et étapes, ordres de fabrication, matières consommées, stock, rebut et coût de revient. Il ne planifie pas la capacité, ne calcule pas les besoins en matière et ne gère pas de nomenclature.'],
      ['Faut-il saisir une nomenclature (BOM) pour chaque produit ?', 'Non, et il n’y en a pas dans Mosaid. Les matières d’un ordre sont les lignes consommées, proposées par l’atelier puis validées par le bureau. Le coût est celui de ce qui a vraiment été utilisé.'],
      ['Quelle formule faut-il pour la fabrication ?', 'La fabrication est incluse dans Pro, à 799 DH HT par mois pour 3 à 8 utilisateurs, et dans Marchés, à 1 600 DH HT par mois pour un nombre illimité d’utilisateurs.'],
      ['Comment le coût de revient d’un ordre est-il calculé ?', 'À la clôture : les matières validées au coût moyen pondéré, moins les retours, plus les minutes pointées de chaque employé multipliées par son coût horaire. Il n’y a pas de frais généraux, que vous ajoutez à votre prix de vente.'],
      ['Mes ouvriers doivent-ils savoir lire ?', 'L’écran de l’atelier utilise des visages, des photos d’articles et d’étapes, de gros boutons avec une icône et un mot court. Il ne montre ni prix ni coût.'],
      ['Est-ce un logiciel menuiserie aluminium avec dessin en 3D ?', 'Non. Comme logiciel de menuiserie, Mosaid gère les devis, les matières, la fabrication et la facturation. Il ne dessine pas les ouvrages et n’optimise pas les découpes, y compris en menuiserie aluminium.'],
      ['Peut-on importer les articles existants ?', 'Oui, depuis Excel ou CSV, avec le stock de départ. Les ordres de fabrication déjà passés ne s’importent pas.'],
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
<ul><li><strong>Disponible : Mosaid IA</strong>, l’assistant intégré à Mosaid, dans les formules Basic, Pro et Marchés. Le propriétaire ou un administrateur l’active dans Paramètres (« Écrire à Mosaid IA »). Le propriétaire et les administrateurs lui écrivent en français, en arabe ou en darija. Il répond aux questions sur les chiffres de l’entreprise (factures, paiements, stock, clients, fournisseurs) à partir des données que la personne a le droit de voir, et donne le lien vers l’écran concerné. Chaque question utilise des Crédits IA du forfait.</li><li><strong>Disponible, à activer</strong> : parler à Mosaid IA à voix haute. Chaque personne donne son accord avant de l’utiliser.</li><li><strong>Disponible</strong> : dans le calculateur de devis, Mosaid IA propose un modèle et des lignes à partir de votre description ; vous acceptez ou refusez chaque ligne.</li><li><strong>Disponible</strong> : la photo ou le PDF se joint à une facture fournisseur saisie à la main ; la boîte de réception conserve les pièces envoyées.</li><li><strong>En pilote, à la demande</strong> : un avis de l’IA sur un dossier d’appel d’offres, dans la formule Marchés.</li><li><strong>Pas activé par défaut</strong> : la lecture automatique des factures et des bons de livraison. Demandez-nous où elle en est pour votre entreprise.</li><li><strong>Connecteurs Claude et ChatGPT</strong> : prêts de notre côté. Ils suivent les droits de la personne connectée, ne peuvent rien valider ni payer d’eux-mêmes, et chaque liaison se confirme avec le code PIN de la personne. Les brouillons sont une option séparée, désactivée par défaut. La paie et les salaires restent hors de leur portée. L’option « Connecteurs IA autorisés » est désactivée par défaut ; son activation par le propriétaire est en cours d’ouverture dans l’application.</li></ul>
<p>Mosaid IA ne crée, ne modifie, ne valide et ne paie rien de lui-même : ce qu’il prépare est une proposition qu’une personne accepte ou refuse. La paie et les salaires restent hors de sa portée. Dans tous les cas, une personne relit et valide avant qu’un document, un paiement ou un mouvement de stock soit validé.</p>`,
      },
    ],
    faq: [
      ['Existe-t-il un assistant IA pour PME dans Mosaid ?', 'Oui : Mosaid IA, inclus dans les formules Basic, Pro et Marchés, que le propriétaire ou un administrateur active dans Paramètres. Le propriétaire et les administrateurs lui posent leurs questions par écrit, en français, en arabe ou en darija, sur les factures, les paiements, le stock, les clients et les fournisseurs ; il répond à partir des données que la personne a le droit de voir. Il ne modifie rien de lui-même : ce qu’il prépare est une proposition qu’une personne accepte. La paie et les salaires restent hors de sa portée.'],
      ['Un assistant IA de comptabilité peut-il remplacer le comptable ?', 'Non. L’IA appliquée à la comptabilité peut aider à saisir ou à classer, mais le contrôle, les déclarations et la responsabilité restent humains.'],
      ['Comment choisir une solution IA pour PME ?', 'Partez d’une tâche précise et mesurable, essayez sur vos propres documents, comptez les erreurs et vérifiez le traitement des données avant de généraliser.'],
    ],
  },
  {
    file: 'securite-donnees.html', lang: 'fr', updated: '2026-11-28', crumb: 'Sécurité et données',
    alternates: { ar: 'ar-amn-al-bayanat.html' },
    title: 'Sécurité des données ERP au Maroc : PIN et rôles | Mosaid',
    description: 'Sécurité des données dans Mosaid : code PIN à 6 chiffres, rôles par utilisateur, journal de validation, sauvegardes nocturnes et transparence sur l’IA.',
    h1: 'Sécurité et données dans votre ERP : contrôles, rôles et transparence',
    lead: 'Des contrôles simples avant chaque validation, des droits adaptés à chaque poste et des réponses directes sur le traitement de vos données.',
    card: ['Sécurité et données', 'Code PIN à 6 chiffres, rôles, sauvegardes nocturnes et transparence sur les données.'],
    related: ['articles/ia-pme-donnees-personnelles.html', 'articles/choisir-erp-pme.html', 'articles/pointage-ouvriers-chantier.html'],
    sections: [
      {
        id: 'pin', h2: 'Code PIN à 6 chiffres et journal de validation', toc: 'Code PIN et journal',
        body: `<p>Dans un outil de gestion utilisé par plusieurs personnes, la sécurité des données ERP commence par des règles claires sur qui valide quoi. Dans Mosaid, les opérations sensibles — comme confirmer une facture, enregistrer un paiement, débloquer une commande au-dessus du plafond de crédit ou signer l’appel du jour sur un chantier — demandent un code PIN à 6 chiffres.</p>
<p>Ce code PIN de validation de paiement et d’opérations sensibles laisse une trace dans le journal de validation : vous retrouvez quelle personne a confirmé l’opération et à quel moment. Les factures validées reçoivent une numérotation continue, sans trou, et ne se modifient pas silencieusement ; une correction passe par un avoir lié à la facture d’origine.</p>`,
      },
      {
        id: 'roles', h2: 'Droits d’accès par rôle et appareils partagés', toc: 'Rôles et accès',
        body: `<p>Chaque membre de l’équipe n’accède qu’aux écrans et actions prévus pour son poste grâce aux droits d’accès par rôle :</p>
<ul><li>un commercial ne voit que ses propres clients ;</li><li>les prix d’achat, les marges et la valeur du stock peuvent rester réservés aux personnes autorisées ;</li><li>votre comptable peut consulter les factures, les règlements et le résumé de TVA du mois sans modifier vos saisies ;</li><li>les modifications des informations juridiques d’une fiche (raison sociale, ICE) passent par un contrôle avant validation.</li></ul>
<p>Sur un téléphone ou une tablette partagés à l’atelier ou sur chantier, chacun choisit sa photo puis saisit son code PIN personnel. Avant de confirmer une facture fournisseur, vous joignez la pièce originale (photo ou PDF) pour vérifier les montants ; aucun mouvement de stock ni aucun paiement ne part sans confirmation humaine.</p>`,
      },
      {
        id: 'sauvegardes', h2: 'Isolement, sauvegardes nocturnes et essai', toc: 'Sauvegardes et essai',
        body: `<p>Chaque entreprise travaille dans un espace séparé : les données d’une société ne sont jamais visibles par une autre. La sauvegarde des données d’entreprise est effectuée chaque nuit.</p>
<p>Mosaid s’utilise dans le navigateur, sur ordinateur comme sur téléphone, sans application à installer et sans copies dispersées sur des clés USB ou des fichiers personnels. Sur la <a href="./">page d’accueil</a> et l’ensemble du site public mosaid.ma, nous ne déposons aucun cookie de mesure sans votre accord. Si vous créez votre compte avec « Créer mon compte », vos nom, e-mail et téléphone servent uniquement à ouvrir votre essai, et une inscription non confirmée est supprimée automatiquement après 7 jours (ou plus tôt sur simple demande à contact@mosaid.ma). Le détail est dans les <a href="legal.html#confidentialite">mentions légales</a>.</p>
<p>L’essai de 7 jours inclut 200 Crédits IA, sans carte bancaire. Sans abonnement, le compte passe ensuite en lecture seule pendant trente jours, puis l’accès est verrouillé. Les formules et conditions figurent sur la <a href="tarifs.html">page des tarifs</a>.</p>`,
      },
      {
        id: 'transparence', h2: 'Transparence sur l’hébergement et l’IA', toc: 'Transparence',
        body: `<p>Nous préférons écrire clairement ce qui est vrai aujourd’hui, sans promesse exagérée :</p>
<ul><li><strong>Localisation et fonctions IA</strong> : nous n’affirmons pas que les données restent uniquement au Maroc. Certaines fonctions en pilote ou à la demande (comme la lecture de documents par IA ou des traitements externes) font appel à des prestataires situés hors du Maroc. La lecture automatique des factures n’est pas activée par défaut, et les aides IA des marchés publics s’activent uniquement en pilote sur demande.</li></ul>
<p>Pour le détail des fonctions IA disponibles ou en pilote, consultez <a href="ia-pour-les-entreprises.html">IA pour les entreprises</a>, et pour la reprise de vos fichiers, la page <a href="connecteurs.html">imports et connecteurs</a>.</p>`,
      },
    ],
    faq: [
      ['Qui peut valider un paiement ou une facture dans Mosaid ?', 'Seules les personnes disposant du rôle autorisé peuvent valider une opération sensible, après saisie de leur code PIN à 6 chiffres. Chaque validation est enregistrée avec le nom de l’utilisateur et l’horodatage.'],
      ['Les factures sont-elles lues automatiquement par l’IA par défaut ?', 'Non. La lecture automatique des factures fournisseurs et bons de livraison par l’IA est en pilote et n’est pas activée par défaut. Par défaut, vous saisissez la facture à la main et joignez la photo ou le PDF pour vérification.'],
      ['Que deviennent nos données à la fin des 7 jours d’essai ?', 'Sans abonnement, le compte passe en lecture seule pendant trente jours. L’accès est ensuite verrouillé et les données sont conservées.'],
    ],
  },
  {
    file: 'connecteurs.html', lang: 'fr', updated: '2026-11-28', crumb: 'Imports et connecteurs',
    alternates: { ar: 'ar-rabt.html' },
    title: 'Import Excel, Odoo et relevé bancaire dans l’ERP | Mosaid',
    description: 'Import guidé Excel et CSV, reprise d’export Odoo, relevé bancaire et pièces PDF dans Mosaid : ce qui fonctionne aujourd’hui et les limites actuelles.',
    h1: 'Importer vos fichiers Excel, Odoo et relevés bancaires dans Mosaid',
    lead: 'Gardez vos fichiers de départ pour démarrer vite : reprise guidée depuis Excel, CSV ou un export Odoo, import du relevé bancaire et pièces PDF, sans liaison cachée.',
    card: ['Imports et connecteurs', 'Import Excel, CSV, export Odoo, relevé bancaire et limites actuelles.'],
    related: ['comparatifs/alternative-odoo-maroc.html', 'articles/passer-excel-erp.html', 'articles/choisir-erp-pme.html'],
    sections: [
      {
        id: 'excel-csv', h2: 'Import guidé Excel et CSV pour démarrer proprement', toc: 'Import Excel et CSV',
        body: `<p>Changer d’outil ne veut pas dire tout ressaisir à la main. Mosaid intègre un import guidé Excel et un import CSV des clients, articles, fournisseurs, salariés, quantités de stock de départ, factures encore ouvertes, règles de prix et bordereaux des prix pour les marchés publics.</p>
<p>Chaque fichier est contrôlé ligne par ligne avant validation (dans la limite de 20 000 lignes) et une liste des rejets signale les erreurs à corriger dans votre classeur source. Cet import est inclus dans toutes les formules. Consultez la <a href="tarifs.html">page des tarifs</a> et notre guide pour <a href="articles/passer-excel-erp.html">passer d’Excel à un ERP</a>.</p>`,
      },
      {
        id: 'odoo', h2: 'Reprise depuis un export Odoo', toc: 'Export Odoo',
        body: `<p>Si votre entreprise travaille aujourd’hui sur Odoo ou sur des feuilles de calcul exportées d’un autre outil, la reprise d’export Odoo fonctionne avec le même contrôle avant validation : vous exportez vos clients, vos fournisseurs, votre catalogue d’articles et vos factures clients encore ouvertes, puis vous les importez dans Mosaid.</p>
<p>Il s’agit d’une reprise par fichier pour basculer proprement, et non d’une synchronisation permanente entre deux logiciels. Avant la bascule, comparez le nombre de fiches et les totaux de créances avec votre ancien fichier pour repartir sur des chiffres justes. Pour comparer les deux logiciels, lisez <a href="comparatifs/alternative-odoo-maroc.html">Alternative à Odoo au Maroc</a>. Vous retrouvez la vue d’ensemble du produit sur la <a href="./">page d’accueil</a>.</p>`,
      },
      {
        id: 'banque-pieces', h2: 'Import du relevé bancaire, PDF et boîte de réception', toc: 'Relevé bancaire et PDF',
        body: `<p>Pour contrôler vos encaissements et vos décaissements, Mosaid propose l’import du relevé bancaire au format CSV ou Excel, suivi du rapprochement bancaire avec les règlements enregistrés. Mosaid ne se connecte pas directement à votre banque : vous déposez le relevé exporté depuis votre espace bancaire.</p>
<ul><li><strong>Boîte de réception et pièces jointes</strong> : rassemblez les photos et PDF des factures fournisseurs et bons de livraison, puis joignez la pièce originale à la facture saisie pour vérifier les montants.</li><li><strong>Sorties PDF</strong> : devis, bons de commande, bons de livraison, factures, avoirs et bordereaux des prix sortent en PDF (intitulés en français).</li><li><strong>Douchette code-barres</strong> : les codes-barres des articles se saisissent avec une douchette classique ; la lecture par l’appareil photo du téléphone n’est pas proposée.</li></ul>
<p>Pour le détail de la facturation, de la TVA du mois et des impayés, consultez <a href="comptabilite-facturation-maroc.html">facturation et comptabilité</a>.</p>`,
      },
      {
        id: 'connecteurs-ia', h2: 'Connecteurs IA : Claude et ChatGPT', toc: 'Claude et ChatGPT',
        body: `<p>Les connecteurs Claude et ChatGPT sont prêts de notre côté. Ils suivent les droits de la personne connectée, ne peuvent rien valider ni payer d’eux-mêmes, et chaque liaison se confirme avec le code PIN de la personne. Les brouillons sont une option séparée, désactivée par défaut. La paie et les salaires restent hors de leur portée. L’option « Connecteurs IA autorisés » est désactivée par défaut ; son activation par le propriétaire est en cours d’ouverture dans l’application. Une fois l’option activée, la désactiver arrête toutes les connexions de l’entreprise.</p>
<p>Pour l’assistant intégré à Mosaid, Mosaid IA, lisez <a href="ia-pour-les-entreprises.html">IA pour les entreprises</a>.</p>`,
      },
      {
        id: 'limites', h2: 'Connecteurs ERP : ce qui n’est pas relié aujourd’hui', toc: 'Limites actuelles',
        body: `<p>Beaucoup d’entreprises demandent quels connecteurs ERP fonctionnent en direct. Voici, point par point, ce que Mosaid ne relie pas aujourd’hui :</p>
<ul><li><strong>Banque en direct</strong> : aucune connexion bancaire directe ; le rapprochement se fait par import de fichier CSV ou Excel.</li><li><strong>WhatsApp</strong> : pas d’intégration WhatsApp aujourd’hui.</li><li><strong>DGI et portail des marchés publics</strong> : pas de télédéclaration de TVA, pas de facturation électronique reliée à la DGI, et pas de dépôt ni de veille automatique sur marchespublics.gov.ma.</li><li><strong>Comptabilité générale</strong> : pas de liaison directe avec le logiciel comptable ; votre comptable consulte vos factures, règlements et le résumé mensuel de TVA.</li></ul>
<p>Pour savoir comment vos validations et vos accès sont encadrés, lisez aussi <a href="securite-donnees.html">sécurité et données</a>.</p>`,
      },
    ],
    faq: [
      ['Mosaid se connecte-t-il directement à ma banque marocaine ?', 'Non. Mosaid ne se connecte pas directement à votre banque. Vous importez votre relevé bancaire en CSV ou Excel, puis vous effectuez le rapprochement bancaire dans Mosaid.'],
      ['Puis-je importer mes données depuis Excel ou un export Odoo ?', 'Oui. Toutes les formules incluent l’import guidé depuis Excel ou CSV, y compris à partir d’un export Odoo.'],
      ['Peut-on relier Mosaid à ChatGPT ou à Claude ?', 'Les connecteurs Claude et ChatGPT sont prêts de notre côté. Ils suivent les droits de la personne connectée, ne peuvent rien valider ni payer d’eux-mêmes, et chaque liaison se confirme avec le code PIN de la personne. Les brouillons sont une option séparée, désactivée par défaut. La paie et les salaires restent hors de leur portée. L’option « Connecteurs IA autorisés » est désactivée par défaut ; son activation par le propriétaire est en cours d’ouverture dans l’application. WhatsApp, en revanche, n’est pas relié aujourd’hui.'],
    ],
  },
  {
    file: 'logiciel-paie-maroc.html', lang: 'fr', updated: '2026-12-06', crumb: 'Paie',
    alternates: { ar: 'ar-oujour-paie.html' },
    title: 'Logiciel de paie au Maroc : bulletins, CNSS et IR | Mosaid',
    description: 'Logiciel de paie au Maroc pour PME : bulletins de paie, CNSS, AMO et IR, acomptes, virements, préparation Damancom e-BDS et état 9421.',
    h1: 'Logiciel de paie en ligne au Maroc : bulletins, CNSS, AMO et IR',
    lead: 'Ce logiciel de gestion de paie au Maroc fonctionne comme un logiciel de paie en ligne : préparez la gestion de la paie au Maroc étape par étape et sortez vos fichiers de virement et de déclaration.',
    card: ['Paie', 'Bulletins de salaire, CNSS, AMO, IR, acomptes et fichiers bancaires.'],
    related: ['logiciel-btp-suivi-chantier.html', 'securite-donnees.html', 'logiciel-erp-maroc.html'],
    sections: [
      {
        id: 'calcul', h2: 'Salariés au mois, à la journée ou à l’heure', toc: 'Calcul de la paie',
        body: `<p>Le module Paie de Mosaid couvre les salariés payés au mois, à la journée ou à l’heure (hors travail à la tâche et régime agricole SMAG), ainsi que le suivi des intervenants occasionnels, pour éditer chaque bulletin de paie au Maroc sans tableur dispersé.</p>
<ul><li>salaire de base ou jours / heures validés, heures supplémentaires, prime d’ancienneté, primes saisies par les RH et jours payés (congés, jours fériés) ;</li><li>calcul des retenues et cotisations (CNSS, AMO, CIMR selon le contrat de votre entreprise, impôt sur le revenu IR) à partir de barèmes datés que votre comptable peut vérifier avant validation (testez les barèmes 2026 et 2027 avec notre <a href="outils/simulateur-salaire-net-brut-maroc.html">simulateur de salaire net / brut Maroc</a>) ;</li><li>gestion des acomptes en cours de mois avec reçu PDF signé et retenue automatique sur le bulletin suivant.</li></ul>`,
      },
      {
        id: 'validation', h2: 'Validation en trois étapes et écriture comptable', toc: 'Validation et bulletins',
        body: `<p>Chaque paie mensuelle suit un circuit clair : <strong>brouillon → vérifié → validé</strong>. Une fois validé, le mois est figé : les bulletins reçoivent leur numéro, sortent en PDF et génèrent l’écriture comptable correspondante. Toute correction ultérieure passe par un rappel ou une paie complémentaire, jamais par une modification silencieuse.</p>
<p>Le livre de paie, le récapitulatif des charges patronales et les feuilles d’émargement pour les paiements en espèces sont produits depuis les mêmes chiffres.</p>`,
      },
      {
        id: 'fichiers', h2: 'Virements bancaires, CNSS e-BDS et état 9421', toc: 'Virements et déclarations',
        body: `<p>Mosaid prépare les fichiers que vous déposez vous-même sur vos portails habituels :</p>
<ul><li><strong>virements de salaires</strong> : export au format SIMT 34 ou en CSV configurable, avec RIB bénéficiaires protégés ;</li><li><strong>déclaration CNSS au Maroc</strong> : pour préparer votre déclaration CNSS Damancom, importez le fichier préétabli téléchargé sur Damancom, contrôlez les correspondances et les écarts, puis exportez le fichier BDS ;</li><li><strong>déclaration annuelle des salaires (état 9421 au Maroc)</strong> : contrôle des champs manquants et génération du fichier XML de l’état 9421 Simpl-IR à vérifier avant dépôt.</li></ul>
<p class="doc__note">Mosaid ne se connecte pas à votre banque et ne dépose aucune déclaration à votre place sur Damancom ou Simpl-IR. Vérifiez toujours vos barèmes et vos fichiers avec votre comptable avant dépôt. Pour revoir les taux et échéances en détail, consultez notre <a href="guides/paie-marocaine-2026-cnss-amo-damancom.html">guide de la paie marocaine (CNSS, AMO, IR et Damancom)</a>.</p>`,
      },
      {
        id: 'confidentialite-paie', h2: 'Cloisonnement strict et limites actuelles', toc: 'Confidentialité et limites',
        body: `<p>La paie est isolée du reste de l’application : seuls le gérant et les rôles RH dotés des droits paie y accèdent. Les données de salaires et les copies de pièces d’identité ne sont jamais envoyées aux fonctions d’intelligence artificielle.</p>
<p>Ce que le module ne couvre pas aujourd’hui : le compteur automatique de solde de congés, les indemnités de fin de contrat et soldes de tout compte, les indemnités journalières maladie/maternité/accident du travail, les contrats spéciaux (ANAPEC, stagiaires, CFC) et le régime agricole SMAG.</p>
<p>La paie est incluse dans les formules <strong>Pro</strong> (799 DH HT/mois) et <strong>Marchés</strong> (1 600 DH HT/mois), et désactivable par le gérant dans les réglages. Elle n’est pas incluse dans Basic. Voir la <a href="tarifs.html">page des tarifs</a>.</p>`,
      },
    ],
    faq: [
      ['Dans quelles formules la paie est-elle incluse ?', 'La paie est activée sur les formules Pro (799 DH HT/mois) et Marchés (1 600 DH HT/mois). Le gérant peut la désactiver s’il ne l’utilise pas. Elle n’est pas incluse dans la formule Basic.'],
      ['Mosaid dépose-t-il mes déclarations sur Damancom ou Simpl-IR ?', 'Non. Mosaid prépare les fichiers à partir de vos bulletins validés (fichier BDS après import du préétabli, et fichier état 9421), mais le contrôle et le dépôt sur Damancom ou Simpl-IR restent entre vos mains ou celles de votre comptable.'],
      ['Les données de salaires sont-elles visibles par toute l’équipe ou par l’IA ?', 'Non. Seuls le gérant et les rôles RH autorisés voient les écrans de paie, et aucune fonction d’IA n’a accès aux salaires ni aux copies de CIN.'],
    ],
  },
  {
    file: 'logiciel-cheques-lcn-maroc.html', lang: 'fr', updated: '2026-12-06', crumb: 'Chèques et LCN',
    alternates: { ar: 'ar-cheques-lcn.html' },
    title: 'Gestion des chèques et LCN au Maroc : portefeuille | Mosaid',
    description: 'Suivez vos chèques et LCN reçus et émis au Maroc : portefeuille par échéance, bordereaux de remise, carnets, impression calibrée et suivi des impayés.',
    h1: 'Chèques et LCN au Maroc : portefeuille, remises et impression',
    lead: 'Suivez chaque chèque et chaque effet LCN au Maroc reçus ou émis, préparez vos remises en banque et imprimez sur vos formules bancaires sans erreur.',
    card: ['Chèques et LCN', 'Portefeuille reçu et émis, remises en banque, carnets et impression.'],
    related: ['logiciel-gestion-commerciale-negoce.html', 'comptabilite-facturation-maroc.html', 'securite-donnees.html'],
    sections: [
      {
        id: 'portefeuille', h2: 'Un seul portefeuille pour vos chèques et LCN', toc: 'Portefeuille',
        body: `<p>Entre entreprises au Maroc, une large part des règlements passe par chèque ou par lettre de change normalisée (LCN de banque au Maroc). Dans Mosaid, chaque titre reçu d’un client ou émis à un fournisseur suit un cycle clair : <strong>en portefeuille → déposé → encaissé</strong>, ou <strong>impayé / annulé</strong>.</p>
<ul><li>filtres directs : « À déposer cette semaine », « En retard », « Impayés » et vue « Fournisseurs » pour les titres émis ;</li><li>recherche par client, fournisseur ou numéro de titre ;</li><li>lien direct entre le titre, les factures réglées et le relevé du partenaire.</li></ul>`,
      },
      {
        id: 'remises', h2: 'Bordereaux de remise et rapprochement bancaire', toc: 'Remises en banque',
        body: `<p>Groupez les chèques et LCN à déposer dans un bordereau de remise numéroté. Lorsque vous importez votre relevé bancaire au format CSV ou Excel, le rapprochement bancaire retrouve les titres par leur numéro pour marquer les encaissements et repérer immédiatement un rejet.</p>
<p>En cas d’impayé, vous enregistrez la date de l’avis et le motif de rejet ; le solde du client ou du fournisseur reflète aussitôt la réalité. Pour préparer une remise sur tableur, téléchargez notre <a href="modeles/modele-bordereau-remise-cheques-excel.html">modèle Excel de bordereau de remise de chèques</a>, et pour les délais légaux après rejet, lisez le <a href="guides/gestion-lcn-cheques-maroc-incidents-bam.html">guide chèque et LCN au Maroc</a>.</p>`,
      },
      {
        id: 'impression', h2: 'Carnets et impression sur vos formules bancaires', toc: 'Carnets et impression',
        body: `<p>Pour les chèques et LCN que vous émettez, Mosaid fait aussi office de logiciel d’impression de chèque au Maroc pour imprimer un chèque en ligne depuis votre navigateur et imprimer un chèque au Maroc directement sur les formules vierges de votre banque :</p>
<ul><li>chaque feuille d’un carnet a son état (libre, réservée, imprimée, remise, annulée/gâchée) et ne se réutilise pas ;</li><li>impression de chèque en PDF à l’échelle réelle sur imprimante de bureau, calibrée avec une page de test pour votre imprimante ;</li><li>montant imprimé en chiffres et en toutes lettres (français ou arabe), bénéficiaire, lieu, date et échéance pour une LCN ;</li><li>le paiement fournisseur n’est comptabilisé qu’au moment où le titre est effectivement remis, après validation par code PIN à 6 chiffres.</li></ul>`,
      },
      {
        id: 'limites-cheques', h2: 'Limites actuelles et formule', toc: 'Limites et formule',
        body: `<p>Mosaid ne se connecte pas directement à votre banque : le suivi bancaire repose sur l’import de votre relevé CSV ou Excel. L’escompte de LCN, l’endossement d’un effet reçu vers un fournisseur et les virements internationaux ne font pas partie de l’offre actuelle.</p>
<p>Le portefeuille de chèques et LCN fait partie des formules <strong>Pro</strong> (799 DH HT/mois) et <strong>Marchés</strong> (1 600 DH HT/mois), avec 7 jours d’essai et 200 Crédits IA inclus, puis trente jours en lecture seule. Voir la <a href="tarifs.html">page des tarifs</a>.</p>`,
      },
    ],
    faq: [
      ['Mosaid imprime-t-il le montant en lettres en français et en arabe ?', 'Oui. Lors de l’impression d’un chèque ou d’une LCN sur vos formules bancaires, Mosaid génère le PDF à taille réelle avec le montant en chiffres et en toutes lettres, en français ou en arabe, calibré pour votre imprimante.'],
      ['Un chèque imprimé puis gâché fausse-t-il mes comptes ?', 'Non. L’écriture de paiement n’est passée qu’au moment où vous confirmez la remise effective avec votre code PIN. Une feuille gâchée ou annulée avant remise est simplement archivée dans le registre du carnet sans mouvement financier.'],
      ['Dans quelle formule trouve-t-on le module Chèques et LCN ?', 'Le portefeuille de chèques et de LCN est inclus dans les formules Pro (799 DH HT/mois) et Marchés (1 600 DH HT/mois).'],
    ],
  },
]));
