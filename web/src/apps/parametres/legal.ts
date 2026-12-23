// The company's legal details (0106: company.legal_get / company.set_legal_details, PIN again): the draft of the
// P-21 form, the same checks as the server (contract CompanyLegalInput: digits once the spaces are removed) said in
// French, and the input holding only the keys that changed (absent = kept, null = cleared). A real change opens
// the Checker's 'company_legal' check; the same values again change nothing on the server.
import { LEGAL_ID_RULES, normalizeLegalId, type companyLegalGet, type companySetLegalDetails, type fiscalCompanySet, type LegalIdKind, type OpInput, type OpOutput } from '@erp/contract';
import { moneyInput, parseMoney, normalizeDigits } from '../../views/form/parse';
import { changeMissing, type CertificateChange, type CertificateDates } from '../comptabilite/certificate-change';

export type LegalInput = OpInput<typeof companySetLegalDetails>;
export type CompanyLegal = OpOutput<typeof companyLegalGet>;

export interface LegalDraft {
  legalName: string;
  legalForm: string;
  capital: string;
  ice: string;
  taxId: string;
  tradeRegister: string;
  tradeRegisterCity: string;
  professionalTax: string;
  cnssNumber: string;
  address: string;
  city: string;
  phone: string;
  email: string;
  bankName: string;
  bankAccount: string;
}

type Fiscal = NonNullable<CompanyLegal['fiscal']>;
/** The kinds as the page lists them: a public company outside public procurement is one of them. */
export type FiscalChoice = Fiscal['kind'] | 'PUBLIC_COMPANY';
export const fiscalChoice = (f: Pick<Fiscal, 'kind' | 'publicProcurement'>): FiscalChoice => (f.kind === 'PUBLIC_ENTITY' && !f.publicProcurement ? 'PUBLIC_COMPANY' : f.kind);
export const fiscalOf = (choice: FiscalChoice, publicProcurement: boolean): Pick<Fiscal, 'kind' | 'publicProcurement'> =>
  choice === 'PUBLIC_COMPANY' ? { kind: 'PUBLIC_ENTITY', publicProcurement: false }
    : { kind: choice, publicProcurement: choice === 'PUBLIC_ENTITY' ? true : publicProcurement };
/** 1614: what the VAT withholding rule needs to know about the company (fiscal.set_company, PIN). */
export interface CompanyDraft extends LegalDraft {
  fiscalKind: FiscalChoice | null;
  turnover: string;
  arfIssuedOn: string | null;
  arfChange: CertificateChange | null;
  /** The date as stored (the reasons offered depend on it). */
  arfSaved: string | null;
}

export function toCompanyDraft(l: CompanyLegal | null): CompanyDraft {
  const f = l?.fiscal;
  return {
    ...toLegalDraft(l),
    fiscalKind: f ? fiscalChoice(f) : null,
    turnover: f?.turnoverCentimes == null ? '' : moneyInput(f.turnoverCentimes),
    arfIssuedOn: f?.arfIssuedOn ?? null,
    arfChange: null,
    arfSaved: f?.arfIssuedOn ?? null,
  };
}

export const companyCertificate = (d: Pick<CompanyDraft, 'arfIssuedOn'>, l: CompanyLegal | null): CertificateDates => ({
  saved: l?.fiscal?.arfIssuedOn ?? null, typed: d.arfIssuedOn, wasRecorded: l?.fiscal?.arfWasRecorded === true,
});

const turnoverOf = (d: Pick<CompanyDraft, 'turnover'>) => (d.turnover.trim() === '' ? null : parseMoney(d.turnover));

export function fiscalProblems(d: CompanyDraft, l: CompanyLegal | null): Record<string, 'required' | 'invalidNumber'> {
  if (!l?.fiscal) return {};
  return {
    ...(d.turnover.trim() !== '' && (turnoverOf(d) ?? -1) < 0 ? { turnover: 'invalidNumber' as const } : {}),
    ...(changeMissing(companyCertificate(d, l), d.arfChange) ? { arfChange: 'required' as const } : {}),
  };
}

/** fiscal.set_company input (it writes every key: what the form does not show is sent back as stored), or null when nothing changed. */
export function fiscalInput(d: CompanyDraft, id: string, l: CompanyLegal): OpInput<typeof fiscalCompanySet> | null {
  const f = l.fiscal;
  if (!f) return null;
  const chosen = d.fiscalKind ?? fiscalChoice(f);
  const turnoverCentimes = turnoverOf(d);
  if (chosen === fiscalChoice(f) && turnoverCentimes === f.turnoverCentimes && d.arfIssuedOn === f.arfIssuedOn) return null;
  return {
    id, ...fiscalOf(chosen, f.publicProcurement), turnoverCentimes, arfIssuedOn: d.arfIssuedOn,
    ...(d.arfChange && d.arfIssuedOn !== f.arfIssuedOn ? { arfChange: d.arfChange } : {}),
  };
}

export const LEGAL_KEYS = ['legalName', 'legalForm', 'capital', 'ice', 'taxId', 'tradeRegister', 'tradeRegisterCity', 'professionalTax', 'cnssNumber', 'address', 'city', 'phone', 'email', 'bankName', 'bankAccount'] as const satisfies readonly (keyof LegalDraft)[];

const bounds = (k: LegalIdKind) => [LEGAL_ID_RULES[k].min, LEGAL_ID_RULES[k].max] as const;
/**
 * Digit fields: [min, max] digits once the spaces are removed (server: ICE 15, IF 6-10, RC 1-10, TP 5-12, CNSS 7-10,
 * RIB 24). The four legal ids take their bounds from the shared rule (contract legal-ids.ts, 0197), and lose dots /
 * dashes too.
 */
export const DIGITS = { ice: bounds('ice'), taxId: bounds('taxId'), tradeRegister: bounds('tradeRegister'), professionalTax: bounds('professionalTax'), cnssNumber: [7, 10], bankAccount: [24, 24] } as const;
const LEGAL_IDS: readonly string[] = ['ice', 'taxId', 'tradeRegister', 'professionalTax'] satisfies LegalIdKind[];
/** Text fields: the most characters the server takes. */
export const MAX_TEXT = { legalName: 200, tradeRegisterCity: 60, address: 300, city: 80, bankName: 100 } as const;

/** Centimes -> "100000" (whole dirhams) or "100000,50", for typing over. */
export function capitalInput(centimes: number): string {
  const units = Math.floor(centimes / 100);
  const cents = centimes % 100;
  return cents === 0 ? String(units) : `${units},${String(cents).padStart(2, '0')}`;
}

export function toLegalDraft(l: CompanyLegal | null): LegalDraft {
  const s = (v: string | null | undefined) => v ?? '';
  return {
    legalName: s(l?.legalName),
    legalForm: s(l?.legalForm),
    // a capital typed before 0106 in another format is shown as stored (sent again only if changed)
    capital: l?.capitalCentimes !== null && l?.capitalCentimes !== undefined ? capitalInput(l.capitalCentimes) : s(l?.capitalText),
    ice: s(l?.ice),
    taxId: s(l?.taxId),
    tradeRegister: s(l?.tradeRegister),
    tradeRegisterCity: s(l?.tradeRegisterCity),
    professionalTax: s(l?.professionalTax),
    cnssNumber: s(l?.cnssNumber),
    address: s(l?.address),
    city: s(l?.city),
    phone: s(l?.phone),
    email: s(l?.email),
    bankName: s(l?.bankName),
    bankAccount: s(l?.bankAccount),
  };
}

export type LegalProblem =
  | { key: 'digits'; min: number; max: number }
  | { key: 'iceRepeated' }
  | { key: 'cityRequired' }
  | { key: 'capital' }
  | { key: 'phone' }
  | { key: 'email' }
  | { key: 'tooLong'; max: number };

const noSpaces = (v: string) => normalizeDigits(v).replace(/\s/g, '');
/** As the server stores a digit field: a legal id without spaces / dots / dashes, the others without spaces. */
const digitsOf = (field: string, v: string) => (LEGAL_IDS.includes(field) ? normalizeLegalId(v) : noSpaces(v));

/** What is wrong with one field of the draft (the server's rule), or null. Empty = cleared, always fine. The legal form is a pick from the list. */
export function legalProblem(d: LegalDraft, field: keyof LegalDraft): LegalProblem | null {
  const v = d[field].trim();
  if (field === 'tradeRegisterCity' && v === '' && d.tradeRegister.trim() !== '') return { key: 'cityRequired' };
  if (v === '') return null;
  if (field in DIGITS) {
    const [min, max] = DIGITS[field as keyof typeof DIGITS];
    const digits = digitsOf(field, v);
    if (!(new RegExp(`^[0-9]{${min},${max}}$`).test(digits) && v.length <= 40)) return { key: 'digits', min, max };
    if (field === 'ice' && /^([0-9])\1{14}$/.test(digits)) return { key: 'iceRepeated' };
    return null;
  }
  if (field in MAX_TEXT) {
    const max = MAX_TEXT[field as keyof typeof MAX_TEXT];
    return v.length > max ? { key: 'tooLong', max } : null;
  }
  if (field === 'capital') return parseMoney(v) === null ? { key: 'capital' } : null;
  if (field === 'phone') return v.length <= 30 && /^\+?[0-9]{9,15}$/.test(normalizeDigits(v).replace(/[\s.-]/g, '')) ? null : { key: 'phone' };
  if (field === 'email') return v.length <= 120 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? null : { key: 'email' };
  return null;
}

/** Every field with a problem. */
export function legalProblems(d: LegalDraft): Partial<Record<keyof LegalDraft, LegalProblem>> {
  const out: Partial<Record<keyof LegalDraft, LegalProblem>> = {};
  for (const f of LEGAL_KEYS) {
    const p = legalProblem(d, f);
    if (p) out[f] = p;
  }
  return out;
}

/**
 * company.set_legal_details input: only the keys whose typed value changed (spaces removed from the digit
 * fields, as the server stores them); empty = null (cleared). Null when nothing changed.
 */
export function legalInput(d: LegalDraft, before: LegalDraft): LegalInput | null {
  const out: Record<string, string | number | null> = {};
  for (const f of LEGAL_KEYS) {
    const now = d[f].trim();
    if (now === before[f].trim()) continue;
    if (f === 'capital') out.capitalCentimes = now === '' ? null : parseMoney(now);
    else if (f in DIGITS) out[f] = now === '' ? null : digitsOf(f, now);
    else out[f] = now === '' ? null : f === 'phone' ? normalizeDigits(now) : now;
  }
  // the server wants the court city with an RC: send the city along when only the RC changed
  if ('tradeRegister' in out && out.tradeRegister !== null && !('tradeRegisterCity' in out)) out.tradeRegisterCity = d.tradeRegisterCity.trim() || null;
  return Object.keys(out).length > 0 ? (out as LegalInput) : null;
}
