// Only the selected item supplies the ID. Never accept document text or a supplier override.
const fr = /^(?:pr[ée]pare|cr[ée]e)(?:-moi)? (?:un brouillon de facture fournisseur|une facture fournisseur en brouillon) (?:depuis|à partir de) (?:ce document|cette lecture|cette pi[èe]ce)(?: de la bo[iî]te de r[ée]ception)?[.!]?$/iu;
const ar = /^(?:حضّ?ر|جهّ?ز|أعدّ?|أنشئ|انشئ)(?: لي)? مسودة فاتورة (?:ال)?مورد من (?:هذا المستند|هذه الوثيقة|هذه القراءة)(?: في صندوق الوارد)?[.!]?$/u;
const ary = /^(?:صاوب|وجّ?د|دير)(?: ليا)? مسودة فاتورة (?:ديال )?(?:ال)?مورد من هاد (?:الوثيقة|الورقة|القراءة)[.!]?$/u;

export function isInboxBillRequest(raw: string): boolean {
  if (raw.length > 256 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return false;
  const text = raw.normalize('NFC').trim().replace(/[ \u00a0\u202f]+/gu, ' ');
  return fr.test(text) || ar.test(text) || ary.test(text);
}
