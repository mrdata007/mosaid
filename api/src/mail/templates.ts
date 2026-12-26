// French and Arabic (Moroccan Business MSA) text of the six automatic e-mails (design 2026-11-20 §2)
// and W5-3 debt-collection reminders (re-exported from @erp/contract so email & web share stay identical).
// French ('fr') stays the default whenever `lang` is omitted.
// Pure functions: every value comes in already chosen for ONE recipient (one customer's own documents),
// so a template can never mix two customers.
export {
  renderCollectionReminder,
  type CollectionInvoiceField,
  type CollectionLang,
  type CollectionTemplateInput,
  type RenderedCollectionReminder,
} from '@erp/contract';

import type { MailTemplate } from './brevo.js';

export type MailLang = 'fr' | 'ar';

export function normalizeMailLang(raw: unknown): MailLang | undefined {
  return raw === 'ar' || raw === 'fr' ? raw : undefined;
}

export interface Rendered {
  subject: string;
  text: string;
  /** The HTML template of this message, when it has one (the plain text stays as its fallback). */
  template?: MailTemplate;
}

/** At most this many lines in any list, then "et N autres" / "و N أخرى". */
export const MAX_LINES = 25;

/** One line, no control characters: a name can never add a header line or a fake line of text. */
export function oneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Centimes (a bigint arrives from pg as a string) -> '1 234,50 MAD' (fr) or '1 234,50 درهم' (ar). */
export function formatMad(centimes: number | string, lang: MailLang = 'fr'): string {
  const n = BigInt(centimes);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const units = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const cents = (abs % 100n).toString().padStart(2, '0');
  const unit = lang === 'ar' ? 'درهم' : 'MAD';
  return `${neg ? '-' : ''}${units},${cents} ${unit}`;
}

/** '2026-11-16' -> '16/11/2026' (Western digits in both fr and ar). */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

const MONTHS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'ماي', 'يونيو', 'يوليوز', 'غشت', 'شتنبر', 'أكتوبر', 'نونبر', 'دجنبر'];

/** '2026-10' -> 'octobre 2026' (fr) or 'أكتوبر 2026' (ar). */
export function formatMonth(month: string, lang: MailLang = 'fr'): string {
  const [y, m] = month.split('-');
  const names = lang === 'ar' ? MONTHS_AR : MONTHS_FR;
  return `${names[Number(m) - 1]} ${y}`;
}

function capped<T>(items: T[], line: (x: T) => string, lang: MailLang = 'fr'): string[] {
  const out = items.slice(0, MAX_LINES).map(line);
  if (items.length > MAX_LINES) {
    const rest = items.length - MAX_LINES;
    out.push(lang === 'ar' ? `… و ${rest} أخرى` : `… et ${rest} autres`);
  }
  return out;
}

function localizeInvoiceNumber(num: string, lang: MailLang): string {
  if (num === 'Solde antérieur') return lang === 'ar' ? 'رصيد افتتاحي' : 'Solde d’ouverture';
  return num;
}

function customerFooter(company: string, unsubUrl: string, lang: MailLang): string[] {
  if (lang === 'ar') {
    return [
      '',
      'مع خالص التحية،',
      oneLine(company),
      '',
      'إذا كنتم قد سددتم المبلغ بالفعل، يرجى تجاهل هذه الرسالة.',
      `لإلغاء الاشتراك في هذه الرسائل الإلكترونية التلقائية: ${unsubUrl}`,
    ];
  }
  return [
    '',
    'Cordialement,',
    oneLine(company),
    '',
    'Si vous avez déjà réglé, merci de ne pas tenir compte de ce message.',
    `Pour ne plus recevoir ces e-mails automatiques : ${unsubUrl}`,
  ];
}

function memberFooter(unsubUrl: string, lang: MailLang): string[] {
  if (lang === 'ar') {
    return ['', 'أُرسلت هذه الرسالة تلقائياً من Mosaid.', `لإلغاء الاشتراك في هذا الملخص: ${unsubUrl}`];
  }
  return ['', 'Envoyé automatiquement par Mosaid.', `Pour ne plus recevoir ce résumé : ${unsubUrl}`];
}

function done(subject: string, lines: string[]): Rendered {
  return { subject: oneLine(subject), text: `${lines.join('\n')}\n` };
}

// ---- C1 payment reminder ------------------------------------------------------------------------------

export interface C1Input {
  company: string;
  customer: string;
  level: 1 | 2 | 3;
  invoices: { number: string; due: string; openCentimes: string; overdueDays: number }[];
  unsubUrl: string;
  lang?: MailLang;
}

export function renderC1(i: C1Input): Rendered {
  const lang: MailLang = i.lang ?? 'fr';
  const co = oneLine(i.company);
  const total = i.invoices.reduce((s, x) => s + BigInt(x.openCentimes), 0n);

  if (lang === 'ar') {
    const subject = {
      1: `تذكير: فاتورة (فواتير) في انتظار الأداء - ${co}`,
      2: `تذكير ثانٍ: فاتورة (فواتير) مستحقة - ${co}`,
      3: `تذكير أخير قبل المتابعة: فاتورة (فواتير) مستحقة - ${co}`,
    }[i.level];
    const intro = {
      1: 'ما لم يكن هناك خطأ من جانبنا، فإن الفواتير التالية لم يتم أداؤها بعد:',
      2: 'نعاود التواصل معكم: الفواتير التالية ما تزال غير مؤداة رغم تذكيرنا الأول:',
      3: 'هذا هو تذكيرنا التلقائي الأخير. الفواتير التالية ما تزال غير مؤداة:',
    }[i.level];
    return done(subject, [
      `مرحباً ${oneLine(i.customer)}،`,
      '',
      intro,
      '',
      ...capped(
        i.invoices,
        (x) =>
          `- ${oneLine(localizeInvoiceNumber(x.number, 'ar'))} : ${formatMad(x.openCentimes, 'ar')}، تاريخ الاستحقاق ${formatDay(x.due)} (تأخير ${x.overdueDays} يوماً)`,
        'ar',
      ),
      '',
      `المجموع المتبقي المستحق: ${formatMad(total.toString(), 'ar')}`,
      '',
      i.level === 3
        ? 'يرجى تسوية الوضعية أو التواصل معنا في أقرب وقت بالرد على هذه الرسالة.'
        : 'يرجى القيام بالأداء أو التواصل معنا بالرد على هذه الرسالة.',
      ...customerFooter(i.company, i.unsubUrl, 'ar'),
    ]);
  }

  const subject = {
    1: `Rappel : facture(s) en attente de règlement - ${co}`,
    2: `Deuxième rappel : facture(s) échue(s) - ${co}`,
    3: `Dernier rappel avant relance : facture(s) échue(s) - ${co}`,
  }[i.level];
  const intro = {
    1: 'Sauf erreur de notre part, les factures suivantes ne sont pas encore réglées :',
    2: 'Nous revenons vers vous : les factures suivantes restent impayées malgré notre premier rappel :',
    3: 'Ceci est notre dernier rappel automatique. Les factures suivantes restent impayées :',
  }[i.level];
  return done(subject, [
    `Bonjour ${oneLine(i.customer)},`,
    '',
    intro,
    '',
    ...capped(i.invoices, (x) => `- ${oneLine(x.number)} : ${formatMad(x.openCentimes)}, échéance le ${formatDay(x.due)} (${x.overdueDays} jours de retard)`),
    '',
    `Total restant dû : ${formatMad(total.toString())}`,
    '',
    i.level === 3
      ? 'Merci de régulariser ou de nous contacter rapidement en répondant à cet e-mail.'
      : 'Merci de procéder au règlement ou de nous contacter en répondant à cet e-mail.',
    ...customerFooter(i.company, i.unsubUrl, 'fr'),
  ]);
}

// ---- C2 quote follow-up ------------------------------------------------------------------------------

export interface C2Input {
  company: string;
  customer: string;
  step: 'd7' | 'exp';
  quoteNumber: string;
  quoteDate: string;
  validUntil: string | null;
  totalCentimes: string;
  unsubUrl: string;
  lang?: MailLang;
}

export function renderC2(i: C2Input): Rendered {
  const lang: MailLang = i.lang ?? 'fr';
  const co = oneLine(i.company);
  const q = oneLine(i.quoteNumber);

  if (lang === 'ar') {
    const subject =
      i.step === 'd7' ? `عرض الأثمان الخاص بكم ${q} - ${co}` : `عرض الأثمان الخاص بكم ${q} يقترب من انتهاء الصلاحية - ${co}`;
    const body =
      i.step === 'd7'
        ? [
            `أرسلنا إليكم عرض الأثمان رقم ${q} بتاريخ ${formatDay(i.quoteDate)} بمبلغ ${formatMad(i.totalCentimes, 'ar')} شامل الضريبة (TTC).`,
            'هل لديكم أي استفسار؟ نبقى رهن إشارتكم لمناقشته.',
          ]
        : [
            `عرض الأثمان رقم ${q} بمبلغ ${formatMad(i.totalCentimes, 'ar')} شامل الضريبة (TTC) صالح إلى غاية ${formatDay(i.validUntil ?? i.quoteDate)}.`,
            'لتأكيده أو تعديله، يكفي الرد على هذه الرسالة.',
          ];
    return done(subject, [
      `مرحباً ${oneLine(i.customer)}،`,
      '',
      ...body,
      '',
      'مع خالص التحية،',
      co,
      '',
      `لإلغاء الاشتراك في هذه الرسائل الإلكترونية التلقائية: ${i.unsubUrl}`,
    ]);
  }

  const subject = i.step === 'd7' ? `Votre devis ${q} - ${co}` : `Votre devis ${q} arrive à échéance - ${co}`;
  const body =
    i.step === 'd7'
      ? [`Nous vous avons adressé le devis ${q} du ${formatDay(i.quoteDate)} d'un montant de ${formatMad(i.totalCentimes)} TTC.`, 'Avez-vous des questions ? Nous restons à votre disposition pour en discuter.']
      : [`Le devis ${q} d'un montant de ${formatMad(i.totalCentimes)} TTC est valable jusqu'au ${formatDay(i.validUntil ?? i.quoteDate)}.`, 'Pour le confirmer ou le faire évoluer, il vous suffit de répondre à cet e-mail.'];
  return done(subject, [
    `Bonjour ${oneLine(i.customer)},`,
    '',
    ...body,
    '',
    'Cordialement,',
    co,
    '',
    `Pour ne plus recevoir ces e-mails automatiques : ${i.unsubUrl}`,
  ]);
}

// ---- C3 monthly statement ----------------------------------------------------------------------------

export interface C3Input {
  company: string;
  customer: string;
  month: string;
  invoices: { number: string; date: string; due: string; totalCentimes: string; openCentimes: string }[];
  payments: { date: string; amountCentimes: string }[];
  balanceCentimes: string;
  unsubUrl: string;
  lang?: MailLang;
}

export function renderC3(i: C3Input): Rendered {
  const lang: MailLang = i.lang ?? 'fr';
  const co = oneLine(i.company);
  const month = formatMonth(i.month, lang);

  if (lang === 'ar') {
    return done(`كشف الحساب - ${month} - ${co}`, [
      `مرحباً ${oneLine(i.customer)}،`,
      '',
      `تجدون رفقته كشف حسابكم في نهاية شهر ${month}.`,
      '',
      'الفواتير:',
      ...(i.invoices.length === 0
        ? ['- لا توجد فواتير']
        : capped(
            i.invoices,
            (x) =>
              `- ${oneLine(localizeInvoiceNumber(x.number, 'ar'))} بتاريخ ${formatDay(x.date)} : ${formatMad(x.totalCentimes, 'ar')}، المتبقي المستحق ${formatMad(x.openCentimes, 'ar')} (الاستحقاق ${formatDay(x.due)})`,
            'ar',
          )),
      '',
      `الأداءات المستلمة خلال ${month}:`,
      ...(i.payments.length === 0 ? ['- لا توجد أداءات'] : capped(i.payments, (p) => `- ${formatDay(p.date)} : ${formatMad(p.amountCentimes, 'ar')}`, 'ar')),
      '',
      `الرصيد المتبقي المستحق: ${formatMad(i.balanceCentimes, 'ar')}`,
      ...customerFooter(i.company, i.unsubUrl, 'ar'),
    ]);
  }

  return done(`Relevé de compte - ${month} - ${co}`, [
    `Bonjour ${oneLine(i.customer)},`,
    '',
    `Voici votre relevé de compte à la fin de ${month}.`,
    '',
    'Factures :',
    ...(i.invoices.length === 0
      ? ['- aucune']
      : capped(i.invoices, (x) => `- ${oneLine(x.number)} du ${formatDay(x.date)} : ${formatMad(x.totalCentimes)}, reste dû ${formatMad(x.openCentimes)} (échéance ${formatDay(x.due)})`)),
    '',
    `Règlements reçus en ${month} :`,
    ...(i.payments.length === 0 ? ['- aucun'] : capped(i.payments, (p) => `- ${formatDay(p.date)} : ${formatMad(p.amountCentimes)}`)),
    '',
    `Solde restant dû : ${formatMad(i.balanceCentimes)}`,
    ...customerFooter(i.company, i.unsubUrl, 'fr'),
  ]);
}

// ---- I1 owner summary --------------------------------------------------------------------------------

const KIND_LABEL_FR: Record<string, string> = {
  c1_reminder: 'rappels de paiement',
  collection_reminder: 'relances de paiement',
  c2_quote: 'relances de devis',
  c3_statement: 'relevés de compte',
  m1_new: 'résumés des marchés',
  m2_deadlines: 'échéances des marchés',
  instrument_due: 'rappels d’échéance de chèques et LCN',
  i1_owner: 'résumés quotidiens',
};

const KIND_LABEL_AR: Record<string, string> = {
  c1_reminder: 'تذكيرات بالأداء',
  collection_reminder: 'تذكيرات المتابعة',
  c2_quote: 'متابعات عروض الأثمان',
  c3_statement: 'كشوفات الحساب',
  m1_new: 'ملخصات الصفقات العمومية',
  m2_deadlines: 'آجال الصفقات العمومية',
  instrument_due: 'تذكيرات باستحقاق الشيكات وكمبيالات LCN',
  i1_owner: 'ملخصات يومية',
};

export interface I1Input {
  company: string;
  day: string;
  overdue: { customer: string; openCentimes: string; maxDays: number }[];
  noEmailOwing: number;
  optedOutOwing: { count: number; openCentimes: string };
  /** Customers who got the 3 reminders and still owe (no 4th is sent). */
  maxReached: number;
  sentYesterday: Record<string, number>;
  failed: number;
  unknown: number;
  queued: number;
  capped: boolean;
  unsubUrl: string;
  lang?: MailLang;
}

export function renderI1(i: I1Input): Rendered {
  const lang: MailLang = i.lang ?? 'fr';
  const sent = Object.entries(i.sentYesterday).filter(([, n]) => n > 0);
  const attention: string[] = [];

  if (lang === 'ar') {
    if (i.noEmailOwing > 0) attention.push(`- ${i.noEmailOwing} زبون عليه مستحقات بدون بريد إلكتروني: لن يُرسل له أي تذكير.`);
    if (i.optedOutOwing.count > 0)
      attention.push(`- ${i.optedOutOwing.count} زبون ألغى استقبال الرسائل الإلكترونية وعليه ${formatMad(i.optedOutOwing.openCentimes, 'ar')}: يرجى متابعته شخصياً.`);
    if (i.maxReached > 0) attention.push(`- ${i.maxReached} زبون توصل بـ 3 تذكيرات دون أداء: لن تُرسل تذكيرات تلقائية أخرى، يرجى متابعته شخصياً.`);
    if (i.failed > 0) attention.push(`- ${i.failed} رسالة إلكترونية فشل إرسالها.`);
    if (i.unknown > 0) attention.push(`- ${i.unknown} رسالة إلكترونية بحالة غير معروفة (تجاوزت المهلة): يرجى التحقق قبل إعادة الإرسال.`);
    if (i.capped) attention.push(`- تم بلوغ الحد الأقصى اليومي للإرسال: ${i.queued} رسالة في انتظار الإرسال القادم.`);
    return done(`ملخص يوم ${formatDay(i.day)} - ${oneLine(i.company)}`, [
      'مرحباً،',
      '',
      'الزبناء المتأخرون عن الأداء:',
      ...(i.overdue.length === 0
        ? ['- لا يوجد']
        : capped(i.overdue, (x) => `- ${oneLine(x.customer)} : ${formatMad(x.openCentimes, 'ar')} (تأخير يصل إلى ${x.maxDays} يوماً)`, 'ar')),
      '',
      'الرسائل الإلكترونية المرسلة أمس:',
      ...(sent.length === 0 ? ['- لا يوجد'] : sent.map(([k, n]) => `- ${n} ${KIND_LABEL_AR[k] ?? k}`)),
      ...(attention.length > 0 ? ['', 'للمراجعة:', ...attention] : []),
      ...memberFooter(i.unsubUrl, 'ar'),
    ]);
  }

  const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (i.noEmailOwing > 0) attention.push(`- ${s(i.noEmailOwing, 'client qui doit', 'clients qui doivent')} de l'argent ${i.noEmailOwing === 1 ? 'est' : 'sont'} sans e-mail : aucun rappel ne part.`);
  if (i.optedOutOwing.count > 0) attention.push(`- ${s(i.optedOutOwing.count, 'client a refusé', 'clients ont refusé')} les e-mails et ${i.optedOutOwing.count === 1 ? 'doit' : 'doivent'} ${formatMad(i.optedOutOwing.openCentimes)} : à relancer vous-même.`);
  if (i.maxReached > 0) attention.push(`- ${s(i.maxReached, 'client a', 'clients ont')} déjà reçu 3 rappels sans payer : plus de rappel automatique, à relancer vous-même.`);
  if (i.failed > 0) attention.push(`- ${s(i.failed, 'e-mail en échec', 'e-mails en échec')}.`);
  if (i.unknown > 0) attention.push(`- ${s(i.unknown, 'e-mail au résultat inconnu', 'e-mails au résultat inconnu')} (délai dépassé) : vérifiez avant de renvoyer.`);
  if (i.capped) attention.push(`- Le plafond d'envois du jour est atteint : ${s(i.queued, 'e-mail attend', 'e-mails attendent')} le prochain envoi.`);
  return done(`Résumé du ${formatDay(i.day)} - ${oneLine(i.company)}`, [
    'Bonjour,',
    '',
    'Clients en retard de paiement :',
    ...(i.overdue.length === 0 ? ['- aucun'] : capped(i.overdue, (x) => `- ${oneLine(x.customer)} : ${formatMad(x.openCentimes)} (jusqu'à ${x.maxDays} jours de retard)`)),
    '',
    'E-mails envoyés hier :',
    ...(sent.length === 0 ? ['- aucun'] : sent.map(([k, n]) => `- ${n} ${KIND_LABEL_FR[k] ?? k}`)),
    ...(attention.length > 0 ? ['', 'À regarder :', ...attention] : []),
    ...memberFooter(i.unsubUrl, 'fr'),
  ]);
}

// ---- M1 new notices and recommendations ----------------------------------------------------------------

export interface M1Input {
  company: string;
  person: string;
  notices: { reference: string; object: string; buyer: string; deadline: string | null; score: number; reasons: string[]; url: string }[];
  alerts: { label: string; newCount: number }[];
  unsubUrl: string;
  lang?: MailLang;
}

export function renderM1(i: M1Input): Rendered {
  const lang: MailLang = i.lang ?? 'fr';
  const alerts = i.alerts.filter((a) => a.newCount > 0);

  if (lang === 'ar') {
    return done(`الصفقات العمومية: ${i.notices.length} إعلان (إعلانات) موصى به - ${oneLine(i.company)}`, [
      `مرحباً ${oneLine(i.person)}،`,
      '',
      'إعلانات جديدة موصى بها لشركتكم:',
      ...(i.notices.length === 0
        ? ['- لا يوجد']
        : capped(
            i.notices,
            (n) =>
              [
                `- ${oneLine(n.reference)} (${n.score}/100) : ${oneLine(n.object)}`,
                `  ${oneLine(n.buyer)}${n.deadline ? `، آخر أجل ${formatDay(n.deadline)}` : ''}`,
                `  ${n.url}`,
              ].join('\n'),
            'ar',
          )),
      ...(alerts.length > 0 ? ['', 'عمليات البحث المحفوظة:', ...alerts.map((a) => `- ${oneLine(a.label)} : ${a.newCount} جديد`)] : []),
      ...memberFooter(i.unsubUrl, 'ar'),
    ]);
  }

  return done(`Marchés publics : ${i.notices.length} nouvel(s) avis recommandé(s) - ${oneLine(i.company)}`, [
    `Bonjour ${oneLine(i.person)},`,
    '',
    'Nouveaux avis recommandés pour votre entreprise :',
    ...(i.notices.length === 0
      ? ['- aucun']
      : capped(i.notices, (n) =>
          [
            `- ${oneLine(n.reference)} (${n.score}/100) : ${oneLine(n.object)}`,
            `  ${oneLine(n.buyer)}${n.deadline ? `, date limite ${formatDay(n.deadline)}` : ''}`,
            `  ${n.url}`,
          ].join('\n'),
        )),
    ...(alerts.length > 0 ? ['', 'Vos recherches enregistrées :', ...alerts.map((a) => `- ${oneLine(a.label)} : ${a.newCount} nouveau(x)`)] : []),
    ...memberFooter(i.unsubUrl, 'fr'),
  ]);
}

// ---- M2 deadlines this week --------------------------------------------------------------------------

export interface M2Input {
  company: string;
  person: string;
  items: { reference: string; object: string; buyer: string; deadline: string; url: string }[];
  unsubUrl: string;
  lang?: MailLang;
}

export function renderM2(i: M2Input): Rendered {
  const lang: MailLang = i.lang ?? 'fr';

  if (lang === 'ar') {
    return done(`الصفقات العمومية: آخر الآجال لهذا الأسبوع - ${oneLine(i.company)}`, [
      `مرحباً ${oneLine(i.person)}،`,
      '',
      'آخر الآجال لهذا الأسبوع:',
      ...(i.items.length === 0
        ? ['- لا يوجد']
        : capped(i.items, (n) => `- ${formatDay(n.deadline)} : ${oneLine(n.reference)}، ${oneLine(n.object)} (${oneLine(n.buyer)})\n  ${n.url}`, 'ar')),
      ...memberFooter(i.unsubUrl, 'ar'),
    ]);
  }

  return done(`Marchés publics : dates limites de la semaine - ${oneLine(i.company)}`, [
    `Bonjour ${oneLine(i.person)},`,
    '',
    'Dates limites de cette semaine :',
    ...(i.items.length === 0
      ? ['- aucune']
      : capped(i.items, (n) => `- ${formatDay(n.deadline)} : ${oneLine(n.reference)}, ${oneLine(n.object)} (${oneLine(n.buyer)})\n  ${n.url}`)),
    ...memberFooter(i.unsubUrl, 'fr'),
  ]);
}

// ---- Cheque / LCN due-date reminders (one digest per owner per day) -------------------------------------------

export interface InstrumentDueItem {
  /** 'in' = received (to cash), 'out' = issued (to cover). */
  direction: 'in' | 'out';
  kind: 'cheque' | 'lcn';
  number: string;
  /** Beneficiary (issued) or drawer (received). */
  party: string;
  amountCentimes: string;
  /** YYYY-MM-DD. */
  dueDate: string;
  /** Days from the run day to the due date: 7, 3, 0 (a Friday digest also holds the weekend reminders). */
  daysLeft: number;
}

export interface InstrumentDueInput {
  company: string;
  person: string;
  items: InstrumentDueItem[];
  /** The Portefeuille screen ('' = no link line). */
  link: string;
  lang?: MailLang;
}

export function renderInstrumentDue(i: InstrumentDueInput): Rendered {
  const lang: MailLang = i.lang ?? 'fr';
  const ar = lang === 'ar';
  const item = (x: InstrumentDueItem) => {
    const num = x.number === '' ? '' : ` ${oneLine(x.number)}`;
    const what = ar
      ? `${x.kind === 'lcn' ? 'كمبيالة LCN' : 'شيك'}${num ? ` رقم${num}` : ''}`
      : `${x.kind === 'lcn' ? 'LCN' : 'Chèque'}${num ? ` n°${num}` : ''}`;
    const who = oneLine(x.party);
    const part = who === '' ? '' : ar ? ` ${x.direction === 'out' ? 'لفائدة' : 'من'} ${who}` : ` ${x.direction === 'out' ? 'à' : 'de'} ${who}`;
    return ar
      ? `- ${what}${part} : ${formatMad(x.amountCentimes, 'ar')}، الاستحقاق ${formatDay(x.dueDate)}`
      : `- ${what}${part} : ${formatMad(x.amountCentimes)}, échéance le ${formatDay(x.dueDate)}`;
  };
  const heading = (d: number) =>
    ar
      ? `${d === 0 ? 'اليوم' : d === 1 ? 'غداً' : d === 2 ? 'بعد يومين' : `بعد ${d} أيام`}:`
      : `${d === 0 ? "Aujourd'hui" : d === 1 ? 'Demain' : `Dans ${d} jours`} :`;
  const group = (xs: InstrumentDueItem[], dir: 'in' | 'out') => {
    const g = xs.filter((x) => x.direction === dir);
    if (g.length === 0) return [];
    const title = ar
      ? dir === 'out'
        ? 'صادرة (يجب توفير الرصيد):'
        : 'واردة (للتحصيل):'
      : dir === 'out'
        ? 'Émis (à provisionner) :'
        : 'Reçus (à encaisser) :';
    return [title, ...capped(g, item, lang)];
  };
  const body: string[] = [];
  // Days left: 0, 3, 7 on a weekday; a Friday digest also carries the weekend reminders (1, 2, 5, 6, 9...).
  for (const d of [...new Set(i.items.map((x) => x.daysLeft))].sort((a, b) => a - b)) {
    const xs = i.items.filter((x) => x.daysLeft === d);
    if (xs.length === 0) continue;
    body.push('', heading(d), ...group(xs, 'out'), ...group(xs, 'in'));
  }
  const n = i.items.length;
  const co = oneLine(i.company);
  if (ar) {
    return done(`استحقاقات الشيكات وكمبيالات LCN: ${n} - ${co}`, [
      `مرحباً ${oneLine(i.person)}،`,
      '',
      'الشيكات وكمبيالات LCN التالية على وشك الاستحقاق:',
      ...body,
      ...(i.link ? ['', `للاطلاع على المحفظة: ${i.link}`] : []),
      '',
      'أُرسلت هذه الرسالة تلقائياً من Mosaid. يمكنكم إيقاف هذه التذكيرات من الإعدادات > الرسائل الإلكترونية التلقائية.',
    ]);
  }
  return done(`Échéances de chèques et LCN : ${n} - ${co}`, [
    `Bonjour ${oneLine(i.person)},`,
    '',
    'Ces chèques et LCN arrivent à échéance :',
    ...body,
    ...(i.link ? ['', `Voir le portefeuille : ${i.link}`] : []),
    '',
    'Envoyé automatiquement par Mosaid. Vous pouvez arrêter ces rappels dans Paramètres > E-mails automatiques.',
  ]);
}

// ---- W5-7 Customer portal sign-in code & invitation e-mails (FR + AR, email only, zero CNDP/certification claims) ---

export interface PortalCodeInput {
  company: string;
  contactName: string;
  code: string;
  linkUrl: string;
  lang?: MailLang;
}

export function renderPortalCode(i: PortalCodeInput): Rendered {
  const lang: MailLang = i.lang ?? 'fr';
  const co = oneLine(i.company);
  const name = oneLine(i.contactName);
  const code = oneLine(i.code);

  if (lang === 'ar') {
    return done(`رمز الدخول إلى فضاء الزبون - ${co}`, [
      `مرحباً ${name}،`,
      '',
      `رمز الدخول الخاص بكم إلى فضاء الزبون لدى ${co} هو:`,
      '',
      `  ${code}`,
      '',
      'هذا الرمز صالح لمدة 10 دقائق وللاستعمال مرة واحدة فقط.',
      '',
      'يمكنكم أيضاً المتابعة عبر هذا الرابط المؤقت:',
      i.linkUrl,
      '',
      'إذا لم تطلبوا هذا الرمز، يرجى تجاهل هذه الرسالة.',
      '',
      co,
    ]);
  }

  return done(`Code de connexion — Espace client ${co}`, [
    `Bonjour ${name},`,
    '',
    `Voici votre code de connexion à l'espace client de ${co} :`,
    '',
    `  ${code}`,
    '',
    'Ce code est valable 10 minutes et à usage unique.',
    '',
    'Vous pouvez également ouvrir ce lien à usage unique (une confirmation vous sera demandée) :',
    i.linkUrl,
    '',
    "Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail.",
    '',
    co,
  ]);
}

export interface PortalInviteInput {
  company: string;
  contactName: string;
  portalUrl: string;
  lang?: MailLang;
}

export function renderPortalInvite(i: PortalInviteInput): Rendered {
  const lang: MailLang = i.lang ?? 'fr';
  const co = oneLine(i.company);
  const name = oneLine(i.contactName);

  if (lang === 'ar') {
    return done(`دعوة إلى فضاء الزبون - ${co}`, [
      `مرحباً ${name}،`,
      '',
      `دعتكم شركة ${co} للاطلاع على فواتيركم وكشف حسابكم والوثائق المشتركة معكم عبر فضاء الزبون:`,
      '',
      i.portalUrl,
      '',
      'للدخول، أدخلوا عنوان بريدكم الإلكتروني لاستلام رمز تحقق من 6 أرقام عبر البريد الإلكتروني.',
      'هذا الفضاء مخصص للاطلاع والتحميل فقط.',
      '',
      co,
    ]);
  }

  return done(`Accès à votre espace client — ${co}`, [
    `Bonjour ${name},`,
    '',
    `${co} vous donne accès à votre espace client pour consulter et télécharger vos factures, votre relevé de compte et vos documents partagés :`,
    '',
    i.portalUrl,
    '',
    'Pour vous connecter, saisissez votre adresse e-mail afin de recevoir un code à 6 chiffres par e-mail.',
    'Cet espace est dédié uniquement à la consultation et au téléchargement de vos documents.',
    '',
    co,
  ]);
}
