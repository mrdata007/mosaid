// Mosaid WhatsApp sales qualification bot (replaces n8n workflow "Mosaid 05" — file kept in git until switchover).
// Only invoked for UNLINKED phone numbers inside Meta's 24-hour customer service window,
// using free-form text replies (NOT paid templates). Never logs phone numbers or message bodies.

export const SALES_BOT_WINDOW_SECONDS = 86_400; // 24 hours
export const SALES_BOT_MAX_PER_HOUR = 10;
export const SALES_BOT_MAX_PER_DAY = 30;
export const SALES_BOT_MAX_SEEN_IDS = 10_000;
export const SALES_BOT_MAX_TRACKED_SENDERS = 10_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const NUMERIC_TS_RE = /^[0-9]{1,15}$/;
const ARABIC_SCRIPT_RE = /[\u0621-\u064A\u0660-\u0669\u06F0-\u06F9]/;
const VERIFY_CODE_SPACE_HINT_RE = /\bmosaid[\s_-]+(?:(?=[0-9a-f]*[a-f])[0-9a-f]{4,12}|[0-9a-f]{6,12})\b/i;
const VERIFY_CODE_HYPHEN_HINT_RE = /\bmosaid-[a-z0-9]{4,12}\b/i;

export const SALES_BOT_TRIAL_URL_FR = 'https://mosaid.ma/inscription/';
export const SALES_BOT_TRIAL_MARCHES_URL_FR = 'https://mosaid.ma/inscription/?formule=marches&source=wa-pack-btp';
export const SALES_BOT_PACK_BTP_URL_FR = 'https://mosaid.ma/pack-btp/merci/?src=wa';
export const SALES_BOT_DEMO_URL_FR = 'https://mosaid.ma/demo.html';
export const SALES_BOT_TARIFS_URL_FR = 'https://mosaid.ma/tarifs.html';
export const SALES_BOT_WELCOME_IMAGE_FR = 'https://mosaid.ma/img/whatsapp/welcome-fr.png';
export const SALES_BOT_TRIAL_URL_AR = 'https://mosaid.ma/inscription/ar.html';
export const SALES_BOT_TRIAL_MARCHES_URL_AR = 'https://mosaid.ma/inscription/ar.html?formule=marches&source=wa-pack-btp';
export const SALES_BOT_PACK_BTP_URL_AR = 'https://mosaid.ma/pack-btp/merci/ar.html?src=wa';
export const SALES_BOT_DEMO_URL_AR = 'https://mosaid.ma/ar-demo.html';
export const SALES_BOT_TARIFS_URL_AR = 'https://mosaid.ma/ar-tarifs.html';
export const SALES_BOT_WELCOME_IMAGE_AR = 'https://mosaid.ma/img/whatsapp/welcome-ar.png';

export const SALES_BOT_REPLIES = {
  menu:
    'Bonjour,\n\n' +
    '*Mosaid* centralise vos devis, factures, stocks, chèques/LCN, chantiers et marchés publics dans un seul dossier, du premier devis au dernier règlement.\n\n' +
    'Quel est votre métier ? Répondez simplement par un chiffre :\n' +
    '*1* — BTP et chantiers\n' +
    '*2* — Atelier (menuiserie, métallerie, fabrication)\n' +
    '*3* — Négoce, quincaillerie et stock\n' +
    '*4* — Marchés publics\n' +
    '*5* — Tarifs et formules\n\n' +
    '_(Pour échanger en arabe, écrivez-nous directement en arabe.)_',
  btp:
    '*Mosaid · BTP et chantiers*\n' +
    'Suivi par chantier, pointage terrain sur téléphone, décomptes, retenue de garantie et factures fournisseurs.\n\n' +
    '• Module BTP : https://mosaid.ma/secteurs/logiciel-btp-gros-oeuvre-suivi-chantier.html\n' +
    '• Calculateur retenue de garantie 7 % : https://mosaid.ma/outils/calculateur-retenue-garantie-btp.html\n\n' +
    '*Essai gratuit 7 jours* (200 Crédits IA inclus, sans carte bancaire) : https://mosaid.ma/inscription/\n' +
    'Répondez *tarifs* pour nos formules ou *démo* pour une présentation.',
  atelier:
    '*Mosaid · Ateliers et fabrication*\n' +
    'Devis, ordres de fabrication, suivi des matières, chutes et coût de revient par commande.\n\n' +
    '• Module Fabrication : https://mosaid.ma/secteurs/logiciel-gestion-ateliers-menuiserie-metallerie.html\n' +
    '• Calculateur devis et chutes : https://mosaid.ma/outils/calculateur-devis-marge-btp-atelier.html\n\n' +
    '*Essai gratuit 7 jours* (200 Crédits IA inclus, sans carte bancaire) : https://mosaid.ma/inscription/\n' +
    'Répondez *tarifs* pour nos formules ou *démo* pour une présentation.',
  negoce:
    '*Mosaid · Négoce et stock*\n' +
    'Tarifs gros et détail, plafonds de crédit client, stock multi-dépôts, encaissements, chèques et LCN.\n\n' +
    '• Module Négoce : https://mosaid.ma/secteurs/logiciel-quincaillerie-droguerie-materiaux-maroc.html\n\n' +
    '*Essai gratuit 7 jours* (200 Crédits IA inclus, sans carte bancaire) : https://mosaid.ma/inscription/\n' +
    'Répondez *tarifs* pour nos formules ou *démo* pour une présentation.',
  marches:
    '*Mosaid · Marchés publics*\n' +
    'Suivi du dossier au dernier décompte : cautions, ordres de service, situations et retenue de garantie.\n\n' +
    '• Module Marchés publics : https://mosaid.ma/logiciel-marches-publics-maroc.html\n' +
    '• Simulateur prix de référence (décret 2-22-431) : https://mosaid.ma/outils/simulateur-prix-reference-marches-publics.html\n\n' +
    '*Essai gratuit 7 jours* (200 Crédits IA inclus, sans carte bancaire) : https://mosaid.ma/inscription/\n' +
    'Répondez *tarifs* pour nos formules ou *démo* pour une présentation.',
  pricing:
    '*Tarifs Mosaid (en DH HT)*\n' +
    '• *Basic* (1–2 utilisateurs) : 299 DH HT/mois\n' +
    '• *Pro* (3–8 utilisateurs) : 799 DH HT/mois\n' +
    '• *Marchés* (utilisateurs illimités) : 1 600 DH HT/mois\n\n' +
    'Deux mois offerts à l’année. Virement bancaire disponible sur engagement 6 ou 12 mois.\n\n' +
    `• Détail des formules : ${SALES_BOT_TARIFS_URL_FR}\n` +
    `• Essai gratuit 7 jours : ${SALES_BOT_TRIAL_URL_FR}\n` +
    `• Demander une démo : ${SALES_BOT_DEMO_URL_FR}`,
  trial:
    '*Démarrer avec Mosaid*\n' +
    `• Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire) : ${SALES_BOT_TRIAL_URL_FR}\n` +
    `• Demander une démo : ${SALES_BOT_DEMO_URL_FR}\n\n` +
    'Sans abonnement, votre compte reste accessible en lecture seule pendant 30 jours.',
  trial_marches:
    '*Essai gratuit 7 jours — Formule Marchés*\n' +
    'Dossiers d’appels d’offres, cautions, ordres de service, attachements, décomptes et retenue de garantie.\n\n' +
    `• Démarrer l’essai (200 Crédits IA, sans carte bancaire) : ${SALES_BOT_TRIAL_MARCHES_URL_FR}\n` +
    `• Demander une démo : ${SALES_BOT_DEMO_URL_FR}`,
  pack_btp:
    '*Pack gratuit · Marchés publics & BTP (Maroc)*\n' +
    'Voici vos 5 modèles Excel (BPDE, attachement, décompte retenue 7 %, révision BAT6, pointage) et les 4 calculateurs en ligne :\n\n' +
    `• Télécharger le Pack (ZIP) : ${SALES_BOT_PACK_BTP_URL_FR}\n` +
    '• Simulateur prix de référence (décret 2-22-431) : https://mosaid.ma/outils/simulateur-prix-reference-marches-publics.html\n' +
    '• Calculateur retenue de garantie 7 % : https://mosaid.ma/outils/calculateur-retenue-garantie-btp.html\n\n' +
    `*Essai gratuit 7 jours (Formule Marchés)* : ${SALES_BOT_TRIAL_MARCHES_URL_FR}`,
} as const;

export const SALES_BOT_REPLIES_AR = {
  menu:
    'السلام عليكم ومرحباً بكم في *Mosaid*.\n\n' +
    'يجمع *Mosaid* عروض الأثمان والفواتير والمخزون والشيكات والكمبيالات والأوراش والصفقات العمومية في ملف واحد، من عرض الأثمان إلى آخر أداء.\n\n' +
    'ما هو مجال نشاطكم؟ أجيبوا برقم فقط:\n' +
    '*1* — البناء والأشغال العمومية (BTP)\n' +
    '*2* — ورشة (نجارة، حدادة، تصنيع)\n' +
    '*3* — تجارة، عقاقير ومخزون\n' +
    '*4* — الصفقات العمومية\n' +
    '*5* — الأسعار والباقات',
  btp:
    '*Mosaid · الأوراش والبناء*\n' +
    'تتبع الأوراش، تسجيل الحضور من الهاتف، الكشوفات، الاقتطاع الضماني وفواتير المورّدين.\n\n' +
    '• وحدة البناء والأوراش: https://mosaid.ma/ar-awrach-btp.html\n\n' +
    '*تجربة مجانية لمدة 7 أيام* (تشمل 200 رصيد ذكاء اصطناعي، دون بطاقة بنكية): https://mosaid.ma/inscription/ar.html\n' +
    'أجيبوا بـ *الأسعار* للاطلاع على الباقات أو *عرض* لطلب عرض تجريبي.',
  atelier:
    '*Mosaid · الورشات والتصنيع*\n' +
    'عروض الأثمان، أوامر التصنيع، تتبع المواد والفضلات وتكلفة الإنتاج لكل طلبية.\n\n' +
    '• وحدة التصنيع والورشات: https://mosaid.ma/ar-tasnii-warcha.html\n\n' +
    '*تجربة مجانية لمدة 7 أيام* (تشمل 200 رصيد ذكاء اصطناعي، دون بطاقة بنكية): https://mosaid.ma/inscription/ar.html\n' +
    'أجيبوا بـ *الأسعار* للاطلاع على الباقات أو *عرض* لطلب عرض تجريبي.',
  negoce:
    '*Mosaid · التجارة والمخزون*\n' +
    'أسعار الجملة والتقسيط، سقف ائتمان الزبناء، المخزون، التحصيل، الشيكات والكمبيالات.\n\n' +
    '• وحدة التجارة والمخزون: https://mosaid.ma/ar-mabiate-tijara.html\n\n' +
    '*تجربة مجانية لمدة 7 أيام* (تشمل 200 رصيد ذكاء اصطناعي، دون بطاقة بنكية): https://mosaid.ma/inscription/ar.html\n' +
    'أجيبوا بـ *الأسعار* للاطلاع على الباقات أو *عرض* لطلب عرض تجريبي.',
  marches:
    '*Mosaid · الصفقات العمومية*\n' +
    'تتبع الصفقة من الملف إلى آخر كشف: الكفالات، أوامر الخدمة، الكشوفات والاقتطاع الضماني.\n\n' +
    '• وحدة الصفقات العمومية: https://mosaid.ma/ar-safaqat-oumoumia.html\n\n' +
    '*تجربة مجانية لمدة 7 أيام* (تشمل 200 رصيد ذكاء اصطناعي، دون بطاقة بنكية): https://mosaid.ma/inscription/ar.html\n' +
    'أجيبوا بـ *الأسعار* للاطلاع على الباقات أو *عرض* لطلب عرض تجريبي.',
  pricing:
    '*أسعار Mosaid (درهم دون احتساب الرسوم)*\n' +
    '• *Basic* (1–2 مستخدمين): 299 درهم/شهر\n' +
    '• *Pro* (3–8 مستخدمين): 799 درهم/شهر\n' +
    '• *Marchés* (مستخدمون غير محدودين): 1 600 درهم/شهر\n\n' +
    'شهران مجاناً في الاشتراك السنوي. التحويل البنكي متاح لعقود 6 أو 12 شهراً.\n\n' +
    `• تفاصيل الباقات: ${SALES_BOT_TARIFS_URL_AR}\n` +
    `• تجربة مجانية 7 أيام: ${SALES_BOT_TRIAL_URL_AR}\n` +
    `• طلب عرض تجريبي: ${SALES_BOT_DEMO_URL_AR}`,
  trial:
    '*ابدأ مع Mosaid*\n' +
    `• تجربة مجانية لمدة 7 أيام (تشمل 200 رصيد ذكاء اصطناعي، دون بطاقة بنكية): ${SALES_BOT_TRIAL_URL_AR}\n` +
    `• طلب عرض تجريبي: ${SALES_BOT_DEMO_URL_AR}\n\n` +
    'دون اشتراك، يبقى حسابكم متاحاً للقراءة فقط لمدة 30 يوماً.',
  trial_marches:
    '*تجربة مجانية 7 أيام — باقة الصفقات (Marchés)*\n' +
    'ملفات طلبات العروض، الكفالات، أوامر الخدمة، الكشوفات والاقتطاع الضماني.\n\n' +
    `• ابدأ التجربة المجانية (200 رصيد ذكاء اصطناعي، دون بطاقة بنكية): ${SALES_BOT_TRIAL_MARCHES_URL_AR}\n` +
    `• طلب عرض تجريبي: ${SALES_BOT_DEMO_URL_AR}`,
  pack_btp:
    '*الباك المجاني · الصفقات العمومية والبناء (المغرب)*\n' +
    'إليكم 5 ملفات Excel جاهزة (BPDE، كشف المنجزات، الكشف المؤقت والاقتطاع 7%، مراجعة الأثمان BAT6، ورقة الحضور) مع 4 حاسبات مباشرة:\n\n' +
    `• تحميل الباك (ZIP): ${SALES_BOT_PACK_BTP_URL_AR}\n` +
    '• محاكي الثمن المرجعي (مرسوم 2-22-431): https://mosaid.ma/outils/simulateur-prix-reference-marches-publics.html\n' +
    '• حاسبة الاقتطاع الضماني 7%: https://mosaid.ma/outils/calculateur-retenue-garantie-btp.html\n\n' +
    `*تجربة مجانية 7 أيام (باقة الصفقات)*: ${SALES_BOT_TRIAL_MARCHES_URL_AR}`,
} as const;

export type SalesBotOutboundMessage =
  | {
      kind: 'button';
      headerImageUrl: string;
      body: string;
      footer: string;
      buttons: Array<{ id: string; title: string }>;
      fallbackText: string;
    }
  | {
      kind: 'list';
      headerText: string;
      body: string;
      footer: string;
      buttonText: string;
      sectionTitle: string;
      rows: Array<{ id: string; title: string; description: string }>;
      fallbackText: string;
    }
  | {
      kind: 'text';
      body: string;
      previewUrl: boolean;
    };

const WELCOME_MESSAGE_FR: SalesBotOutboundMessage = {
  kind: 'button',
  headerImageUrl: SALES_BOT_WELCOME_IMAGE_FR,
  body:
    'Bonjour,\n\n' +
    '*Mosaid* centralise vos devis, factures, stocks, chèques/LCN, chantiers et marchés publics dans un seul dossier, du premier devis au dernier règlement.\n\n' +
    'Comment puis-je vous orienter ?',
  footer: 'Écrivez en arabe si vous préférez · mosaid.ma',
  buttons: [
    { id: 'wa_sectors_fr', title: 'Choisir mon secteur' },
    { id: 'wa_pricing_fr', title: 'Voir les tarifs' },
    { id: 'wa_trial_fr', title: 'Essai 7 jours' },
  ],
  fallbackText: SALES_BOT_REPLIES.menu,
};

const WELCOME_MESSAGE_AR: SalesBotOutboundMessage = {
  kind: 'button',
  headerImageUrl: SALES_BOT_WELCOME_IMAGE_AR,
  body:
    'السلام عليكم ومرحباً بكم في *Mosaid*.\n\n' +
    'يجمع *Mosaid* عروض الأثمان والفواتير والمخزون والشيكات والكمبيالات والأوراش والصفقات العمومية في ملف واحد، من عرض الأثمان إلى آخر أداء.\n\n' +
    'كيف يمكننا مساعدتكم؟',
  footer: 'اكتبوا بالفرنسية إن أردتم · mosaid.ma',
  buttons: [
    { id: 'wa_sectors_ar', title: 'اختر مجال نشاطك' },
    { id: 'wa_pricing_ar', title: 'الأسعار والباقات' },
    { id: 'wa_trial_ar', title: 'تجربة مجانية 7 أيام' },
  ],
  fallbackText: SALES_BOT_REPLIES_AR.menu,
};

const SECTORS_LIST_FR: SalesBotOutboundMessage = {
  kind: 'list',
  headerText: 'Mosaid · Secteurs',
  body: 'Quel est votre métier ? Choisissez un secteur dans la liste ci-dessous.',
  footer: 'Écrivez en arabe si vous préférez · mosaid.ma',
  buttonText: 'Voir les secteurs',
  sectionTitle: 'Choisissez votre métier',
  rows: [
    { id: 'wa_btp_fr', title: 'BTP et chantiers', description: 'Pointage, décomptes, retenue de garantie' },
    { id: 'wa_atelier_fr', title: 'Ateliers et fabrication', description: 'Devis, matières, chutes et coût de revient' },
    { id: 'wa_negoce_fr', title: 'Négoce et stock', description: 'Tarifs gros/détail, crédit client, LCN' },
    { id: 'wa_marches_fr', title: 'Marchés publics', description: 'Cautions, ordres de service et situations' },
    { id: 'wa_pricing_fr', title: 'Tarifs et formules', description: 'Basic 299 · Pro 799 · Marchés 1 600 DH HT' },
  ],
  fallbackText: SALES_BOT_REPLIES.menu,
};

const SECTORS_LIST_AR: SalesBotOutboundMessage = {
  kind: 'list',
  headerText: 'Mosaid · القطاعات',
  body: 'ما هو مجال نشاطكم؟ اختر قطاعاً من القائمة أدناه.',
  footer: 'اكتبوا بالفرنسية إن أردتم · mosaid.ma',
  buttonText: 'اختر مجال نشاطك',
  sectionTitle: 'مجالات النشاط',
  rows: [
    { id: 'wa_btp_ar', title: 'البناء والأوراش', description: 'الحضور، الكشوفات، الاقتطاع الضماني' },
    { id: 'wa_atelier_ar', title: 'الورشات والتصنيع', description: 'عروض الأثمان، المواد، الفضلات والتكلفة' },
    { id: 'wa_negoce_ar', title: 'التجارة والمخزون', description: 'الجملة والتقسيط، الائتمان، الكمبيالات' },
    { id: 'wa_marches_ar', title: 'الصفقات العمومية', description: 'الكفالات، أوامر الخدمة والكشوفات' },
    { id: 'wa_pricing_ar', title: 'الأسعار والباقات', description: 'Basic 299 · Pro 799 · Marchés 1 600 DH HT' },
  ],
  fallbackText: SALES_BOT_REPLIES_AR.menu,
};

const PACK_BTP_MESSAGE_FR: SalesBotOutboundMessage = {
  kind: 'button',
  headerImageUrl: SALES_BOT_WELCOME_IMAGE_FR,
  body:
    '*Pack gratuit · Marchés publics & BTP*\n\n' +
    'Téléchargez les 5 modèles Excel (BPDE, attachement, décompte 7 %, BAT6, pointage) et accédez aux 4 calculateurs en ligne :\n' +
    `${SALES_BOT_PACK_BTP_URL_FR}\n\n` +
    'Vous gérez plusieurs marchés publics ou chantiers ? Testez Mosaid gratuitement pendant 7 jours.',
  footer: 'mosaid.ma · Pack Marchés publics & BTP',
  buttons: [
    { id: 'wa_trial_marches_fr', title: 'Essai 7j · Marchés' },
    { id: 'wa_pricing_fr', title: 'Voir les tarifs' },
    { id: 'wa_demo_fr', title: 'Demander une démo' },
  ],
  fallbackText: SALES_BOT_REPLIES.pack_btp,
};

const PACK_BTP_MESSAGE_AR: SalesBotOutboundMessage = {
  kind: 'button',
  headerImageUrl: SALES_BOT_WELCOME_IMAGE_AR,
  body:
    '*الباك المجاني · الصفقات العمومية والبناء*\n\n' +
    'حمّلوا 5 ملفات Excel جاهزة (BPDE، كشف المنجزات، الكشف المؤقت 7%، BAT6، الحضور) و4 حاسبات مباشرة:\n' +
    `${SALES_BOT_PACK_BTP_URL_AR}\n\n` +
    'تسيّرون عدة صفقات عمومية أو أوراش؟ جرّبوا Mosaid مجاناً لمدة 7 أيام.',
  footer: 'mosaid.ma · الصفقات العمومية والبناء',
  buttons: [
    { id: 'wa_trial_marches_ar', title: 'تجربة 7 أيام' },
    { id: 'wa_pricing_ar', title: 'الأسعار والباقات' },
    { id: 'wa_demo_ar', title: 'طلب عرض تجريبي' },
  ],
  fallbackText: SALES_BOT_REPLIES_AR.pack_btp,
};

const INTERACTIVE_REPLY_MAP: ReadonlyMap<string, SalesBotOutboundMessage> = new Map<string, SalesBotOutboundMessage>([
  ['wa_sectors_fr', SECTORS_LIST_FR],
  ['wa_sectors_ar', SECTORS_LIST_AR],
  ['wa_btp_fr', { kind: 'text', body: SALES_BOT_REPLIES.btp, previewUrl: true }],
  ['wa_btp_ar', { kind: 'text', body: SALES_BOT_REPLIES_AR.btp, previewUrl: true }],
  ['wa_atelier_fr', { kind: 'text', body: SALES_BOT_REPLIES.atelier, previewUrl: true }],
  ['wa_atelier_ar', { kind: 'text', body: SALES_BOT_REPLIES_AR.atelier, previewUrl: true }],
  ['wa_negoce_fr', { kind: 'text', body: SALES_BOT_REPLIES.negoce, previewUrl: true }],
  ['wa_negoce_ar', { kind: 'text', body: SALES_BOT_REPLIES_AR.negoce, previewUrl: true }],
  ['wa_marches_fr', { kind: 'text', body: SALES_BOT_REPLIES.marches, previewUrl: true }],
  ['wa_marches_ar', { kind: 'text', body: SALES_BOT_REPLIES_AR.marches, previewUrl: true }],
  ['wa_pricing_fr', { kind: 'text', body: SALES_BOT_REPLIES.pricing, previewUrl: true }],
  ['wa_pricing_ar', { kind: 'text', body: SALES_BOT_REPLIES_AR.pricing, previewUrl: true }],
  ['wa_trial_fr', { kind: 'text', body: SALES_BOT_REPLIES.trial, previewUrl: true }],
  ['wa_trial_ar', { kind: 'text', body: SALES_BOT_REPLIES_AR.trial, previewUrl: true }],
  ['wa_trial_marches_fr', { kind: 'text', body: SALES_BOT_REPLIES.trial_marches, previewUrl: true }],
  ['wa_trial_marches_ar', { kind: 'text', body: SALES_BOT_REPLIES_AR.trial_marches, previewUrl: true }],
  ['wa_demo_fr', { kind: 'text', body: SALES_BOT_REPLIES.trial, previewUrl: true }],
  ['wa_demo_ar', { kind: 'text', body: SALES_BOT_REPLIES_AR.trial, previewUrl: true }],
  ['wa_pack_btp_fr', PACK_BTP_MESSAGE_FR],
  ['wa_pack_btp_ar', PACK_BTP_MESSAGE_AR],
]);

/** Converts Arabic-Indic (٠-٩) and Eastern Arabic (۰-۹) digits to Western digits (0-9). */
export function normalizeSalesBotDigits(text: string): string {
  return text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

function accentFold(text: string): string {
  return normalizeSalesBotDigits(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function hasArabicWord(text: string, words: readonly string[]): boolean {
  const padded = ` ${text.replace(/[\s.,!?;:،؟\-_()/"'«»]+/g, ' ')} `;
  return words.some((w) => padded.includes(` ${w} `));
}

/** True for potential/mistyped verification codes that must NEVER trigger a sales bot reply. */
export function isPotentialVerifyCodeText(rawText: string): boolean {
  const norm = accentFold(rawText).trim();
  return VERIFY_CODE_SPACE_HINT_RE.test(norm) || VERIFY_CODE_HYPHEN_HINT_RE.test(norm);
}

/**
 * Matches interactive button/list reply IDs, numeric choices 1-5 (including Arabic-Indic ١-٥),
 * trial/pricing intents, or strict word-boundary sector keywords in FR/AR; otherwise returns
 * the branded welcome button message.
 */
export function buildSalesBotMessage(rawText: string): SalesBotOutboundMessage {
  const interactiveHit = INTERACTIVE_REPLY_MAP.get(rawText.trim().toLowerCase());
  if (interactiveHit) {
    return interactiveHit;
  }

  // Detect Arabic script OR Arabic-Indic / Eastern Arabic digits BEFORE normalizing to Western digits.
  const isAr = ARABIC_SCRIPT_RE.test(rawText);
  const trimmed = normalizeSalesBotDigits(rawText).trim();
  const norm = accentFold(trimmed);
  const replies = isAr ? SALES_BOT_REPLIES_AR : SALES_BOT_REPLIES;

  const strippedNorm = norm.replace(/[!?.:,;]+/g, ' ').trim().replace(/\s+/g, ' ');
  const strippedAr = trimmed.replace(/[!?.:,;،؟]+/g, ' ').trim().replace(/\s+/g, ' ');
  const normWithoutNoProblem = norm.replace(/\b(?:pas\s+de|aucun|sans)\s+probleme\b/g, ' ');
  const isDemoNegation =
    /\bne\b.*\bpas\b/.test(norm) ||
    /\b(?:marche\s+pas|fonctionne\s+pas|marche\s+plus|probleme|bug|erreur)\b/.test(normWithoutNoProblem) ||
    trimmed.includes('لا يعمل') ||
    trimmed.includes('مشكلة');
  const isTrialIntent =
    /\b(?:essai|essayer|inscription|inscrire|s['’]inscrire)\b/.test(norm) ||
    (!isDemoNegation &&
      (/^(?:demo|demande(?:r)?\s+de\s+demo)$/.test(strippedNorm) ||
        /\b(?:demande|demander|voir|veux|souhaite|une|la|un|pour)\b.*\bdemo\b/.test(norm))) ||
    /^(?:oui(?:\s+(?:merci|svp|s['’]il\s+vous\s+plait|volontiers))?|d['’]?accord|yes(?:\s+please)?)$/.test(strippedNorm) ||
    hasArabicWord(trimmed, ['تجربة', 'تجربه', 'جرب', 'تسجيل', 'التسجيل', 'عرض']) ||
    /^(?:نعم|موافق|أجل|اجل|ايوا|أيوا|بالتأكيد)(?:\s+(?:شكرا|شكراً|من\s+فضلك))?$/.test(strippedAr);

  const isPackBtpIntent =
    /\b(?:pack\s+(?:btp|marches?(?:\s+publics?)?|excel|gratuit)|excel\s+(?:btp|marches?)|bpde)\b/.test(norm) ||
    hasArabicWord(trimmed, ['باك']) ||
    /(?:ملفات|نماذج)\s+(?:الصفقات|البناء|الأوراش|الاوراش)/.test(trimmed);

  if (isPackBtpIntent) {
    return isAr ? PACK_BTP_MESSAGE_AR : PACK_BTP_MESSAGE_FR;
  }

  if (isTrialIntent) {
    return { kind: 'text', body: replies.trial, previewUrl: true };
  }
  if (
    trimmed === '1' ||
    /\b(?:btp|chantier|chantiers)\b/.test(norm) ||
    hasArabicWord(trimmed, ['بناء', 'اوراش', 'أوراش', 'ورش', 'أشغال', 'اشغال'])
  ) {
    return { kind: 'text', body: replies.btp, previewUrl: true };
  }
  if (
    trimmed === '2' ||
    /\b(?:atelier|ateliers|menuiserie|menuisier|metallerie|metallier|fabrication)\b/.test(norm) ||
    hasArabicWord(trimmed, ['ورشة', 'ورشه', 'نجارة', 'نجاره', 'حدادة', 'حداده', 'تصنيع'])
  ) {
    return { kind: 'text', body: replies.atelier, previewUrl: true };
  }
  if (
    trimmed === '3' ||
    /\b(?:negoce|stock|quincaillerie|quincailler|droguerie)\b/.test(norm) ||
    hasArabicWord(trimmed, ['تجارة', 'تجاره', 'مخزون', 'عقاقير', 'جملة', 'جمله'])
  ) {
    return { kind: 'text', body: replies.negoce, previewUrl: true };
  }
  if (
    trimmed === '4' ||
    /^marches?$/.test(norm) ||
    /(?:^|[\s.,!?;:\-_()/])marchés?(?:$|[\s.,!?;:\-_()/])/i.test(trimmed) ||
    /\b(?:marches?\s+publics?|appels?\s+d['’]offres?)\b/.test(norm) ||
    hasArabicWord(trimmed, ['صفقات', 'صفقة', 'صفقه', 'عمومية', 'عموميه'])
  ) {
    return { kind: 'text', body: replies.marches, previewUrl: true };
  }
  if (
    trimmed === '5' ||
    /\b(?:tarifs?|prix|combien|abonnements?|formules?|couts?)\b/.test(norm) ||
    hasArabicWord(trimmed, [
      'الأسعار',
      'الاسعار',
      'أسعار',
      'اسعار',
      'سعر',
      'السعر',
      'ثمن',
      'الثمن',
      'باقة',
      'باقه',
      'باقات',
      'الباقات',
      'كم',
      'اشتراك',
      'الاشتراك',
    ])
  ) {
    return { kind: 'text', body: replies.pricing, previewUrl: true };
  }
  return isAr ? WELCOME_MESSAGE_AR : WELCOME_MESSAGE_FR;
}

/**
 * Plain-text sales-bot reply helper for callers/tests expecting text output.
 */
export function buildSalesBotReply(rawText: string): string {
  const outbound = buildSalesBotMessage(rawText);
  return outbound.kind === 'text' ? outbound.body : outbound.fallbackText;
}

/**
 * Meta 24-hour customer service window check:
 * timestamp must be present, numeric, not in the future, and at most 86400 seconds old.
 */
export function isWithinCustomerServiceWindow(
  timestampRaw: string | null | undefined,
  nowSec: number,
): boolean {
  if (typeof timestampRaw !== 'string') return false;
  const cleaned = timestampRaw.trim();
  if (!NUMERIC_TS_RE.test(cleaned)) return false;
  const msgTs = Number(cleaned);
  if (!Number.isSafeInteger(msgTs) || msgTs <= 0) return false;
  const age = nowSec - msgTs;
  return age >= 0 && age <= SALES_BOT_WINDOW_SECONDS;
}

export type SalesBotGateResult = 'ok' | 'duplicate' | 'throttled';

export interface SalesBotGuardOptions {
  maxPerHour?: number;
  maxPerDay?: number;
  maxSeenIds?: number;
  maxTrackedSenders?: number;
}

/**
 * Bounded in-memory deduplication (by provider_message_id) and per-HMAC-sender
 * sliding-window throttle (hourly + 24h daily cap).
 * Stores NO phone numbers, NO message bodies, and NO secrets.
 */
export class SalesBotGuard {
  private readonly maxPerHour: number;
  private readonly maxPerDay: number;
  private readonly maxSeenIds: number;
  private readonly maxTrackedSenders: number;
  private readonly seenIds = new Set<string>();
  private readonly senderTimestamps = new Map<string, number[]>();

  constructor(opts: SalesBotGuardOptions = {}) {
    this.maxPerHour = Math.max(1, opts.maxPerHour ?? SALES_BOT_MAX_PER_HOUR);
    this.maxPerDay = Math.max(1, opts.maxPerDay ?? SALES_BOT_MAX_PER_DAY);
    this.maxSeenIds = Math.max(1, opts.maxSeenIds ?? SALES_BOT_MAX_SEEN_IDS);
    this.maxTrackedSenders = Math.max(1, opts.maxTrackedSenders ?? SALES_BOT_MAX_TRACKED_SENDERS);
  }

  allowAndRecord(providerMessageId: string, senderRef: string, nowMs: number): SalesBotGateResult {
    if (this.seenIds.has(providerMessageId)) {
      return 'duplicate';
    }

    const dayCutoff = nowMs - DAY_MS;
    const hourCutoff = nowMs - HOUR_MS;
    const prev = this.senderTimestamps.get(senderRef);
    const recentDay = prev ? prev.filter((ts) => ts > dayCutoff) : [];
    const recentHourCount = recentDay.filter((ts) => ts > hourCutoff).length;

    if (recentHourCount >= this.maxPerHour || recentDay.length >= this.maxPerDay) {
      this.senderTimestamps.set(senderRef, recentDay);
      this.recordSeen(providerMessageId);
      return 'throttled';
    }

    recentDay.push(nowMs);
    if (this.senderTimestamps.has(senderRef)) {
      this.senderTimestamps.delete(senderRef);
    } else if (this.senderTimestamps.size >= this.maxTrackedSenders) {
      const oldestKey = this.senderTimestamps.keys().next().value;
      if (oldestKey !== undefined) {
        this.senderTimestamps.delete(oldestKey);
      }
    }
    this.senderTimestamps.set(senderRef, recentDay);
    this.recordSeen(providerMessageId);
    return 'ok';
  }

  private recordSeen(id: string): void {
    if (this.seenIds.size >= this.maxSeenIds) {
      const oldest = this.seenIds.values().next().value;
      if (oldest !== undefined) {
        this.seenIds.delete(oldest);
      }
    }
    this.seenIds.add(id);
  }
}
