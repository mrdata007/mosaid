// Template pages of the SEO plan, step 3 (docs/launch/SEO-PLAN-2026-12-17.md): one page per document people search for,
// each with its downloadable model (built by build-xlsx.mjs), a short how-to with a worked example in dirhams, and what
// Mosaid does with that document (checked in web/src/apps/ on 2026-12-17; what the app does not do yet says "Bientôt").
// Legal and tax statements quote the official texts below, opened on CHECKED; figures that could not be checked are left out.
// The sign-up blocks and their ?source= links come from tools/seo/signup.mjs (these pages are listed there).

const CHECKED = '2026-12-17';
const checked = '17/12/2026';
const extraCss = ['outils.css'];
const TRIAL = 'Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire).';

const CGI_URL = 'https://www.finances.gov.ma/Publication/dgi/2025/CGI-2026-FR.pdf';
const CCAGT_URL = 'https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES';
const DECRET_URL = 'https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES';

export const SOURCES = {
  cgi: (articles, page) => `Direction générale des impôts, Code général des impôts, édition 2026, ${articles}, consulté le ${checked} — ${CGI_URL}#page=${page}`,
  ccagt: (articles, page) => `Décret n° 2-14-394 du 13 mai 2016 approuvant le cahier des clauses administratives générales des marchés de travaux (CCAG-Travaux), ${articles}, copie de la Trésorerie générale du Royaume consultée le ${checked} — ${CCAGT_URL}#page=${page}`,
  decret: (articles) => `Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics, ${articles}, copie de la Trésorerie générale du Royaume (édition 2023) consultée le ${checked} — ${DECRET_URL}`,
};
export const CHECKED_ON = CHECKED;

// Download box: the file only (the sign-up step is the block that follows the first section).
export const download = (file, label, details, kind = 'Excel (.xlsx)') => `<div class="calc">
  <p><strong>${label}</strong> — ${details}</p>
  <p class="calc__disclaimer">Modèle gratuit, sans inscription, à adapter à votre situation. Les exemples sont inventés ; vérifiez vos montants avec votre comptable.</p>
  <div class="calc__actions">
    <a class="btn btn--primary btn--lg" href="modeles/files/${file}" download>Télécharger le fichier ${kind}</a>
  </div>
</div>`;

const table = (head, rows, foot = []) => `<div class="calc__table-wrap"><table class="calc__table">
<thead><tr>${head.map((h, i) => `<th scope="col"${i ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead>
<tbody>
${rows.map((r) => `<tr>${r.map((c, i) => (i ? `<td class="num">${c}</td>` : `<th scope="row">${c}</th>`)).join('')}</tr>`).join('\n')}
${foot.map((r) => `<tr>${r.map((c, i) => (i ? `<td class="num"><strong>${c}</strong></td>` : `<th scope="row"><strong>${c}</strong></th>`)).join('')}</tr>`).join('\n')}
</tbody>
</table></div>`;

const base = { lang: 'fr', updated: CHECKED, parent: 'modeles/index.html', extraCss };

const ATTACHEMENT = {
  ...base,
  file: 'modeles/modele-attachement-travaux-excel.html',
  modified: '2026-12-24',
  crumb: 'Attachement de travaux',
  title: 'Modèle attachement des travaux Excel gratuit Maroc | Mosaid',
  description: 'Téléchargez gratuitement le modèle Excel d’attachement des travaux au Maroc : quantités du mois et cumulées, % exécuté, métré et exemple en dirhams.',
  h1: 'Modèle d’attachement de travaux Excel, avec métré et exemple chiffré',
  lead: 'Un classeur Excel pour relever chaque mois les quantités exécutées poste par poste, avec les numéros du bordereau des prix, le cumul, le pourcentage exécuté et la valeur en dirhams, plus une feuille de métré.',
  card: ['Modèle d’attachement de travaux', 'Excel : quantités du mois et cumulées, % exécuté, métré et valeur en dirhams.'],
  related: ['articles/attachements-decomptes-travaux.html', 'modeles/modele-situation-travaux-decompte-btp-excel.html', 'modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html'],
  sections: [
    {
      id: 'telecharger',
      h2: 'Télécharger le modèle d’attachement des travaux',
      toc: 'Télécharger',
      body: `${download('modele-attachement-travaux.xlsx', 'modele-attachement-travaux.xlsx', 'onglet Attachement (quantités, cumul, % exécuté, valeur HT, contrôle) et onglet Métré (nombre × longueur × largeur × hauteur), formules actives.')}
<p>L’attachement des travaux reprend les postes de votre bordereau des prix-détail estimatif (BPDE). Le classeur calcule la quantité cumulée, le pourcentage exécuté de chaque poste, la valeur du mois et la valeur cumulée hors taxes, et signale une quantité cumulée qui dépasse celle du marché. La quantité du mois du poste 3.4 vient de l’onglet Métré : remplacez-la par la vôtre ou faites de même pour les autres postes.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple d’attachement des travaux en dirhams',
      toc: 'Exemple',
      body: `<p>Attachement n° 2 d’un marché de bâtiment, novembre 2026 (chiffres inventés). Les quantités antérieures sont le cumul de l’attachement n° 1.</p>
${table(
  ['Poste', 'Qté marché', 'Antérieur', 'Mois', 'Cumul', '% exécuté', 'Mois HT (DH)', 'Cumul HT (DH)'],
  [
    ['1.1 Terrassements (m³, 45 DH)', '1 200', '300', '150', '450', '37,5 %', '6 750,00', '20 250,00'],
    ['2.1 Béton armé (m³, 1 450 DH)', '300', '80', '90', '170', '56,7 %', '130 500,00', '246 500,00'],
    ['3.4 Maçonnerie (m², 160 DH)', '2 000', '0', '320', '320', '16,0 %', '51 200,00', '51 200,00'],
    ['4.2 Enduit (m², 75 DH)', '4 000', '0', '400', '400', '10,0 %', '30 000,00', '30 000,00'],
  ],
  [['Total', '', '', '', '', '', '218 450,00', '347 950,00']],
)}
<p>Le métré du poste 3.4 donne les 320 m² du mois : 2 murs de 20 m × 3 m (120 m²), 2 pignons de 12,5 m × 3 m (75 m²), 5 refends de 5 m × 3 m (75 m²) et 2 cloisons de 10 m × 2,5 m (50 m²). Ces mêmes quantités servent au <a href="modeles/modele-situation-travaux-decompte-btp-excel.html">décompte provisoire n° 2</a>, qui en tire l’acompte à payer.</p>`,
    },
    {
      id: 'remplir',
      h2: 'Remplir l’attachement en cinq étapes',
      toc: 'Mode d’emploi',
      body: `<ol><li>Recopiez les postes du BPDE de votre marché : numéro de prix, désignation, unité, quantité du marché et prix unitaire hors taxes.</li><li>Dans « Qté antérieure », reportez la quantité cumulée de l’attachement précédent (0 pour le premier).</li><li>Mesurez les quantités du mois dans l’onglet Métré, avec la localisation de chaque ouvrage, puis reportez le total dans « Qté du mois ».</li><li>Classez chaque ligne : travaux terminés, travaux non terminés ou approvisionnements.</li><li>Vérifiez la colonne Contrôle, joignez métrés et photos datées, puis remettez l’attachement au maître d’ouvrage contre accusé de réception.</li></ol>
<p>Pour la méthode complète, de l’attachement au paiement, lisez notre article <a href="articles/attachements-decomptes-travaux.html">attachement des travaux et décompte</a>.</p>`,
    },
    {
      id: 'regles',
      h2: 'Ce que dit le CCAG-Travaux sur l’attachement',
      toc: 'Règles',
      body: `<p>Selon l’article 61 du CCAG-Travaux (décret n° 2-14-394, texte consulté le ${checked}) :</p>
<ul><li>l’attachement est le relevé des travaux effectués par l’entrepreneur ; il constate l’exécution des travaux et sert de base aux décomptes ;</li><li>il reprend, s’il y a lieu, les numéros de poste du bordereau des prix-détail estimatif et se décompose en trois parties : travaux terminés, travaux non terminés et approvisionnements, avec un rappel des travaux terminés des attachements précédents ;</li><li>l’entrepreneur l’établit au fur et à mesure de l’avancement et au moins à la fin de chaque mois ; les ouvrages qui seront cachés sont relevés contradictoirement avec l’agent chargé du suivi ;</li><li>remis contre accusé de réception, il est vérifié et rectifié dans un délai de 15 jours ; l’entrepreneur a ensuite 15 jours pour renvoyer les attachements rectifiés acceptés ou écrire ses observations ;</li><li>le maître d’ouvrage fait connaître son accord dans un délai maximum de 30 jours à compter de la remise ; passé ce délai, les attachements sont réputés acceptés ;</li><li>la date de signature des attachements par l’agent chargé du suivi vaut date de constatation du service fait (article 61-4).</li></ul>
<p>Le cahier des prescriptions spéciales (CPS) de votre marché peut préciser ces règles : lisez-le avec l’article 61.</p>`,
    },
    {
      id: 'mosaid',
      h2: 'Vos attachements dans Mosaid',
      toc: 'Dans Mosaid',
      body: `<p>Dans la formule Marchés de Mosaid, l’attachement s’ouvre depuis le marché et reprend ses lignes : vous saisissez les quantités de la période, ligne par ligne. Le décompte calcule ensuite le cumul, la période, la retenue de garantie et les pénalités, place vos chiffres à côté de ceux du maître d’ouvrage, puis prépare la facture en brouillon. Voir le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a>.</p>`,
    },
  ],
  faq: [
    ['Quelle différence entre attachement et décompte ?', 'L’attachement constate les quantités exécutées. Le décompte provisoire les valorise aux prix du marché, déduit la retenue de garantie et les acomptes déjà payés, et fixe l’acompte à payer.'],
    ['Que faire si le maître d’ouvrage ne répond pas ?', 'Selon l’article 61 du CCAG-Travaux, sans accord écrit ni attachement rectifié dans les 30 jours suivant la remise, les attachements sont réputés acceptés. Gardez l’accusé de réception : c’est lui qui date la remise.'],
  ],
  sources: [SOURCES.ccagt('article 61', 48)],
  end: ['Vos attachements deviennent des décomptes dans Mosaid', `Formule Marchés : vous saisissez les quantités du mois sur l’attachement du marché ; le décompte reprend le cumul, la retenue de garantie et les pénalités, puis prépare la facture en brouillon. ${TRIAL}`],
};

const DECOMPTE = {
  ...base,
  file: 'modeles/modele-situation-travaux-decompte-btp-excel.html',
  modified: '2026-12-24',
  crumb: 'Décompte provisoire BTP',
  title: 'Modèle décompte provisoire BTP Excel (Maroc) | Mosaid',
  description: 'Modèle Excel de décompte provisoire BTP : cumul HT, TVA, retenue de garantie 10 % plafonnée à 7 % (CCAG-T), acompte à payer. Exemple en DH.',
  h1: 'Modèle Excel de décompte provisoire BTP (situation de travaux) avec exemple chiffré',
  lead: 'Un décompte provisoire cumulatif sur Excel : travaux cumulés aux prix du marché, révision des prix, TVA, retenue de garantie de 10 % plafonnée à 7 % du marché, pénalités et acomptes déjà payés, jusqu’à l’acompte du mois.',
  card: ['Décompte provisoire BTP', 'Excel : cumul HT, TVA, retenue de garantie plafonnée et acompte à payer.'],
  related: ['modeles/modele-attachement-travaux-excel.html', 'outils/calculateur-retenue-garantie-btp.html', 'articles/attachements-decomptes-travaux.html'],
  sections: [
    {
      id: 'telecharger',
      h2: 'Télécharger le modèle Excel de décompte provisoire',
      toc: 'Télécharger',
      body: `${download('modele-situation-travaux-decompte-btp.xlsx', 'modele-situation-travaux-decompte-btp.xlsx', 'quantités cumulées × prix du marché, révision et pénalités saisies en montant, TVA, retenue de garantie plafonnée et acompte à payer ; taux dans des cellules modifiables.')}
<p>Ce modèle de situation de travaux Excel pour le Maroc suit la logique cumulative du décompte provisoire : on recalcule tout depuis le début du marché, puis on retire ce qui a déjà été payé. Les quantités viennent de vos attachements ; partez de notre <a href="modeles/modele-attachement-travaux-excel.html">modèle d’attachement de travaux</a>.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple de décompte provisoire en dirhams',
      toc: 'Exemple',
      body: `<p>Marché de 1 330 800,00 DH TTC (1 109 000,00 DH HT, TVA 20 %), décompte provisoire n° 2 de novembre 2026, sans révision ni pénalité (chiffres inventés, mêmes quantités que l’exemple d’attachement).</p>
${table(
  ['Ligne du décompte', 'Montant (DH)'],
  [
    ['Travaux cumulés HT (attachements n° 1 et 2)', '347 950,00'],
    ['TVA 20 %', '69 590,00'],
    ['Total TTC cumulé', '417 540,00'],
    ['Retenue de garantie : 10 % de 417 540,00 (plafond : 7 % de 1 330 800,00 = 93 156,00)', '− 41 754,00'],
    ['Montant cumulé dû', '375 786,00'],
    ['Acomptes déjà payés (décompte n° 1)', '− 139 860,00'],
  ],
  [['Acompte à payer sur le décompte n° 2', '235 926,00']],
)}
<p>Contrôle : le mois ajoute 218 450,00 DH HT, soit 262 140,00 DH TTC ; moins 10 % de retenue (26 214,00), il reste bien 235 926,00 DH. Quand les travaux cumulés dépassent 931 560,00 DH TTC, la retenue atteint son plafond de 93 156,00 DH et ne croît plus : la cellule « Plafond atteint ? » passe à « Oui ».</p>`,
    },
    {
      id: 'utilisation',
      h2: 'Remplir le décompte sans erreur de cumul',
      toc: 'Mode d’emploi',
      body: `<ol><li>En haut, saisissez le montant initial du marché TTC (avenants compris), le taux de TVA, le taux de retenue par acompte et le plafond prévus par votre CPS.</li><li>Pour chaque poste, reportez la quantité cumulée du dernier attachement accepté.</li><li>Saisissez en montant la révision des prix cumulée (calculez-la avec nos <a href="guides/revision-prix-marches-btp-index-bat6.html">index de révision des prix 2026 et le calculateur</a>) et les pénalités éventuelles.</li><li>Saisissez la somme des acomptes déjà payés : le classeur donne l’acompte du décompte.</li></ol>
<p>Pour simuler plusieurs décomptes successifs en ligne, essayez aussi notre <a href="outils/calculateur-retenue-garantie-btp.html">calculateur de retenue de garantie 7 % BTP</a>. Le modèle ne calcule ni l’<a href="articles/avance-marche-public-maroc.html">avance sur marché public</a> ni son remboursement : ajoutez une ligne si votre marché en prévoit une.</p>`,
    },
    {
      id: 'regles',
      h2: 'Décompte provisoire et retenue de garantie : le CCAG-Travaux',
      toc: 'Règles',
      body: `<ul><li><strong>Article 62</strong> : l’agent chargé du suivi de l’exécution dresse, chaque fois qu’il est nécessaire et au moins une fois par mois, un décompte provisoire à partir des attachements ; il sert de base aux versements d’acomptes. Une copie est communiquée à l’entrepreneur dans un délai n’excédant pas 10 jours après sa signature par le maître d’ouvrage. En cas d’omission ou d’erreur, un décompte provisoire rectificatif est établi.</li><li><strong>Article 64</strong> : les acomptes sont payés au rythme des décomptes provisoires, sauf retenue d’un dixième pour garantie (sauf si le CPS prévoit expressément un paiement sans retenue). À défaut de stipulation particulière du CPS, la retenue cesse de croître quand elle atteint 7 % du montant initial du marché, augmenté le cas échéant des avenants. Elle peut être remplacée par une caution personnelle et solidaire.</li><li><strong>Approvisionnements</strong> (article 64-4) : si le CPS prévoit un bordereau des prix des approvisionnements, des acomptes sont possibles jusqu’aux quatre cinquièmes de leur valeur, sous les conditions de l’article.</li></ul>
<p>L’article 64 ne précise pas si la retenue et le plafond se calculent sur des montants hors taxes ou toutes taxes comprises : <strong>le modèle prend le TTC, par hypothèse</strong> (10 % du total TTC cumulé, 7 % du montant du marché TTC). Le CPS de votre marché peut fixer d’autres taux ou une autre base : adaptez les cellules du modèle.</p>
<p>Texte consulté le ${checked} : il s’agit du décret n° 2-14-394 tel que publié (copie de la Trésorerie générale du Royaume) ; vérifiez qu’il est toujours en vigueur et s’applique à votre marché avant de vous y fier.</p>`,
    },
    {
      id: 'mosaid',
      h2: 'Vos décomptes dans Mosaid',
      toc: 'Dans Mosaid',
      body: `<p>Dans la formule Marchés, le décompte part des attachements du marché : Mosaid calcule les totaux cumulés et de la période, la retenue de garantie avec son plafond et les pénalités, et met vos chiffres à côté de ceux du maître d’ouvrage, que vous saisissez à réception de son décompte. Le bouton « Créer la facture » prépare ensuite la facture en brouillon. Voir le <a href="logiciel-btp-suivi-chantier.html">logiciel de suivi de chantier BTP</a> et le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a>.</p>`,
    },
  ],
  faq: [
    ['La retenue de garantie s’arrête-t-elle automatiquement à 7 % ?', 'Oui. À défaut de stipulation particulière du CPS, l’article 64 du CCAG-Travaux arrête la retenue à 7 % du montant initial du marché, avenants compris. La cellule de retenue prend le plus petit de deux montants : 10 % du total TTC cumulé, ou 7 % du montant du marché TTC (la base TTC est une hypothèse du modèle). Les taux sont modifiables si votre CPS en prévoit d’autres.'],
    ['Puis-je utiliser ce modèle pour des marchés privés comme publics ?', 'Oui. Sur un marché privé, on parle souvent de situation de travaux : ajustez les taux et les lignes selon votre contrat.'],
  ],
  sources: [SOURCES.ccagt('articles 62 et 64', 50)],
  end: ['Préparez vos décomptes dans Mosaid', `Formule Marchés : attachements, décomptes cumulés, retenue de garantie plafonnée et pénalités, comparés aux chiffres du maître d’ouvrage, puis facture en brouillon. ${TRIAL}`],
};

const BPDE = {
  ...base,
  file: 'modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html',
  modified: '2026-12-24',
  crumb: 'BPDE et checklist marchés publics',
  title: 'Modèle BPDE Excel gratuit : bordereau des prix Maroc | Mosaid',
  description: 'Téléchargez gratuitement le modèle Excel de bordereau des prix-détail estimatif (BPDE) Maroc : totaux HT, TVA, TTC, contrôle et checklist du dossier.',
  h1: 'Modèle Excel de bordereau des prix-détail estimatif (BPDE) et checklist du dossier',
  lead: 'Chiffrez votre offre financière sur Excel avant de la recopier sur le portail des marchés publics : prix total de chaque poste, totaux HT, TVA et TTC, contrôle des prix manquants, et une liste des pièces usuelles du dossier.',
  card: ['Modèle BPDE & checklist', 'Bordereau des prix-détail estimatif Excel calculé + checklist du dossier administratif.'],
  related: ['articles/bordereau-prix-offre-financiere.html', 'outils/simulateur-prix-reference-marches-publics.html', 'logiciel-marches-publics-maroc.html'],
  sections: [
    {
      id: 'telecharger',
      h2: 'Télécharger le modèle BPDE et la checklist du dossier',
      toc: 'Télécharger',
      body: `${download('modele-bpde-dossier-marches-publics.xlsx', 'modele-bpde-dossier-marches-publics.xlsx', '2 onglets : bordereau des prix-détail estimatif calculé (prix total, HT, TVA, TTC, contrôle) et checklist des pièces usuelles du dossier.')}
<p>Ce modèle de bordereau des prix Excel pour le Maroc sert à chiffrer et à vérifier vos totaux en interne. Le BPDE officiel reste celui du dossier d’appel d’offres. Pour situer votre prix, utilisez aussi notre <a href="outils/simulateur-prix-reference-marches-publics.html">simulateur de prix de référence (décret 2-22-431)</a>.</p>`,
    },
    {
      id: 'definition',
      h2: 'BPDE : bordereau des prix et détail estimatif',
      toc: 'Définition',
      body: `<p>L’article 4 du décret n° 2-22-431 relatif aux marchés publics définit :</p>
<ul><li>le <strong>bordereau des prix</strong> : le document qui décompose par poste les prestations à exécuter et indique, pour chaque poste, le prix qui lui est applicable ;</li><li>le <strong>détail estimatif</strong> : pour un marché à prix unitaires, la décomposition par poste avec, pour chaque poste, la quantité présumée et le prix unitaire du bordereau des prix.</li></ul>
<p>Les deux peuvent former un document unique, le « bordereau des prix-détail estimatif », d’où le sigle BPDE.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple de BPDE chiffré en dirhams',
      toc: 'Exemple',
      body: `<p>Lot de gros œuvre (quantités et prix inventés) :</p>
${table(
  ['Poste', 'Unité', 'Quantité', 'PU HT (DH)', 'Prix total HT (DH)'],
  [
    ['1.1 Terrassements en déblai', 'm³', '1 200', '45,00', '54 000,00'],
    ['2.1 Béton armé pour fondations', 'm³', '300', '1 450,00', '435 000,00'],
    ['3.4 Maçonnerie en agglos de 15 cm', 'm²', '2 000', '160,00', '320 000,00'],
    ['4.2 Enduit au mortier de ciment', 'm²', '4 000', '75,00', '300 000,00'],
  ],
  [['Total HT', '', '', '', '1 109 000,00'], ['TVA 20 %', '', '', '', '221 800,00'], ['Total TTC', '', '', '', '1 330 800,00']],
)}
<p>Chaque prix total est arrondi au centime, puis additionné ; la TVA est calculée une fois sur le total HT. Ce sont les mêmes prix que dans nos exemples d’<a href="modeles/modele-attachement-travaux-excel.html">attachement</a> et de <a href="modeles/modele-situation-travaux-decompte-btp-excel.html">décompte provisoire</a>, pour suivre un marché du chiffrage au paiement.</p>`,
    },
    {
      id: 'remplir',
      h2: 'Remplir le BPDE : les règles du décret',
      toc: 'Règles',
      body: `<ol><li>Recopiez les postes, unités et quantités du BPDE du dossier d’appel d’offres, sans les modifier.</li><li>Saisissez vos prix unitaires hors taxes ; la colonne Contrôle signale un prix manquant.</li><li>Relisez le total TTC : c’est lui que vous reportez sur l’acte d’engagement, en chiffres et en toutes lettres (notre <a href="outils/convertisseur-montant-lettres-ice-tva.html">convertisseur montant en lettres</a> peut aider).</li></ol>
<p>L’article 30 du décret n° 2-22-431 (texte consulté le ${checked}) fixe ces règles pour l’offre financière :</p>
<ul><li>les prix unitaires du bordereau des prix, du détail estimatif ou du BPDE, et ses montants totaux, sont libellés en chiffres ;</li><li>le montant total de l’acte d’engagement est libellé en chiffres et en toutes lettres ; en cas de discordance, le montant en toutes lettres prévaut ;</li><li>en cas de discordance entre les prix unitaires du bordereau des prix et ceux du détail estimatif, les prix du bordereau des prix prévalent ;</li><li>en cas de discordance entre le total de l’acte d’engagement et celui du BPDE, le montant du BPDE prévaut pour établir le montant réel de l’acte d’engagement.</li></ul>
<p>Lors de l’évaluation des offres financières, la commission vérifie les opérations arithmétiques et rectifie, le cas échéant, les erreurs de calcul (article 43). Côté impôts, le Code général des impôts 2026 exonère des droits de timbre les bordereaux de prix, détails et devis estimatifs annexés aux soumissions pour les adjudications publiques (article 250-I-5°).</p>`,
    },
    {
      id: 'verification',
      h2: 'Vérifier les pièces avant la date limite de dépôt',
      toc: 'Checklist',
      body: `<p>L’onglet checklist dossier administratif récapitule des pièces usuelles du dossier administratif et technique (déclaration sur l’honneur, caution provisoire, attestations fiscale et CNSS, registre de commerce, qualification si elle est exigée). C’est une aide à la préparation, pas une liste officielle : les pièces exigées sont celles du règlement de consultation de chaque appel d’offres.</p>`,
    },
    {
      id: 'mosaid',
      h2: 'Votre bordereau des prix dans Mosaid',
      toc: 'Dans Mosaid',
      body: `<p>Dans la formule Marchés, chaque appel d’offres a son onglet Bordereau : vous y collez les lignes depuis Excel, Mosaid calcule les montants et imprime le bordereau des prix-détail estimatif en PDF. Le dossier suit aussi les pièces à réunir, les cautions et le calendrier de la consultation ; le dépôt reste à faire sur le portail. Voir le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics</a>.</p>`,
    },
  ],
  faq: [
    ['Ce fichier remplace-t-il le BPDE officiel du maître d’ouvrage ?', 'Non. Le BPDE du dossier d’appel d’offres fait foi : ce modèle sert à chiffrer, vérifier vos totaux et contrôler vos pièces avant de recopier votre offre.'],
    ['Faut-il un timbre sur le bordereau des prix ?', 'Le Code général des impôts 2026 (article 250-I-5°) exonère des droits de timbre les bordereaux de prix, détails et devis estimatifs annexés aux soumissions pour les adjudications publiques.'],
  ],
  sources: [SOURCES.decret('articles 4, 30 et 43'), SOURCES.cgi('article 250-I-5°', 488)],
  end: ['Gardez vos dossiers d’appel d’offres complets dans Mosaid', `Formule Marchés : bordereau des prix collé depuis Excel et imprimé en PDF, pièces à réunir, cautions et calendrier de chaque consultation. ${TRIAL}`],
};

const ACOMPTE = {
  ...base,
  file: 'modeles/modele-facture-acompte-excel.html',
  crumb: 'Facture d’acompte',
  title: 'Modèle facture d’acompte Excel Maroc 2026 | Mosaid',
  description: 'Modèle Excel gratuit de facture d’acompte et de facture de solde : acompte HT, TVA et TTC, puis déduction sur le solde. Exemple en DH, règles du CGI 2026.',
  h1: 'Modèle de facture d’acompte Excel (Maroc 2026) et facture de solde',
  lead: 'Deux onglets liés : la facture d’acompte calcule l’acompte HT, sa TVA et le TTC à partir du devis ; la facture de solde déduit automatiquement l’acompte déjà facturé.',
  card: ['Modèle de facture d’acompte', 'Excel : acompte HT, TVA, TTC et facture de solde avec déduction automatique.'],
  related: ['articles/facture-acompte-maroc.html', 'modeles/modele-facture-devis-maroc-excel.html', 'articles/mentions-facture-maroc.html'],
  sections: [
    {
      id: 'telecharger',
      h2: 'Télécharger le modèle de facture d’acompte',
      toc: 'Télécharger',
      body: `${download('modele-facture-acompte-maroc-2026.xlsx', 'modele-facture-acompte-maroc-2026.xlsx', 'onglet Acompte (montant de la commande, taux de TVA, pourcentage d’acompte) et onglet Solde, relié au premier par des formules.')}
<p>Saisissez le montant hors taxes de la commande, le taux de TVA et le pourcentage d’acompte convenu : le classeur calcule la facture d’acompte, puis la facture de solde qui reprend la commande entière et retire l’acompte déjà facturé, en HT, en TVA et en TTC.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple : un acompte de 30 % sur 120 000 DH HT',
      toc: 'Exemple',
      body: `<p>Un atelier signe un devis de 120 000,00 DH HT (TVA 20 %) et demande 30 % d’acompte à la commande (chiffres inventés).</p>
${table(
  ['Facture', 'HT (DH)', 'TVA 20 % (DH)', 'TTC (DH)'],
  [
    ['Facture d’acompte (30 %)', '36 000,00', '7 200,00', '43 200,00'],
    ['Total de la commande', '120 000,00', '24 000,00', '144 000,00'],
    ['Moins l’acompte déjà facturé', '− 36 000,00', '− 7 200,00', '− 43 200,00'],
  ],
  [['Facture de solde', '84 000,00', '16 800,00', '100 800,00']],
)}
<p>Au total, le client paie 43 200,00 + 100 800,00 = 144 000,00 DH TTC et la TVA facturée est de 7 200,00 + 16 800,00 = 24 000,00 DH, sans double comptage. La facture de solde indique le numéro et la date de la facture d’acompte déduite.</p>`,
    },
    {
      id: 'remplir',
      h2: 'Remplir la facture d’acompte',
      toc: 'Mode d’emploi',
      body: `<ol><li>Reprenez le numéro et la date du devis ou du bon de commande signé.</li><li>Numérotez la facture d’acompte dans la même série continue que vos autres factures : l’article 145-III du CGI demande des factures pré-numérotées tirées d’une série continue.</li><li>Indiquez le pourcentage d’acompte et la désignation, par exemple « Acompte de 30 % sur le devis DV-2026-0012 ».</li><li>À la livraison ou à la fin des travaux, faites la facture de solde : commande entière, moins l’acompte, avec la référence de la facture d’acompte.</li></ol>
<p>Usage courant : si la commande mélange plusieurs taux de TVA, faites un acompte par taux et déduisez chacun à son taux. Les explications détaillées sont dans notre article <a href="articles/facture-acompte-maroc.html">facture d’acompte au Maroc</a>.</p>`,
    },
    {
      id: 'regles',
      h2: 'TVA et mentions : ce que dit le CGI 2026',
      toc: 'Règles',
      body: `<ul><li><strong>Fait générateur</strong> (article 95) : la TVA est due à l’encaissement total ou partiel du prix. Les entreprises qui ont opté pour le régime des débits la paient à la facturation ; même dans ce régime, les encaissements partiels effectués avant la facturation sont taxables.</li><li><strong>Taux</strong> (article 99) : le taux normal est de 20 %. D’autres taux existent pour certaines opérations : vérifiez celui de la vôtre.</li><li><strong>Mentions</strong> (article 145-III) : facture pré-numérotée tirée d’une série continue, identité du vendeur, identifiant fiscal et numéro de taxe professionnelle, date de l’opération, nom ou raison sociale, adresse et identifiant commun de l’entreprise (ICE) du client, prix, quantité et nature des prestations, montant de la TVA indiqué de manière distincte, références et mode de paiement.</li></ul>
<p>Textes consultés le ${checked} dans l’édition 2026 du Code général des impôts publiée par la Direction générale des impôts.</p>`,
    },
    {
      id: 'mosaid',
      h2: 'Et dans Mosaid ?',
      toc: 'Dans Mosaid',
      body: `<p>Mosaid fait vos devis, commandes et factures numérotées sans trou, et suit les règlements et les impayés. La facture d’acompte dans Mosaid : <strong>Disponible</strong>, depuis le bon de commande, avec la déduction automatique sur les factures suivantes. Ce modèle Excel reste utile pour faire le calcul à la main. Voir le <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc</a>.</p>`,
    },
  ],
  faq: [
    ['La TVA est-elle due sur un acompte encaissé ?', 'Oui, dans le régime de l’encaissement : l’article 95 du CGI place le fait générateur à l’encaissement total ou partiel du prix. Dans le régime des débits, les encaissements partiels effectués avant la facturation sont aussi taxables.'],
    ['Faut-il un numéro de facture spécial pour l’acompte ?', 'Non. C’est une facture : elle prend le numéro suivant de votre série continue (article 145-III du CGI : factures pré-numérotées tirées d’une série continue). Par usage courant, la facture de solde rappelle son numéro et sa date.'],
  ],
  sources: [SOURCES.cgi('article 95 (fait générateur de la TVA)', 174), SOURCES.cgi('article 99 (taux normal de la TVA)', 178), SOURCES.cgi('article 145-III (mentions des factures)', 271)],
  end: ['Faites vos devis et factures dans Mosaid', `Devis, commandes, factures numérotées sans trou, règlements et impayés suivis. Facture d’acompte : disponible. ${TRIAL}`],
};

const AVOIR = {
  ...base,
  file: 'modeles/modele-facture-avoir-excel.html',
  modified: '2026-12-24',
  crumb: 'Facture d’avoir',
  title: 'Modèle facture d’avoir Excel gratuit (Maroc) | Mosaid',
  description: 'Téléchargez gratuitement le modèle Excel de facture d’avoir au Maroc : référence facture d’origine, quantités retournées, HT, TVA, TTC et exemple en DH.',
  h1: 'Modèle de facture d’avoir Excel, avec exemple de retour de marchandise',
  lead: 'Un modèle d’avoir lié à sa facture d’origine : vous indiquez les quantités retournées ou annulées, le classeur recalcule le HT, la TVA et le TTC à déduire et vérifie que l’avoir ne dépasse pas la facture.',
  card: ['Modèle de facture d’avoir', 'Excel : quantités de l’avoir, HT, TVA, TTC et contrôle par rapport à la facture.'],
  related: ['articles/facture-avoir-retour-client.html', 'modeles/modele-facture-devis-maroc-excel.html', 'articles/numerotation-factures-maroc.html'],
  sections: [
    {
      id: 'telecharger',
      h2: 'Télécharger le modèle de facture d’avoir',
      toc: 'Télécharger',
      body: `${download('modele-facture-avoir-maroc.xlsx', 'modele-facture-avoir-maroc.xlsx', 'en-tête avec la facture d’origine et le motif, lignes avec quantité facturée et quantité de l’avoir, HT, TVA, TTC et contrôle.')}
<p>Le classeur reprend, pour chaque ligne, la quantité facturée et la quantité de l’avoir. Il calcule le montant hors taxes, la TVA au taux de la facture d’origine et le TTC, puis les totaux de l’avoir. La colonne Contrôle signale une quantité d’avoir supérieure à la quantité facturée.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple : un retour de 8 sacs de ciment et de 5 barres de fer',
      toc: 'Exemple',
      body: `<p>La facture FA-2026-0042 portait sur 200 sacs de ciment à 72,00 DH HT et 150 barres de fer à 96,00 DH HT (TVA 20 %). Le client rend 8 sacs abîmés et 5 barres (chiffres inventés).</p>
${table(
  ['Ligne de l’avoir', 'Montant HT (DH)', 'TVA 20 % (DH)', 'TTC (DH)'],
  [
    ['8 sacs × 72,00', '576,00', '115,20', '691,20'],
    ['5 barres × 96,00', '480,00', '96,00', '576,00'],
  ],
  [['Total de l’avoir AV-2026-0007', '1 056,00', '211,20', '1 267,20']],
)}
<p>Le client doit désormais 1 267,20 DH TTC de moins sur la facture FA-2026-0042. L’avoir garde son propre numéro, sa date et la référence de la facture d’origine. Pour le traitement comptable d’un retour, lisez notre article <a href="articles/facture-avoir-retour-client.html">facture d’avoir après un retour</a>.</p>`,
    },
    {
      id: 'remplir',
      h2: 'Faire un avoir propre, en quatre points',
      toc: 'Mode d’emploi',
      body: `<ol><li>Partez de la facture d’origine : recopiez son numéro, sa date, le client et les prix et taux de TVA des lignes concernées.</li><li>Saisissez uniquement les quantités annulées ou retournées ; ne modifiez jamais la facture d’origine.</li><li>Indiquez le motif (retour, erreur de prix, remise accordée après facture) et numérotez l’avoir dans sa propre série continue (usage courant).</li><li>Déduisez le TTC de l’avoir du solde du client, ou remboursez-le s’il avait déjà payé.</li></ol>
<p>Usage courant : l’avoir vient diminuer la TVA collectée du montant qu’il annule ; gardez-le avec la facture d’origine pour votre déclaration et faites confirmer le traitement par votre comptable. Les mentions de la facture elle-même sont listées à l’article 145-III du Code général des impôts (voir notre <a href="articles/mentions-facture-maroc.html">article sur les mentions obligatoires</a>).</p>`,
    },
    {
      id: 'mosaid',
      h2: 'Vos avoirs dans Mosaid',
      toc: 'Dans Mosaid',
      body: `<p>Dans Mosaid, l’avoir se crée depuis une facture validée : il reprend toutes ses lignes, vous pouvez baisser une quantité ou retirer une ligne et, pour un article, dire si la marchandise revient en stock en bon état ou abîmée. L’avoir reste lié à sa facture d’origine et se confirme ensuite. Voir le <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc</a>.</p>`,
    },
  ],
  faq: [
    ['Peut-on supprimer une facture au lieu de faire un avoir ?', 'Une facture émise garde son numéro dans la série continue que demande l’article 145-III du CGI. Par usage courant, on la corrige par un avoir qui l’annule en tout ou en partie, puis, si besoin, par une nouvelle facture.'],
    ['L’avoir doit-il reprendre le taux de TVA de la facture ?', 'Oui, chaque ligne de l’avoir reprend le prix et le taux de TVA de la ligne de facture qu’elle annule ; le modèle calcule la TVA ligne par ligne.'],
  ],
  sources: [SOURCES.cgi('article 145-III (mentions des factures)', 271)],
  end: ['Faites vos factures et avoirs dans Mosaid', `Avoir créé depuis la facture validée, lié à elle, avec retour en stock en bon état ou abîmé ; factures numérotées sans trou et impayés suivis. ${TRIAL}`],
};

const REMISE = {
  ...base,
  file: 'modeles/modele-bordereau-remise-cheques-excel.html',
  modified: '2026-12-24',
  crumb: 'Bordereau de remise de chèques',
  title: 'Bordereau de remise de chèques : modèle Excel gratuit | Mosaid',
  description: 'Téléchargez gratuitement le modèle Excel de bordereau de remise de chèques en banque au Maroc : tireur, banque, date, nombre de chèques et total en DH.',
  h1: 'Modèle de bordereau de remise de chèques en banque (Excel)',
  lead: 'Préparez la remise de vos chèques clients avant d’aller à la banque : une ligne par chèque, le nombre de chèques et le total calculés, et une trace à rapprocher du relevé bancaire.',
  card: ['Bordereau de remise de chèques', 'Excel : liste des chèques remis, nombre et total de la remise en dirhams.'],
  related: ['modeles/modele-echeancier-cheques-lcn-excel.html', 'logiciel-cheques-lcn-maroc.html', 'articles/cheques-lcn-portefeuille.html'],
  sections: [
    {
      id: 'telecharger',
      h2: 'Télécharger le bordereau de remise de chèques',
      toc: 'Télécharger',
      body: `${download('modele-bordereau-remise-cheques.xlsx', 'modele-bordereau-remise-cheques.xlsx', 'en-tête (banque, agence, compte, date, numéro de bordereau), une ligne par chèque, nombre de chèques et total calculés.')}
<p>Ce modèle de bordereau de remise de chèques complète le bordereau de votre banque : il vous sert à préparer la remise, à vérifier le total et à garder la liste des chèques remis. Recopiez ensuite les chèques sur le bordereau fourni par votre banque si elle l’exige.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple de remise de quatre chèques',
      toc: 'Exemple',
      body: `<p>Remise REM-2026-0031 du 17/12/2026 (chiffres inventés) :</p>
${table(
  ['Chèque', 'Tireur', 'Date du chèque', 'Montant (DH)'],
  [
    ['4589012', 'Atlas Négoce SARL', '10/12/2026', '12 500,00'],
    ['0073415', 'Entreprise Souss Travaux', '11/12/2026', '8 740,50'],
    ['1120987', 'Rif Matériaux SARL', '12/12/2026', '23 000,00'],
    ['5501236', 'Client comptoir', '15/12/2026', '4 260,00'],
  ],
  [['4 chèques', '', '', '48 500,50']],
)}
<p>Le total de la remise, 48 500,50 DH, doit apparaître tel quel au crédit de votre relevé bancaire ; un écart signale un chèque oublié ou rejeté.</p>`,
    },
    {
      id: 'remplir',
      h2: 'Préparer une remise sans oubli',
      toc: 'Mode d’emploi',
      body: `<ol><li>Rassemblez les chèques à remettre et vérifiez sur chacun la date, la signature, le bénéficiaire et l’accord entre montant en chiffres et en lettres.</li><li>Saisissez une ligne par chèque : numéro, tireur, banque tirée, date et montant.</li><li>Comparez le nombre de chèques et le total du classeur avec la pile de chèques, puis signez le bordereau.</li><li>Gardez une copie avec le cachet de la banque et rapprochez-la du relevé quand le crédit apparaît.</li></ol>
<p>Pour suivre tous vos chèques et LCN, de la réception à l’encaissement, utilisez aussi notre <a href="modeles/modele-echeancier-cheques-lcn-excel.html">échéancier chèques et LCN</a>. En cas de rejet, consultez les délais de recours dans notre <a href="guides/gestion-lcn-cheques-maroc-incidents-bam.html">guide chèque et LCN au Maroc</a>.</p>`,
    },
    {
      id: 'mosaid',
      h2: 'Vos remises en banque dans Mosaid',
      toc: 'Dans Mosaid',
      body: `<p>Dans Mosaid, l’écran Remises en banque prépare le bordereau : vous choisissez la banque, le compte et la date, puis les chèques parmi ceux du portefeuille qui peuvent être remis. Le brouillon s’enregistre ; la validation, protégée par votre code PIN, donne au bordereau son numéro REM-. Le bordereau s’imprime en PDF (« Bordereau de remise à l’encaissement »), avec les chèques remis, leur total et le montant en lettres. Voir le <a href="logiciel-cheques-lcn-maroc.html">module chèques et LCN</a>.</p>`,
    },
  ],
  faq: [
    ['Ce modèle remplace-t-il le bordereau de ma banque ?', 'Non. Chaque banque a son propre bordereau de remise. Ce modèle sert à préparer la remise, à vérifier le total et à garder une liste de vos chèques remis.'],
    ['Peut-on mettre des LCN sur le même bordereau ?', 'Les banques utilisent en général des bordereaux distincts pour les chèques et pour les effets : demandez à votre agence. Le modèle est prévu pour les chèques.'],
  ],
  end: ['Préparez vos bordereaux de remise dans Mosaid', `Les chèques reçus entrent dans le portefeuille, la remise en banque se prépare depuis ce portefeuille, chaque bordereau validé garde son numéro et s’imprime en PDF. ${TRIAL}`],
};

const RELANCE = {
  ...base,
  file: 'modeles/modele-lettre-relance-impaye.html',
  crumb: 'Lettre de relance impayé',
  title: 'Lettre de relance impayé : modèle Word (Maroc) | Mosaid',
  description: 'Trois modèles de lettre de relance pour facture impayée au format Word : relance amiable, deuxième relance et mise en demeure. Exemple chiffré en dirhams.',
  h1: 'Modèle de lettre de relance pour facture impayée (Word) : 3 niveaux',
  lead: 'Un fichier Word avec trois lettres prêtes à compléter : la relance amiable, la deuxième relance avec un délai, puis la mise en demeure en recommandé. Les champs à remplir sont entre crochets.',
  card: ['Lettre de relance pour impayé', 'Word : relance amiable, deuxième relance et mise en demeure, avec exemple chiffré.'],
  related: ['articles/delais-paiement-relance-impayes.html', 'modeles/modele-facture-avoir-excel.html', 'modeles/modele-facture-devis-maroc-excel.html'],
  sections: [
    {
      id: 'telecharger',
      h2: 'Télécharger les modèles de lettre de relance',
      toc: 'Télécharger',
      body: `${download('modele-lettre-relance-facture-impayee.docx', 'modele-lettre-relance-facture-impayee.docx', 'trois lettres sur trois pages : relance amiable, deuxième relance, mise en demeure ; champs à remplir entre crochets.', 'Word (.docx)')}
<p>Chaque lettre rappelle la facture (numéro, date, montant TTC, échéance), ce qui a déjà été payé et le montant restant dû, puis demande le règlement par un moyen précis. Remplacez les champs entre crochets, supprimez les lettres inutiles et imprimez sur votre papier à en-tête ou enregistrez en PDF.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple chiffré : ce que la lettre doit dire',
      toc: 'Exemple',
      body: `<p>Facture FA-2026-0118 du 16/10/2026 : 30 000,00 DH HT + 6 000,00 DH de TVA à 20 % = 36 000,00 DH TTC, à payer au 15/11/2026. Le client a versé 10 000,00 DH le 20/11/2026 (chiffres inventés).</p>
${table(
  ['Élément de la lettre', 'Montant (DH)'],
  [
    ['Montant TTC de la facture', '36 000,00'],
    ['Règlement partiel reçu le 20/11/2026', '− 10 000,00'],
  ],
  [['Montant restant dû, à réclamer', '26 000,00']],
)}
<p>La lettre ne réclame que le reste dû, 26 000,00 DH, et cite le règlement partiel : le client voit tout de suite que ses paiements ont été pris en compte, et une erreur de montant ne retarde pas le règlement.</p>`,
    },
    {
      id: 'quand',
      h2: 'Quelle lettre envoyer, et quand',
      toc: 'Trois niveaux',
      body: `<ol><li><strong>Relance amiable</strong>, quelques jours après l’échéance : ton courtois, copie de la facture, rappel des moyens de paiement. Beaucoup d’impayés sont des oublis ou une facture égarée.</li><li><strong>Deuxième relance</strong>, si rien ne bouge : rappel du premier courrier, délai précis pour payer (par exemple 8 jours), invitation à signaler un éventuel désaccord sur la facture.</li><li><strong>Mise en demeure</strong>, en lettre recommandée avec accusé de réception (usage courant) : dernier délai avant d’engager une action de recouvrement. Pour un montant important ou un litige, faites-vous conseiller par un avocat ou votre comptable.</li></ol>
<p>Ces trois niveaux sont un usage courant, pas une obligation légale. Avant chaque envoi, vérifiez le relevé du client : un règlement arrivé entre-temps rend la lettre inutile. Les règles légales sur les délais de paiement entre entreprises sont présentées dans notre article <a href="articles/delais-paiement-relance-impayes.html">délais de paiement et relance</a>.</p>`,
    },
    {
      id: 'mosaid',
      h2: 'Vos relances dans Mosaid',
      toc: 'Dans Mosaid',
      body: `<p>Dans Mosaid, l’écran Relances classe vos clients du plus gros montant dû au plus petit, avec le nombre de jours de retard et la date de la dernière relance. Pour chaque client, vous partagez le message de relance ou l’envoyez par e-mail après l’avoir relu, et vous pouvez mettre un client en pause. Dans les paramètres, vous fixez trois paliers de relance en jours après l’échéance et choisissez : Mosaid prépare les messages, ou les envoie automatiquement par e-mail, la facture en PDF pouvant être jointe. Les messages ne contiennent ni lien ni pénalité. Voir le <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc</a>.</p>`,
    },
  ],
  faq: [
    ['Faut-il envoyer la mise en demeure en recommandé ?', 'C’est l’usage courant et le plus sûr : l’accusé de réception prouve que le client a reçu la lettre et à quelle date, ce qui compte si le dossier va plus loin.'],
    ['Peut-on réclamer des pénalités de retard dans la lettre ?', 'Les modèles n’en chiffrent pas. Les règles sur les retards de paiement entre entreprises sont présentées dans notre article sur les délais de paiement ; vérifiez votre cas avec votre comptable avant d’en parler dans une lettre.'],
  ],
  end: ['Suivez vos impayés et vos relances dans Mosaid', `Clients classés par montant dû et jours de retard, trois paliers de relance, messages préparés ou envoyés automatiquement par e-mail, pause par client. ${TRIAL}`],
};

const AVENANT = {
  ...base,
  file: 'modeles/modele-avenant-marche-public.html',
  updated: '2026-12-27',
  modified: '2026-12-27',
  crumb: 'Modèle avenant marché public',
  title: 'Modèle d’avenant marché public travaux (Word) | Mosaid',
  description: 'Modèle d’avenant pour travaux supplémentaires en marché public au Maroc (CCAG-T art. 12 et 55) prêt à copier ou télécharger en Word, avec exemple chiffré.',
  h1: 'Modèle d’avenant pour travaux supplémentaires (marché public au Maroc, Word)',
  lead: 'Ce modèle d’avenant de marché public au Maroc permet de formaliser des travaux supplémentaires imprévus dans le cadre des articles 12 et 55 du CCAG-Travaux (décret n° 2-14-394). Il est prêt à copier dans Word ou à télécharger au format .docx, avec tous les champs entre crochets à adapter à votre cahier des prescriptions spéciales (CPS).',
  card: ['Modèle d’avenant (travaux)', 'Word (.docx) + texte prêt à copier, champs [à remplir], art. 12 et 55 du CCAG-T et exemple en DH.'],
  related: ['articles/avenant-marche-public-travaux.html', 'articles/travaux-hors-bordereau-marche-public.html', 'guides/ccag-travaux-maroc.html'],
  sections: [
    {
      id: 'telecharger',
      h2: 'Télécharger le modèle d’avenant en Word (.docx)',
      toc: 'Télécharger',
      body: `${download('modele-avenant-travaux-supplementaires.docx', 'modele-avenant-travaux-supplementaires.docx', 'trame complète d’avenant pour travaux supplémentaires (articles 12 et 55 du CCAG-T), champs entre crochets prêts à adapter.', 'Word (.docx)')}
<p class="doc__note"><strong>Avertissement :</strong> ceci est un modèle général et indicatif. Il ne remplace pas la relecture du CPS de votre marché ni la validation juridique ou comptable de votre dossier avant signature.</p>
<p>Pour bien distinguer les prestations imprévues des simples hausses de quantités, lisez aussi notre article sur les <a href="articles/travaux-hors-bordereau-marche-public.html">travaux hors bordereau</a> et notre guide <a href="articles/avenant-marche-public-travaux.html">avenant de marché public de travaux</a>.</p>`,
    },
    {
      id: 'modele',
      h2: 'Modèle d’avenant pour travaux supplémentaires (prêt à copier)',
      toc: 'Modèle complet',
      body: `<p>Copiez le texte ci-dessous dans Microsoft Word ou LibreOffice Writer, puis remplacez chaque mention entre crochets <code>[…]</code> par les informations exactes de votre contrat.</p>
<p><strong>AVENANT N° [N°] AU MARCHÉ N° [N° du marché / année]</strong><br>
Relatif à : [Objet exact du marché initial]<br>
<em>Travaux supplémentaires (articles 12 et 55 du CCAG-Travaux — modèle indicatif)</em></p>
<p><strong>Article 1 — Parties contractantes</strong><br>
Entre le maître d’ouvrage : <strong>[Nom de l’administration / collectivité / établissement public]</strong>, représenté par [Nom, prénom et qualité], domicilié à [Adresse complète], ci-après « le Maître d’ouvrage », d’une part ;<br>
Et l’entreprise titulaire : <strong>[Raison sociale]</strong>, [Forme juridique] au capital de [Montant] DH, représentée par [Nom, prénom et qualité], RC de [Ville] n° [N°], IF n° [N°], ICE n° [15 chiffres], CNSS n° [N°], taxe professionnelle n° [N°], RIB (24 chiffres) n° [RIB] auprès de [Banque / agence], domiciliée à [Adresse], ci-après « l’Entrepreneur », d’autre part. <em>(Si groupement : citer le mandataire et chaque membre.)</em></p>
<p><strong>Article 2 — Rappel du marché initial</strong><br>
Vu le marché n° [N° / année] ayant pour objet [Objet exact], exécuté à [Lieu d’exécution], approuvé le [Date] et notifié le [Date] (OS n° [N°]).<br>
Montant initial : [Montant HT] DH HT — TVA ([Taux] %) : [Montant TVA] DH — Total : [Montant TTC] DH TTC.<br>
Avenants antérieurs approuvés : [Néant / n° et montant HT]. Délai initial : [Durée] jours calendaires ou mois (OS de commencement n° [N°] du [Date]).<br>
Texte de référence : CCAG-Travaux (décret n° 2-14-394 du 13 mai 2016) et CPS du marché.</p>
<p><strong>Article 3 — Objet et motif</strong><br>
Le présent avenant constate la nature, les prix et, le cas échéant, le délai d’exécution des travaux supplémentaires imprévus prescrits par ordre de service n° [N°] du [Date], selon les articles 12 et 55 du CCAG-Travaux et l’article 89 du décret n° 2-22-431.<br>
Motif technique : [Décrire l’imprévu constaté, les plans modifiés et la référence du rapport technique].<br>
Les parties constatent que ces travaux : (1) sont accessoires et ne changent ni l’objet ni le lieu d’exécution ; (2) utilisent du matériel déjà mobilisé sur place ; (3) gagnent à être confiés à l’Entrepreneur pour le délai ou la bonne exécution ; (4) ne dépassent pas, cumulés avec les précédents travaux de l’article 55, <strong>10 % du montant du marché initial</strong>.</p>
<p><strong>Article 4 — Nouveaux prix et détail des travaux</strong></p>
${table(
  ['Prix n°', 'Désignation', 'Unité', 'Qté', 'PU HT (DH)', 'Total HT (DH)', 'Base du prix'],
  [
    ['[Réf.]', '[Description]', '[U]', '[Q]', '[PU]', '[Total]', '[Analogue / négocié]'],
    ['[Réf.]', '[Description]', '[U]', '[Q]', '[PU]', '[Total]', '[Analogue / négocié]'],
  ],
  [['Total avenant HT / TVA [Taux] % / TTC', '', '', '', '', '[HT] / [TVA] / [TTC]', '[X %] ≤ 10 %']],
)}
<p><strong>Article 5 — Nouveau montant total du marché</strong><br>
Montant initial : [Montant] DH HT ([Montant] DH TTC). Avenants antérieurs : [Montant] DH HT. Présent avenant : [Montant] DH HT ([Montant] DH TTC).<br>
<strong>Nouveau montant total arrêté à : [Total HT] DH HT — [Total TVA] DH TVA — [Total TTC] DH TTC</strong>, soit en toutes lettres : [Montant TTC en toutes lettres] dirhams toutes taxes comprises.</p>
<p><strong>Article 6 — Délai supplémentaire</strong><br>
[Option A : délai inchangé.] / [Option B : délai supplémentaire de [N] jours calendaires ou mois, portant le délai global à [Total].]</p>
<p><strong>Article 7 — Garanties et clauses inchangées</strong><br>
Les garanties pécuniaires (cautionnement définitif et plafond de retenue de garantie) s’ajustent selon le CPS et le CCAG-Travaux. Toutes les autres clauses du marché initial non modifiées par le présent avenant demeurent inchangées.</p>
<p><strong>Article 8 — Approbation, visa et enregistrement</strong><br>
Selon l’article 12 du CCAG-Travaux, l’avenant n’est valable et définitif qu’après approbation par l’autorité compétente et visa préalable lorsqu’il est requis. Il est notifié à l’Entrepreneur par ordre de service. Les droits d’enregistrement éventuels sont acquittés selon la réglementation fiscale en vigueur.</p>
<p><strong>Signatures</strong> — Fait à [Ville], le [Date]<br>
L’Entrepreneur (lu et accepté, cachet et signature) : [Nom, qualité] | Le Maître d’ouvrage (signature et cachet) : [Nom, qualité] | L’Autorité compétente — Approbation : [Date, signature et cachet].</p>`,
    },
    {
      id: 'quand',
      h2: 'Quand faut-il un avenant et comment le remplir ?',
      toc: 'Mode d’emploi',
      body: `<p>Selon l’article 12 du CCAG-Travaux, un avenant est un contrat additif qui modifie ou complète certaines clauses sans changer l’objet ni le lieu d’exécution du marché. Il intervient notamment pour des travaux supplémentaires (article 55), un délai lié à l’augmentation de la masse (article 57), une modification des dimensions d’ouvrages (article 43), une cession ou un changement de raison sociale ou de domiciliation bancaire.</p>
<ol><li><strong>Reprenez les références exactes</strong> de l’acte d’engagement, de l’approbation et des avenants précédents.</li><li><strong>Citez l’ordre de service</strong> (numéro et date) qui a prescrit les travaux supplémentaires avant toute exécution.</li><li><strong>Calculez le cumul des travaux supplémentaires</strong> sur la même base (HT ou TTC) pour vérifier le plafond de 10 % du montant initial.</li><li><strong>Justifiez chaque prix nouveau</strong> par analogie avec le bordereau ou par sous-détail et devis fournisseurs.</li><li><strong>Faites relire l’avenant</strong> par le maître d’ouvrage et l’autorité compétente avant tout paiement définitif.</li></ol>
<p>Retrouvez l’ensemble des articles utiles dans notre <a href="guides/ccag-travaux-maroc.html">guide du CCAG-Travaux au Maroc</a>.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple chiffré d’avenant en dirhams',
      toc: 'Exemple en DH',
      body: `<p><strong>Exemple fictif à titre illustratif :</strong> marché initial de travaux de voirie de <strong>1 500 000 DH HT</strong> (1 800 000 DH TTC avec TVA à 20 %). Une canalisation non signalée impose deux prestations accessoires absentes du bordereau :</p>
${table(
  ['Poste', 'Unité', 'Qté', 'PU HT (DH)', 'Total HT (DH)'],
  [
    ['A1. Déplacement et protection de conduite', 'ml', '60', '1 100,00', '66 000,00'],
    ['A2. Regards de visite renforcés', 'u', '3', '13 000,00', '39 000,00'],
  ],
  [['Total avenant n° 1 HT', '', '', '', '105 000,00'], ['TVA 20 %', '', '', '', '21 000,00'], ['Total avenant n° 1 TTC', '', '', '', '126 000,00']],
)}
<p>Vérification du plafond de l’article 55 : 105 000 / 1 500 000 = <strong>7,0 %</strong> (inférieur à 10 %, soit 150 000 DH HT). Le nouveau montant du marché est porté à <strong>1 605 000 DH HT</strong> (1 926 000 DH TTC). Si le CPS retient une base TTC pour le plafond de retenue de garantie (7 %), celui-ci passe de 126 000 DH à 134 820 DH.</p>`,
    },
    {
      id: 'erreurs',
      h2: 'Erreurs fréquentes à éviter',
      toc: 'Erreurs courantes',
      body: `<ul><li><strong>Démarrer sans ordre de service écrit :</strong> un accord verbal sur chantier ne permet ni la facturation définitive ni la prolongation du délai.</li><li><strong>Dépasser le plafond de 10 % :</strong> vérifiez le cumul de tous les avenants relevant de l’article 55 sur le montant initial (et non sur le montant déjà augmenté).</li><li><strong>Confondre quantité en plus et hors bordereau :</strong> l’augmentation de quantités sur un prix existant relève de l’article 57, pas de l’article 55.</li><li><strong>Oublier l’approbation :</strong> tant que l’avenant n’est pas approuvé par l’autorité compétente et notifié par OS, il n’a pas valeur définitive (article 12).</li></ul>
<p>Pour suivre vos avenants, ordres de service, décomptes et plafonds dans un seul dossier, consultez la page <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a>.</p>`,
    },
  ],
  faq: [
    ['Ce modèle d’avenant est-il gratuit et prêt à modifier dans Word ?', 'Oui. Vous pouvez télécharger le fichier .docx sans inscription ou copier directement le texte structuré de cette page dans Word ou LibreOffice Writer.'],
    ['Peut-on dépasser 10 % avec un avenant de travaux supplémentaires ?', 'Non sous l’article 55 du CCAG-Travaux : les travaux supplémentaires sont plafonnés à 10 % du montant du marché initial. Au-delà, l’entrepreneur doit refuser d’exécuter un deuxième ordre de service prescrivant le dépassement (article 11).'],
    ['Qui doit signer et approuver un avenant au Maroc ?', 'Il est signé par l’entrepreneur et le maître d’ouvrage, mais n’est valable et définitif qu’après approbation par l’autorité compétente et visa de contrôle préalable lorsqu’il est requis (article 12 du CCAG-T).'],
    ['Faut-il toujours accorder un délai supplémentaire dans un avenant ?', 'Non. Si les travaux imprévus s’exécutent en parallèle sans retarder le chemin critique, l’avenant peut garder le délai initial inchangé (Option A).'],
    ['Dois-je enregistrer l’avenant fiscalement ?', 'Les formalités et droits éventuels dépendent de la nature de l’avenant et de la loi de finances en vigueur : confirmez toujours le traitement exact auprès de votre comptable ou du service fiscal compétent.'],
  ],
  sources: [SOURCES.ccagt('articles 11, 12, 43, 55 et 57', 12), SOURCES.decret('articles 89 et 170')],
  end: ['Centralisez vos avenants et ordres de service dans Mosaid', `Formule Marchés : chaque marché regroupe ses ordres de service, avenants, attachements, décomptes et réceptions dans le même dossier. ${TRIAL}`],
};

export const TEMPLATE_PAGES = [ATTACHEMENT, DECOMPTE, BPDE, ACOMPTE, AVOIR, REMISE, RELANCE, AVENANT];
