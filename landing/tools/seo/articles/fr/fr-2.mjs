// Articles français 6 à 10 : exécution des marchés publics et choix d’un ERP. Faits vérifiés le 2026-11-27 (voir « sources »).
const DECRET = 'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-11-27';
const CCAGT = 'CCAG-Travaux, décret n° 2-14-394 du 13 mai 2016 — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-11-27';
const DEMAT = 'Arrêté n° 1692-23 du 23 juin 2023 relatif à la dématérialisation des marchés publics — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/f7e1f098-5568-4021-830c-f7875dcb9a76/AM+1692-23+du+23.06.2023++dematerialisation+FR.pdf?MOD=AJPERES — consulté le 2026-11-27';
const DELAIS = 'Décret n° 2-16-344 fixant les délais de paiement et les intérêts moratoires des commandes publiques — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/364cb0e2-3c51-493e-be4c-284a982e1763/2-16-344+interets+moratoires.pdf?MOD=AJPERES — consulté le 2026-11-27';
const PROJET = 'Projet de décret modifiant le décret n° 2-22-431 (non adopté à la date de la page) — JuriThèque — https://juritheque.com/fr/guides/reforme-marches-publics-maroc — consulté le 2026-11-27';
const CGI = 'Code général des impôts, édition 2026 (articles 145 et 211) — Direction Générale des Impôts — https://www.tax.gov.ma/wps/wcm/connect/08712531-1e81-4e28-a38b-2bd9edf8e09e/CGI+2026+FR.pdf?MOD=AJPERES — consulté le 2026-11-27';
const LOI0908 = 'Loi n° 09-08 sur la protection des données à caractère personnel — Adala, ministère de la Justice — https://adala.justice.gov.ma/api/uploads/2024/04/30/Protection%20des%20personnes%20physiques-1714464099884.pdf — consulté le 2026-11-27';

export default [
  {
    slug: 'attachements-decomptes-travaux',
    title: 'Attachement des travaux Maroc : exemple, délais et modèle',
    description: 'L’attachement relève chaque mois les quantités exécutées ; le décompte les valorise et fixe l’acompte. Exemple chiffré, délais CCAG-Travaux, modèle Excel.',
    modified: '2026-12-24',
    h1: 'Attachement des travaux et décompte : exemple, délais et modèle',
    lead: 'L’attachement des travaux est le relevé, au moins mensuel, des quantités exécutées par l’entreprise ; le décompte applique ensuite les prix du bordereau à ces quantités et fixe l’acompte à payer. Voici un exemple, les délais du CCAG-Travaux et un modèle Excel à télécharger.',
    crumb: 'Attachements et décomptes',
    card: ['Attachements et décomptes', 'Du relevé de chantier au paiement : délais du CCAG-Travaux, exemple et réserves.'],
    keywords: [
      { k: 'attachement des travaux', intent: 'informationnel' },
      { k: 'attachement des travaux réalisés', intent: 'informationnel' },
      { k: 'exemple attachement des travaux', intent: 'informationnel' },
      { k: 'décompte marché public maroc', intent: 'informationnel' },
      { k: 'décompte provisoire des travaux', intent: 'informationnel' },
      { k: 'décompte définitif marché public', intent: 'informationnel' },
      { k: 'intérêts moratoires', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'attachement', h2: 'L’attachement : le constat de ce qui est fait', toc: 'Attachement',
        body: `<p>Le <a href="guides/ccag-travaux-maroc.html">CCAG-Travaux</a> définit l’attachement des travaux comme le relevé des travaux effectués par l’entrepreneur. Ce document constate l’exécution et sert de base aux décomptes. Sans attachement des travaux réalisés, le décompte d’un marché public au Maroc n’a pas d’appui. Il reprend les numéros de poste du bordereau et distingue trois parties : travaux terminés, travaux non terminés et approvisionnements, avec un rappel des travaux terminés des relevés précédents.</p>
<p>C’est l’entrepreneur qui l’établit, au fur et à mesure et au moins à la fin de chaque mois, à partir des constatations sur le chantier. Les ouvrages qui seront cachés, comme des fondations ou des réseaux enterrés, doivent être relevés contradictoirement avec l’agent chargé du suivi avant d’être recouverts.</p>
<h3>Exemple d’attachement des travaux (données inventées)</h3>
<table><thead><tr><th>Poste</th><th>Désignation</th><th>Unité</th><th>Antérieur</th><th>Mois</th><th>Cumul</th></tr></thead><tbody><tr><td>2.1</td><td>Béton de fondation</td><td>m3</td><td>40</td><td>25</td><td>65</td></tr><tr><td>3.4</td><td>Maçonnerie en agglos</td><td>m2</td><td>0</td><td>180</td><td>180</td></tr></tbody></table>
<p>Joignez les métrés détaillés, des photos datées et les résultats d’essais utiles. Pour partir d’une trame, téléchargez notre <a href="modeles/modele-attachement-travaux-excel.html">modèle Excel d’attachement de travaux</a> et notre <a href="modeles/modele-situation-travaux-decompte-btp-excel.html">modèle de décompte provisoire</a> ; le vocabulaire du marché est repris dans notre <a href="guide-marches-publics-maroc.html">guide des marchés publics</a>.</p>`,
      },
      {
        id: 'delais', h2: 'Remise, rectifications et acceptation', toc: 'Acceptation',
        body: `<ol><li>Remettez les attachements au maître d’ouvrage contre accusé de réception.</li><li>Celui-ci les fait vérifier et signer par l’agent chargé du suivi et y apporte ses rectifications dans un délai de 15 jours (article 61, paragraphe 2).</li><li>Il a au maximum 30 jours à compter de la remise pour vous faire connaître son accord par écrit ou vous présenter les attachements rectifiés, en un seul envoi (paragraphe 3). Sans réponse dans ce délai, ils sont réputés acceptés et le service fait est constaté le lendemain du 30e jour.</li><li>En cas de rectification, vous disposez de 15 jours pour renvoyer l’acceptation ou écrire vos observations ; passé ce délai, les corrections sont censées acceptées.</li><li>En cas de refus ou de réserves, un procès-verbal de carence est dressé et le décompte part des quantités validées par le maître d’ouvrage. La partie contestée suit la procédure de réclamation.</li></ol>
<p>Notez la date de remise dans votre suivi : c’est elle qui fait courir les 15 et 30 jours. Le CPS peut contenir des précisions ; lisez-le avec l’article 61.</p>`,
      },
      {
        id: 'provisoire', h2: 'Le décompte provisoire', toc: 'Décompte provisoire',
        body: `<p>Le décompte provisoire des travaux ne vient pas de l’entreprise : l’agent chargé du suivi dresse, chaque fois que nécessaire et au moins une fois par mois, un décompte à partir des attachements. Il est soumis à la signature du maître d’ouvrage et une copie vous parvient dans les dix jours suivant cette signature. Pour un marché à prix unitaires, il applique les prix du bordereau aux quantités réellement exécutées et constatées, avec la <a href="guides/revision-prix-marches-btp-index-bat6.html">révision des prix et son barème d’indexation</a> le cas échéant. Pour un prix global, il suit la décomposition du montant.</p>
<p><strong>Exemple inventé</strong> : marché de 2 000 000 DH, retenue de garantie de 10 % plafonnée à 7 %, sans avance, révision ni pénalité.</p>
<table><thead><tr><th>Mois</th><th>Travaux cumulés</th><th>Retenue cumulée</th><th>Acomptes antérieurs</th><th>Acompte du mois</th></tr></thead><tbody><tr><td>1</td><td>400 000</td><td>40 000</td><td>0</td><td>360 000</td></tr><tr><td>2</td><td>1 000 000</td><td>100 000</td><td>360 000</td><td>540 000</td></tr><tr><td>3</td><td>1 600 000</td><td>140 000</td><td>900 000</td><td>560 000</td></tr></tbody></table>
<p>Au troisième mois, la retenue atteint son plafond de 140 000 DH. Si votre marché prévoit une <a href="articles/avance-marche-public-maroc.html">avance sur marché public</a>, son remboursement s’impute aussi sur les acomptes. Les approvisionnements peuvent aussi donner lieu à acompte, jusqu’aux quatre cinquièmes de leur valeur, lorsque le CPS prévoit leur bordereau et que les conditions du cahier sont remplies.</p>`,
      },
      {
        id: 'paiement', h2: 'Délai de paiement et intérêts moratoires', toc: 'Paiement',
        body: `<p>Selon le décret n° 2-16-344, l’ordonnancement et le paiement doivent intervenir dans les 60 jours suivant la constatation du service fait : 45 jours au plus pour ordonnancer, 15 pour le visa et le règlement. Pour les acomptes d’un marché de travaux, cette constatation est datée de la signature des attachements. Elle doit intervenir dans les 30 jours de leur dépôt ; à défaut, elle est réputée acquise le 31e jour. Les pièces manquantes imputables au titulaire suspendent le délai.</p>
<p>Un retard imputable à l’administration ouvre droit à des <a href="articles/interets-moratoires-delai-paiement-marche-public.html">intérêts moratoires</a> sans formalité préalable. La formule est : créance × jours de retard × taux / 365, la créance étant prise toutes taxes comprises, retenue de garantie déduite. Le taux est publié chaque trimestre sur le portail des marchés publics. Avec un taux fictif de 3 %, 360 000 DH payés 30 jours trop tard donneraient environ 888 DH.</p>
<p>Le CCAG ouvre aussi, sous ses conditions, un droit à l’<a href="articles/ajournement-resiliation-marche-public-travaux.html">ajournement ou à la résiliation du marché</a> au-delà de quatre mois de retard de paiement, puis à la résiliation au-delà de huit mois.</p>`,
      },
      {
        id: 'definitif', h2: 'Décompte définitif et réserves', toc: 'Décompte définitif',
        body: `<p>Le décompte définitif d’un marché public arrête le montant total issu de son exécution : quantités, prix, révision, indemnités, pénalités, intérêts et retenues. Des réceptions partielles donnent des décomptes partiels définitifs, récapitulés par le décompte général définitif. Vous êtes invité par ordre de service à les signer, dans le mois suivant la réception provisoire.</p>
<p>Si vous signez avec réserves, adressez dans les <strong>30 jours</strong> un mémoire de réclamation motivé et chiffré. Passé ce délai, le décompte est réputé accepté. Si vous ne vous présentez pas ou refusez de signer, un procès-verbal est établi et la réclamation n’est plus recevable. Mieux vaut signer avec des réserves argumentées que ne rien signer.</p>`,
      },
      {
        id: 'routine', h2: 'La routine de fin de mois', toc: 'Routine',
        body: `<p>Fixez un jour : métrés, photos, rapprochement avec le bordereau, remise, accusé de réception, puis suivi de la signature et du paiement. Mosaid, formule Marchés, réunit dans le contrat les conditions, ordres de service, <a href="articles/avenant-marche-public-travaux.html">avenants</a>, attachements et réceptions, avec le dossier du marché et sa marge. Vérifiez les montants avec le CPS et le CCAG. Voir le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a> et notre article sur <a href="articles/caution-definitive-retenue-garantie.html">la retenue de garantie</a>.</p>`,
      },
    ],
    faq: [
      ['Quelle différence entre attachement et décompte ?', 'L’attachement constate des quantités exécutées. Le décompte les valorise aux prix du marché, déduit les sommes prévues et fixe ce qui doit être payé.'],
      ['Peut-on corriger une erreur dans un décompte provisoire ?', 'Oui. Le CCAG-Travaux prévoit un décompte provisoire rectificatif lorsque des omissions ou des erreurs touchent le dernier décompte provisoire. Signalez-les par écrit avec les justificatifs.'],
    ],
    related: ['caution-definitive-retenue-garantie', 'penalites-retard-reception-travaux', 'situation-travaux-suivi-chantier'],
    sources: [CCAGT, DELAIS],
  },
  {
    slug: 'bon-de-commande-public',
    title: 'Bon de commande public au Maroc : seuil et procédure',
    description: 'Bon de commande public au Maroc : plafond en vigueur, publication de l’avis, devis, attribution, paiement et différences avec un marché.',
    h1: 'Le bon de commande public et sa différence avec le marché',
    lead: 'C’est souvent la première porte d’entrée d’une petite entreprise dans la commande publique. La procédure est plus courte qu’un appel d’offres, mais elle a ses propres règles.',
    crumb: 'Bon de commande public',
    card: ['Bon de commande public', 'Plafond, avis d’achat, devis, attribution et différences avec le marché public.'],
    keywords: [
      { k: 'bon de commande public maroc', intent: 'informationnel' },
      { k: 'différence entre marché public et bon de commande', intent: 'informationnel' },
      { k: 'définition bon de commande marché public maroc', intent: 'informationnel' },
      { k: 'bon de commande public', intent: 'informationnel' },
      { k: 'portail marché public maroc bon de commande', intent: 'transactionnel' },
      { k: 'bon de commande travaux publics', intent: 'informationnel' },
      { k: 'avis d’achat sur bon de commande', intent: 'transactionnel' },
    ],
    sections: [
      {
        id: 'definition', h2: 'Définition et plafond', toc: 'Plafond',
        body: `<p>Le bon de commande est une voie d’achat simplifiée pour des fournitures, des travaux ou des services dont la liste figure à l’annexe n° 4 du décret n° 2-22-431. Selon la définition du bon de commande d’un marché public au Maroc donnée par l’article 91 de ce décret, il est limité à <strong>500 000 DH toutes taxes comprises</strong>. Un bon de commande de travaux publics suit les mêmes règles qu’un bon de fournitures ou de services. Cette limite s’apprécie sur une année budgétaire, par prestations de même nature et par ordonnateur ou sous-ordonnateur : un acheteur ne peut donc pas découper librement un même besoin.</p>
<p>Le bon précise les spécifications et la consistance des prestations et, le cas échéant, le délai d’exécution ou la date de livraison et les conditions de garantie.</p>
<p>Selon un guide juridique en ligne, un projet de décret de 2026 prévoyait de porter ce plafond à 800 000 DH, d’allonger la publicité et d’introduire une garantie de bonne exécution. Au 27 novembre 2026, nous n’avons pas trouvé ce texte publié au Bulletin officiel. Contrôlez la règle à la date de l’avis.</p>`,
      },
      {
        id: 'difference', h2: 'Différence entre marché public et bon de commande', toc: 'Différences',
        body: `<table><thead><tr><th>Point</th><th>Marché passé par appel d’offres ouvert</th><th>Bon de commande</th></tr></thead><tbody><tr><td>Montant</td><td>Pas limité par le plafond du bon</td><td>500 000 DH TTC dans le cadre annuel fixé</td></tr><tr><td>Publicité</td><td>21 jours au moins</td><td>48 heures au moins</td></tr><tr><td>Pièces</td><td>CPS, règlement de consultation, dossiers administratif, technique et financier</td><td>Avis d’achat et devis</td></tr><tr><td>Choix</td><td>Offre économiquement la plus avantageuse</td><td>Offre la moins-disante</td></tr><tr><td>Formalisme</td><td>Commission, approbation, contrat écrit</td><td>Examen des devis par le maître d’ouvrage</td></tr></tbody></table>
<p>La rapidité ne supprime pas la concurrence : le décret l’exige, sauf lorsqu’elle est impossible ou incompatible avec la nature de la prestation, ce qu’un certificat administratif doit alors justifier. Pour la procédure longue, voir <a href="articles/repondre-appel-offres-maroc.html">répondre à un appel d’offres</a>.</p>`,
      },
      {
        id: 'avis', h2: 'Lire l’avis d’achat et préparer le devis', toc: 'Devis',
        body: `<p>Sur le portail des marchés publics, au Maroc, un bon de commande commence par la publication d’un avis d’achat sur bon de commande, pendant 48 heures au moins. Celui-ci indique l’objet et la consistance, le lieu et le délai, l’endroit où déposer et la date et l’heure limites. Comme la fenêtre peut ne durer que deux jours, préparez à l’avance vos fiches techniques, vos prix fournisseurs et vos identifiants.</p>
<p>Selon le décret, le devis mentionne la dénomination ou l’identité du concurrent et son adresse, le numéro de taxe professionnelle, le relevé d’identité bancaire et, le cas échéant, le numéro d’affiliation à la CNSS ou à un autre régime. Le texte prévoit un dépôt sous pli fermé et aussi une voie électronique.</p>
<h3>La voie électronique du portail</h3>
<p>L’arrêté n° 1692-23 organise l’achat électronique : le concurrent renseigne un prix unitaire pour chaque article, génère le devis, le signe électroniquement et le dépose. Il faut donc un compte et un certificat de signature valides. Suivez le mode de remise indiqué par l’avis.</p>`,
      },
      {
        id: 'attribution', h2: 'Attribution et confirmation', toc: 'Attribution',
        body: `<p>Les devis sont classés par montant croissant, après correction éventuelle des erreurs de calcul, et le moins-disant est retenu. À offres équivalentes, le décret donne la préférence au concurrent exerçant sur le territoire d’exécution. Un avis de résultat est publié avec l’attributaire et le montant de son offre.</p>
<p>Dans la procédure électronique, l’attributaire est invité à confirmer son offre par un courrier signé électroniquement dans les <strong>24 heures</strong>. Sans confirmation, l’acheteur passe au suivant, jusqu’au cinquième au plus. Surveillez la messagerie de votre compte le jour de la clôture.</p>`,
      },
      {
        id: 'paiement', h2: 'Livrer, faire constater, être payé', toc: 'Paiement',
        body: `<p>Les bons de commande des administrations, collectivités et établissements publics visés par le décret n° 2-16-344 suivent le délai de paiement public : 60 jours à compter de la constatation du service fait, qui correspond ici à la certification de la facture ou à la validation du rapport. La constatation doit intervenir dans les 30 jours du dépôt.</p>
<ol><li>Livrez ou exécutez conformément au bon, et conservez la preuve signée.</li><li>Déposez la facture avec ses pièces dès la réception, en gardant la date du dépôt.</li><li>Relancez le service concerné si la certification tarde.</li><li>Suivez l’échéance jusqu’au virement.</li></ol>`,
      },
      {
        id: 'choisir', h2: 'Choisir ses consultations', toc: 'Choisir',
        body: `<p><strong>Exemple inventé</strong> : une entreprise de peinture repère un avis à 68 000 DH, avec un délai de 15 jours. Avant de répondre, elle calcule le coût des matériaux et des journées, vérifie qu’une équipe est libre et que la trésorerie supporte l’attente du paiement. Le prix le plus bas ne vaut rien s’il se solde par une perte.</p>
<p>Tenez la liste des avis consultés, des devis envoyés et des résultats : elle montre sur quelles familles d’achats vous êtes réellement compétitif. Dans Mosaid, les devis, factures et règlements se suivent dans le module des ventes ; le dépôt reste à faire sur le portail officiel, et la veille automatique des avis ne fait pas partie de l’offre aujourd’hui. Les dossiers d’appel d’offres sont réservés à la formule Marchés. Voir le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il un cautionnement pour un bon de commande ?', 'L’article 91 du décret, dans le texte consulté, n’en fait pas une condition générale. Lisez l’avis. Un projet de décret de 2026 prévoyait une garantie de bonne exécution ; nous ne l’avons pas trouvé publié au 27 novembre 2026 : vérifiez s’il a été adopté depuis.'],
      ['Où voir les bons de commande conclus ?', 'Le décret demande à chaque maître d’ouvrage de publier sur le portail, au début de l’année, le nombre et le montant global des bons de commande de l’année précédente. Les résultats de chaque consultation y sont aussi publiés.'],
    ],
    related: ['repondre-appel-offres-maroc', 'delais-paiement-relance-impayes'],
    sources: [DECRET, DEMAT, DELAIS, PROJET],
  },
  {
    slug: 'penalites-retard-reception-travaux',
    title: 'Pénalités de retard travaux publics : calcul, plafond 8 %',
    description: 'Pénalités de retard d’un marché public de travaux : 1/1000 du montant par jour calendaire, plafond de 8 %, sauf clause du CPS. Exemple et réceptions.',
    modified: '2026-12-24',
    h1: 'Pénalités de retard d’un marché de travaux : calcul, plafond et réception des travaux',
    lead: 'Sauf clause différente du CPS, la pénalité de retard d’un marché de travaux est de 1/1000 du montant du marché par jour calendaire, plafonnée à 8 % ; elle est déduite d’office des sommes dues. Voici le calcul avec un exemple, puis les réceptions provisoire et définitive qui ferment le chantier.',
    crumb: 'Pénalités et réceptions',
    card: ['Pénalités et réception des travaux', 'Calcul du retard, plafonds, force majeure, réceptions et délai de garantie.'],
    keywords: [
      { k: 'pénalité de retard marché public maroc', intent: 'informationnel' },
      { k: 'calcul pénalité de retard marché public', intent: 'informationnel' },
      { k: 'pénalités de retard marché public travaux', intent: 'informationnel' },
      { k: 'réception provisoire des travaux marché public', intent: 'informationnel' },
      { k: 'réception définitive travaux maroc', intent: 'informationnel' },
      { k: 'PV de réception définitive', intent: 'transactionnel' },
      { k: 'réception des travaux avec réserves', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'delai', h2: 'D’abord, bien compter le délai', toc: 'Délai',
        body: `<p>Dans le <a href="guides/ccag-travaux-maroc.html">CCAG-Travaux</a>, le délai d’exécution court à partir de la date fixée par l’ordre de service de commencement. Un délai exprimé en jours se compte en jours de calendrier. S’il finit un jour férié ou chômé, il est prolongé jusqu’à la fin du premier jour ouvrable suivant. Le CPS peut ajouter des délais partiels.</p>
<p>Des délais supplémentaires sont possibles en cas de force majeure, d’ajournement partiel, d’augmentation de la masse des travaux ou de travaux supplémentaires. Ils se formalisent ; un accord verbal sur le chantier ne protège pas.</p>
<p>Un <a href="articles/ordre-de-service-marche-public-maroc.html">ordre de service</a> que vous contestez se retourne signé avec la mention « signé avec réserve », et les réserves s’expliquent par écrit dans les dix jours. En cas de blocage prolongé ou de rupture, voir <a href="articles/ajournement-resiliation-marche-public-travaux.html">ajournement et résiliation d’un marché de travaux</a>. Les termes du marché (ordre de service, réception, décompte) sont définis dans notre <a href="guide-marches-publics-maroc.html">guide des marchés publics</a>.</p>`,
      },
      {
        id: 'calcul', h2: 'Calcul de la pénalité de retard', toc: 'Calcul',
        body: `<p>Le calcul de la pénalité de retard d’un marché public se fait à partir de trois données : le montant, le nombre de jours et le taux. Sauf stipulation différente du CPS, la pénalité de retard d’un marché public au Maroc, en travaux, est de <strong>1/1000 du montant du marché par jour calendaire</strong>, sur le montant initial augmenté le cas échéant des travaux supplémentaires et de l’augmentation de la masse. Elle est encourue par la seule constatation du retard et déduite d’office des sommes dues. Les repos hebdomadaires et jours fériés ne sont pas retirés.</p>
<p>Le total est <strong>plafonné à 8 %</strong>. Quand le plafond est atteint, l’autorité compétente peut résilier le marché.</p>
<p><strong>Exemple inventé</strong> : marché de 800 000 DH sans avenant ni dérogation.</p>
<table><thead><tr><th>Retard</th><th>Pénalité</th></tr></thead><tbody><tr><td>10 jours</td><td>8 000 DH</td></tr><tr><td>25 jours</td><td>20 000 DH</td></tr><tr><td>80 jours</td><td>64 000 DH, plafond atteint</td></tr><tr><td>100 jours</td><td>64 000 DH, avec risque de résiliation</td></tr></tbody></table>
<p>Le CPS peut prévoir des pénalités particulières, par exemple pour la remise tardive de documents ; leur ensemble est plafonné à 2 %. Pour des délais partiels, le cahier prévoit une retenue provisoire, restituable sous conditions.</p>`,
      },
      {
        id: 'force-majeure', h2: 'Force majeure et preuves', toc: 'Force majeure',
        body: `<p>L’entrepreneur qui invoque la force majeure adresse au maître d’ouvrage, au plus tard dans les <strong>sept jours</strong>, une notification par lettre recommandée décrivant l’événement et ses conséquences probables. Le CPS peut fixer le seuil à partir duquel des intempéries sont retenues. L’augmentation raisonnable du délai passe par un avenant.</p>
<p>Le cahier du chantier est votre mémoire : incidents, ajournements et leurs causes, contrôles, avec photos et procès-verbaux, datés et signés. Complétez-le chaque jour d’arrêt.</p>`,
      },
      {
        id: 'provisoire', h2: 'La réception provisoire', toc: 'Réception provisoire',
        body: `<p>Vous avisez par écrit le maître d’ouvrage de l’achèvement. Les opérations préalables sont prévues dans les dix jours suivant la réception de cet avis ; elles contrôlent les ouvrages, les essais, les malfaçons et le repli du chantier. Trois issues sont possibles :</p>
<ul><li><strong>travaux conformes</strong> : la réception provisoire des travaux du marché public prend effet à la date de votre avis ;</li><li><strong>anomalies à corriger</strong> : elles sont notifiées avec un délai ; après votre nouvel avis, la vérification intervient sous quinze jours et la réception prend effet à la date de ce dernier avis ;</li><li><strong>anomalies mineures</strong> sans effet sur la fonctionnalité : réception des travaux avec réserves à lever dans un délai d’un mois au plus.</li></ul>
<p>La réception provisoire transfère la propriété et les risques et ouvre la garantie. La date d’effet étant celle de votre avis dans les deux premiers cas, envoyez-le avec une preuve de réception.</p>`,
      },
      {
        id: 'definitive', h2: 'Garantie puis réception définitive', toc: 'Réception définitive',
        body: `<p>La réception définitive des travaux au Maroc, en marché public, intervient à l’issue de la garantie. Le délai de garantie est de douze mois à compter du procès-verbal de réception provisoire, sauf clause ou prorogation. Pendant cette période, vous devez le parfait achèvement : réparer à vos frais les imperfections qui vous sont imputables, hors usure normale et entretien courant.</p>
<ol><li>Demandez la réception définitive par écrit au plus tard 20 jours avant l’expiration de la garantie.</li><li>Les personnes chargées de la prononcer sont désignées au plus tard dans les dix jours suivant cette expiration.</li><li>Soyez à jour de vos obligations et remettez les plans de récolement.</li><li>Faites signer le procès-verbal et conservez-en votre copie.</li></ol>
<p>Le PV de réception définitive conditionne la <a href="articles/caution-definitive-retenue-garantie.html">restitution des garanties</a>. Il peut aussi marquer le début de la responsabilité décennale prévue par le code des obligations et contrats.</p>`,
      },
      {
        id: 'prevenir', h2: 'Prévenir plutôt que contester', toc: 'Prévenir',
        body: `<p>Comparez chaque semaine l’avancement réel au planning, notez la cause de tout écart et écrivez au maître d’ouvrage tant que le fait est récent. Préparez la réception un mois avant la fin, avec une liste interne des finitions.</p>
<p>Mosaid, formule Marchés, garde dans le contrat les délais saisis, les ordres de service, les avenants, les attachements et les réceptions. Les montants et les droits se vérifient avec votre CPS. Voir <a href="logiciel-btp-suivi-chantier.html">le suivi de chantier</a>.</p>`,
      },
    ],
    faq: [
      ['Les pénalités sont-elles calculées sur les jours ouvrables ?', 'Non. Le CCAG-Travaux prévoit une pénalité par jour calendaire, et les repos hebdomadaires comme les jours fériés ne sont pas déduits.'],
      ['Le maître d’ouvrage peut-il occuper l’ouvrage sans réception ?', 'La prise de possession doit être précédée de la réception. En cas d’urgence, elle peut intervenir avant, après un état contradictoire des lieux ; la réception provisoire doit alors être prononcée dès que possible.'],
    ],
    related: ['attachements-decomptes-travaux', 'caution-definitive-retenue-garantie', 'situation-travaux-suivi-chantier'],
    sources: [CCAGT],
  },
  {
    slug: 'choisir-erp-pme',
    title: 'Choisir un ERP pour une PME marocaine : la méthode',
    description: 'Choisir un ERP pour une PME au Maroc : besoins, cahier des charges court, démonstration sur vos pièces, grille de notation et questions clés.',
    h1: 'Choisir un ERP pour une PME marocaine : la méthode et les questions à poser',
    lead: 'Le bon logiciel n’est pas celui qui a la plus longue liste de fonctions. C’est celui qui traite vos opérations courantes, que votre équipe adopte et dont vous connaissez les limites avant de signer.',
    crumb: 'Choisir un ERP',
    card: ['Choisir un ERP pour PME', 'Une méthode en six étapes, une grille de notation et les questions à poser à l’éditeur.'],
    keywords: [
      { k: 'choisir un erp', intent: 'commercial' },
      { k: 'pourquoi choisir un erp', intent: 'informationnel' },
      { k: 'ERP avantages et inconvénients', intent: 'informationnel' },
      { k: 'logiciel de gestion pour pme', intent: 'commercial' },
      { k: 'cahier des charges ERP', intent: 'informationnel' },
      { k: 'démonstration ERP', intent: 'commercial' },
      { k: 'solution ERP pour PME', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'pourquoi', h2: 'Pourquoi choisir un ERP, et quand attendre', toc: 'Pourquoi',
        body: `<p>Un logiciel de gestion pour PME se justifie quand la même information est ressaisie plusieurs fois, quand le stock du fichier contredit le rayon, quand personne ne sait vite qui doit payer, ou quand le départ d’une personne bloquerait la facturation.</p>
<h3>ERP : avantages et inconvénients</h3>
<table><thead><tr><th>Avantages</th><th>Inconvénients à prévoir</th></tr></thead><tbody><tr><td>Une donnée saisie une fois</td><td>Du temps pour nettoyer les données</td></tr><tr><td>Des droits d’accès par rôle</td><td>Des habitudes à changer</td></tr><tr><td>Un historique des pièces</td><td>Un abonnement ou des licences à payer</td></tr><tr><td>Des chiffres partagés</td><td>Une dépendance à l’éditeur</td></tr></tbody></table>
<p>Pesez-les sur vos propres cas. Si vos règles de vente changent chaque semaine et que personne ne peut porter le projet, stabilisez d’abord l’organisation.</p>`,
      },
      {
        id: 'besoins', h2: 'Écrire un cahier des charges de deux pages', toc: 'Besoins',
        body: `<p>Un cahier des charges ERP utile décrit des situations, pas des mots génériques. Il permet de comparer chaque solution ERP pour PME sur la même base. Interrogez les ventes, les achats, le magasin, le terrain et la comptabilité, puis classez chaque besoin : indispensable, utile ou plus tard.</p>
<ul><li>volumes : documents par mois, articles, dépôts, utilisateurs ;</li><li>trois à cinq scénarios complets, par exemple « commande partielle, livraison, facture, chèque à échéance » ;</li><li>exceptions réelles : retour, avoir, prix spécial, acompte, rupture ;</li><li>documents à imprimer et données à reprendre ;</li><li>contraintes : français ou arabe, téléphone sur chantier, connexion disponible.</li></ul>
<p>Écrivez aussi ce que vous n’attendez pas du projet. La paie ou la comptabilité générale peuvent rester dans d’autres outils, à condition de décider comment les informations passent de l’un à l’autre.</p>`,
      },
      {
        id: 'demo', h2: 'Exiger une démonstration sur vos pièces', toc: 'Démonstration',
        body: `<p>Une démonstration ERP ne vaut que sur vos cas. Envoyez à chaque éditeur les mêmes scénarios et un petit jeu de données anonymisées. Pendant la démonstration, faites manipuler un futur utilisateur. Notez ce qui fonctionne en standard, ce qui demande un paramétrage, ce qui exige un développement et ce qui n’existe pas. Une promesse pour une version future vaut zéro dans la note, sauf engagement écrit et daté.</p>
<p><strong>Exemple de grille, avec des pondérations à adapter :</strong></p>
<table><thead><tr><th>Critère</th><th>Poids</th><th>Éditeur A (sur 5)</th><th>Éditeur B (sur 5)</th></tr></thead><tbody><tr><td>Scénarios couverts</td><td>40</td><td>4</td><td>3</td></tr><tr><td>Facilité d’usage</td><td>25</td><td>3</td><td>5</td></tr><tr><td>Reprise et export des données</td><td>15</td><td>4</td><td>3</td></tr><tr><td>Coût sur trois ans</td><td>20</td><td>3</td><td>4</td></tr><tr><td>Total sur 100</td><td>100</td><td>71</td><td>74</td></tr></tbody></table>
<p>Chaque note compte pour sa part du poids : 4 sur 5 sur un critère de poids 40 donne 32 points. Un écart de trois points ne tranche rien. Revenez aux besoins indispensables : une seule impossibilité sur l’un d’eux élimine l’offre.</p>`,
      },
      {
        id: 'questions', h2: 'Les questions à poser avant de signer', toc: 'Questions',
        body: `<h3>Factures et obligations</h3>
<ul><li>La numérotation est-elle continue ? Les identifiants de la société et du client sont-ils imprimés ?</li><li>Que prévoyez-vous pour le système informatique de facturation visé par l’article 145 du code général des impôts, dont les modalités relèvent de textes réglementaires ?</li></ul>
<h3>Données</h3>
<ul><li>Où sont-elles hébergées, qui y accède, comment sont-elles sauvegardées ?</li><li>Pouvez-vous les récupérer dans un format lisible, et à quelles conditions en fin de contrat ?</li><li>Le contrat encadre-t-il votre prestataire en tant que sous-traitant de données personnelles, comme le demande la loi 09-08 ? Un hébergement à l’étranger est un transfert de données : selon le pays, il peut exiger une autorisation de la CNDP.</li></ul>
<h3>Coût et accompagnement</h3>
<ul><li>Que couvrent le prix, la mise en route, la formation et l’assistance ?</li><li>Que coûtent un utilisateur ou un module en plus ?</li><li>Quelle est la durée d’engagement et le rythme de facturation ?</li></ul>`,
      },
      {
        id: 'essai', h2: 'Essayer, puis déployer par étapes', toc: 'Déployer',
        body: `<p>Avant de généraliser, faites tourner un cycle réel avec deux ou trois personnes : devis, achat, réception, facture, règlement. Fixez des critères d’acceptation mesurables, comme un stock qui concorde sur cinquante articles. Désignez un responsable interne qui décide des règles. La préparation des fichiers est décrite dans <a href="articles/passer-excel-erp.html">passer d’Excel à un ERP</a>.</p>`,
      },
      {
        id: 'mosaid', h2: 'Où se situe Mosaid', toc: 'Mosaid',
        body: `<p>Mosaid couvre les devis et factures, les achats, le stock et les règlements ; selon la formule, la fabrication, les chantiers, le négoce et les marchés publics, ces derniers uniquement avec la formule Marchés. La paie est incluse dans les formules Pro et Marchés (voir la <a href="logiciel-paie-maroc.html">page paie</a>). Ces deux formules incluent aussi la comptabilité CGNC. Mosaid ne couvre pas la télédéclaration de TVA ni la facturation électronique avec la DGI. Appliquez-lui la même grille qu’aux autres : <a href="logiciel-erp-maroc.html">logiciel ERP au Maroc</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il choisir un ERP spécialisé dans son métier ?', 'Seulement si vos scénarios indispensables l’exigent. Un outil généraliste bien adopté peut suffire ; un métier avec des calculs ou des contrôles particuliers demande une preuve sur vos propres cas.'],
      ['Combien de personnes associer à la décision ?', 'Peu, mais les bonnes : le dirigeant, un utilisateur des ventes, un du magasin ou du terrain et la personne en lien avec le comptable. Chacun note les scénarios qui le concernent.'],
    ],
    related: ['passer-excel-erp', 'mentions-facture-maroc', 'ia-pme-donnees-personnelles'],
    sources: [CGI, LOI0908],
  },
  {
    slug: 'passer-excel-erp',
    title: 'Passer d’Excel à un ERP : préparer ses données',
    description: 'Passer d’Excel à un ERP : inventaire des fichiers, nettoyage, soldes de départ, essai d’import, date de bascule et pièges à éviter.',
    h1: 'Passer d’Excel à un ERP : préparer ses données et éviter les pièges',
    lead: 'La réussite du changement se joue avant le premier clic dans le nouveau logiciel. Des listes propres et une date de bascule nette valent mieux qu’une reprise complète et confuse.',
    crumb: 'D’Excel à un ERP',
    card: ['Passer d’Excel à un ERP', 'Nettoyer, importer, contrôler les soldes et choisir la date de bascule.'],
    keywords: [
      { k: 'ERP Excel', intent: 'informationnel' },
      { k: 'passer d’Excel à un ERP', intent: 'informationnel' },
      { k: 'mise en place ERP', intent: 'informationnel' },
      { k: 'coût mise en place ERP', intent: 'transactionnel' },
      { k: 'reprise des données', intent: 'informationnel' },
      { k: 'import Excel ERP', intent: 'commercial' },
      { k: 'date de bascule', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'signes', h2: 'Ce qu’Excel fait bien, et ce qu’il ne garantit pas', toc: 'ERP ou Excel',
        body: `<p>Un tableur reste excellent pour simuler un prix ou analyser une liste. Il devient fragile quand il sert de registre partagé : deux copies divergent, une formule est écrasée, une ligne disparaît sans trace. La comparaison entre un ERP et Excel porte donc sur la tenue des opérations : droits, numérotation, liens entre commande, stock et facture, historique.</p>
<p>Il n’est pas nécessaire de tout abandonner. Décidez quelles données auront leur référence dans l’ERP et gardez le tableur pour les analyses faites à partir d’exports.</p>`,
      },
      {
        id: 'inventaire', h2: 'Recenser les fichiers', toc: 'Recenser',
        body: `<p>Listez chaque classeur utilisé, y compris ceux qui vivent sur un ordinateur personnel. Pour chacun, notez le responsable, la fréquence de mise à jour, les colonnes réellement utilisées et la décision : importer, ressaisir, archiver.</p>
<table><thead><tr><th>Donnée</th><th>Contrôle avant reprise</th></tr></thead><tbody><tr><td>Clients</td><td>Doublons, raison sociale, adresse, ICE des clients professionnels</td></tr><tr><td>Fournisseurs</td><td>Identifiants, conditions et délais de paiement</td></tr><tr><td>Articles</td><td>Code unique, unité, taux de TVA, prix</td></tr><tr><td>Stock</td><td>Comptage physique par dépôt, lots le cas échéant</td></tr><tr><td>Factures ouvertes</td><td>Reste dû, date, échéance, rapprochement avec le comptable</td></tr><tr><td>Salariés</td><td>Données utiles seulement</td></tr></tbody></table>`,
      },
      {
        id: 'nettoyer', h2: 'Nettoyer selon des règles écrites', toc: 'Nettoyer',
        body: `<ul><li>Une ligne par fiche, une information par colonne, aucune cellule fusionnée.</li><li>Un code article qui ne change pas et ne se réutilise pas.</li><li>Une seule unité par article ; la conversion carton-pièce s’écrit explicitement.</li><li>Des dates au même format et des montants sans texte dans la cellule.</li><li>Les codes, numéros d’identification et codes-barres stockés en texte, pour garder les zéros de tête.</li></ul>
<p><strong>Exemple inventé</strong> : « Ciment 45 », « ciment CPJ45 sac » et « Sac ciment » désignent le même produit. Choisissez un code, une désignation et l’unité « sac », puis gardez la correspondance avec les anciens libellés.</p>
<p>Supprimez les données personnelles inutiles au passage : une reprise n’est pas une raison pour recopier des informations périmées.</p>`,
      },
      {
        id: 'tester', h2: 'Importer à blanc et comparer', toc: 'Tester',
        body: `<p>Un import Excel dans l’ERP se répète avant de compter.</p>
<ol><li>Importez un échantillon qui contient les cas difficiles.</li><li>Corrigez le fichier source, pas seulement la fiche dans l’ERP.</li><li>Importez l’ensemble et conservez la liste des rejets.</li><li>Comparez les totaux : nombre de fiches, quantités par dépôt, créances et dettes.</li><li>Faites signer le contrôle par le responsable de chaque liste.</li></ol>
<p>Vérifiez au hasard des lignes à forte valeur. Un total juste peut cacher deux erreurs qui se compensent.</p>`,
      },
      {
        id: 'bascule', h2: 'Fixer la date de bascule', toc: 'Bascule',
        body: `<p>Choisissez un début de mois ou une période calme. La veille, comptez le stock, arrêtez la saisie dans l’ancien fichier, reprenez les soldes et notez le dernier numéro de chaque série de documents. Les factures doivent suivre une série continue : convenez avec votre comptable de la façon d’ouvrir la nouvelle numérotation.</p>
<p>Évitez une double saisie sans fin. Quelques jours de contrôle suffisent si les critères sont écrits : stocks concordants, factures correctes, utilisateurs autonomes.</p>
<p>Ne détruisez pas les anciens fichiers. Le code général des impôts impose de conserver pendant dix ans les doubles des factures de vente, les justificatifs et les documents comptables, sur support électronique pour les contribuables tenus à une comptabilité électronique. Classez une copie figée et lisible.</p>`,
      },
      {
        id: 'cout', h2: 'Le coût de la mise en place d’un ERP', toc: 'Coût',
        body: `<p>Le coût de mise en place d’un ERP ne se limite pas au devis de l’éditeur. Comptez les heures de nettoyage, l’inventaire, la formation, la baisse de rythme des premiers jours et l’assistance. Estimez-les avec les personnes concernées et bloquez ce temps dans leur agenda.</p>
<p>Les pièges habituels sont connus : importer des années d’historique inutiles, découvrir les unités après la reprise, ne nommer aucun responsable et changer les procédures le jour du démarrage.</p>`,
      },
      {
        id: 'mosaid', h2: 'La reprise avec Mosaid', toc: 'Mosaid',
        body: `<p>Pour la reprise des données, Mosaid importe depuis Excel ou CSV les clients, fournisseurs, articles, salariés, stocks, factures ouvertes, règles de prix et bordereaux, y compris des fichiers exportés d’Odoo, dans la limite de 20 000 lignes. Il s’agit d’un import de fichier, sans liaison permanente avec l’ancien outil. Voir <a href="logiciel-erp-maroc.html">le logiciel ERP</a> et <a href="articles/choisir-erp-pme.html">la méthode de choix</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il reprendre tout l’historique ?', 'Rarement. Reprenez les fiches actives, les soldes et les documents encore ouverts ; gardez l’historique dans une archive consultable, en respectant la durée de conservation.'],
      ['Combien de temps dure la préparation ?', 'Elle dépend du nombre de fichiers, de leur état et de la disponibilité de l’équipe. Faites un essai sur cent articles et chronométrez-le : vous aurez une base d’estimation propre à votre entreprise.'],
    ],
    related: ['choisir-erp-pme', 'inventaire-stock-minimum', 'mentions-facture-maroc'],
    sources: [CGI],
  },
];
