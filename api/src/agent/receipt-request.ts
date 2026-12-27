// Every form names the draft, the entire outstanding quantity and the current
// purchase order. Nothing in the message can supply IDs or change stock.
const french = /^(?:pr[ée]pare|cr[ée]e)(?:-moi)? (?:un brouillon de r[ée]ception|une r[ée]ception en brouillon) pour (?:tout le reliquat|la totalit[ée] du reliquat|toutes les quantit[ée]s (?:restantes|restant à recevoir)) de (?:cette commande fournisseur|cette commande d['’]achat|ce bon de commande fournisseur)(?: uniquement)?[.!]?$/iu;
const arabic = /^(?:حضّ?ر|جهّ?ز|أعدّ?|أنشئ|انشئ)(?: لي)? مسودة (?:استلام|وصل (?:ال)?استلام) (?:لجميع|لكل|لكافة) الكميات المتبقية من (?:طلب الشراء (?:هذا|الحالي)|أمر الشراء (?:هذا|الحالي)|سند الطلب (?:هذا|الحالي)|طلبية الشراء (?:هذه|الحالية)|طلبية المورّ?د هذه)(?: فقط)?[.!]?$/u;
const darija = /^(?:صاوب|وجّ?د|دير)(?: ليا)? مسودة استلام (?:ل|ديال )(?:كاع|گاع|ݣاع|جميع) (?:الكميات اللي بقاو|الكمية اللي بقات) من هاد (?:طلب الشراء|الطلبية ديال المورد|طلبية الشراء)(?: فقط)?[.!]?$/u;

export function isFullReceiptDraftRequest(raw: string): boolean {
  if (raw.length > 256 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return false;
  const text = raw.normalize('NFC').trim().replace(/[ \u00a0\u202f]+/gu, ' ');
  return french.test(text) || arabic.test(text) || darija.test(text);
}
