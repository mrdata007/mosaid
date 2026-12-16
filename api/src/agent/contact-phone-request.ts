import { PartnerPhone } from '@erp/contract';

// Require the whole command and one compact number. Never join fragments,
// infer a country code, or resolve a partner from a name in the message.
const commands = [
  ['customer', /^(?:change|modifie|remplace) le (?:numéro de )?téléphone de ce client (?:par|en) (\+?[0-9٠-٩]+)$/iu],
  ['supplier', /^(?:change|modifie|remplace) le (?:numéro de )?téléphone de ce fournisseur (?:par|en) (\+?[0-9٠-٩]+)$/iu],
  ['customer', /^(?:غيّ?ر رقم هاتف هذا الزبون إلى|بدّ?ل نمرة هاد الزبون ب) (\+?[0-9٠-٩]+)$/u],
  ['supplier', /^(?:غيّ?ر رقم هاتف هذا المورّ?د إلى|بدّ?ل نمرة هاد الفورنيسور ب) (\+?[0-9٠-٩]+)$/u],
] as const;

export function parseContactPhone(raw: string) {
  if (raw.length > 160 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return null;
  const text = raw.trim().normalize('NFC');
  for (const [kind, pattern] of commands) {
    const number = pattern.exec(text)?.[1];
    if (!number) continue;
    const phone = PartnerPhone.safeParse(number);
    if (!phone.success || !/^(?:0|(?:\+|00)212)[567][0-9]{8}$/u.test(phone.data)) return null;
    return { kind, phone: phone.data };
  }
  return null;
}
