// Article: Groupement d'entreprises dans un marché public au Maroc (décret n° 2-22-431, art. 150).
const DECRET = 'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics (articles 24, 27, 28, 29 et 150) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-12-24';
const DEMAT = 'Arrêté n° 1692-23 du 23 juin 2023 relatif à la dématérialisation des marchés publics — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/f7e1f098-5568-4021-830c-f7875dcb9a76/AM+1692-23+du+23.06.2023++dematerialisation+FR.pdf?MOD=AJPERES — consulté le 2026-12-24';

export default [
  {
    slug: 'groupement-entreprises-marche-public-maroc',
    published: '2026-12-24',
    title: 'Groupement d’entreprises marché public Maroc : règles et offre',
    description: 'Groupement d’entreprises en marché public au Maroc (décret 2-22-431, art. 150) : conjoint ou solidaire, convention, mandataire, cautions et qualifications.',
    h1: 'Groupement d’entreprises en marché public au Maroc : conjoint, solidaire et convention',
    lead: 'Un marché dépasse vos capacités techniques, vos qualifications ou votre trésorerie ? L’article 150 du décret n° 2-22-431 permet à plusieurs PME de soumissionner ensemble en groupement conjoint ou solidaire, à condition de rédiger une convention complète et de désigner un mandataire.',
    crumb: 'Groupement d’entreprises',
    card: ['Groupement d’entreprises (art. 150)', 'Conjoint ou solidaire, contenu de la convention, rôle du mandataire, cautions et qualifications.'],
    keywords: [
      { k: 'groupement d’entreprises marché public maroc', intent: 'informationnel' },
      { k: 'groupement conjoint ou solidaire', intent: 'informationnel' },
      { k: 'convention de groupement marché public', intent: 'informationnel' },
      { k: 'mandataire du groupement', intent: 'informationnel' },
      { k: 'cautionnement en groupement', intent: 'informationnel' },
      { k: 'dossier d’appel d’offres en groupement', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'formes',
        h2: '1. Groupement conjoint ou solidaire : quelle différence ?',
        toc: 'Conjoint vs solidaire',
        body: `<p>Un groupement d’entreprises en marché public au Maroc réunit deux ou plusieurs concurrents qui souscrivent un engagement unique pour répondre ensemble à un appel d’offres. L’article 150 du décret n° 2-22-431 distingue deux formes juridiques très différentes :</p>
<table><thead><tr><th>Critère</th><th>Groupement conjoint</th><th>Groupement solidaire</th></tr></thead><tbody><tr><td>Engagement des membres</td><td>Chaque membre exécute une partie distincte et identifiée des prestations</td><td>Chaque membre est engagé financièrement pour la totalité du marché</td></tr><tr><td>Défaillance d’un membre</td><td>Le mandataire est solidaire de chacun des membres pour leurs obligations envers le maître d’ouvrage</td><td>Tous les membres doivent pallier la défaillance de l’un d’eux</td></tr><tr><td>Comptes bancaires / paiements</td><td>Chaque membre peut être réglé pour sa part selon la convention et le CPS</td><td>Un compte unique ou des modalités précisées au contrat et à la convention</td></tr><tr><td>Usage courant</td><td>Chantiers multi-lots techniques (gros œuvre + électricité + fluides)</td><td>Ouvrages indivisibles où les tâches s’imbriquent fortement</td></tr></tbody></table>
<p>L’article 150 précise expressément que le maître d’ouvrage ne peut ni réserver l’appel d’offres aux seuls groupements, ni imposer la forme du groupement conjoint ou solidaire : les membres choisissent librement la forme adaptée à la répartition des prestations, tout en vérifiant les conditions de qualification et de présentation du règlement de consultation (voir <a href="articles/lire-cps-reglement-consultation.html">lire le CPS et le règlement de consultation</a>). Notez aussi la différence avec la <a href="articles/sous-traitance-marche-public-maroc.html">sous-traitance en marché public</a> : en groupement, tous les membres sont co-titulaires du marché.</p>`,
      },
      {
        id: 'convention',
        h2: '2. Contenu obligatoire de la convention de groupement',
        toc: 'Convention',
        body: `<p>Pour soumissionner, le dossier administratif doit obligatoirement inclure la <strong>convention de groupement du marché public</strong> (original ou copie certifiée conforme) signée par tous les membres. D’après l’article 150, elle précise notamment :</p>
<ul><li>l’objet de la convention et la référence de l’appel d’offres ;</li><li>la nature du groupement (conjoint ou solidaire) ;</li><li>l’identité du <strong>mandataire du groupement</strong>, qui représente l’ensemble des membres auprès du maître d’ouvrage de la remise de l’offre jusqu’à la réception définitive ;</li><li>la durée de la convention (qui couvre au moins l’exécution et le délai de garantie) ;</li><li>pour un groupement conjoint, la répartition détaillée des prestations et des montants entre chaque membre ;</li><li>les comptes bancaires où seront versés les règlements, ainsi que les règles internes en cas de retard ou de défaillance d’un partenaire.</li></ul>`,
      },
      {
        id: 'pieces',
        h2: '3. Qualifications, pièces et cautionnement en groupement',
        toc: 'Pièces et cautions',
        body: `<p>Un oubli sur un seul membre suffit à écarter tout le groupement à l’ouverture des plis. Vérifiez quatre points avant le dépôt électronique sur le portail :</p>
<ol><li><strong>Pièces individuelles :</strong> chaque membre doit remplir les conditions de l’article 27 (déclaration sur l’honneur, pouvoirs du signataire, puis attestations fiscale et CNSS à jour si le groupement est retenu).</li><li><strong>Qualifications BTP :</strong> pour des travaux soumis à un système de qualification et de classification, chaque membre doit détenir le certificat correspondant à la part qu’il exécute (vérifiez les règles exactes du règlement de consultation).</li><li><strong>Cautionnement en groupement :</strong> le <a href="articles/cautionnement-provisoire.html">cautionnement provisoire</a> (et ensuite le cautionnement définitif) peut être constitué au nom du groupement ou selon les modalités prévues à l’article 150, en mentionnant expressément qu’il est délivré dans le cadre du groupement. En cas de défaillance d’un seul membre, la garantie peut rester acquise à l’acheteur.</li><li><strong>Acte d’engagement et dépôt :</strong> l’acte d’engagement est signé par chaque membre ou par le mandataire muni des pouvoirs écrits ; la remise électronique sur marchespublics.gov.ma est effectuée par le mandataire (voir les étapes dans <a href="articles/repondre-appel-offres-maroc.html">répondre à un appel d’offres au Maroc</a>).</li></ol>`,
      },
      {
        id: 'exemple',
        h2: '4. Exemple concret : un groupement conjoint de deux PME',
        toc: 'Exemple en DH',
        body: `<p>Deux PME marocaines décident de répondre ensemble à un marché de construction d’un centre de formation estimé à <strong>3 500 000 DH TTC</strong> (chiffres inventés). L’entreprise A (gros œuvre) est désignée mandataire ; l’entreprise B apporte sa qualification en lots techniques :</p>
<table><thead><tr><th>Membre du groupement</th><th>Prestations attribuées</th><th>Part du marché TTC</th><th>Qualification requise</th></tr></thead><tbody><tr><td>Entreprise A (mandataire)</td><td>Gros œuvre, revêtement, étanchéité</td><td>2 300 000 DH (65,7 %)</td><td>Qualification gros œuvre demandée au RC</td></tr><tr><td>Entreprise B (co-traitant)</td><td>Électricité, plomberie, climatisation</td><td>1 200 000 DH (34,3 %)</td><td>Qualifications lots techniques demandées au RC</td></tr></tbody></table>
<p>Dans la convention, les deux partenaires fixent aussi leur calendrier interne : remise des prix unitaires au mandataire 6 jours avant l’ouverture des plis pour consolider le <a href="modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html">BPDE</a>, contrôle croisé des pièces à J-4 et signature électronique à J-2.</p>`,
      },
      {
        id: 'organisation',
        h2: '5. Coordonner un dossier d’appel d’offres en groupement',
        toc: 'Coordination',
        body: `<p>Le principal risque d’un groupement n’est pas juridique, mais organisationnel : une attestation expirée chez un co-traitant ou une version obsolète du bordereau des prix à deux heures de la clôture. Centralisez très tôt la liste des pièces attendues par membre et leurs dates d’expiration.</p>
<p>Dans la formule Marchés de Mosaid, vous préparez votre dossier d’appel d’offres en groupement dans un espace unique : pièces à réunir et à renouveler, bordereau des prix importé d’Excel, cautions et calendrier de la consultation (le dépôt reste à faire sur le portail officiel par le mandataire). Découvrez le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a> ou <a href="inscription/">créez votre compte d’essai</a>.</p>`,
      },
    ],
    faq: [
      ['Une entreprise peut-elle participer à la fois seule et en groupement sur le même appel d’offres ?', 'Non. Le décret n° 2-22-431 interdit à un même concurrent de présenter plus d’une offre, que ce soit à titre individuel ou comme membre d’un ou plusieurs groupements pour le même marché (ou le même lot en cas d’allotissement).'],
      ['Dans un groupement conjoint, le mandataire est-il responsable des autres membres ?', 'Oui : selon l’article 150, dans un groupement conjoint, le mandataire reste solidaire de chacun des membres du groupement pour leurs obligations contractuelles vis-à-vis du maître d’ouvrage.'],
      ['Faut-il créer une société commune pour répondre en groupement ?', 'Non. Le groupement repose sur une convention écrite conclue entre entreprises juridiquement distinctes pour un appel d’offres donné ; il ne crée pas de nouvelle personne morale.'],
    ],
    related: ['repondre-appel-offres-maroc', 'sous-traitance-marche-public-maroc', 'cautionnement-provisoire'],
    sources: [DECRET, DEMAT],
  },
];
