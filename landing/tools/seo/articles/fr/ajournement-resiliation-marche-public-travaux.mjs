// Article: Ajournement et résiliation d'un marché public de travaux (CCAG-Travaux).
const CCAGT = 'CCAG-Travaux, décret n° 2-14-394 du 13 mai 2016 (articles 48, 67, 69, 70 et 79) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-12-24';
const DECRET = 'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics (article 170) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-12-24';

export default [
  {
    slug: 'ajournement-resiliation-marche-public-travaux',
    published: '2026-12-24',
    title: 'Ajournement et résiliation d’un marché de travaux (CCAG-T)',
    description: 'Ajournement (art. 48) et résiliation d’un marché public de travaux au Maroc (CCAG-T art. 69, 70, 79) : délais, mise en demeure 15 jours, constat et décompte.',
    h1: 'Ajournement et résiliation d’un marché public de travaux au Maroc (CCAG-T)',
    lead: 'Un chantier bloqué par l’administration ou un retard majeur peuvent conduire à l’ajournement ou à la résiliation du marché. Le CCAG-Travaux encadre strictement les ordres de service d’arrêt, le seuil de douze mois, la mise en demeure préalable de quinze jours et le constat contradictoire des ouvrages exécutés.',
    crumb: 'Ajournement et résiliation',
    card: ['Ajournement et résiliation (CCAG-T)', 'Arrêt de chantier, mise en demeure 15 jours, mesures coercitives et décompte de résiliation.'],
    keywords: [
      { k: 'ajournement des travaux marché public', intent: 'informationnel' },
      { k: 'résiliation marché public maroc', intent: 'informationnel' },
      { k: 'mise en demeure marché public', intent: 'informationnel' },
      { k: 'mesures coercitives CCAG travaux', intent: 'informationnel' },
      { k: 'constatation contradictoire', intent: 'informationnel' },
      { k: 'suivi des risques chantier public', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'ajournement',
        h2: '1. L’ajournement des travaux décidé par le maître d’ouvrage (article 48)',
        toc: 'Ajournement (art. 48)',
        body: `<p>L’ajournement des travaux d’un marché public est la suspension totale ou partielle du chantier décidée par le maître d’ouvrage (problème d’emprise, révision de plans, contrainte budgétaire). Selon l’article 48 du <a href="guides/ccag-travaux-maroc.html">CCAG-Travaux</a>, l’arrêt comme la reprise doivent impérativement être prescrits par des <a href="articles/ordre-de-service-marche-public-maroc.html">ordres de service motivés</a> qui fixent les dates exactes.</p>
<p>Pendant un ajournement, l’entrepreneur conserve en principe la garde du chantier. Il peut demander l’indemnisation des frais de garde et du préjudice réellement subi, à condition de produire des justificatifs datés (salaires de gardiennage, location d’équipements immobilisés, protections posées). Si l’ajournement dépasse une durée cumulée de <strong>douze mois</strong>, l’entrepreneur dispose d’un droit à demander la résiliation du marché par écrit, dans les conditions et délais prévus par l’article 48 (à vérifier dans la version consolidée du CCAG-T et votre CPS).</p>`,
      },
      {
        id: 'mise-en-demeure',
        h2: '2. Mise en demeure et mesures coercitives pour défaillance (article 79)',
        toc: 'Mise en demeure (15 j)',
        body: `<p>À l’inverse, lorsque l’entrepreneur ne respecte pas les clauses du marché, accumule un retard critique ou refuse d’exécuter un ordre de service, l’article 79 organise la procédure disciplinaire : le maître d’ouvrage notifie une <strong>mise en demeure de marché public</strong> par ordre de service. Sauf cas d’urgence dûment motivé, le délai accordé à l’entreprise pour redresser la situation ne peut pas être inférieur à quinze jours.</p>
<p>Si l’entreprise ne s’exécute pas à l’issue de ce délai, l’autorité compétente peut prononcer des mesures coercitives du CCAG-Travaux lourdes :</p>
<table><thead><tr><th>Mesure coercitive (art. 79)</th><th>Conséquence pour l’entreprise</th></tr></thead><tbody><tr><td>Résiliation pure et simple</td><td>Fin anticipée du marché sans indemnité pour le titulaire</td></tr><tr><td>Résiliation aux torts avec confiscation</td><td>Perte du <a href="articles/caution-definitive-retenue-garantie.html">cautionnement définitif</a> (et le cas échéant de la retenue de garantie)</td></tr><tr><td>Nouveau marché aux frais et risques</td><td>Les surcoûts payés au nouvel entrepreneur restent à la charge du titulaire défaillant</td></tr></tbody></table>
<p>Vérifiez toujours l’article 79 du CCAG-Travaux et votre CPS pour l’ensemble des mesures applicables. Rappel : lorsque le plafond des <a href="articles/penalites-retard-reception-travaux.html">pénalités de retard (8 %)</a> est atteint, l’autorité compétente peut aussi engager la résiliation du marché.</p>`,
      },
      {
        id: 'cas-resiliation',
        h2: '3. Résiliation avec ou sans indemnité (article 69)',
        toc: 'Types de résiliation',
        body: `<p>L’article 69 encadre la résiliation d’un marché public au Maroc, toujours prononcée par décision motivée de l’autorité compétente et notifiée au titulaire. Les effets financiers dépendent entièrement de la cause :</p>
<ul><li><strong>Résiliation sans faute de l’entreprise</strong> (ajournement supérieur à 12 mois, défaut de notification de l’ordre de service de commencement dans le délai prévu, diminution importante de la masse des travaux, ou décision du maître d’ouvrage pour motif d’intérêt général) : l’entreprise est payée des travaux exécutés et peut présenter une demande d’indemnisation justifiée selon les articles applicables.</li><li><strong>Résiliation pour faute de l’entreprise</strong> (suite à mise en demeure infructueuse ou plafond de pénalités) : aucune indemnité n’est due et les sanctions financières de l’article 79 peuvent s’appliquer.</li></ul>
<p>En cas de litige sur les motifs ou les montants, faites relire immédiatement la décision et les délais de réclamation par un conseil juridique habitué à la commande publique.</p>`,
      },
      {
        id: 'constat',
        h2: '4. La constatation contradictoire et le décompte de résiliation (article 70)',
        toc: 'Constat et décompte',
        body: `<p>Quelle que soit la cause de la rupture, l’article 70 impose une étape décisive : la constatation contradictoire après résiliation. L’entrepreneur est convoqué sur site pour dresser avec le maître d’ouvrage l’inventaire exact des ouvrages exécutés, des travaux commencés, des matériaux approvisionnés et du matériel présent sur le chantier.</p>
<p><strong>Exemple chiffré (chiffres inventés) :</strong> sur un marché de 1 600 000 DH HT arrêté après un ajournement prolongé, le constat contradictoire relève 720 000 DH HT d’ouvrages terminés (dont 540 000 DH déjà portés aux décomptes précédents) et 45 000 DH HT de matériaux conformes repris par le maître d’ouvrage. Le décompte de liquidation arrête alors un solde de travaux et d’approvisionnements de <strong>225 000 DH HT</strong>, avant TVA et éventuelle révision des prix, indépendamment de la demande d’indemnité de garde documentée à part.</p>
<p>Ne manquez jamais cette convocation : si vous êtes absent ou ne formulez pas vos observations écrites, les métrés arrêtés par l’administration serviront de base au décompte final. Pour les réserves sur un décompte, revoyez notre article sur les <a href="articles/attachements-decomptes-travaux.html">attachements et décomptes de travaux</a>.</p>`,
      },
      {
        id: 'prevention',
        h2: '5. Documenter son chantier pour protéger ses droits',
        toc: 'Prévention',
        body: `<p>Dans un dossier d’ajournement ou de résiliation, seuls les écrits datés comptent : cahier de chantier rempli chaque jour, photos horodatées, accusés de réception des attachements, ordres de service et factures de gardiennage.</p>
<p>Pour un suivi des risques d’un chantier public rigoureux, la formule Marchés de Mosaid centralise dans le dossier de chaque contrat vos ordres de service, avenants, attachements, décomptes, cautions et réceptions. Découvrez le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a> ou <a href="inscription/">ouvrez votre essai gratuit de 7 jours</a>.</p>`,
      },
    ],
    faq: [
      ['Un entrepreneur peut-il arrêter seul le chantier si le maître d’ouvrage paie en retard ?', 'Non, pas de sa propre initiative sans respecter la procédure : le CCAG-Travaux prévoit des conditions précises d’ajournement (au-delà de quatre mois de retard de paiement) et de résiliation (au-delà de huit mois), toujours par demande écrite encadrée. Un abandon unilatéral expose aux mesures coercitives de l’article 79.'],
      ['Quel délai laisse une mise en demeure avant résiliation en marché public ?', 'Selon l’article 79 du CCAG-Travaux, la mise en demeure notifiée par ordre de service accorde un délai qui ne peut être inférieur à quinze jours, sauf urgence dûment motivée.'],
      ['Faut-il se présenter à la constatation des lieux après une résiliation ?', 'Oui, absolument. C’est cet inventaire contradictoire (article 70) qui fixe les quantités exécutées et les matériaux repris pour le décompte final ; signez avec réserves écrites si vous contestez un métré.'],
    ],
    related: ['ordre-de-service-marche-public-maroc', 'penalites-retard-reception-travaux', 'attachements-decomptes-travaux'],
    sources: [CCAGT, DECRET],
  },
];
