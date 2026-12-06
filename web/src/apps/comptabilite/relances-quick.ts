// Relances quick actions: tel: and wa.me links with a short prefilled reminder.
// Pure helpers. Nothing here sends anything: a link only opens the phone or WhatsApp, the person still presses send.
import { formatMoney } from '../../i18n/format';

/** Keeps the digits (and a leading +) of a phone number; null when nothing usable is left. */
export function cleanPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 6) return null;
  return trimmed.startsWith('+') ? `+${digits}` : digits;
}

/** tel: link, or null without a phone. */
export function telHref(phone: string | null | undefined): string | null {
  const p = cleanPhone(phone);
  return p ? `tel:${p}` : null;
}

/** International digits for wa.me (Moroccan 0X... becomes 212X...). */
export function whatsappNumber(phone: string | null | undefined): string | null {
  const p = cleanPhone(phone);
  if (!p) return null;
  let d = p.replace(/\D/g, '');
  if (!p.startsWith('+')) {
    if (d.startsWith('00')) d = d.slice(2);
    else if (d.startsWith('0') && d.length === 10) d = `212${d.slice(1)}`;
  }
  return d;
}

export interface ReminderLine {
  number: string;
  openCentimes: number;
}

const MAX_LISTED = 3;

/** Short reminder text naming each invoice number and its amount TTC (Western digits, FR or AR). */
export function whatsappText(input: { customerName: string; lines: readonly ReminderLine[]; language: 'fr' | 'ar' }): string {
  const { customerName, lines, language } = input;
  const listed = lines.slice(0, MAX_LISTED).map((l) => `${l.number} (${formatMoney(l.openCentimes)} TTC)`);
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
