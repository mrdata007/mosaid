const fr = /^(?:pr[ée]pare|cr[ée]e)(?:-moi)? (?:un brouillon d['’]inventaire complet|une fiche d['’]inventaire complet en brouillon) (?:du|pour le) d[ée]p[ôo]t par d[ée]faut[.!]?$/iu;
const ar = /^(?:حضّ?ر|جهّ?ز|أعدّ?|أنشئ|انشئ)(?: لي)? مسودة جرد كامل (?:للمستودع|للمخزن) الافتراضي[.!]?$/u;
const ary = /^(?:صاوب|وجّ?د|دير)(?: ليا)? مسودة جرد كامل ديال (?:المستودع|المخزن|الديبو) الافتراضي[.!]?$/u;

export function isStockCountRequest(raw: string): boolean {
  if (raw.length > 256 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return false;
  const text = raw.normalize('NFC').trim().replace(/[ \u00a0\u202f]+/gu, ' ');
  return fr.test(text) || ar.test(text) || ary.test(text);
}
