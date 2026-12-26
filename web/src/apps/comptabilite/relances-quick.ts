// Relances quick actions: tel: and wa.me links with a short prefilled reminder.
// Pure helpers. Nothing here sends anything: a link only opens the phone or WhatsApp, the person still presses send.
import { formatMoney } from '../../i18n/format';

/** Arabic-Indic and Persian digits become Western digits (never dropped). */
function westernDigits(raw: string): string {
  return raw.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0));
}

/** Keeps the digits (and a leading +) of a phone number, Western digits; "+212 (0)6..." loses its (0). Null when nothing usable is left. */
export function cleanPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = westernDigits(raw).trim();
  let digits = trimmed.replace(/\D/g, '');
  if (digits.length < 6) return null;
  const plus = trimmed.startsWith('+');
  if ((plus || digits.startsWith('00')) && digits.replace(/^00/, '').startsWith('2120')) digits = digits.replace(/^(00)?2120/, plus ? '212' : '00212');
  return plus ? `+${digits}` : digits;
}

/** tel: link, or null without a phone. */
export function telHref(phone: string | null | undefined): string | null {
  const p = cleanPhone(phone);
  return p ? `tel:${p}` : null;
}

/** International digits for wa.me (Moroccan 06..., 6... of 9 digits and +212 (0)6... all become 2126...). */
export function whatsappNumber(phone: string | null | undefined): string | null {
  const p = cleanPhone(phone);
  if (!p) return null;
  let d = p.replace(/\D/g, '');
  if (!p.startsWith('+')) {
    if (d.startsWith('00')) d = d.slice(2);
    else if (d.startsWith('0') && d.length === 10) d = `212${d.slice(1)}`;
    else if (d.length === 9 && /^[5-8]/.test(d)) d = `212${d}`;
  }
  return d;
}

export interface ReminderLine {
  number: string;
  openCentimes: number;
}

const MAX_LISTED = 3;
const OPENING_FALLBACK = 'Solde antérieur';

/** Short reminder text naming each invoice number and its amount TTC (Western digits, FR or AR). */
export function whatsappText(input: { customerName: string; lines: readonly ReminderLine[]; language: 'fr' | 'ar' }): string {
  const { customerName, lines, language } = input;
  const listed = lines.slice(0, MAX_LISTED).map((l) => {
    const label = l.number.trim() !== OPENING_FALLBACK ? l.number : language === 'ar' ? 'رصيد افتتاحي' : 'Solde d’ouverture';
    return `${label} (${formatMoney(l.openCentimes)} TTC)`;
  });
  const more = lines.length - listed.length;
  const total = lines.reduce((s, l) => s + l.openCentimes, 0);
  if (language === 'ar') {
    const rest = more > 0 ? ` و${more} أخرى` : '';
    return `السلام عليكم ${customerName}، تذكير ودي: الفاتورة ${listed.join('، ')}${rest} لم تؤدَّ بعد، المبلغ الإجمالي ${formatMoney(total)} شامل الضريبة. شكرًا لكم على التسوية في أقرب وقت.`;
  }
  const rest = more > 0 ? ` et ${more} autre${more > 1 ? 's' : ''}` : '';
  const noun = lines.length > 1 ? 'Les factures' : 'La facture';
  const verb = lines.length > 1 ? 'restent' : 'reste';
  return `Bonjour ${customerName}, petit rappel : ${noun.toLowerCase()} ${listed.join(', ')}${rest} ${verb} à régler, soit ${formatMoney(total)} TTC au total. Merci de votre règlement dès que possible.`;
}

/** wa.me link with the text, or null without a phone. */
export function whatsappHref(phone: string | null | undefined, text: string): string | null {
  const n = whatsappNumber(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null;
}
