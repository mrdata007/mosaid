export type PaymentRequest = {
  method: 'cash' | 'transfer';
  amountCentimes: number | 'balance';
  paidOn: 'today';
};

// Only the server can bind the invoice. Each grammar consumes the whole request,
// including the current-invoice reference, amount or balance, and payment method.
const amount = /(?<amount>(?:0|[1-9][0-9]{0,10})(?:[.,][0-9]{1,2})?|(?:٠|[١-٩][٠-٩]{0,10})(?:٫[٠-٩]{1,2})?)/u.source;
const fr = /propose (?:un (?:paiement|r[èe]glement|encaissement)|le (?:paiement|r[èe]glement)|l['’]encaissement)/u.source;
const frMethod = /(?:(?<cash>en (?:esp[èe]ces|cash))|par virement(?: bancaire)?)/u.source;
const frAmount = 'de ' + amount + ' (?:dh|mad|dirhams?)';
const frInvoice = '(?:pour|sur|de) cette facture';
const ar = /اقترح(?: ليا| لي)? (?:تحصيل|دفع|دفعة|تسديد|أداء|اداء|خلاص)/u.source;
const arMethod = /(?:(?<cash>نقدا|نقداً|نقدًا|بالنقد|كاش)|(?:ب|عن طريق )تحويل(?: بنكي)?)/u.source;
const arAmount = '(?:(?:قدرها|بقيمة|مبلغ|ديال) )?' + amount + ' (?:درهم|دراهم|dh|mad)';
const arInvoice = '(?:ل|على |من )(?:هذه|هاد) الفاتورة';

function forms(prefix: string, sum: string, invoice: string, balance: string, method: string, today: string) {
  return [
    sum + ' ' + method + ' ' + invoice,
    sum + ' ' + invoice + ' ' + method,
    method + ' ' + sum + ' ' + invoice,
    balance + ' ' + method,
    method + ' ' + balance,
  ].map(body => new RegExp('^' + prefix + ' ' + body + '(?: ' + today + ')?[.!]?$', 'u'));
}

const formsAllowed = [
  ...forms(fr, frAmount, frInvoice, 'du solde de cette facture', frMethod, "aujourd['’]hui"),
  ...forms(ar, arAmount, arInvoice, '(?:رصيد|باقي|المتبقي من|الباقي ديال|المبلغ المستحق (?:من|على|في)) (?:هذه|هاد) الفاتورة', arMethod, 'اليوم'),
];

function centimes(raw: string): number {
  const value = raw.replace(/[٠-٩]/gu, digit => String(digit.charCodeAt(0) - 0x660));
  const [whole, fraction = ''] = value.split(/[.,٫]/u);
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

/** A miss must go through the supervisor's normal refusal or human handoff. */
export function parsePaymentRequest(text: string): PaymentRequest | null {
  if (text.length > 256 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return null;
  const command = text.normalize('NFC').toLowerCase().replace(/[ \u00a0\u202f]+/gu, ' ').trim();
  for (const form of formsAllowed) {
    const match = form.exec(command)?.groups;
    if (!match) continue;
    const amountCentimes = match.amount ? centimes(match.amount) : 'balance';
    if (amountCentimes !== 'balance' && (amountCentimes < 1 || amountCentimes > 1_000_000_000_000)) return null;
    return { method: match.cash ? 'cash' : 'transfer', amountCentimes, paidOn: 'today' };
  }
  return null;
}
