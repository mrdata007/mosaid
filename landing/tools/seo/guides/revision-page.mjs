// Reference page on price revision of public works in Morocco: index table, worked example, calculator and Excel
// model, in French (guides/revision-prix-marches-btp-index-bat6.html) and Arabic (guides/ar-…). Index values and
// their official sources: revision-index-data.mjs. Legal statements: arrêté n° 3-302-15 (TGR copy) and the
// Ministry's page, both read on CHECKED. Calculator: landing/revision.js (tests: revision.test.mjs).
import { BULLETINS, CHECKED, COLUMNS, GROUPS, INDEX, OFFICIAL_PAGE, valueOf } from './revision-index-data.mjs';

const FR_FILE = 'guides/revision-prix-marches-btp-index-bat6.html';
const AR_FILE = 'guides/ar-revision-prix-marches-btp-index-bat6.html';
const XLSX = 'modeles/files/modele-revision-prix-index-bat6.xlsx';
const ARTICLE = 'articles/revision-prix-marches-publics-travaux.html';
const ARRETE_URL = 'https://www.tgr.gov.ma/wps/wcm/connect/ba8d2d36-6f23-4228-9466-552f6d123291/arrete%2B3-302-15%2Brevision%2Bdes%2Bprix%2Bdes%2Bmarches.pdf?MOD=AJPERES';
const ARRETE_191_URL = 'https://www.equipement.gov.ma/Ingenierie/Reglementation/Documents/Arrete-21.191-revision-des-prix.pdf';
const PUBLISHED = '2026-12-06';
const ORDER = ['BAT', 'TR', 'OA', 'SF', 'CEP', 'ING'];

const day = (iso, lang) => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-MA' : 'fr-MA', { dateStyle: 'long', timeZone: 'UTC', numberingSystem: 'latn' }).format(new Date(iso));
const short = (iso) => iso.split('-').reverse().join('/');
const ext = (href, text) => `<a href="${href}" rel="noopener">${text}</a>`;

function indexTable(lang) {
  const fr = lang === 'fr';
  // Phone first: the prestation is written under its symbol, and each month heading is the link to its barème.
  // Newest month first: on a phone the first columns are the ones seen without scrolling.
  const cols = COLUMNS.map((c, i) => [c, i]).reverse();
  const head = cols.map(([c]) => `<th scope="col" class="num">${ext(BULLETINS[c.from].url, c[lang])}</th>`).join('');
  const body = ORDER.map((g) => {
    const rows = INDEX.filter((r) => r[1] === g)
      .map(([sym, , labelFr, labelAr, values]) => `<tr id="index-${sym.toLowerCase()}"><th scope="row"><bdi dir="ltr">${sym}</bdi><br><small>${fr ? labelFr : labelAr}</small></th>${cols.map(([, i]) => `<td class="num">${values[i]}</td>`).join('')}</tr>`)
      .join('\n');
    return `<tr><th scope="rowgroup" colspan="${COLUMNS.length + 1}">${GROUPS[g][lang]}</th></tr>\n${rows}`;
  }).join('\n');
  const months = (key) => COLUMNS.filter((c) => c.from === key).map((c) => c[lang]).join(fr ? ', ' : '، ');
  const note = fr
    ? `Index globaux BTP hors taxes, base janvier 1987. Chaque mois en tête de colonne est un lien vers le barème officiel d’où la valeur est tirée : ${months('aout')} dans le barème du ${short(BULLETINS.aout.stamp)}, ${months('septembre')} dans celui du ${short(BULLETINS.septembre.stamp)}.`
    : `المؤشرات الإجمالية للبناء والأشغال العمومية دون احتساب الرسوم، أساس يناير 1987. كل شهر في رأس العمود رابط إلى الجدول الرسمي الذي أُخذت منه القيمة: ${months('aout')} من جدول <bdi dir="ltr">${short(BULLETINS.aout.stamp)}</bdi>، و${months('septembre')} من جدول <bdi dir="ltr">${short(BULLETINS.septembre.stamp)}</bdi>.`;
  return `<p class="calc__hint">${note}</p>
<div class="calc__table-wrap"><table class="calc__table">
<caption class="sr-only">${fr ? 'Index globaux BTP par mois, 2026' : 'المؤشرات الإجمالية حسب الشهر، 2026'}</caption>
<thead><tr><th scope="col">${fr ? 'Index et prestation' : 'المؤشر والأشغال'}</th>${head}</tr></thead>
<tbody>
${body}
</tbody>
</table></div>`;
}

function calculator(lang) {
  const fr = lang === 'fr';
  const t = fr
    ? { p0: 'Montant initial HT des prestations, P0 (DH)', k: 'Partie fixe k', kHint: 'Fixée par le CPS, au moins 0,15 (article 4).', mode: 'Quatrième décimale (article 8)', round: 'Arrondi au plus proche', cut: 'Troncature', modeHint: 'Choisissez la règle de la note de calcul de votre maître d’ouvrage.', set: 'Index de la formule (jusqu’à trois lignes)', line: 'Ligne', a: 'Coefficient (a, b ou c)', i0: 'Index de référence I0', i: 'Index du mois I', hint: 'Laissez vides les lignes inutiles. La somme k + a + b + c doit être égale à 1.', disc: 'Estimation indicative, à rapprocher de la note de calcul du maître d’ouvrage (article 13).', noscript: 'Le calculateur a besoin de JavaScript. L’exemple chiffré ci-dessus détaille le même calcul pas à pas, et le modèle Excel ci-dessous le fait sans navigateur.' }
    : { p0: 'المبلغ الأصلي للأشغال دون احتساب الرسوم P0 (بالدرهم)', k: 'الجزء الثابت k', kHint: 'يحدده دفتر الشروط الخاصة، ولا يقل عن 0,15 (المادة 4).', mode: 'الرقم العشري الرابع (المادة 8)', round: 'التقريب إلى الأقرب', cut: 'الحذف دون تقريب', modeHint: 'اختر القاعدة المعتمدة في مذكرة الحساب لدى صاحب المشروع.', set: 'مؤشرات الصيغة (إلى غاية ثلاثة أسطر)', line: 'السطر', a: 'المعامل (a أو b أو c)', i0: 'المؤشر المرجعي I0', i: 'مؤشر الشهر I', hint: 'اترك الأسطر غير المستعملة فارغة. يجب أن يساوي مجموع k + a + b + c العدد 1.', disc: 'تقدير إرشادي، يُقارن بمذكرة الحساب التي يعدّها صاحب المشروع (المادة 13).', noscript: 'تحتاج الحاسبة إلى تفعيل JavaScript. المثال المرقم أعلاه يشرح الحساب نفسه خطوة بخطوة، ونموذج Excel أسفله يجريه دون متصفح.' };
  const defaults = [['0,85', valueOf('BAT6', '2026-09'), valueOf('BAT6', '2026-10')], ['', '', ''], ['', '', '']];
  const field = (id, label, value, extra = '') => `<div class="calc__field"><label for="${id}">${label}</label><input id="${id}" type="text" inputmode="decimal" autocomplete="off" dir="ltr" value="${value}"${extra}></div>`;
  const lines = defaults.map(([a, i0, i], n) => `<div class="calc__mat"><p class="calc__hint"><strong>${t.line} ${n + 1}</strong></p><div class="calc__grid">${field(`rv-a${n + 1}`, t.a, a)}${field(`rv-i0${n + 1}`, t.i0, i0)}${field(`rv-i${n + 1}`, t.i, i)}</div></div>`).join('\n');
  return `<div class="calc" id="calc-revision" hidden>
<p><strong><bdi dir="ltr">P = P0 × [k + a × (I / I0) + b × (J / J0) + c × (K / K0)]</bdi></strong></p>
<div class="calc__grid">
${field('rv-p0', t.p0, '500 000')}
<div class="calc__field"><label for="rv-k">${t.k}</label><input id="rv-k" type="text" inputmode="decimal" autocomplete="off" dir="ltr" value="0,15" aria-describedby="rv-k-h"><span class="calc__hint" id="rv-k-h">${t.kHint}</span></div>
<div class="calc__field"><label for="rv-mode">${t.mode}</label><select id="rv-mode" aria-describedby="rv-mode-h"><option value="round">${t.round}</option><option value="cut">${t.cut}</option></select><span class="calc__hint" id="rv-mode-h">${t.modeHint}</span></div>
</div>
<fieldset class="calc__set"><legend>${t.set}</legend>
${lines}
<p class="calc__hint">${t.hint}</p>
</fieldset>
<div class="calc__results" id="rv-out" aria-live="polite"></div>
<p class="calc__disclaimer">${t.disc}</p>
</div>
<noscript><p class="doc__note">${t.noscript}</p></noscript>`;
}

const signupFr = `<div class="calc__cta">
<p><strong>Vos décomptes et leurs révisions au même endroit</strong></p>
<p>Dans la formule Marchés de Mosaid, chaque marché garde ses attachements, ses décomptes, ses cautions et ses retenues de garantie. La révision des prix se saisit en montant sur le décompte : Mosaid n’applique pas de formule d’index. Ce calculateur et le modèle Excel servent à préparer ce montant.</p>
<a class="btn btn--primary" href="inscription/?source=revision-prix-marches-btp-index-bat6" data-cta="signup">Créer mon compte</a>
</div>`;
const signupAr = `<div class="calc__cta">
<p><strong>كشوفك ومراجعة أثمانها في مكان واحد</strong></p>
<p>في اشتراك Marchés من Mosaid، يحتفظ كل ملف صفقة بالمحاضر والكشوف والضمانات والاقتطاع الضامن. وتُدخل مراجعة الأثمان كمبلغ في الكشف، إذ لا يطبّق Mosaid صيغة المؤشرات بنفسه. تساعدك هذه الحاسبة ونموذج Excel على تحضير هذا المبلغ.</p>
<a class="btn btn--primary" href="inscription/ar.html?source=ar-revision-prix-marches-btp-index-bat6" data-cta="signup">أنشئ حسابي</a>
</div>`;

const b6 = (m) => valueOf('BAT6', m);
const checkedFr = day(CHECKED, 'fr');
const checkedAr = day(CHECKED, 'ar');

const sourcesFr = [
  `Ministère chargé de l’Équipement, page « Révision des prix – barèmes d’indexation », consultée le ${short(CHECKED)} — ${OFFICIAL_PAGE}`,
  `${BULLETINS.septembre.fr}, consulté le ${short(CHECKED)} — ${BULLETINS.septembre.url}`,
  `${BULLETINS.aout.fr}, consulté le ${short(CHECKED)} — ${BULLETINS.aout.url}`,
  `Arrêté du Chef du gouvernement n° 3-302-15 du 15 safar 1437 (27 novembre 2015) fixant les règles et les conditions de révision des prix des marchés publics, B.O. n° 6422 du 17 décembre 2015, articles 4 à 10, 12 à 14 et 18, copie de la Trésorerie générale du Royaume consultée le ${short(CHECKED)} — ${ARRETE_URL}`,
  `Arrêté du ministre de l’Équipement n° 191.21 du 28 janvier 2021 modifiant et complétant la liste des index annexée à l’arrêté n° 3-302-15, B.O. n° 7025 du 27 septembre 2021, consulté le ${short(CHECKED)} — ${ARRETE_191_URL}`,
];
const sourcesAr = [
  `الوزارة المكلفة بالتجهيز، صفحة « Révision des prix – barèmes d’indexation »، تاريخ الاطلاع ${short(CHECKED)} — ${OFFICIAL_PAGE}`,
  `${BULLETINS.septembre.ar}، تاريخ الاطلاع ${short(CHECKED)} — ${BULLETINS.septembre.url}`,
  `${BULLETINS.aout.ar}، تاريخ الاطلاع ${short(CHECKED)} — ${BULLETINS.aout.url}`,
  `قرار رئيس الحكومة رقم 3.302.15 الصادر في 15 من صفر 1437 (27 نوفمبر 2015) بتحديد قواعد وشروط مراجعة أثمان الصفقات العمومية، الجريدة الرسمية عدد 6422 بتاريخ 17 دجنبر 2015، المواد 4 إلى 10 و12 إلى 14 و18، نسخة الخزينة العامة للمملكة، تاريخ الاطلاع ${short(CHECKED)} — ${ARRETE_URL}`,
  `قرار وزير التجهيز والنقل واللوجيستيك والماء رقم 191.21 الصادر في 14 من جمادى الآخرة 1442 (28 يناير 2021) بتغيير وتتميم لائحة المؤشرات الملحقة بالقرار رقم 3.302.15، الجريدة الرسمية عدد 7025 بتاريخ 27 شتنبر 2021، تاريخ الاطلاع ${short(CHECKED)} — ${ARRETE_191_URL}`,
];

const FR = {
  file: FR_FILE,
  lang: 'fr',
  published: PUBLISHED,
  updated: CHECKED,
  parent: 'guides/index.html',
  crumb: 'Index de révision des prix 2026',
  article: true,
  extraCss: ['outils.css'],
  extraJs: ['words.js', 'revision.js'],
  alternates: { ar: AR_FILE },
  title: 'Index révision des prix Maroc 2026 : barème BAT6 | Mosaid',
  description: `BAT6 : ${b6('2026-10')} en octobre 2026 (barème du ${short(BULLETINS.septembre.stamp)}). Index BAT, TR, OA, SF et CEP avec source officielle, calculateur et modèle Excel.`,
  h1: 'Index de révision des prix au Maroc 2026 : barème d’indexation BAT6, TR, OA et calculateur',
  lead: 'Les valeurs des index globaux BTP publiées par le ministère chargé de l’Équipement, mois par mois, avec le lien vers chaque barème officiel. Puis la formule, un exemple en dirhams, un calculateur et un modèle Excel.',
  card: ['Index de révision des prix 2026 (BAT6, TR)', 'Barème d’indexation officiel par mois, calculateur P = P0 × (k + a × I/I0) et modèle Excel.'],
  related: ['articles/revision-prix-marches-publics-travaux.html', 'modeles/modele-situation-travaux-decompte-btp-excel.html', 'logiciel-marches-publics-maroc.html'],
  end: ['Préparez vos décomptes dans Mosaid', 'Attachements, décomptes, cautions et retenues de garantie de chaque marché ; la révision calculée ici se reporte en montant sur le décompte. 30 jours gratuits, sans carte bancaire.'],
  sections: [
    {
      id: 'index-2026',
      h2: 'Barème d’indexation 2026 : les index globaux BTP par mois',
      toc: 'Index 2026',
      body: `<p><strong>Mis à jour le ${checkedFr}</strong> à partir des deux derniers barèmes publiés par le ministère chargé de l’Équipement (Direction des affaires techniques et des relations avec la profession) :</p>
<ul><li>${ext(BULLETINS.septembre.url, BULLETINS.septembre.fr)} : valeurs de septembre, octobre et novembre 2026 ;</li><li>${ext(BULLETINS.aout.url, BULLETINS.aout.fr)} : valeur d’août 2026.</li></ul>
<p>En bref, l’index <strong>BAT6</strong> (bâtiment tous corps d’état) vaut <strong>${b6('2026-08')}</strong> en août 2026, <strong>${b6('2026-09')}</strong> en septembre, <strong>${b6('2026-10')}</strong> en octobre et <strong>${b6('2026-11')}</strong> en novembre 2026. Pour les routes, <strong>TR1</strong> (terrassements) vaut ${valueOf('TR1', '2026-10')} en octobre 2026.</p>
${signupFr}
${indexTable('fr')}
<h3>À savoir avant d’utiliser ces valeurs</h3>
<ul><li>Le tableau des index globaux du barème ne signale pas quelles valeurs sont définitives et lesquelles sont provisoires. Dans le barème du ${short(BULLETINS.septembre.stamp)}, toutes les valeurs de novembre 2026 reprennent celles d’octobre 2026.</li><li>Une valeur peut changer d’un barème au suivant : <bdi>BAT4</bdi> d’octobre 2026 vaut 201,2 dans le barème du ${short(BULLETINS.aout.stamp)} et 201,4 dans celui du ${short(BULLETINS.septembre.stamp)}. Le tableau retient toujours le barème le plus récent.</li><li>L’article 12 de l’arrêté n° 3-302-15 demande les valeurs définitives du mois des prestations. Avant de reporter une révision sur un décompte, ouvrez le barème suivant sur la ${ext(OFFICIAL_PAGE, 'page officielle du ministère')}.</li><li>Les barèmes contiennent aussi les index simples (matériaux, salaires et charges sociales) utilisés dans les formules paramétriques : ils ne sont pas repris ici.</li></ul>`,
    },
    {
      id: 'formule',
      h2: 'La formule de révision des prix des marchés publics au Maroc',
      toc: 'Formule',
      body: `<p>La page du ministère, consultée le ${checkedFr}, cite l’arrêté du Chef du gouvernement n° 3-302-15 du 27 novembre 2015 (B.O. n° 6422 du 17 décembre 2015) comme le texte qui fixe les règles et les conditions de calcul de la révision des prix des marchés publics au Maroc. Il prévoit deux formes de formule, que le CPS de votre marché précise :</p>
<ul><li><strong>Formule à index global</strong> (article 7) : <code>P = P0 × [k + a × (I / I0)]</code>, avec k + a = 1. C’est la forme des index BAT, TR, OA, SF, CEP et ING du tableau ci-dessus.</li><li><strong>Formule paramétrique</strong> (article 4) : <code>P = P0 × [k + a × (X / X0) + b × (Y / Y0) + …]</code> avec des index simples, k + a + b + … = 1. Pour un marché révisable d’un million de dirhams ou moins, elle compte cinq index au plus (article 6).</li></ul>
<p>Dans les deux cas, P0 est le montant initial hors taxes de la prestation, P le montant révisé hors taxes et k la partie fixe, <strong>au moins égale à 0,15</strong> (article 4).</p>
<ul><li><strong>I0</strong> : index du mois de la date limite de remise des offres, ou du mois de la signature du marché par l’attributaire pour un marché négocié (article 7).</li><li><strong>I</strong> : index du mois des prestations ; la révision d’un mois utilise les valeurs définitives de ce mois (article 12). Tant qu’elles ne sont pas publiées, le décompte provisoire est payé sans révision, puis la révision est ordonnancée au décompte provisoire suivant.</li><li><strong>Quatre décimales</strong> : les rapports et le coefficient P/P0 sont arrêtés à la quatrième décimale (article 8).</li><li><strong>Plusieurs mois</strong> sur un même décompte : le montant est réparti par mois et chaque part est révisée avec l’index de son mois (article 14).</li><li><strong>Retard imputable au titulaire</strong> : après la date contractuelle de fin, on applique le plus faible des deux coefficients, celui du mois d’exécution ou celui du dernier mois du délai (article 18).</li></ul>
<p>La révision s’applique sans demande du titulaire et sans avenant (article 9). La liste des index peut être modifiée par arrêté du ministre chargé de l’Équipement (article 10) ; elle l’a été par l’arrêté n° 191.21 du 28 janvier 2021, publié au B.O. n° 7025 du 27 septembre 2021.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple chiffré avec l’index BAT6 (septembre à octobre 2026)',
      toc: 'Exemple chiffré',
      body: `<p>Un marché de bâtiment révisable dont la date limite de remise des offres tombait en septembre 2026. Le CPS retient la formule <code>P = P0 × (0,15 + 0,85 × BAT6 / BAT6₀)</code>. Les prestations exécutées en octobre 2026 valent <strong>500 000,00 DH HT</strong> aux prix du marché.</p>
<ol><li>BAT6₀ (septembre 2026) = ${b6('2026-09')} ; BAT6 (octobre 2026) = ${b6('2026-10')}, barème du ${short(BULLETINS.septembre.stamp)}.</li><li>Rapport : ${b6('2026-10')} / ${b6('2026-09')} = 1,00516…, arrêté à <strong>1,0052</strong>.</li><li>Coefficient : 0,15 + 0,85 × 1,0052 = 1,00442, arrêté à <strong>1,0044</strong>.</li><li>Montant révisé : 500 000,00 × 1,0044 = <strong>502 200,00 DH HT</strong>.</li><li>Révision des prix du mois : 502 200,00 − 500 000,00 = <strong>2 200,00 DH HT</strong>, à reporter sur le décompte, puis à soumettre à la TVA comme le reste du décompte.</li></ol>
<p>L’article 8 dit « arrêtés à la quatrième décimale » sans préciser arrondi ou troncature. Si le maître d’ouvrage tronque, le rapport devient 1,0051, le coefficient 1,0043 et le montant révisé 502 150,00 DH HT. Comparez avec sa note de calcul (article 13). Avant de facturer, vérifiez aussi que la valeur d’octobre est devenue définitive.</p>`,
    },
    {
      id: 'calculateur',
      h2: 'Calculateur de révision des prix (P = P0 × formule)',
      toc: 'Calculateur',
      body: `<p>Saisissez le montant P0, la partie fixe et, pour chaque index de la formule de votre CPS, son coefficient, l’index de référence et l’index du mois. Le calculateur est prérempli avec l’exemple ci-dessus ; les montants sont calculés au centime.</p>
${calculator('fr')}`,
    },
    {
      id: 'modele-excel',
      h2: 'Modèle Excel de révision des prix à télécharger',
      toc: 'Modèle Excel',
      body: `<div class="calc">
<p><strong>modele-revision-prix-index-bat6.xlsx</strong> : un onglet « Saisie » (montant P0, partie fixe, jusqu’à trois index avec coefficient, I0 et I) et un onglet « Résultat » avec des formules vivantes (rapports et coefficient à la quatrième décimale, montant révisé au centime, contrôle de la somme des coefficients et de la partie fixe).</p>
<p class="calc__disclaimer">Modèle prérempli avec l’exemple BAT6 de cette page. Remplacez les valeurs par celles du mois de votre décompte.</p>
<div class="calc__actions"><a class="btn btn--primary btn--lg" href="${XLSX}" download>Télécharger le modèle Excel (.xlsx)</a></div>
</div>
<p>Pour chiffrer le décompte lui-même (quantités cumulées, TVA, retenue de garantie), utilisez le <a href="modeles/modele-situation-travaux-decompte-btp-excel.html">modèle de situation de travaux et décompte provisoire</a>.</p>`,
    },
    {
      id: 'methode',
      h2: 'Lire la clause du CPS et réviser un décompte',
      toc: 'Méthode',
      body: `<p>Avant tout calcul, relevez dans le CPS la formule, ses coefficients et le symbole exact de chaque index, puis rapprochez les montants des attachements du mois. La méthode pas à pas (pièces à réunir, choix du mois, suivi des index provisoires d’un décompte à l’autre) est détaillée dans notre article sur la <a href="${ARTICLE}">méthode de révision des prix d’un décompte de travaux</a>. Pour la chaîne attachement, situation et décompte, lisez <a href="articles/attachements-decomptes-travaux.html">attachements et décomptes de travaux</a>, et pour les autres mots du métier, le <a href="guide-marches-publics-maroc.html">guide des marchés publics</a>.</p>`,
    },
  ],
  faq: [
    ['Où trouver les valeurs officielles des index BAT6, TR et OA ?', 'Sur la page « Révision des prix – barèmes d’indexation » du site du ministère de l’Équipement (equipement.gov.ma), qui publie un barème en PDF chaque mois. L’article 10 de l’arrêté n° 3-302-15 prévoit aussi leur publication sur le portail des marchés publics.'],
    ['Quel index de référence I0 faut-il prendre ?', 'Celui du mois de la date limite de remise des offres ; pour un marché négocié, celui du mois de la signature du marché par l’attributaire (articles 4 et 7 de l’arrêté n° 3-302-15).'],
    ['Que faire si l’index du mois n’est pas encore définitif ?', 'Selon l’article 12 de l’arrêté n° 3-302-15, le décompte provisoire est payé sans révision ; la révision est ordonnancée au décompte provisoire suivant, une fois les valeurs définitives publiées.'],
  ],
  sources: sourcesFr,
};

const AR = {
  file: AR_FILE,
  lang: 'ar',
  published: CHECKED,
  updated: CHECKED,
  parent: 'ar-safaqat-oumoumia.html',
  crumb: 'مؤشرات مراجعة الأثمان 2026',
  article: true,
  extraCss: ['outils.css'],
  extraJs: ['words.js', 'revision.js'],
  alternates: { fr: FR_FILE },
  title: 'مؤشرات مراجعة الأثمان بالمغرب 2026: BAT6 وحاسبة | Mosaid',
  description: `مؤشر BAT6 بلغ ${b6('2026-10')} في أكتوبر 2026 حسب جدول ${short(BULLETINS.septembre.stamp)}. جدول مؤشرات البناء والطرق والمنشآت الفنية مع مصدرها الرسمي وحاسبة ونموذج Excel.`,
  h1: 'مؤشرات مراجعة أثمان الصفقات العمومية بالمغرب 2026: جدول BAT6 وTR وOA وحاسبة',
  lead: 'قيم المؤشرات الإجمالية لقطاع البناء والأشغال العمومية كما تنشرها الوزارة المكلفة بالتجهيز، شهراً بشهر، مع رابط كل جدول رسمي. ثم الصيغة ومثال مرقم بالدرهم وحاسبة ونموذج Excel.',
  card: ['مؤشرات مراجعة الأثمان 2026', 'جدول المؤشرات الرسمي شهراً بشهر، وحاسبة P = P0 × (k + a × I/I0) ونموذج Excel.'],
  related: ['ar-safaqat-oumoumia.html', 'articles/ar-attachements-decomptes-travaux.html', 'ar-awrach-btp.html'],
  end: ['حضّر كشوفك في Mosaid', 'المحاضر والكشوف والضمانات والاقتطاع الضامن لكل صفقة؛ وتُنقل المراجعة المحسوبة هنا كمبلغ إلى الكشف. 30 يوماً مجاناً، دون بطاقة بنكية.'],
  sections: [
    {
      id: 'index-2026',
      h2: 'جدول المؤشرات لسنة 2026: المؤشرات الإجمالية للبناء والأشغال العمومية',
      toc: 'مؤشرات 2026',
      body: `<p><strong>آخر تحيين: ${checkedAr}</strong>، اعتماداً على آخر جدولين نشرتهما الوزارة المكلفة بالتجهيز (مديرية الشؤون التقنية والعلاقات مع المهنة):</p>
<ul><li>${ext(BULLETINS.septembre.url, BULLETINS.septembre.ar)}: قيم شتنبر وأكتوبر ونونبر 2026؛</li><li>${ext(BULLETINS.aout.url, BULLETINS.aout.ar)}: قيمة غشت 2026.</li></ul>
<p>باختصار، يبلغ مؤشر <bdi dir="ltr">BAT6</bdi> (البناء بجميع الحرف) <strong>${b6('2026-08')}</strong> في غشت 2026، و<strong>${b6('2026-09')}</strong> في شتنبر، و<strong>${b6('2026-10')}</strong> في أكتوبر، و<strong>${b6('2026-11')}</strong> في نونبر 2026. وفي الطرق، يبلغ مؤشر <bdi dir="ltr">TR1</bdi> (أشغال الحفر والردم) ${valueOf('TR1', '2026-10')} في أكتوبر 2026.</p>
${signupAr}
${indexTable('ar')}
<h3>قبل استعمال هذه القيم</h3>
<ul><li>لا يبيّن جدول المؤشرات الإجمالية في الوثيقة الرسمية أيّ القيم نهائية وأيّها مؤقتة. وفي جدول <bdi dir="ltr">${short(BULLETINS.septembre.stamp)}</bdi>، تكرر قيم نونبر 2026 كلها قيم أكتوبر 2026.</li><li>قد تتغير القيمة من جدول إلى الذي يليه: مؤشر <bdi dir="ltr">BAT4</bdi> لشهر أكتوبر 2026 يساوي 201,2 في جدول <bdi dir="ltr">${short(BULLETINS.aout.stamp)}</bdi> و201,4 في جدول <bdi dir="ltr">${short(BULLETINS.septembre.stamp)}</bdi>. ونعتمد دائماً الجدول الأحدث.</li><li>تشترط المادة 12 من القرار رقم 3.302.15 القيم النهائية لشهر إنجاز الأشغال. فقبل إدراج أي مراجعة في كشف، افتح الجدول الموالي في ${ext(OFFICIAL_PAGE, 'الصفحة الرسمية للوزارة')}.</li><li>تتضمن الجداول الرسمية أيضاً المؤشرات البسيطة (المواد والأجور والتكاليف الاجتماعية) المستعملة في الصيغ البارامترية، ولم ننقلها هنا.</li></ul>`,
    },
    {
      id: 'formule',
      h2: 'صيغة مراجعة أثمان الصفقات العمومية',
      toc: 'الصيغة',
      body: `<p>تحيل صفحة الوزارة، التي اطلعنا عليها يوم ${checkedAr}، إلى قرار رئيس الحكومة رقم 3.302.15 الصادر في 27 نوفمبر 2015 (الجريدة الرسمية عدد 6422 بتاريخ 17 دجنبر 2015) باعتباره النص الذي يحدد قواعد وشروط حساب مراجعة الأثمان. ويميّز القرار بين شكلين للصيغة، يحدد دفتر الشروط الخاصة بصفقتك أحدهما:</p>
<ul><li><strong>صيغة المؤشر الإجمالي</strong> (المادة 7): <bdi dir="ltr"><code>P = P0 × [k + a × (I / I0)]</code></bdi> مع k + a = 1، وهي صيغة مؤشرات البناء والطرق والمنشآت الفنية والحفر والقنوات والهندسة الواردة في الجدول أعلاه.</li><li><strong>الصيغة البارامترية</strong> (المادة 4): <bdi dir="ltr"><code>P = P0 × [k + a × (X / X0) + b × (Y / Y0) + …]</code></bdi> بمؤشرات بسيطة، ومجموع المعاملات يساوي 1. وفي الصفقات القابلة للمراجعة التي لا يتجاوز مبلغها مليون درهم، لا تضم الصيغة أكثر من خمسة مؤشرات (المادة 6).</li></ul>
<p>في الحالتين، P0 هو المبلغ الأصلي للأشغال دون احتساب الرسوم، وP المبلغ بعد المراجعة، وk الجزء الثابت الذي <strong>لا يقل عن 0,15</strong> (المادة 4).</p>
<ul><li><strong>I0</strong>: مؤشر شهر آخر أجل لإيداع العروض، أو شهر توقيع نائل الصفقة عليها إذا كانت تفاوضية (المادة 7).</li><li><strong>I</strong>: مؤشر شهر إنجاز الأشغال، وتُحسب مراجعة كل شهر بالقيم النهائية لذلك الشهر (المادة 12). وما دامت هذه القيم لم تُنشر، يُؤدّى الكشف المؤقت دون مراجعة، ثم يأمر صاحب المشروع بصرف مبلغ المراجعة مع الكشف المؤقت الموالي.</li><li><strong>أربعة أرقام عشرية</strong>: تُحصر النسب ومعامل المراجعة في الرقم العشري الرابع (المادة 8).</li><li><strong>كشف يغطي عدة أشهر</strong>: يوزَّع المبلغ على الأشهر، وتُراجع كل حصة بمؤشر شهرها (المادة 14).</li><li><strong>تأخر منسوب إلى صاحب الصفقة</strong>: بعد الأجل التعاقدي، يُطبّق أدنى المعاملين، معامل شهر التنفيذ أو معامل آخر شهر من الأجل (المادة 18).</li></ul>
<p>تُطبّق المراجعة دون طلب من صاحب الصفقة ودون عقد ملحق (المادة 9). ويمكن تغيير لائحة المؤشرات بقرار للوزير المكلف بالتجهيز (المادة 10)، وقد غُيّرت بالقرار رقم 191.21 الصادر في 28 يناير 2021 والمنشور في الجريدة الرسمية عدد 7025 بتاريخ 27 شتنبر 2021.</p>`,
    },
    {
      id: 'exemple',
      h2: 'مثال مرقم بمؤشر BAT6 (من شتنبر إلى أكتوبر 2026)',
      toc: 'مثال مرقم',
      body: `<p>صفقة بناء قابلة للمراجعة، صادف آخر أجل لإيداع عروضها شهر شتنبر 2026. يعتمد دفتر الشروط الخاصة الصيغة <bdi dir="ltr"><code>P = P0 × (0,15 + 0,85 × BAT6 / BAT6₀)</code></bdi>. وبلغت قيمة الأشغال المنجزة في أكتوبر 2026 ما مقداره <strong><bdi dir="ltr">500 000,00</bdi> درهم دون احتساب الرسوم</strong> بأثمان الصفقة.</p>
<ol><li>المؤشر المرجعي (شتنبر 2026) = ${b6('2026-09')}؛ مؤشر الشهر (أكتوبر 2026) = ${b6('2026-10')}، حسب جدول <bdi dir="ltr">${short(BULLETINS.septembre.stamp)}</bdi>.</li><li>النسبة: <bdi dir="ltr">${b6('2026-10')} / ${b6('2026-09')} = 1,00516…</bdi>، وتُحصر في <strong>1,0052</strong>.</li><li>المعامل: <bdi dir="ltr">0,15 + 0,85 × 1,0052 = 1,00442</bdi>، ويُحصر في <strong>1,0044</strong>.</li><li>المبلغ بعد المراجعة: <bdi dir="ltr">500 000,00 × 1,0044</bdi> = <strong><bdi dir="ltr">502 200,00</bdi> درهم</strong> دون احتساب الرسوم.</li><li>مبلغ المراجعة عن الشهر: <bdi dir="ltr">502 200,00 − 500 000,00</bdi> = <strong><bdi dir="ltr">2 200,00</bdi> درهم</strong> دون احتساب الرسوم، يُدرج في الكشف ويخضع للضريبة على القيمة المضافة كباقي مبالغه.</li></ol>
<p>تنص المادة 8 على أن النتائج « تُحصر في الرقم العشري الرابع » دون أن تحدد هل يتم التقريب أم الحذف. فإذا اعتمد صاحب المشروع الحذف، تصبح النسبة 1,0051 والمعامل 1,0043 والمبلغ بعد المراجعة <bdi dir="ltr">502 150,00</bdi> درهم. قارن النتيجة بمذكرة الحساب التي يعدّها (المادة 13)، وتأكد قبل الفوترة من أن قيمة أكتوبر أصبحت نهائية.</p>`,
    },
    {
      id: 'calculateur',
      h2: 'حاسبة مراجعة الأثمان',
      toc: 'الحاسبة',
      body: `<p>أدخل المبلغ P0 والجزء الثابت، ثم لكل مؤشر في صيغة دفتر الشروط الخاصة: معامله والمؤشر المرجعي ومؤشر الشهر. الحاسبة معبأة مسبقاً بالمثال أعلاه، وتُحسب المبالغ بالسنتيم.</p>
${calculator('ar')}`,
    },
    {
      id: 'modele-excel',
      h2: 'نموذج Excel لمراجعة الأثمان للتحميل',
      toc: 'نموذج Excel',
      body: `<div class="calc">
<p><strong><bdi dir="ltr">modele-revision-prix-index-bat6.xlsx</bdi></strong>: ورقة « Saisie » لإدخال المبلغ P0 والجزء الثابت وما يصل إلى ثلاثة مؤشرات (المعامل وI0 وI)، وورقة « Résultat » بصيغ حية: النسب والمعامل بأربعة أرقام عشرية، والمبلغ بعد المراجعة بالسنتيم، ومراقبة مجموع المعاملات والجزء الثابت. عناوين الملف باللغة الفرنسية.</p>
<p class="calc__disclaimer">النموذج معبأ بمثال <bdi dir="ltr">BAT6</bdi> الوارد في هذه الصفحة. عوّض القيم بقيم شهر كشفك.</p>
<div class="calc__actions"><a class="btn btn--primary btn--lg" href="${XLSX}" download>تحميل نموذج Excel (<bdi dir="ltr">.xlsx</bdi>)</a></div>
</div>`,
    },
    {
      id: 'methode',
      h2: 'قراءة بند المراجعة في دفتر الشروط الخاصة',
      toc: 'المنهجية',
      body: `<p>قبل أي حساب، استخرج من دفتر الشروط الخاصة الصيغة ومعاملاتها والرمز الدقيق لكل مؤشر، ثم قارن المبالغ بمحاضر المعاينة الخاصة بالشهر. ولتتبع السلسلة من محضر المعاينة إلى الكشف، اقرأ مقالنا حول <a href="articles/ar-attachements-decomptes-travaux.html">محاضر المعاينة والكشوف في صفقات الأشغال</a>، وللاطلاع على باقي مصطلحات المهنة، راجع صفحة <a href="ar-safaqat-oumoumia.html">الصفقات العمومية</a>.</p>`,
    },
  ],
  faq: [
    ['أين أجد القيم الرسمية لمؤشرات BAT6 وTR وOA؟', 'في صفحة « Révision des prix – barèmes d’indexation » بموقع وزارة التجهيز (equipement.gov.ma)، التي تنشر كل شهر جدولاً بصيغة PDF. وتنص المادة 10 من القرار رقم 3.302.15 كذلك على نشرها في بوابة الصفقات العمومية.'],
    ['ما المؤشر المرجعي I0 الذي يجب اعتماده؟', 'مؤشر شهر آخر أجل لإيداع العروض، أو مؤشر شهر توقيع نائل الصفقة عليها إذا كانت تفاوضية (المادتان 4 و7 من القرار رقم 3.302.15).'],
    ['ماذا أفعل إذا لم يصبح مؤشر الشهر نهائياً بعد؟', 'حسب المادة 12 من القرار رقم 3.302.15، يُؤدّى الكشف المؤقت دون مراجعة، ثم يأمر صاحب المشروع بصرف مبلغ المراجعة مع الكشف المؤقت الموالي بعد نشر القيم النهائية.'],
  ],
  sources: sourcesAr,
};

export default [FR, AR];
