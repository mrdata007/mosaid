// Amount in words (French and Arabic) for mosaid.ma/outils/.
// Loaded before outils.js in the browser (window.MosaidWords); also testable in Node
// (see tools/seo/outils/words.test.mjs). No cookies, no requests.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MosaidWords = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Round to 2 decimals first, then split dirhams and centimes (0.995 must never give "100 centimes").
  const splitAmount = (amount) => {
    const a = Number.isFinite(amount) ? Math.max(0, amount) : 0;
    const total = Math.round((a + Number.EPSILON) * 100);
    return { whole: Math.floor(total / 100), cents: total % 100 };
  };

  // ---------------------------------------------------------------- French
  const FR_U = ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
  const FR_T = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'];

  const frUnder100 = (n) => {
    if (n < 20) return FR_U[n];
    const t = Math.floor(n / 10);
    const u = n % 10;
    if (t === 7 || t === 9) {
      const rem = 10 + u;
      return `${FR_T[t]}${t === 7 && u === 1 ? ' et ' : '-'}${FR_U[rem]}`;
    }
    if (t === 8) return u === 0 ? 'quatre-vingts' : `quatre-vingt-${FR_U[u]}`;
    if (u === 0) return FR_T[t];
    if (u === 1) return `${FR_T[t]} et un`;
    return `${FR_T[t]}-${FR_U[u]}`;
  };

  const frUnder1000 = (n) => {
    if (n < 100) return frUnder100(n);
    const h = Math.floor(n / 100);
    const r = n % 100;
    const head = h === 1 ? 'cent' : `${FR_U[h]} cent${r === 0 ? 's' : ''}`;
    return r === 0 ? head : `${head} ${frUnder100(r)}`;
  };

  const frInt = (n) => {
    if (n === 0) return 'zéro';
    const parts = [];
    const bil = Math.floor(n / 1e9);
    const mil = Math.floor((n % 1e9) / 1e6);
    const tho = Math.floor((n % 1e6) / 1e3);
    const rem = n % 1e3;
    if (bil) parts.push(`${frUnder1000(bil)} milliard${bil > 1 ? 's' : ''}`);
    if (mil) parts.push(`${frUnder1000(mil)} million${mil > 1 ? 's' : ''}`);
    if (tho) parts.push(tho === 1 ? 'mille' : `${frUnder1000(tho).replace(/(cent|vingt)s$/, '$1')} mille`);
    if (rem) parts.push(frUnder1000(rem));
    return parts.join(' ');
  };

  const toFrenchDirhams = (amount) => {
    const { whole, cents } = splitAmount(amount);
    // "Un million de dirhams", "deux milliards de dirhams": "de" when the whole part ends on a million or a billion.
    const de = whole > 0 && whole % 1e6 === 0 ? ' de' : '';
    const dWord = whole > 1 ? 'dirhams' : 'dirham';
    let res = `${frInt(whole)}${de} ${dWord}`;
    if (cents > 0) res += ` et ${frInt(cents)} centime${cents > 1 ? 's' : ''}`;
    return res.charAt(0).toUpperCase() + res.slice(1);
  };

  // ---------------------------------------------------------------- Arabic
  const AR_U = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
  const AR_T = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
  const AR_H = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];

  const arUnder100 = (n) => {
    if (n < 20) return AR_U[n];
    const u = n % 10;
    const t = Math.floor(n / 10);
    return u === 0 ? AR_T[t] : `${AR_U[u]} و${AR_T[t]}`;
  };

  // construct = the number is directly followed by a noun (a scale word or the unit): 200 becomes "مائتا".
  const arUnder1000 = (n, construct) => {
    if (n < 100) return arUnder100(n);
    const h = Math.floor(n / 100);
    const r = n % 100;
    if (r === 0) return construct && h === 2 ? 'مائتا' : AR_H[h];
    return `${AR_H[h]} و${arUnder100(r)}`;
  };

  // One scale (thousand, million, billion) with its count.
  // last = nothing follows except the unit noun; then a dual loses its final "ن" ("ألفا درهم").
  const arScale = (n, names, last) => {
    const [sing, dual, dualConstruct, plur, many] = names;
    if (n === 1) return sing;
    if (n === 2) return last ? dualConstruct : dual;
    if (n >= 3 && n <= 10) return `${arUnder1000(n)} ${plur}`;
    const tail = n % 100;
    if (n > 100 && tail >= 1 && tail <= 10) {
      return `${arScale(n - tail, names, false)} و${arScale(tail, names, last)}`;
    }
    return `${arUnder1000(n, true)} ${many}`;
  };

  const AR_SCALES = {
    bil: ['مليار', 'ملياران', 'مليارا', 'مليارات', 'مليار'],
    mil: ['مليون', 'مليونان', 'مليونا', 'ملايين', 'مليون'],
    tho: ['ألف', 'ألفان', 'ألفا', 'آلاف', 'ألف'],
  };

  // construct = a unit noun follows right after the number
  const arInt = (n, construct) => {
    if (n === 0) return 'صفر';
    const bil = Math.floor(n / 1e9);
    const mil = Math.floor((n % 1e9) / 1e6);
    const tho = Math.floor((n % 1e6) / 1e3);
    const rem = n % 1e3;
    const parts = [];
    if (bil) parts.push(arScale(bil, AR_SCALES.bil, construct && !mil && !tho && !rem));
    if (mil) parts.push(arScale(mil, AR_SCALES.mil, construct && !tho && !rem));
    if (tho) parts.push(arScale(tho, AR_SCALES.tho, construct && !rem));
    if (rem) parts.push(arUnder1000(rem, construct));
    return parts.join(' و');
  };

  const DIRHAM = { sing: 'درهم', dual: 'درهمان', plur: 'دراهم', acc: 'درهماً', gen: 'درهم' };
  const CENTIME = { sing: 'سنتيم', dual: 'سنتيمان', plur: 'سنتيمات', acc: 'سنتيماً', gen: 'سنتيم' };

  // Number + counted noun:
  //  1 -> "درهم واحد", 2 -> "درهمان", 3-10 -> plural, 11-99 -> singular accusative ("درهماً"),
  //  100, 200, 1 000 ... -> singular genitive ("مائة درهم", "مائتا درهم", "ألف درهم"),
  //  101, 102, 1 001 -> cheque style, "مائة وواحد درهم", "مائة واثنان درهم", "ألف وواحد درهم".
  const arCounted = (n, f) => {
    if (n === 0) return `صفر ${f.gen}`;
    if (n === 1) return `${f.sing} واحد`;
    if (n === 2) return f.dual;
    const m = n % 100;
    if (m === 1) return `${arInt(n)} ${f.gen}`;
    if (m === 2) return `${arInt(n)} ${f.gen}`;
    if (m >= 3 && m <= 10) return `${arInt(n)} ${f.plur}`;
    if (m === 0) return `${arInt(n, true)} ${f.gen}`;
    return `${arInt(n)} ${f.acc}`;
  };

  const toArabicDirhams = (amount) => {
    const { whole, cents } = splitAmount(amount);
    let res = arCounted(whole, DIRHAM);
    if (cents > 0) res += ` و${arCounted(cents, CENTIME)}`;
    return res;
  };

  return { splitAmount, toFrenchDirhams, toArabicDirhams };
});
