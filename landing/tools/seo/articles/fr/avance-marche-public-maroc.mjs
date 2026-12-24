// Article: Avance sur marché public au Maroc (décret n° 2-14-272).
const AVANCE = 'Décret n° 2-14-272 du 14 mai 2014 relatif aux avances en matière de marchés publics, Bulletin officiel n° 6262 du 5 juin 2014 (édition de traduction officielle ; édition arabe BO n° 6257 du 19 mai 2014, articles 2 à 8 — à vérifier dans sa version consolidée)';
const DECRET = 'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics (article 170) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-12-24';
const CCAGT = 'CCAG-Travaux, décret n° 2-14-394 du 13 mai 2016 (articles 62 et 64) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-12-24';

export default [
  {
    slug: 'avance-marche-public-maroc',
    published: '2026-12-24',
    title: 'Avance sur marché public au Maroc : taux, caution, décompte',
    description: 'Avance sur marché public au Maroc (décret 2-14-272) : seuils 500 000 DH et 4 mois, taux 10 % et 5 %, caution bancaire, remboursement sur décomptes. Exemple.',
    h1: 'Avance sur marché public au Maroc : conditions, taux, caution et remboursement',
    lead: 'Mobiliser un chantier public avant le premier décompte pèse vite sur la trésorerie. Le décret n° 2-14-272 prévoit une avance de 10 % jusqu’à 10 millions de dirhams TTC (puis 5 % au-delà), versée contre une caution personnelle et solidaire et remboursée progressivement sur vos acomptes jusqu’à 80 % d’exécution.',
    crumb: 'Avance sur marché public',
    card: ['Avance sur marché public', 'Conditions d’octroi, taux 10 % / 5 %, caution bancaire et tableau de remboursement en DH.'],
    keywords: [
      { k: 'avance marché public maroc', intent: 'informationnel' },
      { k: 'décret 2-14-272 avances marchés publics', intent: 'informationnel' },
      { k: 'taux avance marché public maroc', intent: 'informationnel' },
      { k: 'caution d’avance marché public', intent: 'informationnel' },
      { k: 'remboursement avance sur décompte', intent: 'informationnel' },
      { k: 'suivi des avances de marché', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'conditions',
        h2: '1. Qui peut demander une avance sur marché public au Maroc ?',
        toc: 'Conditions d’octroi',
        body: `<p>L’avance sur marché public au Maroc est encadrée par le décret n° 2-14-272 du 14 mai 2014 relatif aux avances en matière de marchés publics (à toujours confirmer dans sa version consolidée et dans le CPS de votre marché). Elle sert à financer les frais de démarrage : approvisionnements, installation de chantier et mobilisation des équipes.</p>
<p>Selon les articles 2 et 3 du décret 2-14-272 sur les avances des marchés publics, deux seuils cumulatifs doivent être atteints :</p>
<ul><li>un montant initial du marché <strong>supérieur ou égal à 500 000 DH TTC</strong> ;</li><li>un délai d’exécution <strong>supérieur ou égal à 4 mois</strong>.</li></ul>
<p>Point important : l’avance ne porte pas sur la part du marché confiée à un sous-traitant (voir notre article sur la <a href="articles/sous-traitance-marche-public-maroc.html">sous-traitance en marché public</a>), et elle n’est pas révisable. Vérifiez toujours la clause « Avance » du cahier des prescriptions spéciales avant de chiffrer votre trésorerie.</p>`,
      },
      {
        id: 'taux',
        h2: '2. Taux et plafonds de l’avance (10 % puis 5 %)',
        toc: 'Taux et plafonds',
        body: `<p>L’article 5 fixe le taux d’avance en marché public au Maroc par tranche, sur le montant initial toutes taxes comprises du marché, hors révision des prix :</p>
<table><thead><tr><th>Tranche du montant initial du marché (DH TTC)</th><th>Taux d’avance</th></tr></thead><tbody><tr><td>Part inférieure ou égale à 10 000 000 DH TTC</td><td>10 %</td></tr><tr><td>Part supérieure à 10 000 000 DH TTC</td><td>5 %</td></tr><tr><td>Plafond global cumulé de l’avance</td><td>20 000 000 DH</td></tr></tbody></table>
<p><strong>Exemple inventé :</strong> pour un marché de 2 000 000 DH TTC d’une durée de 8 mois, la totalité du montant est sous 10 millions de DH ; l’avance atteint <strong>200 000 DH</strong>. Pour un marché de 14 000 000 DH TTC, elle vaut 10 % sur les 10 premiers millions (1 000 000 DH) plus 5 % sur les 4 millions suivants (200 000 DH), soit <strong>1 200 000 DH</strong>.</p>`,
      },
      {
        id: 'caution',
        h2: '3. Constituer la caution d’avance avant le versement',
        toc: 'Caution bancaire',
        body: `<p>Le versement n’est jamais automatique. Conformément à l’article 7 du décret, le titulaire doit remettre préalablement une <strong>caution personnelle et solidaire</strong> délivrée par un établissement agréé (le plus souvent votre banque) qui s’engage à rembourser l’intégralité de l’avance si le marché n’est pas exécuté.</p>
<p>Cette caution d’avance en marché public est distincte du <a href="articles/caution-definitive-retenue-garantie.html">cautionnement définitif (3 %)</a> : elle reste engagée jusqu’au remboursement complet de l’avance. Pensez à intégrer la commission bancaire annuelle dans votre étude de prix et à demander la mainlevée dès le dernier précompte afin de libérer votre ligne de crédit.</p>`,
      },
      {
        id: 'remboursement',
        h2: '4. Remboursement de l’avance sur les décomptes (exemple chiffré)',
        toc: 'Exemple en DH',
        body: `<p>L’article 8 prévoit un remboursement de l’avance sur décompte par précomptes successifs sur les acomptes dus au titulaire, selon le taux fixé au CPS (souvent 20 % des acomptes). Le remboursement total doit impérativement être achevé au plus tard lorsque le montant des prestations exécutées atteint <strong>80 % du montant initial TTC</strong> du marché.</p>
<p><strong>Exemple pédagogique (chiffres inventés) :</strong> marché de 2 000 000 DH TTC, avance reçue de 200 000 DH, retenue de garantie de 10 % plafonnée à 7 % (140 000 DH) et précompte d’avance supposé à 20 % de chaque décompte, avec 4 décomptes de 500 000 DH TTC chacun :</p>
<table><thead><tr><th>Décompte</th><th>Travaux cumulés TTC</th><th>% exécuté</th><th>Précompte avance</th><th>Reste d’avance</th><th>Retenue 10 % (plafond 7 %)</th></tr></thead><tbody><tr><td>Décompte 1</td><td>500 000 DH</td><td>25 %</td><td>−100 000 DH</td><td>100 000 DH</td><td>−50 000 DH</td></tr><tr><td>Décompte 2</td><td>1 000 000 DH</td><td>50 %</td><td>−100 000 DH</td><td>0 DH (soldée)</td><td>−50 000 DH</td></tr><tr><td>Décompte 3</td><td>1 500 000 DH</td><td>75 %</td><td>0 DH</td><td>0 DH</td><td>−40 000 DH (plafond atteint)</td></tr><tr><td>Décompte 4</td><td>2 000 000 DH</td><td>100 %</td><td>0 DH</td><td>0 DH</td><td>0 DH</td></tr></tbody></table>
<p>Vérifiez toujours la formule exacte de votre CPS : certains marchés commencent le précompte dès que l’avancement dépasse un seuil (par exemple 30 %), tandis que d’autres prélèvent dès le premier décompte. Pour préparer vos décomptes mensuels, utilisez notre <a href="articles/attachements-decomptes-travaux.html">guide des attachements et décomptes</a> et notre <a href="modeles/modele-situation-travaux-decompte-btp-excel.html">modèle Excel de décompte provisoire BTP</a>.</p>`,
      },
      {
        id: 'suivi',
        h2: '5. Organiser le suivi des avances de marché et de leur mainlevée',
        toc: 'Suivi dans Mosaid',
        body: `<p>Sur plusieurs chantiers en parallèle, une avance mal suivie crée deux pièges : oublier de déduire le précompte sur vos prévisions de trésorerie, ou laisser courir les frais bancaires de la caution plusieurs mois après son remboursement complet.</p>
<p>Dans la formule Marchés de Mosaid, le suivi des avances de marché est rattaché au contrat : vous saisissez les conditions de votre CPS (avance, retenue de garantie, pénalités), vos décomptes gardent l’historique des montants et le registre des cautions suit chaque garantie bancaire jusqu’à la mainlevée (Mosaid n’émet pas de caution bancaire). Découvrez le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a> ou <a href="inscription/">démarrez votre essai gratuit</a>.</p>`,
      },
    ],
    faq: [
      ['Un marché de 400 000 DH TTC ouvre-t-il droit à l’avance ?', 'Non : selon le décret n° 2-14-272, l’avance concerne les marchés dont le montant initial est d’au moins 500 000 DH TTC et dont le délai d’exécution est d’au moins 4 mois.'],
      ['La caution d’avance remplace-t-elle le cautionnement définitif ?', 'Non. Ce sont deux garanties séparées : le cautionnement définitif (3 %) couvre la bonne exécution jusqu’à la réception définitive, tandis que la caution d’avance couvre uniquement le remboursement de l’avance versée.'],
      ['Que signifie la mention 20 % que l’on lit souvent à propos des avances ?', 'Dans le décret n° 2-14-272, le taux d’avance est de 10 % (jusqu’à 10 MDH) puis 5 % au-delà ; le chiffre de 20 % correspond habituellement au taux de précompte retenu sur les acomptes pour rembourser l’avance selon les clauses du CPS.'],
    ],
    related: ['attachements-decomptes-travaux', 'caution-definitive-retenue-garantie', 'interets-moratoires-delai-paiement-marche-public'],
    sources: [AVANCE, DECRET, CCAGT],
  },
];
