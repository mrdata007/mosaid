// Index globaux BTP of the Ministry of Equipment (DATRP), as printed in its "barème d'indexation" PDFs.
// Used by the reference page on price revision (guides/pages.mjs, French and Arabic) and by the Excel model
// (modeles/build-xlsx.mjs). Every value below was read on the official PDF named in BULLETINS.
// Monthly update: add the new bulletin, move the columns, re-read every value on the PDF, change CHECKED,
// then run build.mjs, build-xlsx.mjs, check.mjs and version-assets.mjs.

export const CHECKED = '2026-12-17'; // day the values were last read on the official PDFs

export const OFFICIAL_PAGE = 'https://www.equipement.gov.ma/Ingenierie/Pages/Revision-des-prix-baremes-indexation.aspx';

export const BULLETINS = {
  aout: {
    url: 'https://www.equipement.gov.ma/Ingenierie/Documents/bareme-aout-2026-.pdf',
    months: ['2026-08', '2026-09', '2026-10'],
    stamp: '2026-11-19', // date stamped on every page of the PDF
    ref: 'DATRP/32/987 bis', // reference on the title page of the index globaux section (page 5/7)
    definitive: ['2026-08'], // '*' on that title page; the other months carry '**' (provisional)
    fr: 'Barème d’indexation valable pour août, septembre et octobre 2026 (daté du 19 novembre 2026)',
    ar: 'جدول المؤشرات الخاص بشهور غشت وشتنبر وأكتوبر 2026 (مؤرخ في 19 نونبر 2026)',
  },
  septembre: {
    url: 'https://www.equipement.gov.ma/Ingenierie/Documents/Bareme-septembre-2026.pdf',
    months: ['2026-09', '2026-10', '2026-11'],
    stamp: '2026-11-27',
    ref: 'DATRP/32/988 bis',
    definitive: ['2026-09'],
    fr: 'Barème d’indexation valable pour septembre, octobre et novembre 2026 (daté du 27 novembre 2026)',
    ar: 'جدول المؤشرات الخاص بشهور شتنبر وأكتوبر ونونبر 2026 (مؤرخ في 27 نونبر 2026)',
  },
};

// The columns shown on the page: month, label, bulletin it is read from (the latest bulletin wins for a month
// printed in two bulletins) and its status in THAT bulletin: the title page of the index globaux section marks
// definitive months with '*' and provisional months with '**' (legend under the table: "* : index définitifs ;
// ** : Index provisoires").
export const COLUMNS = [
  { month: '2026-08', fr: 'août 2026', ar: 'غشت 2026', from: 'aout', status: 'definitif' },
  { month: '2026-09', fr: 'sept. 2026', ar: 'شتنبر 2026', from: 'septembre', status: 'definitif' },
  { month: '2026-10', fr: 'oct. 2026', ar: 'أكتوبر 2026', from: 'septembre', status: 'provisoire' },
  { month: '2026-11', fr: 'nov. 2026', ar: 'نونبر 2026', from: 'septembre', status: 'provisoire' },
];
for (const c of COLUMNS) {
  if ((BULLETINS[c.from].definitive.includes(c.month)) !== (c.status === 'definitif')) throw new Error(`status of ${c.month} differs from its barème`);
}
/** The latest month whose values are definitive: the headline figure of the page. */
export const LATEST_DEFINITIVE = COLUMNS.filter((c) => c.status === 'definitif').at(-1).month;

// [symbol, group, French label (as in the bulletin, shortened), Arabic label, values in COLUMNS order]
export const GROUPS = {
  TR: { fr: 'Travaux routiers', ar: 'الأشغال الطرقية' },
  OA: { fr: 'Ouvrages d’art', ar: 'المنشآت الفنية' },
  BAT: { fr: 'Bâtiment', ar: 'البناء' },
  SF: { fr: 'Reconnaissances géologiques et géotechniques, forages d’eau', ar: 'الاستكشافات الجيولوجية والجيوتقنية وحفر الآبار' },
  CEP: { fr: 'Canalisations et réservoirs d’eau potable', ar: 'قنوات وخزانات الماء الصالح للشرب' },
  ING: { fr: 'Ingénierie', ar: 'الهندسة' },
};

export const INDEX = [
  ['TR1', 'TR', 'Terrassements', 'أشغال الحفر والردم', ['238,4', '240,0', '240,9', '240,9']],
  ['TR2', 'TR', 'Assainissement et soutènement', 'التطهير والدعامات', ['260,3', '260,7', '261,8', '261,8']],
  ['TR3', 'TR', 'Plate-forme ; route avec enduit superficiel ou matériaux traités au liant hydrocarboné, liant non compris', 'المنصة؛ الطرق بطلاء سطحي أو بمواد معالجة بالرابط الهيدروكربوني، دون توريد الرابط', ['252,6', '254,0', '255,0', '255,0']],
  ['TR3bis', 'TR', 'Route avec enduit superficiel ou matériaux traités au liant hydrocarboné, liant compris', 'الطرق بطلاء سطحي أو بمواد معالجة بالرابط الهيدروكربوني، مع توريد الرابط', ['264,2', '265,9', '268,6', '268,6']],
  ['TR4', 'TR', 'Renforcement ou construction de chaussée avec enduit superficiel, liant non compris', 'تقوية أو إنشاء القارعة بطلاء سطحي، دون توريد الرابط', ['234,5', '236,0', '237,0', '237,0']],
  ['TR4bis', 'TR', 'Renforcement ou construction de chaussée avec enduit superficiel, liant compris', 'تقوية أو إنشاء القارعة بطلاء سطحي، مع توريد الرابط', ['278,8', '279,8', '283,5', '283,5']],
  ['TR5', 'TR', 'Chaussée ou couche de roulement en matériaux traités au liant hydrocarboné, liant non compris', 'القارعة أو طبقة السير بمواد معالجة بالرابط الهيدروكربوني، دون توريد الرابط', ['202,0', '204,2', '205,1', '205,1']],
  ['TR5bis', 'TR', 'Chaussée ou couche de roulement en matériaux traités au liant hydrocarboné, liant compris', 'القارعة أو طبقة السير بمواد معالجة بالرابط الهيدروكربوني، مع توريد الرابط', ['312,6', '317,2', '325,8', '325,8']],
  ['TR6', 'TR', 'Couche de roulement en enduit superficiel, liant non compris', 'طبقة السير بطلاء سطحي، دون توريد الرابط', ['220,5', '221,4', '222,4', '222,4']],
  ['TR6bis', 'TR', 'Couche de roulement en enduit superficiel, liant compris', 'طبقة السير بطلاء سطحي، مع توريد الرابط', ['325,5', '325,3', '332,3', '332,3']],
  ['OA1', 'OA', 'Fondations profondes', 'الأسس العميقة', ['203,9', '204,6', '205,9', '205,9']],
  ['OA2', 'OA', 'Tablier en béton armé, équipements compris', 'سطح المنشأة من الخرسانة المسلحة، مع التجهيزات', ['241,7', '242,4', '244,9', '244,9']],
  ['OA3', 'OA', 'Tablier en béton précontraint, équipements compris', 'سطح المنشأة من الخرسانة سابقة الإجهاد، مع التجهيزات', ['208,6', '209,3', '211,4', '211,4']],
  ['OA4', 'OA', 'Ouvrage d’art en béton armé (fondations profondes ou superficielles)', 'منشأة فنية من الخرسانة المسلحة (أسس عميقة أو سطحية)', ['253,7', '253,9', '256,4', '256,4']],
  ['OA5', 'OA', 'Ouvrage d’art en béton précontraint (fondations profondes ou superficielles)', 'منشأة فنية من الخرسانة سابقة الإجهاد (أسس عميقة أو سطحية)', ['208,1', '208,5', '210,3', '210,3']],
  ['BAT1', 'BAT', 'Gros œuvre, revêtement, étanchéité', 'الأشغال الكبرى والتكسية والعزل المائي', ['252,0', '251,9', '252,9', '252,9']],
  ['BAT2', 'BAT', 'Menuiserie', 'النجارة', ['198,9', '199,1', '199,6', '199,6']],
  ['BAT3', 'BAT', 'Électricité', 'الكهرباء', ['353,5', '355,7', '356,1', '356,1']],
  ['BAT4', 'BAT', 'Plomberie sanitaire', 'الترصيص الصحي', ['200,8', '200,9', '201,4', '201,4']],
  ['BAT5', 'BAT', 'Peinture, vitrerie', 'الصباغة والزجاج', ['206,8', '206,9', '207,4', '207,4']],
  ['BAT6', 'BAT', 'Bâtiment tous corps d’état', 'البناء بجميع الحرف', ['252,1', '251,9', '253,2', '253,2']],
  ['SF1', 'SF', 'Reconnaissances géologiques et forages d’eau', 'الاستكشافات الجيولوجية وحفر آبار الماء', ['220,0', '221,8', '222,7', '222,7']],
  ['SF2', 'SF', 'Sondages de reconnaissance hydrogéologiques', 'أسبار الاستكشاف الهيدروجيولوجي', ['213,8', '215,7', '216,6', '216,6']],
  ['SF3', 'SF', 'Forages d’essai et d’exploitation', 'آبار التجربة والاستغلال', ['188,5', '189,3', '190,1', '190,1']],
  ['SF4', 'SF', 'Forages profonds', 'الآبار العميقة', ['219,1', '220,8', '221,6', '221,6']],
  ['SF5', 'SF', 'Fonçage de puits', 'حفر الآبار التقليدية', ['222,1', '224,1', '224,5', '224,5']],
  ['SF6', 'SF', 'Sondages et forages', 'الأسبار والحفر', ['209,0', '210,6', '211,3', '211,3']],
  ['CEP1', 'CEP', 'Conduites amiante-ciment', 'قنوات الأسبستوس الإسمنتي', ['322,8', '323,7', '324,0', '324,0']],
  ['CEP2', 'CEP', 'Conduites en béton armé ou précontraint', 'قنوات الخرسانة المسلحة أو سابقة الإجهاد', ['560,0', '561,1', '561,4', '561,4']],
  ['CEP3', 'CEP', 'Conduites en fonte', 'قنوات الحديد الصب', ['442,5', '448,4', '448,7', '448,7']],
  ['REP', 'CEP', 'Réservoirs d’eau potable', 'خزانات الماء الصالح للشرب', ['269,8', '270,1', '271,6', '271,6']],
  ['ING', 'ING', 'Ingénierie', 'الهندسة', ['134,0', '134,1', '134,4', '134,4']],
];

/** Value of an index for a month ("2026-10"), as printed (French decimal comma). */
export const valueOf = (symbol, month) => {
  const row = INDEX.find((r) => r[0] === symbol);
  const col = COLUMNS.findIndex((c) => c.month === month);
  if (!row || col < 0) throw new Error(`no value for ${symbol} ${month}`);
  return row[4][col];
};
