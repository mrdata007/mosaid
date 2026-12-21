// Shared legal header formatting used by BOTH server PDFs (api/src/pdf/render.ts)
// and the in-app Aperçu (web/src/views/preview/DocumentPreview.tsx) so they stay identical.

export type PdfLang = 'fr' | 'ar';

export interface PdfParty {
  name: string;
  lines: string[];
}

/** Labels of the seller / buyer legal lines on an Arabic page (#457). The French page keeps its own words. */
export const LEGAL_AR = {
  capital: 'رأس المال',
  ice: 'التعريف الموحد للمقاولة (ICE)',
  if: 'التعريف الضريبي (IF)',
  rc: 'السجل التجاري (RC)',
  patente: 'الرسم المهني (TP)',
  cnss: 'الصندوق الوطني للضمان الاجتماعي (CNSS)',
} as const;

/** Left-to-right isolate around a value: "100 000 DH" keeps its order in an Arabic line. */
const LRI = '\u2066';
const PDI = '\u2069';

function normLegal(s: string): string {
  return s.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
}

/** True when a party's name already carries its legal form as standalone word(s) (e.g. "Atlas SARL" / "Atlas S.A.R.L."). */
export function nameIncludesForm(name: string, form: string): boolean {
  const n = normLegal(name);
  const f = normLegal(form);
  if (!n || !f) return false;
  const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[\\s\\-—,/()·])${escaped}(?:$|[\\s\\-—,/()·])`).test(n);
}

/** Legal lines in the Moroccan order of the design: identity, address, then ICE / IF / RC / Patente / CNSS when present. */
export function legalLines(
  l: Record<string, unknown> | null,
  opts?: { printedName?: string | null; legacy?: boolean; lang?: PdfLang },
): string[] {
  if (!l) return [];
  const get = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = l[k];
      if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    return null;
  };
  const out: string[] = [];
  const ar = opts?.lang === 'ar' && !opts?.legacy;
  if (opts?.legacy) {
    const identity = [get('legal_name'), get('legal_form'), get('capital', 'capital_text') ? `capital ${get('capital', 'capital_text')}` : null].filter(Boolean);
    if (identity.length) out.push(identity.join(' — '));
  } else {
    const printed = opts?.printedName?.trim() || null;
    const legalName = get('legal_name');
    const form = get('legal_form');
    const cap = get('capital', 'capital_text');
    const nameForCheck = printed ?? legalName ?? '';
    const showForm = form && !nameIncludesForm(nameForCheck, form) ? form : null;
    const identity = [printed ? null : legalName, showForm, cap ? (ar ? `${LEGAL_AR.capital} : ${LRI}${cap}${PDI}` : `capital ${cap}`) : null].filter(Boolean);
    if (identity.length) out.push(identity.join(' — '));
  }
  const place = [get('address'), get('city')].filter(Boolean);
  if (place.length) out.push(place.join(', '));
  const rcNum = get('rc', 'trade_register');
  const rcCity = opts?.legacy ? null : get('rc_city', 'trade_register_city');
  const rc = rcNum
    ? rcCity && !rcNum.toLowerCase().includes(rcCity.toLowerCase())
      ? `${rcNum} ${rcCity}`
      : rcNum
    : null;
  const ids: [string, string | null][] = [
    [ar ? LEGAL_AR.ice : 'ICE', get('ice')],
    [ar ? LEGAL_AR.if : 'IF', get('if', 'tax_id')],
    [ar ? LEGAL_AR.rc : 'RC', rc],
    [ar ? LEGAL_AR.patente : 'Patente', get('patente', 'professional_tax')],
    [ar ? LEGAL_AR.cnss : 'CNSS', get('cnss', 'cnss_number')],
  ];
  for (const [k, v] of ids) if (v) out.push(ar ? `${k} : ${LRI}${v}${PDI}` : `${k} : ${v}`);
  const contact = [get('phone'), get('email')].filter(Boolean);
  if (contact.length) out.push(contact.join(' — '));
  return out;
}

/** Build a PDF party header: prints the name once in bold and passes it to legalLines so name and legal form are never duplicated. */
export function partyOf(legal: Record<string, unknown> | null, fallbackName: string, lang?: PdfLang): PdfParty {
  const raw = typeof legal?.legal_name === 'string' && legal.legal_name.trim() !== '' ? legal.legal_name.trim() : fallbackName;
  return { name: raw, lines: legalLines(legal, { printedName: raw, ...(lang === 'ar' ? { lang } : {}) }) };
}
