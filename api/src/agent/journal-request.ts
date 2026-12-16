// An explicit, two-line OD reclassification only. The user supplies both
// account codes and amounts. No free-form label, balancing plug or implied date.
const fr = /^(?:pr[ée]pare|cr[ée]e) un brouillon d['’][ée]criture OD du ([0-9]{4}-[0-9]{2}-[0-9]{2})[, ]+d[ée]bit ([0-9]{4,10}) ([0-9]{1,11}(?:[.,][0-9]{1,2})?) (?:DH|MAD),? cr[ée]dit ([0-9]{4,10}) ([0-9]{1,11}(?:[.,][0-9]{1,2})?) (?:DH|MAD)[.]?$/iu;
const ar = /^(?:حضّ?ر|جهّ?ز|أنشئ|صاوب|وجّ?د)(?: لي| ليا)? مسودة قيد OD بتاريخ ([0-9]{4}-[0-9]{2}-[0-9]{2})[،,]? مدين ([0-9]{4,10}) ([0-9]{1,11}(?:[.,][0-9]{1,2})?) درهم[،,]? دائن ([0-9]{4,10}) ([0-9]{1,11}(?:[.,][0-9]{1,2})?) درهم[.]?$/iu;

function centimes(amount: string) {
  const [whole, fraction = ''] = amount.split(/[.,]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

export function parseJournalRequest(raw: string) {
  if (raw.length > 280 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return null;
  const text = raw.trim().normalize('NFC');
  const match = fr.exec(text) ?? ar.exec(text);
  if (!match) return null;
  const date = match[1]!;
  const debit = match[2]!;
  const credit = match[4]!;
  const amount = centimes(match[3]!);
  if (!amount || amount !== centimes(match[5]!) || debit === credit) return null;
  const day = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) return null;
  return { date, debit, credit, amount };
}
