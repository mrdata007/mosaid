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

  // ---- Shared number helpers for the calculators (outils.js) ----

  // French number typing: spaces, no-break and narrow no-break spaces as thousands separators, comma as decimal
  // ("1 234,56", "1\u202f234,56" with a narrow no-break space, "1234.56", "1.234,56"). Anything unreadable gives NaN.
  // normFr gives the plain "-123456.789" text (or null); the money helpers below read that text exactly.
  const normFr = (raw) => {
    let t = String(raw ?? '').replace(/[\s\u00a0\u202f\u2009']/g, '');
    if (!/^[+-]?[\d.,]+$/.test(t)) return null;
    const lastComma = t.lastIndexOf(',');
    const lastDot = t.lastIndexOf('.');
    if (lastComma >= 0 && lastDot >= 0) {
      // Both present: the one that comes last is the decimal mark, the other groups thousands.
      const dec = lastComma > lastDot ? ',' : '.';
      const grp = dec === ',' ? '.' : ',';
      t = t.split(grp).join('').replace(dec, '.');
    } else if (lastComma >= 0) {
      t = lastComma === t.indexOf(',') ? t.replace(',', '.') : t.split(',').join('');
    } else if (lastDot >= 0 && lastDot !== t.indexOf('.')) {
      t = t.split('.').join('');
    }
    return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? t : null;
  };

  const parseFrNumber = (raw) => {
    const t = normFr(raw);
    if (t === null) return NaN;
    const v = Number(t);
    return Number.isFinite(v) ? v : NaN;
  };

  // One bid per line (or separated by ";" or by a comma followed by a space). A comma glued to digits is a decimal
  // comma: "90000,75" is one bid.
  const parseBids = (raw) =>
    String(raw ?? '')
      .split(/[\n;]+|,(?=\s)/)
      .map(parseFrNumber)
      .filter((v) => Number.isFinite(v) && v > 0);

  // ---- Money in integer centimes (BigInt): one rule for every tool, rounded once, half up (site amounts are clamped
  // to >= 0). The typed text is read digit by digit, never through a float, so 1.005 is exactly 100.5 centimes -> 101.
  const MAX_CENTS = 99999999999999n; // 999 999 999 999,99
  const divRound = (a, b) => (2n * a + b) / (2n * b); // a / b, half up (a >= 0, b > 0)
  // Exact decimal -> BigInt scaled by 10^dec, half up. Typed string or number. null when it is not a number.
  const parseScaled = (raw, dec) => {
    const t = normFr(typeof raw === 'number' ? (Number.isFinite(raw) ? raw.toFixed(8) : '') : raw);
    if (t === null) return null;
    const neg = t[0] === '-';
    const [ip, fp = ''] = t.replace(/^[+-]/, '').split('.');
    let v = BigInt((ip || '0') + fp.padEnd(dec, '0').slice(0, dec));
    if (fp.length > dec && fp.charCodeAt(dec) >= 53) v += 1n; // next digit >= 5: half up
    return neg ? -v : v;
  };
  // Typed amount -> non-negative BigInt centimes (unreadable or negative = 0, capped).
  const toCents = (raw) => {
    const v = parseScaled(raw, 2);
    return v === null || v < 0n ? 0n : v > MAX_CENTS ? MAX_CENTS : v;
  };
  // Typed rate or quantity -> non-negative BigInt hundredths (a rate of 20 % = 2000 basis points, 5.5 = 550).
  const toBp = (raw) => {
    const v = parseScaled(raw, 2);
    return v === null || v < 0n ? 0n : v > 100000000n ? 100000000n : v;
  };
  const pctOf = (cents, bp) => divRound(cents * bp, 10000n); // centimes x basis points / 10000, half up

  // VAT in integer centimes, rounded once (half up), so that HT + TVA = TTC exactly in both directions.
  // mode 'ht': the amount is HT and the VAT is rounded; mode 'ttc': the amount is TTC and HT is rounded, VAT = TTC - HT.
  // amount and ratePct may be typed strings (read exactly, no float) or numbers.
  const vatSplit = (amount, ratePct, mode) => {
    const cents = toCents(amount);
    const bp = toBp(ratePct); // rate in basis points
    let ht;
    let tva;
    let ttc;
    if (mode === 'ttc') {
      ttc = cents;
      ht = divRound(ttc * 10000n, 10000n + bp);
      tva = ttc - ht;
    } else {
      ht = cents;
      tva = pctOf(ht, bp);
      ttc = ht + tva;
    }
    return { ht: Number(ht) / 100, tva: Number(tva) / 100, ttc: Number(ttc) / 100, htCents: Number(ht), tvaCents: Number(tva), ttcCents: Number(ttc) };
  };

  return { splitAmount, toFrenchDirhams, toArabicDirhams, parseFrNumber, parseBids, vatSplit, parseScaled, toCents, toBp, pctOf, divRound };
});
