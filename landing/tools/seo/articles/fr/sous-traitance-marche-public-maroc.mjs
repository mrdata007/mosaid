// Article: Sous-traitance dans un marché public au Maroc (décret n° 2-22-431, art. 151).
const DECRET = 'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics (articles 27, 148 et 151) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-12-24';
const CCAGT = 'CCAG-Travaux, décret n° 2-14-394 du 13 mai 2016 — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-12-24';

export default [
  {
    slug: 'sous-traitance-marche-public-maroc',
    published: '2026-12-24',
    title: 'Sous-traitance marché public Maroc : plafond 50 % et règles',
    description: 'Sous-traitance dans un marché public (décret 2-22-431, art. 151) : plafond de 50 % TTC, corps d’état principal exclu, notification, TPME et responsabilité.',
    h1: 'Sous-traitance en marché public au Maroc : plafond de 50 %, règles et précautions',
    lead: 'Confier un lot technique à un spécialiste est courant en BTP, mais la sous-traitance dans la commande publique est strictement encadrée par l’article 151 du décret n° 2-22-431 : plafond de 50 % du montant TTC, interdiction de sous-traiter le corps d’état principal, notification obligatoire et responsabilité intégrale du titulaire.',
    crumb: 'Sous-traitance en marché public',
    card: ['Sous-traitance en marché public', 'Plafond 50 %, corps d’état principal, notification au maître d’ouvrage et exemple en DH.'],
    keywords: [
      { k: 'sous-traitance marché public maroc', intent: 'informationnel' },
      { k: 'plafond de sous-traitance 50', intent: 'informationnel' },
      { k: 'corps d’état principal', intent: 'informationnel' },
      { k: 'contrat de sous-traitance marché public', intent: 'informationnel' },
      { k: 'notification du sous-traitant', intent: 'informationnel' },
      { k: 'suivi des sous-traitants BTP', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'cadre',
        h2: '1. Ce que dit l’article 151 du décret n° 2-22-431',
        toc: 'Cadre légal',
        body: `<p>En marché public, la sous-traitance est un contrat écrit par lequel le titulaire confie à un tiers, sous sa propre responsabilité, l’exécution d’une partie des prestations. Elle se distingue du <a href="articles/groupement-entreprises-marche-public-maroc.html">groupement d’entreprises</a> : le sous-traitant ne signe pas le marché avec l’administration et n’a pas de lien contractuel direct avec le maître d’ouvrage.</p>
<p>L’article 151 fixe trois verrous à contrôler dès la <a href="articles/lire-cps-reglement-consultation.html">lecture du CPS</a> :</p>
<ul><li><strong>Plafond de sous-traitance de 50 % :</strong> le montant total des prestations sous-traitées ne peut jamais dépasser <strong>50 % du montant toutes taxes comprises du marché</strong>.</li><li><strong>Protection du corps d’état principal :</strong> le corps d’état principal ne peut pas être sous-traité ; le CPS précise expressément les prestations qui constituent le lot principal et celles qui sont exclues de la sous-traitance.</li><li><strong>Priorité nationale :</strong> le titulaire qui recourt à la sous-traitance doit faire appel à des prestataires installés au Maroc, en particulier des TPME, jeunes entreprises innovantes, coopératives ou auto-entrepreneurs, dans le prolongement du <a href="guides/marches-publics-tpme-offre-basse-enregistrement.html">dispositif TPME du décret 2-22-431</a>.</li></ul>`,
      },
      {
        id: 'conditions',
        h2: '2. Conditions exigées du sous-traitant et notification',
        toc: 'Notification',
        body: `<p>Vous ne pouvez pas faire intervenir un sous-traitant sans le déclarer. Le titulaire doit assurer la notification du sous-traitant au maître d’ouvrage en lui remettant une copie certifiée conforme du contrat de sous-traitance du marché public, la nature des prestations confiées, l’identité et les coordonnées du sous-traitant, ainsi que les justificatifs prouvant qu’il remplit les conditions d’accès de l’article 27 (situation fiscale régulière, CNSS à jour, capacités requises).</p>
<p>Le maître d’ouvrage peut refuser un sous-traitant qui ne remplit pas ces conditions ou lorsque la sous-traitance touche des prestations interdites par le CPS. Anticipez cette étape : ne faites pas monter une équipe sous-traitante sur chantier avant d’avoir notifié le dossier et vérifié l’absence d’objection écrite.</p>`,
      },
      {
        id: 'exemple',
        h2: '3. Exemple chiffré de répartition dans la limite des 50 %',
        toc: 'Exemple en DH',
        body: `<p>Prenons un marché public fictif de réhabilitation d’un bâtiment administratif d’un montant de <strong>1 800 000 DH TTC</strong> (chiffres inventés), où le CPS désigne le gros œuvre et l’étanchéité comme corps d’état principal :</p>
<table><thead><tr><th>Lot du marché</th><th>Montant TTC</th><th>Part du marché</th><th>Sous-traitance autorisée ?</th></tr></thead><tbody><tr><td>Gros œuvre et étanchéité (corps d’état principal)</td><td>990 000 DH</td><td>55 %</td><td>Non — exécuté par le titulaire</td></tr><tr><td>Électricité et courant faible</td><td>450 000 DH</td><td>25 %</td><td>Oui — confié au sous-traitant A</td></tr><tr><td>Menuiserie aluminium</td><td>360 000 DH</td><td>20 %</td><td>Oui — confié au sous-traitant B</td></tr><tr><td><strong>Total sous-traité</strong></td><td><strong>810 000 DH</strong></td><td><strong>45 %</strong></td><td><strong>Conforme (≤ 50 % et hors lot principal)</strong></td></tr></tbody></table>
<p>Notez également un effet direct sur votre trésorerie : selon le décret sur les avances, aucune <a href="articles/avance-marche-public-maroc.html">avance sur marché public</a> n’est accordée sur la part sous-traitée. Ici, la base d’avance éventuelle se calcule uniquement sur les 990 000 DH TTC conservés par le titulaire.</p>`,
      },
      {
        id: 'responsabilite',
        h2: '4. Responsabilité, paiements et sécurité sur chantier',
        toc: 'Responsabilité',
        body: `<p>Vis-à-vis du maître d’ouvrage, le titulaire demeure <strong>seul et pleinement responsable</strong> de la qualité des ouvrages, des délais, des reprises de réserves et du respect des obligations sociales sur le chantier. Un retard d’un sous-traitant déclenche des pénalités sur votre propre marché.</p>
<p>Sur le plan financier, c’est le titulaire qui règle ses sous-traitants selon les délais convenus au contrat privé (encadrés entre entreprises par la <a href="articles/delais-paiement-relance-impayes.html">loi 69-21 sur les délais de paiement</a>). Pensez à aligner vos situations sous-traitants sur vos propres attachements mensuels, et distinguez clairement les ouvriers sous-traitants dans le <a href="articles/pointage-ouvriers-chantier.html">pointage journalier du chantier</a> afin d’éviter toute confusion sociale ou juridique.</p>`,
      },
      {
        id: 'suivi',
        h2: '5. Maîtriser le suivi des sous-traitants BTP et votre marge',
        toc: 'Suivi et marge',
        body: `<p>Un contrat de sous-traitance oublié dans un tiroir fausse la rentabilité réelle d’un marché : factures reçues en retard, retenues non alignées sur le marché principal ou dépassement silencieux du budget d’un lot.</p>
<p>Dans Mosaid (formule Marchés), chaque marché regroupe ses achats et factures fournisseurs — y compris celles de vos sous-traitants — rattachés au contrat, afin de lire la marge à partir des dépenses enregistrées, à côté de vos attachements et décomptes. Consultez notre <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a> et notre <a href="logiciel-btp-suivi-chantier.html">logiciel de suivi de chantier BTP</a>, ou <a href="inscription/">essayez Mosaid gratuitement pendant 7 jours</a>.</p>`,
      },
    ],
    faq: [
      ['Peut-on sous-traiter 100 % d’un marché public ?', 'Non. L’article 151 du décret n° 2-22-431 plafonne la sous-traitance à 50 % du montant TTC du marché et interdit de sous-traiter le corps d’état principal défini au CPS.'],
      ['Un sous-traitant est-il payé directement par le maître d’ouvrage ?', 'En principe non : le maître d’ouvrage n’entretient pas de lien juridique direct avec le sous-traitant, et le titulaire reste responsable de son paiement. Vérifiez toujours si des dispositions particulières figurent dans votre CPS.'],
      ['Faut-il déclarer un sous-traitant choisi après le démarrage du chantier ?', 'Oui. La notification du sous-traitant et la remise de son contrat et de ses pièces au maître d’ouvrage s’imposent même lorsque le besoin apparaît en cours d’exécution.'],
    ],
    related: ['groupement-entreprises-marche-public-maroc', 'repondre-appel-offres-maroc', 'lire-cps-reglement-consultation'],
    sources: [DECRET, CCAGT],
  },
];
