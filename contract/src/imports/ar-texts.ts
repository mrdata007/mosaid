// Arabic for the importer screens (BUG-006, retest 2026-11-26): the title of each import target and the help text
// under each column. The French stays where the metas are written; this file only adds the Arabic, so a screen in
// Arabic never shows a French sentence. `withArabic` is applied to every target meta; a test (ar-texts.test.ts)
// fails when a target has no Arabic title or a column help has no Arabic sentence.
import type { ImportFieldDef, ImportTargetMeta } from './fields.js';

/** The Arabic title of each target, by key. */
export const TARGET_LABEL_AR: Readonly<Record<string, string>> = {
  customers: 'الزبناء',
  suppliers: 'الموردون',
  employees: 'المستخدمون والعمال باليومية',
  items: 'المنتجات',
  stock_opening: 'المخزون الافتتاحي',
  site_opening_stock: 'المخزون الافتتاحي للورش',
  customer_open_items: 'فواتير الزبناء غير المؤداة عند الافتتاح',
  supplier_open_items: 'فواتير الموردين غير المؤداة عند الافتتاح',
  price_rules: 'أثمان الجملة (قواعد لائحة الأثمان)',
  tender_lines: 'جدول الأثمان',
};

const DATE_FORMATS = 'اليوم/الشهر/السنة (JJ/MM/AAAA) أو السنة-الشهر-اليوم (AAAA-MM-JJ).';
const NEEDS_TTC =
  'المبلغ مع الضريبة الذي لا يزال مستحقاً (ما تبقّى للأداء)، بالدرهم، أكبر من 0. عمود «المبلغ مع الضريبة» / «المجموع مع الضريبة» / «الصافي للأداء» لا يصلح إلا إذا لم يُسدَّد شيء من هذه الفواتير.';

/** The Arabic help of each column help, by its French sentence (one sentence serves every target that uses it). */
export const HELP_AR: Readonly<Record<string, string>> = {
  '120 caractères au plus.': 'ما لا يزيد عن 120 حرفاً.',
  '80 caractères au plus.': 'ما لا يزيد عن 80 حرفاً.',
  '60 caractères au plus.': 'ما لا يزيد عن 60 حرفاً.',
  '30 caractères au plus.': 'ما لا يزيد عن 30 حرفاً.',
  '40 caractères au plus. Vide : Mosaid donne le prochain numéro IT-nnnn.': 'ما لا يزيد عن 40 حرفاً. إذا تُرك فارغاً: يمنح موساعد الرقم التالي IT-nnnn.',
  'Vide : le Nom, pour une société.': 'إذا تُرك فارغاً: يُستعمل الاسم، بالنسبة للشركة.',
  'Société ou Particulier (oui / non). Vide : Société.': 'شركة أو شخص ذاتي (نعم / لا). إذا تُرك فارغاً: شركة.',
  '15 chiffres.': '15 رقماً.',
  'Identifiant fiscal : chiffres uniquement.': 'المعرّف الضريبي: أرقام فقط.',
  'Registre de commerce : chiffres uniquement.': 'السجل التجاري (RC): أرقام فقط.',
  'Ville du tribunal du RC.': 'مدينة المحكمة التي سُجّل بها السجل التجاري.',
  'Patente / TP : chiffres uniquement.': 'الرسم المهني (TP): أرقام فقط.',
  'Adresse, Adresse 2 et Code postal sont réunis.': 'يُجمع العنوان وتكملة العنوان والرمز البريدي في حقل واحد.',
  'Un nombre de 9 chiffres retrouve son 0.': 'الرقم المكوّن من 9 أرقام يستعيد الصفر في بدايته.',
  "Une seule adresse, gardée dans l'onglet E-mails du client. L'import n'active aucun envoi automatique. Si les e-mails automatiques sont déjà activés, ces clients les recevront.":
    'عنوان واحد فقط، يُحفظ في تبويب البريد الإلكتروني ببطاقة الزبون. الاستيراد لا يفعّل أي إرسال تلقائي. وإذا كانت الرسائل الإلكترونية التلقائية مفعّلة من قبل، فستصل إلى هؤلاء الزبناء.',
  '0 à 3650 jours.': 'من 0 إلى 3650 يوماً.',
  'Facultatif. Permet d’importer deux personnes du même nom.': 'اختياري. يسمح باستيراد شخصين يحملان الاسم نفسه.',
  'permanent, journalier ou tâcheron. Vide : le type de la liste.': 'دائم أو يومي أو مقاول بالقطعة (permanent، journalier، tâcheron). إذا تُرك فارغاً: نوع اللائحة.',
  '4 à 20 lettres ou chiffres. Ouvre le contrôle d’identité du Checker.': 'من 4 إلى 20 حرفاً أو رقماً. يفتح مراجعة الهوية لدى المراقبة.',
  'JJ/MM/AAAA ou AAAA-MM-JJ.': DATE_FORMATS,
  'mois, jour, heure ou tâche.': 'شهر أو يوم أو ساعة أو مهمة (mois، jour، heure، tâche).',
  'En dirhams.': 'بالدرهم.',
  'En dirhams, par heure (coût de revient).': 'بالدرهم، عن كل ساعة (ثمن التكلفة).',
  "Code d'une unité de Mosaid. Inconnue : refusée, sauf si « Créer les unités manquantes » est coché.": 'رمز وحدة موجودة في موساعد. الوحدة غير المعروفة تُرفض، إلا إذا فُعّل خيار «إنشاء الوحدات الناقصة».',
  'Un taux actif de la société (20, 14, 10, 7, 0…). Un libellé « 20% 80 » donne 20.': 'نسبة ضريبية مفعّلة في الشركة (20، 14، 10، 7، 0…). عنوان «20% 80» يعطي 20.',
  "Dans l'unité de base, 3 décimales au plus.": 'بالوحدة الأساسية، وبثلاث خانات عشرية على الأكثر.',
  "oui / non, ou : Aucun suivi / Par lots / Par numéro de série. Un article suivi par lot n'accepte pas de stock d'ouverture importé.": 'نعم / لا، أو: بدون تتبّع / حسب الدفعات / حسب الرقم التسلسلي. المنتج المتتبَّع بالدفعات لا يقبل مخزوناً افتتاحياً مستورداً.',
  'En grammes, nombre entier.': 'بالغرام، عدد صحيح.',
  'En kilogrammes (décimal) : converti en grammes. « Poids (g) » reste en grammes.': 'بالكيلوغرام (عدد عشري): يُحوَّل إلى غرام. العمود «الوزن (غ)» يبقى بالغرام.',
  "oui / non. Avec le type « Biens » : oui = stockable, non = consommable.": 'نعم / لا. مع نوع «سلع»: نعم = قابل للتخزين، لا = استهلاكي.',
  "Un code, pour l'unité de base.": 'رمز واحد، للوحدة الأساسية.',
  "Nom d'un dépôt ou d'un véhicule. Vide : le dépôt choisi à l'écran (sinon le dépôt par défaut).": 'اسم مستودع أو مركبة. إذا تُرك فارغاً: المستودع المختار في الشاشة (وإلا المستودع الافتراضي).',
  "Le code d'un article de Mosaid.": 'رمز سلعة موجودة في موساعد.',
  "Dans l'unité de base de l'article, plus que 0, 3 décimales au plus.": 'بالوحدة الأساسية للسلعة، أكبر من 0، وبثلاث خانات عشرية على الأكثر.',
  "Coût unitaire OU Valeur totale. Mosaid calcule coût × quantité. Sur la base de coût de la société (HT ou TTC, indiquée à l'écran).": 'تكلفة الوحدة أو القيمة الإجمالية. يحسب موساعد التكلفة × الكمية. على أساس تكلفة الشركة (دون الضريبة أو مع الضريبة، كما هو مبيّن في الشاشة).',
  'Valeur de toute la quantité, à la place du coût unitaire.': 'قيمة الكمية كلها، بدل تكلفة الوحدة.',
  'Nom du chantier (ou de son magasin). Seulement un magasin de chantier en mode suivi.': 'اسم الورش (أو مخزنه). فقط مخزن ورش في وضع التتبع.',
  "Numéro de l'ancien logiciel, unique dans la société.": 'رقم من البرنامج القديم، وهو فريد داخل الشركة.',
  "Nom exact de la fiche dans Mosaid (utilisé quand l'ICE est vide).": 'الاسم الدقيق للبطاقة في موساعد (يُستعمل عندما يكون المعرّف الموحد فارغاً).',
  "15 chiffres. Si rempli, la fiche est cherchée par l'ICE d'abord.": '15 رقماً. إذا تمّ ملؤه، يُبحث عن البطاقة بالمعرّف الموحد أولاً.',
  'Au plus tard la date de reprise. JJ/MM/AAAA ou AAAA-MM-JJ.': `لا يتجاوز تاريخ بدء استعمال موساعد. ${DATE_FORMATS}`,
  'Pas avant la date de la facture.': 'لا يسبق تاريخ الفاتورة.',
  "Montant TTC encore dû (ce qui reste à payer), en dirhams, plus grand que 0. Une colonne « Montant TTC » / « Total TTC » / « Net à payer » ne convient que si rien n'a été réglé sur ces factures.": NEEDS_TTC,
  "Numéro de l'ancien logiciel ; enregistré « <n°> — <fournisseur> » quand deux fournisseurs du fichier ont le même numéro.": 'رقم من البرنامج القديم؛ يُسجَّل بصيغة «<الرقم> — <المورد>» عندما يحمل موردان في الملف الرقم نفسه.',
  'Le numéro imprimé par le fournisseur (vide : le N° de facture).': 'الرقم المطبوع من طرف المورد (إذا تُرك فارغاً: رقم الفاتورة).',
  'Colonne signée : positive pour une facture client, négative pour une facture fournisseur. Le signe écarte les avoirs.': 'عمود بإشارته: موجب لفاتورة زبون وسالب لفاتورة مورد. الإشارة تُبعد الإشعارات الدائنة.',
  'Facture client. Un avoir (out_refund) est refusé.': 'فاتورة زبون. يُرفض الإشعار الدائن.',
  'Facture fournisseur. Un avoir (in_refund) est refusé.': 'فاتورة مورد. يُرفض الإشعار الدائن.',
  'Seules les factures comptabilisées (posted) sont reprises, pas les brouillons ni les annulées.': 'تُستورد الفواتير المرحَّلة فقط، دون المسودات والملغاة.',
  'Non payé, en cours de paiement et partiellement payé restent à payer ; payé et inversé sont refusés.': 'غير مؤدى وقيد الأداء ومؤدى جزئياً تبقى مستحقة الأداء؛ أما المؤدى والمعكوس فيُرفضان.',
  'Seulement MAD : une autre devise est refusée.': 'الدرهم فقط: تُرفض أي عملة أخرى.',
  "Le code de l'article dans Mosaid.": 'رمز السلعة في موساعد.',
  "Vide : l'unité de base. Sinon l'unité de base ou un conditionnement de l'article.": 'إذا تُرك فارغاً: الوحدة الأساسية. وإلا فالوحدة الأساسية أو إحدى تعبئات السلعة.',
  "Vide : 0. Dans l'unité de la ligne, 3 décimales au plus.": 'إذا تُرك فارغاً: 0. بوحدة السطر، وبثلاث خانات عشرية على الأكثر.',
  'En dirhams, dans le mode de prix de la liste (HT ou TTC). Prix fixe OU remise, pas les deux.': 'بالدرهم، حسب طريقة أثمان اللائحة (دون الضريبة أو مع الضريبة). ثمن ثابت أو تخفيض، وليس كلاهما.',
  "Sur le prix de vente de l'article, de 0 à 100 (12,5 = 12,5 %).": 'على ثمن بيع السلعة، من 0 إلى 100 (12,5 = 12,5 %).',
  'Vide : sans date de début.': 'إذا تُرك فارغاً: بلا تاريخ بداية.',
  'Vide : sans date de fin.': 'إذا تُرك فارغاً: بلا تاريخ نهاية.',
  'Une ligne avec seulement la désignation est un titre de section.': 'السطر الذي يحتوي على البيان فقط هو عنوان قسم.',
  'Plus grande que 0, 3 décimales au plus.': 'أكبر من 0، وبثلاث خانات عشرية على الأكثر.',
  'Un taux actif de la société (20 = 20 %).': 'نسبة ضريبية مفعّلة في الشركة (20 = 20 %).',
};

/** The target with its Arabic title and the Arabic help of every column that has a help (one already written is kept). */
export function withArabic(meta: ImportTargetMeta): ImportTargetMeta {
  const labelAr = meta.labelAr ?? TARGET_LABEL_AR[meta.key];
  return {
    ...meta,
    ...(labelAr ? { labelAr } : {}),
    fields: meta.fields.map((f): ImportFieldDef => {
      const helpAr = f.helpAr ?? (f.help ? HELP_AR[f.help] : undefined);
      return helpAr ? { ...f, helpAr } : f;
    }),
  };
}
