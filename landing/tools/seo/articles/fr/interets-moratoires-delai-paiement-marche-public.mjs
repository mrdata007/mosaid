// Article: Intérêts moratoires et délai de paiement des marchés publics au Maroc (décret n° 2-16-344).
const DELAIS = 'Décret n° 2-16-344 du 22 juillet 2016 fixant les délais de paiement et les intérêts moratoires relatifs aux commandes publiques (modifié par le décret n° 2-19-184) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/364cb0e2-3c51-493e-be4c-284a982e1763/2-16-344+interets+moratoires.pdf?MOD=AJPERES — consulté le 2026-12-24';
const CCAGT = 'CCAG-Travaux, décret n° 2-14-394 du 13 mai 2016 (articles 61, 62 et 67) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-12-24';

export default [
  {
    slug: 'interets-moratoires-delai-paiement-marche-public',
    published: '2026-12-24',
    title: 'Intérêts moratoires et délai de paiement marché public Maroc',
    description: 'Délai de paiement des marchés publics au Maroc (décret 2-16-344) : 30 j constatation service fait, 60 j paiement (45 + 15), formule des intérêts moratoires.',
    h1: 'Intérêts moratoires et délai de paiement des marchés publics au Maroc',
    lead: 'Quand un décompte public tarde à être viré, la commande publique n’obéit pas à la loi 69-21 mais au décret n° 2-16-344 : 60 jours au maximum après la constatation du service fait, puis des intérêts moratoires dus d’office sans formalité préalable.',
    crumb: 'Intérêts moratoires et délais',
    card: ['Intérêts moratoires (décret 2-16-344)', 'Délai de 60 jours (45 + 15), constatation du service fait, formule et exemple en DH.'],
    keywords: [
      { k: 'intérêts moratoires marché public maroc', intent: 'informationnel' },
      { k: 'délai de paiement marché public maroc', intent: 'informationnel' },
      { k: 'décret 2-16-344 intérêts moratoires', intent: 'informationnel' },
      { k: 'constatation du service fait', intent: 'informationnel' },
      { k: 'calcul intérêts moratoires marché public', intent: 'informationnel' },
      { k: 'suivi des paiements marchés publics', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'delais',
        h2: '1. Les trois horloges du décret n° 2-16-344 (30 j, 45 j et 15 j)',
        toc: 'Délais (60 jours)',
        body: `<p>Le délai de paiement d’un marché public au Maroc est fixé par le décret n° 2-16-344 du 22 juillet 2016 (modifié par le décret n° 2-19-184), qui s’applique aux commandes publiques de l’État, des collectivités territoriales et des établissements publics visés. Contrairement aux relations entre entreprises privées régies par la <a href="articles/delais-paiement-relance-impayes.html">loi 69-21 sur les délais de paiement</a>, ici le retard ouvre droit à des intérêts au profit du titulaire.</p>
<p>Le circuit repose sur trois jalons stricts :</p>
<table><thead><tr><th>Étape</th><th>Plafond réglementaire</th><th>Point de départ</th></tr></thead><tbody><tr><td>Constatation du service fait</td><td><strong>30 jours</strong> au maximum</td><td>Dépôt des pièces (attachements, factures ou rapport) contre accusé de réception</td></tr><tr><td>Ordonnancement (maître d’ouvrage)</td><td><strong>45 jours</strong> au maximum</td><td>Date de constatation du service fait</td></tr><tr><td>Visa et paiement (comptable public)</td><td><strong>15 jours</strong> au maximum</td><td>Réception du dossier ordonnancé</td></tr><tr><td><strong>Délai global de paiement</strong></td><td><strong>60 jours</strong> au maximum</td><td>Constatation du service fait (45 + 15 jours)</td></tr></tbody></table>
<p>Dans un marché de travaux, la date de signature des <a href="articles/attachements-decomptes-travaux.html">attachements</a> vaut date de constatation du service fait (article 61 du CCAG-Travaux). Si l’administration ne répond pas dans les 30 jours du dépôt, le service fait est réputé constaté le 31e jour — d’où l’importance capitale de conserver un accusé de réception daté.</p>`,
      },
      {
        id: 'suspension',
        h2: '2. Ce qui suspend le délai — et ce qui ne le suspend pas',
        toc: 'Suspension',
        body: `<p>Le délai de 60 jours est suspendu uniquement lorsque le dossier est incomplet ou comporte une erreur imputable au titulaire (attestation fiscale expirée, RIB erroné, facture non conforme, absence de justificatif exigé au CPS). L’ordonnateur notifie alors par écrit les pièces manquantes, et le compteur reprend dès la remise des pièces complètes.</p>
<p>En revanche, un retard interne entre services techniques, ordonnateur et trésorerie ne suspend pas le délai. Pour éviter les suspensions évitables, contrôlez vos pièces administratives avant chaque dépôt de décompte et tenez à jour votre dossier d’entreprise.</p>`,
      },
      {
        id: 'formule',
        h2: '3. Formule de calcul des intérêts moratoires (exemple en DH)',
        toc: 'Calcul et exemple',
        body: `<p>Passé le 60e jour, les intérêts moratoires en marché public au Maroc courent <strong>automatiquement, sans mise en demeure ni demande préalable</strong>, jusqu’au jour effectif du règlement. Ils s’appliquent aussi au retard de restitution de la <a href="articles/caution-definitive-retenue-garantie.html">retenue de garantie</a> après la réception définitive.</p>
<p>Le calcul des intérêts moratoires d’un marché public suit la formule :</p>
<p><strong>Intérêts moratoires = Créance TTC nette × Nombre de jours de retard × Taux annuel / 365</strong></p>
<ul><li><strong>Créance TTC nette :</strong> montant TTC dû au titre de l’acompte ou du solde, retenue de garantie et précomptes d’<a href="articles/avance-marche-public-maroc.html">avance</a> déduits ;</li><li><strong>Nombre de jours de retard :</strong> jours calendaires écoulés entre le lendemain de l’expiration du délai de 60 jours et la date du paiement effectif ;</li><li><strong>Taux annuel :</strong> taux publié trimestriellement sur le portail des marchés publics (marchespublics.gov.ma), vérifié pour la période concernée.</li></ul>
<p><strong>Exemple pédagogique (chiffres et taux fictifs) :</strong> acompte net TTC de <strong>480 000 DH</strong>, service fait constaté le 1er février 2026 (échéance des 60 jours au jeudi 2 avril 2026), virement reçu le vendredi 22 mai 2026 soit <strong>50 jours de retard</strong> au cours du même trimestre, avec un taux trimestriel supposé à 3,20 % :</p>
<p>480 000 × 50 × 0,032 / 365 = <strong>2 104,11 DH</strong> (à vérifier avec le taux officiel publié pour le trimestre concerné et le décompte du comptable public).</p>`,
      },
      {
        id: 'recours',
        h2: '4. Que faire si un paiement public dépasse plusieurs mois ?',
        toc: 'Recours',
        body: `<p>Même si le décret 2-16-344 sur les intérêts moratoires prévoit un versement d’office, il reste prudent de suivre chaque décompte déposé :</p>
<ol><li><strong>Archivez chaque date clé :</strong> remise des attachements, signature du service fait, réception de la copie du décompte provisoire (sous 10 jours après signature).</li><li><strong>Vérifiez le virement :</strong> contrôlez que les intérêts moratoires ont bien été liquidés lorsque le paiement intervient au-delà des 60 jours.</li><li><strong>Relancez par écrit</strong> l’ordonnateur si le dossier reste bloqué, en joignant la copie des accusés de réception.</li><li><strong>En cas de retard prolongé en travaux :</strong> le CCAG-Travaux prévoit, sous conditions, un droit à demander l’<a href="articles/ajournement-resiliation-marche-public-travaux.html">ajournement au-delà de 4 mois de retard et la résiliation au-delà de 8 mois</a>.</li></ol>`,
      },
      {
        id: 'suivi',
        h2: '5. Suivre vos décomptes et estimer les intérêts dans Mosaid',
        toc: 'Suivi dans Mosaid',
        body: `<p>Pour un suivi des paiements des marchés publics fiable sur plusieurs chantiers, noter les dates de dépôt et de constatation du service fait sur une feuille volante mène vite aux oublis. Dans la formule Marchés de Mosaid, chaque contrat réunit ses attachements, ses décomptes et ses dates de règlement, et donne une estimation des intérêts moratoires à vérifier avec le taux officiel du portail et les pièces de votre marché. Découvrez le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a> ou <a href="inscription/">testez-le gratuitement 7 jours</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il envoyer une mise en demeure pour toucher des intérêts moratoires en marché public ?', 'Non. Selon le décret n° 2-16-344, les intérêts moratoires sont dus de plein droit sans formalité préalable dès que le délai global de 60 jours après constatation du service fait est dépassé.'],
      ['La loi 69-21 s’applique-t-elle aux marchés publics de l’État ?', 'Non : la loi 69-21 régit les délais de paiement entre entreprises (avec amende versée au Trésor). Les commandes publiques de l’État, des collectivités territoriales et des établissements publics visés relèvent du décret n° 2-16-344.'],
      ['Où trouver le taux officiel des intérêts moratoires au Maroc ?', 'Le taux applicable est publié chaque trimestre sur le portail marocain des marchés publics (marchespublics.gov.ma) et sur le site du ministère de l’Économie et des Finances / TGR.'],
    ],
    related: ['attachements-decomptes-travaux', 'avance-marche-public-maroc', 'ajournement-resiliation-marche-public-travaux'],
    sources: [DELAIS, CCAGT],
  },
];
