// Sign-up blocks of the articles and guides (SEO plan 2026-12-17, step 4): one compact block after the first section
// and one at the end, whose sentence follows the page's topic. Used by template.mjs; checked by check.mjs.
// Every sentence repeats a claim already made on the matching product page (named in `page`): say nothing more.
// The link carries ?source=<page file name> (the sign-up page ignores unknown query parameters; see inscription/signup.js).

// Mosaid Finance is in Beta: the name always carries the small "Beta" tag (no circumflex).
const FINANCE = '<bdi dir="ltr">Mosaid Finance</bdi> <small class="sgn__tag">Beta</small>';

export const SIGNUP_TOPICS = {
  finance: {
    page: { fr: 'mosaid-finance.html', ar: 'ar-mosaid-finance.html' },
    fr: [`Découvrez ${FINANCE} pour vos chèques, LCN et créances`, 'Synthèse hebdomadaire, créances clients en retard, chèques et LCN en attente ou rejetés, prévision de trésorerie sur 13 semaines.'],
    ar: [`اكتشف ${FINANCE} لشيكاتك وكمبيالاتك (LCN) ومستحقاتك`, 'الملخص الأسبوعي، ومستحقات الزبناء المتأخرة، والشيكات والكمبيالات المعلقة أو المرفوضة، وتوقعات الخزينة على 13 أسبوعاً.'],
  },
  cautions: {
    page: { fr: 'logiciel-marches-publics-maroc.html', ar: 'ar-safaqat-oumoumia.html' },
    fr: ['Suivez vos cautions et retenues de garantie dans Mosaid', 'Formule Marchés : chaque caution reste visible jusqu’à sa libération, à côté du contrat, des décomptes et de la retenue de garantie.'],
    ar: ['تابع ضماناتك والاقتطاع الضامن في Mosaid', 'صيغة الصفقات: يبقى كل ضمان ظاهراً إلى أن يُسجَّل رفع اليد عنه، بجانب العقد وكشوف الحساب والاقتطاع الضامن.'],
  },
  decomptes: {
    page: { fr: 'logiciel-btp-suivi-chantier.html', ar: 'ar-awrach-btp.html' },
    fr: ['Préparez attachements, situations et décomptes dans Mosaid', 'Formule Marchés : les quantités constatées mènent au décompte puis à la facture, avec l’avance et la retenue de garantie.'],
    ar: ['أعدّ جداول المنجزات والوضعيات وكشوف الحساب في Mosaid', 'صيغة الصفقات: الكميات المثبتة تقود إلى كشف الحساب ثم إلى الفاتورة، مع التسبيق والاقتطاع الضامن.'],
  },
  marches: {
    page: { fr: 'logiciel-marches-publics-maroc.html', ar: 'ar-safaqat-oumoumia.html' },
    fr: ['Gardez vos dossiers d’appel d’offres complets dans Mosaid', 'Formule Marchés : pièces à réunir et à renouveler, cautions, bordereau des prix et calendrier de chaque consultation. Le dépôt reste à faire sur le portail.'],
    ar: ['اجمع ملفات طلبات العروض كاملة في Mosaid', 'صيغة الصفقات: الوثائق الواجب جمعها وتجديدها، والضمانات، وجدول الأثمان، وجدولة كل استشارة. أما الإيداع فيبقى على البوابة.'],
  },
  facturation: {
    page: { fr: 'comptabilite-facturation-maroc.html', ar: 'ar-mouhasaba-fawtara.html' },
    fr: ['Faites vos devis, factures et avoirs dans Mosaid', 'Factures numérotées sans trou, avoir lié à la facture d’origine, règlements et impayés suivis.'],
    ar: ['أنجز عروض الأثمان والفواتير والإشعارات الدائنة في Mosaid', 'ترقيم متسلسل دون فراغ، وإشعار دائن مرتبط بفاتورته الأصلية، وتتبع الأداءات والمبالغ غير المؤداة.'],
  },
  stock: {
    page: { fr: 'logiciel-gestion-stock-achats.html', ar: 'ar-moushtarayat-makhzoun.html' },
    fr: ['Suivez votre stock par dépôt dans Mosaid', 'Dépôts, transferts, lots, inventaires, commandes et réceptions fournisseurs.'],
    ar: ['تابع مخزونك حسب كل مستودع في Mosaid', 'المستودعات والتحويلات والدفعات والجرد وطلبيات الموردين واستلامها.'],
  },
  chantier: {
    page: { fr: 'logiciel-btp-suivi-chantier.html', ar: 'ar-awrach-btp.html' },
    fr: ['Pointez vos ouvriers sur téléphone avec Mosaid', 'Les journées pointées alimentent la paie, et l’avancement la situation de travaux.'],
    ar: ['سجّل حضور عمالك على الهاتف مع Mosaid', 'أيام العمل المسجلة تغذي الأجور، وتقدم الأشغال يغذي وضعية الأشغال.'],
  },
  paie: {
    page: { fr: 'logiciel-paie-maroc.html', ar: 'ar-oujour-paie.html' },
    fr: ['Préparez la paie et la déclaration CNSS dans Mosaid', 'Bulletins, CNSS, AMO et IR, virements, et fichier BDS à vérifier avant dépôt sur Damancom.'],
    ar: ['حضّر الأجور والتصريح للضمان الاجتماعي في Mosaid', 'بيانات الأجور، والضمان الاجتماعي والتأمين الإجباري عن المرض والضريبة على الدخل، والتحويلات، وملف BDS للمراجعة قبل إيداعه في Damancom.'],
  },
  atelier: {
    page: { fr: 'logiciel-gestion-production-atelier.html', ar: 'ar-tasnii-warcha.html' },
    fr: ['Suivez vos ordres de fabrication et leur coût dans Mosaid', 'L’atelier pointe ses étapes et ses matières sur téléphone ; vous lisez le coût réel en dirhams.'],
    ar: ['تابع أوامر التصنيع وكلفتها في Mosaid', 'تسجل الورشة مراحلها وموادها على الهاتف، وتقرأ أنت الكلفة الحقيقية بالدرهم.'],
  },
  ventes: {
    page: { fr: 'logiciel-gestion-commerciale-negoce.html', ar: 'ar-mabiate-tijara.html' },
    fr: ['Gérez devis, livraisons et factures dans Mosaid', 'Devis, commandes, bons de livraison, factures et tarifs de gros, reliés au stock.'],
    ar: ['دبّر عروض الأثمان والتسليمات والفواتير في Mosaid', 'عروض الأثمان والطلبيات ووصولات التسليم والفواتير وأثمان الجملة، مرتبطة بالمخزون.'],
  },
  // French only (used by French template pages): no Arabic twin page carries these topics.
  cheques: {
    page: { fr: 'logiciel-cheques-lcn-maroc.html' },
    fr: ['Préparez vos bordereaux de remise de chèques dans Mosaid', 'Portefeuille de chèques et LCN par échéance, bordereaux de remise et suivi des impayés.'],
  },
  relances: {
    page: { fr: 'comptabilite-facturation-maroc.html' },
    fr: ['Suivez vos impayés et préparez vos relances dans Mosaid', 'Factures en retard, balance par ancienneté et relevé par client pour préparer chaque relance de facture impayée.'],
  },
  erp: {
    page: { fr: 'logiciel-erp-maroc.html', ar: 'ar-erp.html' },
    fr: ['Réunissez ventes, stock et chantiers dans Mosaid', 'Ventes, achats, stock, chantiers, atelier et marchés publics dans un seul logiciel.'],
    ar: ['اجمع المبيعات والمخزون والأوراش في Mosaid', 'المبيعات والمشتريات والمخزون والأوراش والورشة والصفقات العمومية في برنامج واحد.'],
  },
};

// Page (article slug, guide file name, or template / tool file name) -> topic. Articles and guides not listed get "erp";
// template and tool pages (modeles/, outils/) carry the blocks only when they are listed here (SEO plan step 3).
const TOPIC_OF = {
  finance: ['cheques-lcn-portefeuille', 'delais-paiement-relance-impayes', 'plan-tresorerie-pme', 'gestion-lcn-cheques-maroc-incidents-bam', 'loi-69-21-delais-paiement-simpl-maroc'],
  cautions: ['cautionnement-provisoire', 'caution-definitive-retenue-garantie'],
  decomptes: [
    'attachements-decomptes-travaux', 'situation-travaux-suivi-chantier', 'penalites-retard-reception-travaux', 'avenant-marche-public-travaux',
    'ordre-de-service-marche-public-maroc', 'avance-marche-public-maroc', 'ajournement-resiliation-marche-public-travaux', 'interets-moratoires-delai-paiement-marche-public',
    'modele-attachement-travaux-excel', 'modele-situation-travaux-decompte-btp-excel',
    'revision-prix-marches-publics-travaux', 'modele-avenant-marche-public', 'ccag-travaux-maroc', 'travaux-hors-bordereau-marche-public',
  ],
  marches: [
    'repondre-appel-offres-maroc', 'lire-cps-reglement-consultation', 'bordereau-prix-offre-financiere', 'bon-de-commande-public', 'marches-publics-tpme-offre-basse-enregistrement',
    'sous-traitance-marche-public-maroc', 'groupement-entreprises-marche-public-maroc', 'ccag-emo-maroc',
    'modele-bordereau-prix-bpde-checklist-marches-publics',
  ],
  cheques: ['modele-bordereau-remise-cheques-excel'],
  relances: ['modele-lettre-relance-impaye'],
  facturation: [
    'mentions-facture-maroc', 'tva-maroc-preparer-declaration', 'facturation-electronique-maroc', 'facture-avoir-retour-client', 'devis-travaux-maroc',
    'retenue-source-prestations-services-maroc', 'frais-tpe-rapprochement-carte-maroc', 'cloture-caisse-journaliere', 'choisir-logiciel-facturation-maroc',
    'numerotation-factures-maroc', 'facture-acompte-maroc', 'facture-proforma-devis-maroc', 'passer-excel-logiciel-facturation',
    'facturation-electronique-maroc-2026-2027', 'tva-maroc-2026-retenue-source-timbre',
    'modele-facture-acompte-excel', 'modele-facture-avoir-excel', 'calculateur-droit-de-timbre-maroc',
  ],
  stock: ['inventaire-stock-minimum', 'fiche-stock-par-depot', 'suivi-commandes-fournisseurs', 'cout-importation-rendu-depot-maroc'],
  chantier: ['pointage-ouvriers-chantier'],
  paie: ['paie-marocaine-2026-cnss-amo-damancom'],
  atelier: ['cout-de-revient-atelier', 'planifier-ordres-fabrication-atelier'],
  ventes: ['calcul-marge-commerciale', 'prix-transport-marchandises', 'bon-livraison-client'],
};
const TOPIC = new Map(Object.entries(TOPIC_OF).flatMap(([topic, names]) => names.map((n) => [n, topic])));
/** Topic of an article slug or guide file name (pages not listed: "erp"). */
export const topicOf = (name) => TOPIC.get(name) ?? 'erp';

// The révision des prix reference page (FR + AR, guides/revision-page.mjs) brings its own sign-up block and end block.
export const SKIP = new Set(['guides/revision-prix-marches-btp-index-bat6.html', 'guides/ar-revision-prix-marches-btp-index-bat6.html']);

/** True for a template or tool page (modeles/, outils/) that opted in to the sign-up blocks by being listed above. */
export const optedIn = (file) => {
  const m = /^(modeles|outils)\/([a-z0-9-]+)\.html$/.exec(file);
  return Boolean(m && TOPIC.has(m[2]));
};

/** The sign-up block of a page, or null: articles and guides (not their lists), FR and AR; listed template and tool pages. */
export function signupOf(page) {
  const m = /^(articles|guides|modeles|outils)\/(?:(ar)-)?([a-z0-9-]+)\.html$/.exec(page.file);
  if (!m || !['fr', 'ar'].includes(page.lang) || SKIP.has(page.file)) return null;
  if (m[1] === 'modeles' || m[1] === 'outils' ? !optedIn(page.file) : !page.article) return null;
  const topic = TOPIC.get(m[3]) ?? 'erp';
  const [title, text] = SIGNUP_TOPICS[topic][page.lang];
  return { topic, source: page.file.split('/')[1].replace(/\.html$/, ''), title, text, page: SIGNUP_TOPICS[topic].page[page.lang] };
}
