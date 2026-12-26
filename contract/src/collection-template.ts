// Shared FR / AR debt-collection reminder template (W5-3, spec §3.2).
// Pure functions: used identically by api/src/mail/templates.ts (e-mail) and web (Relances share / preview).
// STRICT RULES (Ali 2026-12-02):
// - NO links / URLs of any kind in subject or body (zero "http", zero "www.").
// - NO penalty, late-fee, or interest wording (Loi 69-21 fines are owed to the State, not the seller).
// - Control characters (CR/LF) stripped from every user-provided field to prevent header/body injection.

export type CollectionLang = 'fr' | 'ar';

export interface CollectionInvoiceField {
  number: string;
  invoiceDate: string;
  dueDate: string;
  openCentimes: number | string;
  daysLate: number;
}

export interface CollectionTemplateInput {
  companyName: string;
  customerName: string;
  invoices: readonly CollectionInvoiceField[];
  language?: CollectionLang;
}

export interface RenderedCollectionReminder {
  subject: string;
  text: string;
}

export const COLLECTION_MAX_LINES = 25;

/** Strips control characters (including CR/LF) and collapses whitespace to a single space. */
export function collectionOneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Formats centimes as '1 234,50 DH' (fr) or '1 234,50 درهم' (ar). */
export function formatCollectionDh(centimes: number | string, lang: CollectionLang = 'fr'): string {
  const n = BigInt(centimes);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const units = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const cents = (abs % 100n).toString().padStart(2, '0');
  const unit = lang === 'ar' ? 'درهم' : 'DH';
  return `${neg ? '-' : ''}${units},${cents} ${unit}`;
}

/** 'YYYY-MM-DD' -> 'DD/MM/YYYY'. */
export function formatCollectionDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  if (!y || !m || !d) return collectionOneLine(iso);
  return `${d}/${m}/${y}`;
}

function localizeNumber(num: string, lang: CollectionLang): string {
  if (num === 'Solde antérieur') return lang === 'ar' ? 'رصيد افتتاحي' : 'Solde d’ouverture';
  return num;
}

/** Renders one grouped reminder for one customer in French or Arabic (zero URLs, zero penalty wording). */
export function renderCollectionReminder(input: CollectionTemplateInput): RenderedCollectionReminder {
  const lang: CollectionLang = input.language === 'ar' ? 'ar' : 'fr';
  const company = collectionOneLine(input.companyName);
  const customer = collectionOneLine(input.customerName);
  const total = input.invoices.reduce((acc, inv) => acc + BigInt(inv.openCentimes), 0n);

  const visible = input.invoices.slice(0, COLLECTION_MAX_LINES);
  const extra = input.invoices.length - visible.length;

  if (lang === 'ar') {
    const invLines = visible.map(
      (x) =>
        `- ${collectionOneLine(localizeNumber(x.number, 'ar'))} بتاريخ ${formatCollectionDay(x.invoiceDate)} (الاستحقاق ${formatCollectionDay(x.dueDate)}) : ${formatCollectionDh(x.openCentimes, 'ar')} (تأخير ${x.daysLate} يوماً)`,
    );
    if (extra > 0) invLines.push(`… و ${extra} فواتير أخرى`);

    const lines = [
      `مرحباً ${customer}،`,
      '',
      'ما لم يكن هناك خطأ أو سهو من جانبنا، فإن الفواتير التالية ما تزال في انتظار الأداء:',
      '',
      ...invLines,
      '',
      `المجموع المتبقي المستحق: ${formatCollectionDh(total.toString(), 'ar')}`,
      '',
      'نشكركم على تسوية المبلغ أو التواصل معنا إذا تم الأداء مسبقاً.',
      '',
      'مع خالص التحية،',
      company,
    ];
    return {
      subject: collectionOneLine(`تذكير بالأداء - ${company}`),
      text: `${lines.join('\n')}\n`,
    };
  }

  const invLines = visible.map(
    (x) =>
      `- ${collectionOneLine(x.number)} du ${formatCollectionDay(x.invoiceDate)} (échéance ${formatCollectionDay(x.dueDate)}) : ${formatCollectionDh(x.openCentimes, 'fr')} (${x.daysLate} ${x.daysLate === 1 ? 'jour' : 'jours'} de retard)`,
  );
  if (extra > 0) invLines.push(`… et ${extra} autres`);

  const lines = [
    `Bonjour ${customer},`,
    '',
    'Sauf erreur ou omission de notre part, les factures suivantes restent en attente de règlement :',
    '',
    ...invLines,
    '',
    `Total restant dû : ${formatCollectionDh(total.toString(), 'fr')}`,
    '',
    'Merci de bien vouloir procéder au règlement ou de nous contacter si le paiement a déjà été effectué.',
    '',
    'Cordialement,',
    company,
  ];
  return {
    subject: collectionOneLine(`Rappel de paiement - ${company}`),
    text: `${lines.join('\n')}\n`,
  };
}
