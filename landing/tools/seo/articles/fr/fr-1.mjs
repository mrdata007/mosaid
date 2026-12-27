// Articles français 1 à 5 : marchés publics. Faits vérifiés le 2026-11-27 sur les textes listés dans « sources ».
const DECRET = 'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-11-27';
const CCAGT = 'CCAG-Travaux, décret n° 2-14-394 du 13 mai 2016 — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-11-27';
const DEMAT = 'Arrêté n° 1692-23 du 23 juin 2023 relatif à la dématérialisation des marchés publics — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/f7e1f098-5568-4021-830c-f7875dcb9a76/AM+1692-23+du+23.06.2023++dematerialisation+FR.pdf?MOD=AJPERES — consulté le 2026-11-27';
const DELAIS = 'Décret n° 2-16-344 fixant les délais de paiement et les intérêts moratoires des commandes publiques — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/364cb0e2-3c51-493e-be4c-284a982e1763/2-16-344+interets+moratoires.pdf?MOD=AJPERES — consulté le 2026-11-27';
const PROJET = 'Projet de décret modifiant le décret n° 2-22-431 (non adopté à la date de la page) — JuriThèque — https://juritheque.com/fr/guides/reforme-marches-publics-maroc — consulté le 2026-11-27';
const CDG = 'Demande de constitution de cautionnement provisoire et notice au verso — Caisse de Dépôt et de Gestion — https://www.cdg.ma/sites/default/files/1_demande_de_constitution_cautionnement_provisoire__0.pdf — consulté le 2026-11-27';

const CDG_DEF_REQ = 'Demande de constitution de cautionnement définitif (IMP-CD 1) — Caisse de Dépôt et de Gestion — https://www.cdg.ma/sites/default/files/demande_de_constitution_de_cautionnement_definitif.pdf — consulté le 2026-12-27';
const CDG_DEF_ATT = 'Attestation de constitution de cautionnement définitif (IMP-ACCD 1) — Caisse de Dépôt et de Gestion — https://www.cdg.ma/sites/default/files/attestation_de_constitution_de_cautionnement_definitif.pdf — consulté le 2026-12-27';

export default [
  {
    slug: 'repondre-appel-offres-maroc',
    title: 'Répondre à un appel d’offres au Maroc : étapes et pièces',
    description: 'Répondre à un appel d’offres public au Maroc en 6 étapes : décision, dossier, pièces administratives et techniques, offre financière, caution, dépôt.',
    modified: '2026-12-24',
    h1: 'Comment répondre à un appel d’offres au Maroc, étape par étape',
    lead: 'Pour répondre à un appel d’offres au Maroc, téléchargez le dossier sur le portail des marchés publics, réunissez les pièces administratives et techniques, chiffrez le bordereau, faites établir la caution provisoire si elle est exigée, puis déposez le pli signé électroniquement avant l’heure limite. Voici chaque étape dans l’ordre.',
    crumb: 'Répondre à un appel d’offres',
    card: ['Répondre à un appel d’offres', 'De la décision de soumissionner au dépôt électronique, puis aux suites de l’ouverture des plis.'],
    keywords: [
      { k: 'comment répondre à un appel d’offre marché public', intent: 'informationnel' },
      { k: 'comment répondre à un appel d’offre btp', intent: 'informationnel' },
      { k: 'comment répondre à un appel d’offre en groupement', intent: 'informationnel' },
      { k: 'appel d’offre maroc marché public', intent: 'informationnel' },
      { k: 'portail des marchés publics', intent: 'informationnel' },
      { k: 'dossier technique appel d’offre maroc', intent: 'informationnel' },
      { k: 'délai de validité des offres', intent: 'informationnel' },
      { k: 'dépôt électronique des offres', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'decider', h2: 'Étape 1 : décider si l’affaire vaut un dossier', toc: 'Décider',
        body: `<p>Un appel d’offres au Maroc, marché public régi par le décret n° 2-22-431, commence par un avis. L’avis d’appel d’offres ouvert paraît sur le portail des marchés publics et dans au moins deux journaux à diffusion nationale, dont un en langue arabe. Le délai de publicité est d’au moins 21 jours avant la séance d’ouverture des plis ; il passe à 40 jours au moins pour les marchés dont l’estimation atteint les seuils fixés par le décret, qui diffèrent selon l’acheteur et le type de marché.</p>
<p>L’avis donne déjà l’objet, le lieu d’exécution, l’estimation du maître d’ouvrage, le montant du cautionnement provisoire s’il est exigé, la date de l’ouverture des plis et, le cas échéant, celle de la visite des lieux. Comment répondre à un appel d’offres de marché public sans y perdre une semaine ? Avant d’aller plus loin, répondez par écrit à cinq questions :</p>
<ul><li>avons-nous la qualification ou les références demandées ?</li><li>les équipes et le matériel sont-ils libres pendant le délai d’exécution ?</li><li>la trésorerie supporte-t-elle les garanties, les achats et l’attente du paiement ?</li><li>pouvons-nous réaliser la prestation avec une marge au niveau de l’estimation affichée ?</li><li>qui prépare chaque partie du pli, et pour quelle date ?</li></ul>`,
      },
      {
        id: 'dossier', h2: 'Étape 2 : télécharger le dossier et lever les doutes', toc: 'Le dossier',
        body: `<p>Le dossier se télécharge sur le portail et il est remis gratuitement, à l’exception de certains plans et documents techniques. Il réunit notamment le cahier des prescriptions spéciales, le règlement de consultation, les modèles de l’acte d’engagement et du bordereau, et la déclaration sur l’honneur. Notre article <a href="articles/lire-cps-reglement-consultation.html">lire le CPS et le règlement de consultation</a> propose une grille de lecture, et notre <a href="guide-marches-publics-maroc.html">guide des marchés publics</a> explique les mots du dossier.</p>
<p>Une question se pose par écrit, avec une date certaine. Elle doit parvenir au maître d’ouvrage au moins sept jours avant l’ouverture des plis, et la réponse intervient au plus tard trois jours avant. Elle est communiquée aux autres concurrents. Si le délai de préparation vous paraît trop court pour des prestations complexes, un report peut être demandé pendant la première moitié du délai de publicité ; il n’est accordé qu’une fois, à l’appréciation de l’acheteur.</p>
<p>Surveillez aussi les modifications du dossier : elles peuvent intervenir jusqu’à sept jours avant la séance, et au-delà par un avis rectificatif qui la reporte.</p>`,
      },
      {
        id: 'pieces', h2: 'Étape 3 : réunir le dossier administratif et technique', toc: 'Les pièces',
        body: `<p>Au moment de l’offre, le dossier administratif comprend en principe la preuve des pouvoirs du signataire, la déclaration sur l’honneur, le cautionnement provisoire quand il est demandé et, pour un groupement, sa convention. Pour des prestations courantes, le dossier technique d’un appel d’offres au Maroc tient en une note sur les moyens humains et techniques et sur les prestations déjà réalisées, avec le plan de charge si le règlement le prévoit. Les prestations non courantes demandent en plus des attestations de référence. Lorsqu’un système de qualification et de classification s’applique, le certificat correspondant remplace une partie de ces pièces.</p>
<p>Vous vous demandez comment répondre à un appel d’offres BTP ? Commencez par la qualification exigée. Les autres conditions de participation se vérifient aussi avant tout : capacités requises, situation fiscale régulière, affiliation et déclarations à la CNSS à jour, activité en rapport avec l’objet. La <a href="articles/sous-traitance-marche-public-maroc.html">sous-traitance en marché public</a> annoncée ne doit pas dépasser la moitié du marché ni porter sur son lot principal.</p>
<h3>Comment répondre à un appel d’offres en groupement</h3>
<p>Le <a href="articles/groupement-entreprises-marche-public-maroc.html">groupement d’entreprises</a> est conjoint, chaque membre exécutant une partie distincte, ou solidaire. La convention désigne un mandataire et répartit les rôles. Pour des travaux soumis à qualification, chaque membre doit détenir son certificat.</p>`,
      },
      {
        id: 'prix', h2: 'Étape 4 : chiffrer et signer l’offre financière', toc: 'Le prix',
        body: `<p>L’offre financière réunit l’acte d’engagement et, selon le type de prix, le bordereau des prix avec le détail estimatif, ou le bordereau du prix global avec sa décomposition. Les modèles du dossier ne se modifient pas : un libellé, une unité ou une quantité différente expose à l’écartement. La méthode et un exemple chiffré figurent dans <a href="articles/bordereau-prix-offre-financiere.html">préparer son offre financière</a>, avec notre <a href="modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html">modèle Excel de BPDE et checklist</a>.</p>
<p>Lancez la caution dès le début, car la banque a ses propres délais : voir <a href="articles/cautionnement-provisoire.html">le cautionnement provisoire</a>. Le CPS et le règlement de consultation se joignent paraphés et signés, avec la mention « lu et accepté ».</p>`,
      },
      {
        id: 'depot', h2: 'Étape 5 : le dépôt électronique des offres', toc: 'Déposer',
        body: `<p>Depuis le 1er septembre 2023, l’arrêté n° 1692-23 organise le dépôt par voie électronique sur le portail des marchés publics. En pratique :</p>
<ol><li>créez le compte de l’entreprise et obtenez un certificat de signature électronique avant d’en avoir besoin ;</li><li>placez chaque pièce dans l’enveloppe électronique prévue et signez-la individuellement ;</li><li>déposez le pli, que le portail chiffre et horodate ;</li><li>conservez l’accusé de réception.</li></ol>
<p>Un pli arrivé après la date limite est rejeté automatiquement. Un pli déposé peut être retiré avant l’heure de la séance avec le même certificat, puis remplacé. Fixez une échéance interne deux jours avant la date officielle.</p>
<table><thead><tr><th>Jours avant l’ouverture (exemple)</th><th>À terminer</th></tr></thead><tbody><tr><td>J-18</td><td>Décision, lecture du dossier, demande à la banque</td></tr><tr><td>J-12</td><td>Questions envoyées, consultation des fournisseurs</td></tr><tr><td>J-6</td><td>Prix arrêtés, pièces contrôlées</td></tr><tr><td>J-2</td><td>Signature et dépôt</td></tr></tbody></table>`,
      },
      {
        id: 'apres', h2: 'Étape 6 : après l’ouverture des plis', toc: 'Les suites',
        body: `<p>La première séance est publique. Si votre offre est la mieux placée, la commission vous demande, par lettre recommandée, de compléter le dossier : attestation fiscale et attestation CNSS de moins d’un an, certificat d’immatriculation au registre de commerce (modèle 9) le cas échéant, autorisations requises. Elle fixe un délai qui ne peut être inférieur à sept jours.</p>
<p>Le délai de validité des offres est de 60 jours à compter de l’ouverture des plis ; une prorogation suppose votre accord. L’approbation du marché doit en principe être notifiée dans ce délai, prorogé le cas échéant. Un concurrent écarté reçoit les motifs et dispose de cinq jours suivant la réception de cette lettre pour les contester auprès du maître d’ouvrage.</p>
<p>Un projet de décret modifiant le décret n° 2-22-431 était en préparation en 2026. Au 27 novembre 2026, nous n’avons pas trouvé sa publication au Bulletin officiel : vérifiez le texte en vigueur à la date de l’avis.</p>`,
      },
      {
        id: 'suivi', h2: 'Garder le fil de chaque dossier', toc: 'Suivi',
        body: `<p>Un tableau partagé suffit pour démarrer : une ligne par consultation, la décision, la date limite, la caution et les pièces à renouveler. Dans Mosaid, formule Marchés, le dossier d’appel d’offres garde les étapes, les lots, le calendrier, les pièces à réunir et à renouveler, et le bordereau. Le dépôt reste à faire par vous sur le portail, et la veille automatique des avis ne fait pas partie de l’offre aujourd’hui. Voir le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a>.</p>`,
      },
    ],
    faq: [
      ['Les très petites entreprises ont-elles une place dans la commande publique ?', 'Le décret impose aux maîtres d’ouvrage de réserver 30 % du montant prévisionnel de leurs marchés annuels aux très petites, petites et moyennes entreprises installées au Maroc, aux coopératives et aux auto-entrepreneurs. Les conditions d’application sont fixées par arrêté.'],
      ['La visite des lieux est-elle obligatoire ?', 'Selon le décret, l’absence à la réunion ou à la visite ne peut pas justifier l’élimination. Vous ne pourrez toutefois pas contester le procès-verbal qui en rend compte si vous n’y étiez pas.'],
      ['Que se passe-t-il si une pièce manque ?', 'La commission écarte les concurrents qui n’ont pas présenté les pièces exigées. Certaines erreurs matérielles peuvent être corrigées à sa demande, mais il ne faut pas compter dessus : contrôlez la liste du règlement de consultation ligne par ligne.'],
    ],
    related: ['lire-cps-reglement-consultation', 'cautionnement-provisoire', 'bordereau-prix-offre-financiere'],
    sources: [DECRET, DEMAT, PROJET],
  },
  {
    slug: 'cautionnement-provisoire',
    title: 'Cautionnement provisoire : montant (2 % max) et mainlevée',
    description: 'Cautionnement provisoire : au plus 2 % de l’estimation, fixé par l’avis, rendu 48 h après l’envoi de la lettre aux concurrents écartés. Constitution.',
    modified: '2026-12-17',
    h1: 'Cautionnement provisoire : montant, constitution et mainlevée',
    lead: 'Le cautionnement provisoire est la garantie qui accompagne votre offre dans un marché public. Son montant, écrit dans l’avis, ne dépasse pas 2 % de l’estimation du maître d’ouvrage. Il vous est rendu si votre offre est écartée ; il peut rester acquis à l’acheteur si vous retirez l’offre ou refusez de signer.',
    crumb: 'Cautionnement provisoire',
    card: ['Cautionnement provisoire', 'Montant, constitution, rejet, confiscation et restitution de la garantie de soumission.'],
    keywords: [
      { k: 'cautionnement provisoire', intent: 'informationnel' },
      { k: 'caution provisoire marché public', intent: 'informationnel' },
      { k: 'montant du cautionnement provisoire', intent: 'informationnel' },
      { k: 'cautionnement provisoire cdg', intent: 'transactionnel' },
      { k: 'cautionnement provisoire des appels d’offres', intent: 'informationnel' },
      { k: 'mainlevée du cautionnement provisoire', intent: 'informationnel' },
      { k: 'récupérer la caution provisoire', intent: 'informationnel' },
      { k: 'caution personnelle et solidaire', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'role', h2: 'À quoi sert cette garantie', toc: 'Rôle',
        body: `<p>Le cautionnement provisoire couvre le sérieux de la soumission. Il protège l’acheteur public contre un concurrent qui retire son offre, refuse de signer ou ne donne pas suite à l’attribution. Il ne garantit pas la bonne exécution des travaux : ce rôle revient au cautionnement définitif, expliqué dans <a href="articles/caution-definitive-retenue-garantie.html">caution définitive et retenue de garantie</a>.</p>
<p>Il n’est pas systématique. Lorsque le maître d’ouvrage l’exige, le cahier des prescriptions spéciales fixe la garantie à produire et l’avis indique sa valeur en dirhams. Les autres mots du dossier sont expliqués dans notre <a href="guide-marches-publics-maroc.html">guide des marchés publics</a>.</p>`,
      },
      {
        id: 'montant', h2: 'Montant du cautionnement provisoire : un plafond de 2 %', toc: 'Montant',
        body: `<p>Le décret n° 2-22-431 veut un montant exprimé en valeur, qui ne dépasse pas 2 % de l’estimation du coût des prestations établie par le maître d’ouvrage. Vous n’avez donc aucun taux à calculer vous-même : reprenez la somme écrite dans le dossier, au dirham près.</p>
<p><strong>Exemple inventé :</strong> pour une estimation de 1 200 000 DH, le plafond est de 24 000 DH. Si l’avis demande 20 000 DH, la garantie doit couvrir au moins 20 000 DH. Une attestation de 19 500 DH est insuffisante, même si l’écart paraît minime.</p>`,
      },
      {
        id: 'constituer', h2: 'Comment la constituer', toc: 'Constituer',
        body: `<p>Deux formes apparaissent dans les textes : le cautionnement lui-même, justifié par un récépissé, ou l’attestation de la caution personnelle et solidaire qui en tient lieu, délivrée par un établissement agréé, le plus souvent votre banque.</p>
<h3>Le cautionnement provisoire à la CDG</h3>
<p>La notice de la Caisse de Dépôt et de Gestion (formulaire édition 2014) indique qu’elle reçoit les cautionnements en numéraire ou en valeurs des soumissionnaires. Le dépôt se fait au siège de la caisse à Rabat ou auprès des comptables du Trésor qui agissent en qualité de correspondants, et donne lieu à un récépissé. Confirmez la procédure du moment auprès de la CDG ou de la trésorerie avant de vous déplacer.</p>
<h3>La voie électronique</h3>
<p>L’arrêté n° 1692-23 prévoit que la constitution et la restitution des garanties passent par voie électronique, selon les conditions du portail des marchés publics. La demande est adressée à l’organisme agréé, qui délivre la garantie signée. Demandez à votre banque comment elle traite cette opération et sous quel délai, puis intégrez ce délai à votre planning de soumission.</p>`,
      },
      {
        id: 'rejet', h2: 'Les motifs de rejet à contrôler avant le dépôt', toc: 'Rejet',
        body: `<p>La commission écarte le concurrent dont le récépissé ou l’attestation n’est pas original, dont l’objet ne correspond pas à l’appel d’offres, dont le montant est inférieur à la somme demandée, ou qui comporte des réserves ou des restrictions. Relisez :</p>
<table><thead><tr><th>Mention</th><th>À comparer avec</th></tr></thead><tbody><tr><td>Raison sociale du soumissionnaire</td><td>Acte d’engagement et déclaration sur l’honneur</td></tr><tr><td>Référence, objet et lot</td><td>Avis et règlement de consultation</td></tr><tr><td>Bénéficiaire</td><td>Désignation du maître d’ouvrage</td></tr><tr><td>Montant en chiffres et en lettres</td><td>Valeur affichée dans l’avis</td></tr><tr><td>Conditions et durée</td><td>Absence de réserve</td></tr></tbody></table>
<p>En groupement, la garantie peut être souscrite sous plusieurs formes admises par le décret, et elle précise qu’elle est délivrée dans le cadre du groupement.</p>`,
      },
      {
        id: 'perte', h2: 'Quand la somme reste acquise à l’acheteur', toc: 'Confiscation',
        body: `<p>Le décret cite principalement les cas suivants :</p>
<ul><li>le concurrent retire son offre pendant son délai de validité, fixé à 60 jours et éventuellement prorogé avec son accord ;</li><li>l’attributaire pressenti ne répond pas à la demande de la commission, ne produit pas les pièces conformes, ne confirme pas les corrections ou ne régularise pas les discordances ;</li><li>l’attributaire refuse de signer le marché ;</li><li>le titulaire refuse d’accuser réception de l’approbation notifiée dans les délais ;</li><li>un groupement est défaillant, quel que soit le membre en cause.</li></ul>
<p>Pour les travaux, le CCAG ajoute le cas du titulaire qui ne constitue pas le cautionnement définitif dans le délai prévu. Et l’absence de garantie exigée ne supprime pas le risque : le décret applique alors, dans ces situations, une pénalité de 1 % de l’estimation.</p>`,
      },
      {
        id: 'restitution', h2: 'Récupérer la caution provisoire', toc: 'Récupérer',
        body: `<table><thead><tr><th>Votre situation</th><th>Ce que prévoient les textes</th></tr></thead><tbody><tr><td>Offre écartée</td><td>L’original du récépissé ou de l’attestation est restitué dans les 48 heures suivant l’envoi de la lettre qui informe les concurrents éliminés</td></tr><tr><td>Refus de proroger la validité</td><td>Mainlevée au plus tard 48 heures après la date limite de réponse</td></tr><tr><td>Titulaire du marché</td><td>Restitution ou libération après constitution du cautionnement définitif (travaux)</td></tr></tbody></table>
<p>La mainlevée du cautionnement provisoire se demande au maître d’ouvrage, désormais à travers le portail pour les garanties électroniques. Pour un dépôt en numéraire, la notice de la CDG subordonne le remboursement à la mainlevée et à l’original du récépissé.</p>
<p>Chaque semaine, listez les garanties dont la procédure est close sans mainlevée reçue, puis relancez par écrit. Transmettez ensuite la mainlevée à la banque et vérifiez que l’engagement a disparu de votre relevé.</p>`,
      },
      {
        id: 'registre', h2: 'Tenir un registre des garanties', toc: 'Registre',
        body: `<p>Notez pour chaque ligne la consultation, la banque, le montant, la date d’émission, l’état et la date de la mainlevée. Mosaid, formule Marchés, tient ce registre et suit la libération ou la saisie de chaque caution. Il n’émet aucune garantie bancaire. Voir le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a>.</p>`,
      },
    ],
    faq: [
      ['Le cautionnement provisoire des appels d’offres est-il toujours obligatoire ?', 'Non. Il est dû lorsque le maître d’ouvrage l’exige ; l’avis et le dossier le précisent avec son montant. En son absence, une pénalité de 1 % de l’estimation reste prévue dans les cas qui auraient entraîné la perte de la garantie.'],
      ['Une caution provisoire de marché public peut-elle servir pour une autre consultation ?', 'Non en pratique : la commission écarte une garantie dont l’objet ne correspond pas à l’appel d’offres. Demandez une garantie par consultation, et par lot lorsque le dossier le prévoit.'],
    ],
    related: ['caution-definitive-retenue-garantie', 'repondre-appel-offres-maroc'],
    sources: [DECRET, CCAGT, DEMAT, CDG],
  },
  {
    slug: 'caution-definitive-retenue-garantie',
    title: 'Caution définitive et retenue de garantie : taux et calcul',
    description: 'Sauf clause du CPS : caution définitive de 3 % du marché sous 20 jours, retenue de 10 % par acompte plafonnée à 7 %, rendues à la réception définitive.',
    modified: '2026-12-27',
    h1: 'Caution définitive et retenue de garantie au Maroc : taux, calcul et mainlevée',
    lead: 'Sauf clause contraire du CPS, le cautionnement définitif vaut 3 % du montant initial du marché et se constitue dans les 20 jours suivant la notification de l’approbation ; la retenue de garantie prélève 10 % de chaque acompte jusqu’à 7 % du marché. Les deux sont libérés à la réception définitive.',
    crumb: 'Caution définitive et retenue',
    card: ['Caution définitive et retenue de garantie', 'Taux, délais, exemple chiffré et restitution des garanties d’un marché de travaux.'],
    keywords: [
      { k: 'caution définitive marchés publics maroc', intent: 'informationnel' },
      { k: 'montant du cautionnement définitif', intent: 'informationnel' },
      { k: 'retenue de garantie maroc', intent: 'informationnel' },
      { k: 'calcul retenue de garantie marché public maroc', intent: 'informationnel' },
      { k: 'retenue de garantie marché public', intent: 'informationnel' },
      { k: 'mainlevée caution définitive', intent: 'informationnel' },
      { k: 'caution de retenue de garantie', intent: 'transactionnel' },
      { k: 'caution définitive cdg', intent: 'transactionnel' },
      { k: 'attestation de constitution de cautionnement définitif', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'difference', h2: 'Deux garanties, deux mécanismes', toc: 'Différences',
        body: `<p>Dans les marchés de travaux régis par le CCAG-Travaux, les garanties pécuniaires sont le <a href="articles/cautionnement-provisoire.html">cautionnement provisoire</a>, le cautionnement définitif et la retenue de garantie. Le cahier des prescriptions spéciales fixe leur importance et peut dispenser le titulaire de tout ou partie.</p>
<table><thead><tr><th></th><th>Cautionnement définitif</th><th>Retenue de garantie</th></tr></thead><tbody><tr><td>Naissance</td><td>Constitué après la notification de l’approbation</td><td>Prélevée sur les acomptes au fil des paiements</td></tr><tr><td>Taux à défaut de clause du CPS</td><td>3 % du montant initial</td><td>10 % de chaque acompte</td></tr><tr><td>Limite</td><td>Montant fixé au départ</td><td>Arrêt à 7 % du montant initial augmenté des avenants</td></tr><tr><td>Fin</td><td>Réception définitive</td><td>Réception définitive</td></tr></tbody></table>
<p>Les définitions de ces garanties figurent aussi dans notre <a href="guide-marches-publics-maroc.html">guide des marchés publics</a>.</p>`,
      },
      {
        id: 'definitif', h2: 'Constituer le cautionnement définitif', toc: 'Cautionnement définitif',
        body: `<p>Sauf stipulation contraire du CPS, le montant du cautionnement définitif est égal à 3 % du montant initial du marché, arrondi au dirham supérieur. Pour un marché alloti, il est fixé lot par lot.</p>
<p>Le délai est court : <strong>20 jours à compter de la notification de l’approbation</strong>. La demande à la banque se prépare donc dès l’annonce de l’attribution. Le retard est lourd de conséquences, puisque le cautionnement provisoire peut alors rester acquis à l’acheteur ; sans cautionnement provisoire, une pénalité de 1 % du montant initial s’applique. L’ordre de service de commencement suppose par ailleurs la constitution de la garantie lorsqu’elle est exigée.</p>
<p>La caution définitive des marchés publics au Maroc peut prendre la forme d’une caution personnelle et solidaire d’un établissement agréé. Depuis le 1er juillet 2024, la dématérialisation prévue par l’arrêté n° 1692-23 couvre aussi cette garantie et celles qui remplacent la retenue.</p>`,
      },
      {
        id: 'cdg', h2: 'Caution définitive à la CDG et attestation de constitution', toc: 'Caution définitive CDG',
        body: `<p>Une entreprise choisit entre une <strong>banque agréée</strong> (caution personnelle et solidaire, qui évite d’immobiliser de la trésorerie moyennant des frais bancaires) et un dépôt réel de <strong>caution définitive CDG</strong> en numéraire ou en valeurs, par exemple si sa ligne bancaire est saturée. Selon l’article 2 du dahir n° 1-59-074 du 10 février 1959 cité sur les formulaires officiels de la Caisse de Dépôt et de Gestion, la CDG reçoit exclusivement les cautionnements réels des marchés publics ; les sommes déposées produisent en outre une rémunération nette d’impôts lors du remboursement.</p>
<p><strong>Étapes et documents pour déposer à la CDG :</strong></p>
<ol><li>Remplir le formulaire officiel <em>Demande de constitution de cautionnement définitif</em> (IMP-CD 1) : identité ou raison sociale, adresse, CIN, identifiant fiscal, montant en chiffres et en lettres, administration bénéficiaire et référence exacte du marché.</li><li>Effectuer le versement soit au siège de la CDG à Rabat (Caissier Général, place Moulay El Hassan), soit auprès d’une trésorerie régionale, préfectorale ou provinciale agissant comme correspondant de la CDG.</li><li>Conserver les deux justificatifs remis : le <strong>récépissé de versement</strong> et l’<strong>attestation de constitution de cautionnement définitif</strong> (IMP-ACCD 1), adressée au maître d’ouvrage. Ce document officiel précise qu’il « ne fait qu’une seule et même chose avec le récépissé de versement ».</li></ol>
<p><strong>Récupérer les fonds :</strong> contrairement au cautionnement provisoire, le cautionnement définitif est remboursé <strong>uniquement par les services de la CDG</strong> (et non par le comptable du Trésor local). Il faut produire la mainlevée du maître d’ouvrage et l’original du récépissé de versement (en cas de perte, une déclaration de perte auprès des autorités compétentes ; si le maître d’ouvrage a joint le titre aux pièces de dépense, une attestation de sa part est exigée). Le remboursement s’effectue par virement sur RIB à 24 chiffres, chèque CDG ou paiement auprès du comptable pour les personnes physiques, intérêts nets inclus.</p>`,
      },
      {
        id: 'retenue', h2: 'Calcul de la retenue de garantie', toc: 'Calcul',
        body: `<p>Le calcul de la retenue de garantie d’un marché public au Maroc part des acomptes. À défaut de clause différente, chaque acompte est payé après retenue d’un dixième. La retenue cesse de croître lorsqu’elle atteint 7 % du montant initial, augmenté le cas échéant des <a href="articles/avenant-marche-public-travaux.html">avenants du marché</a> (voir notre <a href="modeles/modele-avenant-marche-public.html">modèle d’avenant Word</a>). Le CPS peut aussi prévoir un paiement sans retenue.</p>
<p><strong>Exemple inventé :</strong> marché de 1 500 000 DH toutes taxes comprises, sans avenant. Le cautionnement définitif est de 45 000 DH et le plafond de retenue de 105 000 DH.</p>
<table><thead><tr><th>Acompte</th><th>Travaux de la période</th><th>Retenue</th><th>Retenue cumulée</th><th>Net</th></tr></thead><tbody><tr><td>1</td><td>300 000</td><td>30 000</td><td>30 000</td><td>270 000</td></tr><tr><td>2</td><td>500 000</td><td>50 000</td><td>80 000</td><td>450 000</td></tr><tr><td>3</td><td>400 000</td><td>25 000</td><td>105 000</td><td>375 000</td></tr><tr><td>4</td><td>300 000</td><td>0</td><td>105 000</td><td>300 000</td></tr></tbody></table>
<p>Au troisième acompte, un dixième ferait 40 000 DH, mais seuls 25 000 DH manquent pour atteindre le plafond. L’exemple ignore les avances, la révision des prix et les pénalités, qui modifient un décompte réel. Refaites le calcul avec vos chiffres dans notre <a href="outils/calculateur-retenue-garantie-btp.html">calculateur de retenue de garantie</a> ; la retenue s’inscrit sur chaque <a href="articles/attachements-decomptes-travaux.html">décompte provisoire</a>.</p>`,
      },
      {
        id: 'remplacer', h2: 'Remplacer la retenue par une caution', toc: 'Remplacement',
        body: `<p>La retenue de garantie comme le cautionnement peuvent être remplacés par des cautions personnelles et solidaires ; pour la retenue, on parle de caution de retenue de garantie. Pour la retenue, la caution se constitue soit en une fois pour la totalité, soit par tranches égales à la retenue de chaque décompte. Comparez le coût annuel de l’engagement bancaire avec la trésorerie libérée sur la durée des travaux et de la garantie.</p>
<p>Si l’établissement perd son agrément, le titulaire dispose de 20 jours après notification et mise en demeure pour constituer une autre garantie ; à défaut, une retenue équivalente au cautionnement définitif est opérée d’office sur ses décomptes.</p>`,
      },
      {
        id: 'restitution', h2: 'Mainlevée et restitution à la réception définitive', toc: 'Restitution',
        body: `<p>Le cautionnement définitif est restitué et la retenue payée, ou les cautions libérées par une mainlevée du maître d’ouvrage, dès la signature du procès-verbal de réception définitive, sous réserve des mesures prévues en cas de manquement. Avec des réceptions définitives partielles, la restitution suit au prorata des travaux réceptionnés.</p>
<p>Le décret n° 2-16-344 fixe la même date pour le paiement des retenues et la libération des cautions. Passé cette date, il ouvre droit à des intérêts moratoires.</p>
<p>La mainlevée de la caution définitive ne vient pas d’elle-même dans vos dossiers. Préparez-la :</p>
<ol><li>demandez la réception définitive par écrit au moins 20 jours avant la fin du délai de garantie ;</li><li>levez les imperfections signalées et remettez les plans de récolement ;</li><li>obtenez le procès-verbal signé ;</li><li>demandez la mainlevée, transmettez-la à la banque et contrôlez la libération.</li></ol>
<p>Le détail des réceptions figure dans <a href="articles/penalites-retard-reception-travaux.html">pénalités de retard et réception des travaux</a>.</p>`,
      },
      {
        id: 'suivre', h2: 'Ce qu’il faut suivre pour chaque marché', toc: 'Suivi',
        body: `<p>Montant de chaque garantie, banque, échéance de constitution, retenue cumulée, date prévue de réception définitive et mainlevée reçue : ces six informations évitent la plupart des oublis. Dans Mosaid, formule Marchés, vous enregistrez les cautions et suivez leur libération, à côté des conditions du contrat et des réceptions. La solution n’émet pas de garantie. Voir le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a>.</p>`,
      },
    ],
    faq: [
      ['La retenue de garantie est-elle toujours de 10 % ?', 'C’est la règle du CCAG-Travaux à défaut de stipulation différente, avec un plafond de 7 % du montant initial augmenté des avenants. Le cahier des prescriptions spéciales peut prévoir autre chose : lisez-le avant de chiffrer.'],
      ['Peut-on récupérer la retenue à la réception provisoire ?', 'Selon le CCAG-Travaux, la restitution intervient à la réception définitive, ou au prorata en cas de réceptions définitives partielles. Un remplacement par caution peut en revanche éviter l’immobilisation de trésorerie.'],
      ['Ces règles valent-elles pour un chantier privé ?', 'Non. Elles concernent les marchés publics soumis au CCAG-Travaux. En privé, la retenue et les garanties résultent du contrat signé entre les parties.'],
      ['À quoi sert l’attestation de constitution de cautionnement définitif de la CDG ?', 'Délivrée avec le récépissé de versement (modèle IMP-ACCD 1), elle prouve au maître d’ouvrage que le cautionnement définitif réel a bien été déposé à la CDG ou auprès d’une trésorerie correspondante.'],
      ['Une trésorerie locale peut-elle rembourser une caution définitive CDG ?', 'Non. D’après les formulaires officiels CDG (IMP-CD 1 et IMP-ACCD 1), la restitution du cautionnement définitif relève exclusivement des services de la CDG, sur mainlevée du maître d’ouvrage et récépissé original.'],
    ],
    related: ['cautionnement-provisoire', 'penalites-retard-reception-travaux', 'attachements-decomptes-travaux'],
    sources: [CCAGT, DELAIS, DEMAT, CDG_DEF_REQ, CDG_DEF_ATT],
  },
  {
    slug: 'lire-cps-reglement-consultation',
    title: 'Lire un dossier d’appel d’offres : CPS et règlement',
    description: 'CPS et règlement de consultation d’un marché public au Maroc : contenu, ordre de lecture, points à risque, questions à poser et délais.',
    h1: 'Lire un dossier d’appel d’offres : CPS et règlement de consultation',
    lead: 'Un dossier se lit avec un stylo et une liste de questions. Le règlement dit comment vous serez jugé ; le cahier des prescriptions spéciales dit ce à quoi vous vous engagez.',
    crumb: 'CPS et règlement',
    card: ['Lire le CPS et le règlement', 'Une grille de lecture pour repérer les conditions, les risques et les questions à poser.'],
    keywords: [
      { k: 'cps marché public maroc', intent: 'informationnel' },
      { k: 'règlement de consultation marché public maroc', intent: 'informationnel' },
      { k: 'dossier d’appel d’offre maroc', intent: 'informationnel' },
      { k: 'cahier des prescriptions spéciales', intent: 'informationnel' },
      { k: 'cps marché public', intent: 'informationnel' },
      { k: 'demande d’éclaircissement', intent: 'informationnel' },
      { k: 'critères d’admissibilité', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'contenu', h2: 'Ce que contient le dossier', toc: 'Contenu',
        body: `<p>Selon le décret n° 2-22-431, un dossier d’appel d’offres au Maroc comprend notamment la copie de l’avis, le cahier des prescriptions spéciales, les plans et documents techniques le cas échéant, le modèle d’acte d’engagement, les modèles de bordereaux et de détail estimatif, les modèles de déclaration sur l’honneur et de plan de charge, et le règlement de consultation.</p>
<p>Commencez par vérifier que le téléchargement est complet et notez sa date. Puis lisez dans cet ordre : avis, règlement, CPS, bordereau, plans. Ainsi, vous découvrez une condition éliminatoire avant d’avoir passé des jours sur les prix.</p>`,
      },
      {
        id: 'reglement', h2: 'Le règlement de consultation : les règles du jeu', toc: 'Règlement',
        body: `<p>Le règlement de consultation d’un marché public au Maroc fixe les conditions de présentation des offres et les critères d’attribution. Cherchez-y :</p>
<ul><li>la liste exacte des pièces à fournir ;</li><li>les critères d’admissibilité, avec leurs éventuels coefficients et le seuil de la note technique ;</li><li>l’offre technique ou les prospectus exigés, et leur lieu de dépôt ;</li><li>les variantes autorisées ;</li><li>le nombre maximal de lots attribuables à un même concurrent ;</li><li>les prix unitaires principaux désignés, s’il y en a ;</li><li>la langue des pièces.</li></ul>
<p>Pour les travaux, le décret précise qu’après l’admission, le seul critère d’attribution est l’offre économiquement la plus avantageuse, appréciée par rapport à un prix de référence. Une excellente note technique ne compense donc pas un prix mal placé ; elle permet de rester dans la course.</p>`,
      },
      {
        id: 'cps', h2: 'Le CPS : vos obligations pendant le marché', toc: 'CPS',
        body: `<p>Le CPS d’un marché public au Maroc fixe les clauses propres à ce marché. Il doit au moins traiter le mode de passation, les parties, l’objet et le lieu, l’ordre de priorité des pièces, le prix, le délai d’exécution, les conditions de réception, de règlement, d’avances et de résiliation. Il peut déroger au cahier des clauses administratives générales, et doit alors indiquer les articles concernés. Le reste du CCAG s’applique sans être recopié (pour les études et maîtrise d’œuvre, voir le <a href="articles/ccag-emo-maroc.html">CCAG-EMO au Maroc</a>).</p>
<p>Pour des travaux, plusieurs valeurs du <a href="guides/ccag-travaux-maroc.html">CCAG-Travaux</a> jouent « sauf stipulation différente » : relevez systématiquement ce que votre CPS en fait.</p>
<table><thead><tr><th>Sujet</th><th>Valeur du CCAG-T à défaut de clause</th><th>Question de lecture</th></tr></thead><tbody><tr><td>Cautionnement définitif</td><td>3 % du montant initial</td><td>Le taux est-il différent ?</td></tr><tr><td>Retenue de garantie</td><td>10 % des acomptes, plafond 7 %</td><td>Est-elle maintenue ?</td></tr><tr><td>Pénalité de retard</td><td>1/1000 du montant par jour, plafond 8 %</td><td>Quel taux, quels délais partiels ?</td></tr><tr><td>Délai de garantie</td><td>12 mois</td><td>Est-il allongé ?</td></tr></tbody></table>
<p>Regardez aussi la <a href="guides/revision-prix-marches-btp-index-bat6.html">formule de révision des prix et le barème d’indexation</a>, les approvisionnements payables, les garanties particulières, les assurances et la clause de main-d’œuvre locale, dont le taux est fixé par le CPS dans la limite de 20 % de l’effectif requis.</p>`,
      },
      {
        id: 'contradictions', h2: 'Traquer les contradictions', toc: 'Contradictions',
        body: `<p>Confrontez les quantités du détail estimatif avec les plans, le descriptif technique avec les libellés des prix, et le délai du CPS avec le planning que vous croyez réaliste. Une visite des lieux, quand elle est organisée, répond à des questions qu’aucun plan ne montre.</p>
<p>Une fois le marché conclu, le CCAG-Travaux classe les pièces par priorité : acte d’engagement, CPS, bordereau, détail estimatif, puis les autres documents, le CCAG fermant la liste. En cas de contradiction hors offre financière, le document le mieux classé l’emporte, sous réserve des règles du cahier.</p>`,
      },
      {
        id: 'questions', h2: 'Poser ses questions à temps', toc: 'Questions',
        body: `<p>Une demande d’éclaircissement s’envoie par un moyen donnant date certaine, au moins sept jours avant l’ouverture des plis. La réponse arrive au plus tard trois jours avant et profite à tous les concurrents. Formulez une question par point, citez le document, la page et l’article, et proposez les deux lectures possibles.</p>
<p>Si le dossier contient des clauses discriminatoires ou disproportionnées par rapport à son objet, le décret ouvre une réclamation auprès du maître d’ouvrage, recevable à compter de la publication de l’avis et au plus tard le cinquième jour après la publication du résultat. N’attendez pas ce dernier moment.</p>
<p>Enfin, le CPS et le règlement se remettent paraphés et signés avec la mention « lu et accepté ». Signez-les après les avoir réellement lus.</p>`,
      },
      {
        id: 'fiche', h2: 'La fiche de synthèse d’une page', toc: 'Fiche',
        body: `<p>Résumez le dossier sur une page : dates, garanties, pièces, risques, questions ouvertes, décision. La personne qui chiffre et celle qui signe partagent ainsi la même lecture. Voir ensuite <a href="articles/repondre-appel-offres-maroc.html">les étapes de la réponse</a>.</p>
<p>Dans Mosaid, formule Marchés, vous rangez le CPS dans le dossier, à côté des pièces à réunir et du calendrier. Un avis de l’intelligence artificielle sur le dossier existe en pilote, activé à la demande ; il ne remplace pas votre lecture. Voir le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a>.</p>`,
      },
    ],
    faq: [
      ['Quelle différence entre le CPS et le CCAG ?', 'Le CCAG contient les clauses administratives générales d’une catégorie de marchés et il est approuvé par décret. Le CPS contient les clauses propres à votre marché et signale les articles auxquels il déroge.'],
      ['Le dossier peut-il changer après sa publication ?', 'Oui, à titre exceptionnel et sans changer l’objet. Les modifications sont communiquées aux concurrents qui ont téléchargé le dossier. Au-delà de sept jours avant la séance, un avis rectificatif doit la reporter.'],
    ],
    related: ['repondre-appel-offres-maroc', 'bordereau-prix-offre-financiere', 'penalites-retard-reception-travaux'],
    sources: [DECRET, CCAGT],
  },
  {
    slug: 'bordereau-prix-offre-financiere',
    title: 'Bordereau des prix (BPDE) : remplir l’offre financière',
    description: 'Le bordereau des prix-détail estimatif (BPDE) donne le prix de chaque poste et le total de l’offre. Sous-détail chiffré, contrôles et modèle Excel.',
    modified: '2026-12-17',
    h1: 'Bordereau des prix-détail estimatif (BPDE) : préparer son offre financière',
    lead: 'Le bordereau des prix-détail estimatif (BPDE) donne un prix unitaire pour chaque poste du dossier et le multiplie par les quantités prévues : son total, reporté sur l’acte d’engagement, est votre offre. Voici la méthode, les contrôles de forme, le prix de référence avec un exemple inventé, et un modèle Excel.',
    crumb: 'Offre financière',
    card: ['Bordereau et offre financière', 'Construire ses prix, éviter les erreurs de forme et comprendre le prix de référence.'],
    keywords: [
      { k: 'bordereau des prix estimatif', intent: 'informationnel' },
      { k: 'offre financière marché public maroc', intent: 'informationnel' },
      { k: 'offre anormalement basse', intent: 'informationnel' },
      { k: 'offre excessive', intent: 'informationnel' },
      { k: 'prix de référence marché public', intent: 'informationnel' },
      { k: 'acte d’engagement marché public', intent: 'informationnel' },
      { k: 'sous-détail des prix', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'composition', h2: 'Ce que comprend l’offre', toc: 'Composition',
        body: `<p>L’offre financière d’un marché public au Maroc comprend l’acte d’engagement et, pour un marché à prix unitaires, le bordereau des prix et le détail estimatif, parfois réunis en un seul bordereau des prix-détail estimatif. Pour un marché à prix global, il s’agit du bordereau du prix global et de la décomposition du montant global. S’ajoutent, quand le dossier les demande, le sous-détail des prix et le bordereau des prix pour approvisionnements.</p>
<p>Partez toujours du modèle remis dans le dossier. Le bordereau des prix-détail estimatif, que l’on appelle aussi bordereau des prix estimatif, se remplit ligne par ligne sans en changer la forme. Pour vous entraîner ou contrôler vos totaux, notre <a href="modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html">modèle Excel de BPDE</a> calcule le HT, la TVA et le TTC. L’acte d’engagement d’un marché public, lui, vous lie sur le prix total.</p>
<p>La différence a des effets pendant l’exécution. À prix unitaires, les sommes dues résultent des quantités réellement exécutées. À prix global, le forfait couvre les prestations prévues, même si une quantité de la décomposition était mal estimée. Si un ouvrage imprévu n’apparaît dans aucun poste du bordereau en cours de chantier, consultez notre guide sur les <a href="articles/travaux-hors-bordereau-marche-public.html">travaux hors bordereau et prix nouveaux</a>.</p>`,
      },
      {
        id: 'construire', h2: 'Construire un prix unitaire', toc: 'Prix unitaire',
        body: `<p>Le prix du marché comprend le bénéfice, les droits, impôts et taxes, les frais généraux, les faux frais et plus largement toutes les dépenses induites jusqu’à l’exécution. Bâtissez chaque poste important à partir d’un sous-détail.</p>
<p><strong>Exemple inventé</strong> pour un mètre carré d’enduit :</p>
<table><thead><tr><th>Élément</th><th>Montant en DH hors taxes</th></tr></thead><tbody><tr><td>Matériaux, pertes comprises</td><td>28</td></tr><tr><td>Main-d’œuvre chargée</td><td>32</td></tr><tr><td>Matériel et échafaudage</td><td>8</td></tr><tr><td>Coût direct</td><td>68</td></tr><tr><td>Frais de chantier et frais généraux (hypothèse de 15 %)</td><td>10,20</td></tr><tr><td>Marge (hypothèse de 8 % sur le sous-total)</td><td>6,26</td></tr><tr><td>Prix proposé hors taxes</td><td>84,46</td></tr></tbody></table>
<p>Ajoutez ensuite la taxe sur la valeur ajoutée applicable, comme le modèle le demande. N’oubliez ni le transport, ni les essais, ni le repli du chantier, ni le coût des garanties. Les marchés de travaux sont passés à prix révisables : lisez la formule prévue et notre <a href="guides/revision-prix-marches-btp-index-bat6.html">barème d’indexation 2026 (BAT6, TR)</a> au lieu de gonfler vos prix à l’aveugle.</p>`,
      },
      {
        id: 'forme', h2: 'Les contrôles de forme', toc: 'Forme',
        body: `<ul><li>L’acte d’engagement est signé par une personne habilitée et porte le relevé d’identité bancaire.</li><li>Son montant total figure en chiffres et en lettres ; en cas de discordance, les lettres l’emportent.</li><li>Les prix unitaires sont écrits en chiffres.</li><li>Entre bordereau des prix et détail estimatif, le prix du bordereau prévaut.</li><li>Entre l’acte d’engagement et le total du détail, ce dernier sert à établir le montant réel.</li></ul>
<p>La commission écarte une offre non signée, signée par une personne non habilitée, assortie de réserves, ou qui change les libellés, les unités ou les quantités. Elle corrige les erreurs de calcul, mais l’attributaire pressenti doit les confirmer. Faites recalculer chaque ligne par une seconde personne.</p>`,
      },
      {
        id: 'seuils', h2: 'Offre excessive et offre anormalement basse', toc: 'Seuils',
        body: `<p>Dans le texte en vigueur, une offre est jugée excessive lorsqu’elle dépasse de plus de 20 % l’estimation du maître d’ouvrage, hors marchés d’études traités à part. Pour des travaux, elle est anormalement basse lorsqu’elle est inférieure de plus de 20 % à cette estimation ; le seuil est de 25 % pour les fournitures et les services hors études. Ces offres sont écartées.</p>
<p>Le CPS peut aussi désigner des prix unitaires principaux. S’ils s’éloignent de l’estimation détaillée au-delà des seuils prévus, le concurrent le mieux placé doit les justifier, par exemple par ses procédés ou des conditions d’exécution favorables.</p>
<p>Selon un guide juridique en ligne, un projet de décret de 2026 prévoyait de ramener ces seuils à 15 %. Au 27 novembre 2026, nous n’avons pas trouvé ce texte publié au Bulletin officiel : contrôlez la règle applicable à la date de l’avis.</p>`,
      },
      {
        id: 'reference', h2: 'Calculer le prix de référence', toc: 'Prix de référence',
        body: `<p>Après élimination des offres excessives et anormalement basses, le prix de référence d’un marché public est calculé : la moyenne entre l’estimation et la moyenne des offres retenues. La meilleure offre est la plus proche de ce prix par défaut ; s’il n’y en a aucune en dessous, la plus proche par excès. Cette règle vaut pour les travaux et les services hors études ; pour les fournitures, le règlement peut y ajouter le coût d’utilisation ou de maintenance, et les études suivent une note technico-financière.</p>
<p><strong>Exemple inventé</strong>, travaux estimés à 1 000 000 DH :</p>
<table><thead><tr><th>Concurrent</th><th>Offre</th><th>Résultat</th></tr></thead><tbody><tr><td>A</td><td>880 000</td><td>Retenue</td></tr><tr><td>B</td><td>930 000</td><td>Retenue, mieux placée</td></tr><tr><td>C</td><td>990 000</td><td>Retenue</td></tr><tr><td>D</td><td>1 250 000</td><td>Excessive</td></tr><tr><td>E</td><td>760 000</td><td>Anormalement basse</td></tr></tbody></table>
<p>La moyenne de A, B et C vaut 933 333 DH. Le prix de référence est donc (1 000 000 + 933 333) / 2, soit environ 966 667 DH. B est l’offre la plus proche en dessous. Comme les prix concurrents sont inconnus au moment de soumissionner, chiffrez à partir de vos coûts et ne cherchez pas à deviner ce calcul au détriment de votre marge.</p>`,
      },
      {
        id: 'outil', h2: 'Garder une version de référence', toc: 'Version',
        body: `<p>Conservez le fichier remis, les sous-détails et les devis fournisseurs : ils serviront à justifier un prix puis à suivre le chantier. Dans Mosaid, formule Marchés, le bordereau se saisit ou s’importe depuis Excel et sort en PDF, rattaché à son lot. Voir le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a>.</p>`,
      },
    ],
    faq: [
      ['Peut-on ajouter une ligne oubliée par l’acheteur ?', 'Non : une offre qui modifie les libellés, unités ou quantités risque d’être écartée. Signalez l’oubli par une demande d’éclaircissement au moins sept jours avant l’ouverture des plis.'],
      ['Faut-il joindre le sous-détail des prix ?', 'Seulement lorsque le dossier le prévoit. Préparez-le tout de même en interne pour les postes qui pèsent le plus : il explique votre prix si la commission demande une justification.'],
    ],
    related: ['repondre-appel-offres-maroc', 'lire-cps-reglement-consultation', 'attachements-decomptes-travaux'],
    sources: [DECRET, PROJET],
  },
];
