// CNSS e-BDS, file exchange mode (Damancom EDI). Pure code shared by the API (it writes the file) and the web (it says
// what blocks before anyone downloads). Source: "Cahier des charges relatif à la réalisation des déclarations des
// salaires en Mode Echange de Fichiers", CNSS, version 2, February 2006 (docs/references/official/
// cnss-cahier-charges-ebds-edi.pdf), read in docs/superpowers/specs/2026-12-01-cnss-ebds-edi.md.
//
// The flow: the company downloads its préétabli (AFFEBDS_<affiliate>_<period>.txt, records A00 A01 A02* A03) from
// Damancom; Mosaid stores it per month (payroll.cnss_preetabli_import); the BDS (DS_<affiliate>_<period>.txt, records
// B00 .. B06) repeats every préétabli line and adds what the posted payslips say: days, real salary, capped salary.
//
// Every record is 260 characters. A real préétabli (2026-12-02) ends A00 and A01 with CRLF and every other record with
// LF (the last one too): the reader takes CRLF and LF on any line. The BDS is written with LF after every record (the
// last one too). One character = one byte: the préétabli is read as
// latin1 (each byte kept as the character of the same code) and the BDS is written back the same way, so the header
// and the name of each person go back to the CNSS byte for byte, whatever the CNSS's own encoding is. What Mosaid adds
// itself is plain ASCII (A-Z, 0-9, space).
//
// ASSUMED until a real préétabli and an accepted BDS arrive (spec §6): numbers right-aligned with zeros, text
// left-aligned with spaces; LF after every BDS record; the file name's period token in the order of the AFFEBDS name
// (a real AFFEBDS name, 2026-12-02, writes AAAAMM; AAAAMM too when it cannot be read); the net AF handed back in full (Mosaid pays no CNSS family allowance on the payslip),
// never silently: the person confirms the amount (af_unconfirmed otherwise); a person on the préétabli with no posted payslip who left
// by the end of the month is declared SO with zero days and salary; an entrant is declared with his CNSS number (never
// 000000000, never the CIN: a missing number is refused). The screen says "à vérifier sur Damancom avant le premier
// dépôt".

export const CNSS_RECORD_LENGTH = 260;
/** At most this many lines in a préétabli (A00 + A01 + A03 + people): about 1 MB of JSON on the way in. */
export const CNSS_PREETABLI_MAX_LINES = 3000;
/** The largest préétabli file accepted (3000 lines of 260 characters + CRLF fit): 1 MiB. */
export const CNSS_PREETABLI_MAX_BYTES = 1024 * 1024;
/** Declared days are at most 26 (spec §3.1). */
export const CNSS_MAX_DAYS = 26;

// ---- small helpers -----------------------------------------------------------------------------------------------

const DIGITS = /^[0-9]+$/;
/** A line may hold a tab or any character from space to U+00FF (one byte each), nothing else. */
const LINE_CHARS = /^[\t -ÿ]*$/;

/** 1-based position and length, as the spec's tables give them. */
function field(line: string, pos: number, len: number): string {
  return line.slice(pos - 1, pos - 1 + len);
}

function num(v: number | bigint, width: number): string {
  const s = typeof v === 'bigint' ? v.toString() : String(v);
  if ((typeof v === 'number' && (!Number.isSafeInteger(v) || v < 0)) || (typeof v === 'bigint' && v < 0n) || s.length > width) {
    throw new CnssFieldError(width);
  }
  return s.padStart(width, '0');
}

function text(s: string, width: number): string {
  if (s.length > width) throw new CnssFieldError(width);
  return s.padEnd(width, ' ');
}

/** A number too large for its field, or negative: never written (the caller turns it into a refusal). */
export class CnssFieldError extends Error {
  constructor(readonly width: number) {
    super('cnss_field_overflow');
  }
}

/** Units digit check of the spec §3.3: C = 0 when u = 0, else 10 - u. */
function checkDigit(u: number): number {
  return u % 10 === 0 ? 0 : 10 - (u % 10);
}

/** Affiliation number (7 digits): (C2 + C4 + C6) x 2 + C1 + C3 + C5, units digit u, C7 = check digit of u. */
export function cnssAffiliateValid(n: string): boolean {
  if (!/^[0-9]{7}$/.test(n)) return false;
  const d = [...n].map(Number);
  return checkDigit((d[1]! + d[3]! + d[5]!) * 2 + d[0]! + d[2]! + d[4]!) === d[6];
}

/** Insured number (9 digits, first 1, not 100000000): (C2 + C4 + C6 + C8) x 2 + C3 + C5 + C7, C9 = check digit. */
export function cnssInsuredValid(n: string): boolean {
  if (!/^1[0-9]{8}$/.test(n) || n === '100000000') return false;
  const d = [...n].map(Number);
  return checkDigit((d[1]! + d[3]! + d[5]! + d[7]!) * 2 + d[2]! + d[4]! + d[6]!) === d[8];
}

/** An employee's CNSS number as kept in Mosaid -> the 9 digits the CNSS uses, or null when it cannot be one. */
export function cnssInsuredOf(raw: string | null | undefined): string | null {
  const s = (raw ?? '').replace(/[\s.\-/]/g, '');
  return /^[0-9]{1,9}$/.test(s) ? s.padStart(9, '0') : null;
}

/** The company's affiliation number as kept in Mosaid -> 7 digits, or null. */
export function cnssAffiliateOf(raw: string | null | undefined): string | null {
  const s = (raw ?? '').replace(/[\s.\-/]/g, '');
  return /^[0-9]{1,7}$/.test(s) ? s.padStart(7, '0') : null;
}

/** "Name and first name" of an entrant: capitals A-Z, digits and single spaces only (spec §3.3, p.34-35). */
export function cnssNameOf(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
}

/** Text of a file read byte for byte (each byte becomes the character of the same code, latin1). */
export function latin1Of(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return s;
}

/**
 * The text of a préétabli file: a UTF-8 byte order mark (bytes EF BB BF) is dropped at the byte level, then every byte
 * is one character (latin1).
 */
export function preetabliTextOf(bytes: Uint8Array): string {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return latin1Of(bom ? bytes.subarray(3) : bytes);
}

/** "202611" for November 2026. */
export function cnssPeriod(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}${String(month).padStart(2, '0')}`;
}

// ---- the préétabli ----------------------------------------------------------------------------------------------

export interface PreetabliPerson {
  /** The whole A02 line (260 characters). */
  line: string;
  number: string;
  name: string;
  children: number;
  afToPay: number;
  afToDeduct: number;
  afNet: number;
}

export interface Preetabli {
  transferId: string;
  affiliate: string;
  period: string;
  companyName: string;
  emissionDate: string;
  dueDate: string;
  a00: string;
  a01: string;
  a03: string;
  persons: PreetabliPerson[];
  /** Every line, normalised to 260 characters (what the import op stores). */
  lines: string[];
}

export const PREETABLI_ERRORS = [
  'empty', 'too_many_lines', 'line_too_long', 'bad_character', 'bad_structure', 'bad_number', 'mixed_header', 'unsorted', 'recap_mismatch',
] as const;
export type PreetabliError = (typeof PREETABLI_ERRORS)[number];

export type PreetabliParse = { ok: true; value: Preetabli } | { ok: false; error: PreetabliError; line: number | null };

/** The meaningful part of each record type (the rest is filler). A line cut short in its filler is padded back. */
const MEANINGFUL: Record<string, number> = { A00: 19, A01: 260, A02: 105, A03: 79 };

function parsePerson(line: string): PreetabliPerson | null {
  const n = field(line, 17, 9);
  const parts = [field(line, 4, 7), field(line, 11, 6), n, field(line, 86, 2), field(line, 88, 6), field(line, 94, 6), field(line, 100, 6)];
  if (!parts.every((p) => DIGITS.test(p))) return null;
  return {
    line, number: n, name: field(line, 26, 60).trimEnd(), children: Number(field(line, 86, 2)), afToPay: Number(field(line, 88, 6)),
    afToDeduct: Number(field(line, 94, 6)), afNet: Number(field(line, 100, 6)),
  };
}

/**
 * Reads a préétabli (the text of the file, latin1). CRLF or LF; a blank last line is ignored. The same rules are checked
 * again by the database (app.payroll_cnss_preetabli_import_once) on the stored lines.
 */
export function parsePreetabli(content: string): PreetabliParse {
  const fail = (error: PreetabliError, line: number | null): PreetabliParse => ({ ok: false, error, line });
  const raw = content.split(/\r?\n/);
  while (raw.length > 0 && raw[raw.length - 1]!.trim() === '') raw.pop();
  if (raw.length === 0) return fail('empty', null);
  if (raw.length > CNSS_PREETABLI_MAX_LINES) return fail('too_many_lines', null);
  const lines: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const l = raw[i]!;
    if (!LINE_CHARS.test(l)) return fail('bad_character', i + 1);
    if (l.length > CNSS_RECORD_LENGTH) return fail('line_too_long', i + 1);
    const type = l.slice(0, 3);
    const need = MEANINGFUL[type];
    if (need === undefined) return fail('bad_structure', i + 1);
    if (l.length < need) return fail('line_too_long', i + 1);
    lines.push(l.padEnd(CNSS_RECORD_LENGTH, ' '));
  }
  // A00, A01, A02 ..., A03: one header each, the people between, the recap last.
  if (lines.length < 3 || !lines[0]!.startsWith('A00') || !lines[1]!.startsWith('A01') || !lines[lines.length - 1]!.startsWith('A03')) {
    const at = !lines[0]!.startsWith('A00') ? 1 : !lines[1]?.startsWith('A01') ? 2 : lines.length;
    return fail('bad_structure', at);
  }
  for (let i = 2; i < lines.length - 1; i++) if (!lines[i]!.startsWith('A02')) return fail('bad_structure', i + 1);
  const [a00, a01] = [lines[0]!, lines[1]!];
  const a03 = lines[lines.length - 1]!;
  if (field(a00, 18, 2) !== 'A0' || !DIGITS.test(field(a00, 4, 14))) return fail('bad_number', 1);
  for (const [p, l] of [[4, 7], [11, 6], [243, 2], [245, 8], [253, 8]] as const) if (!DIGITS.test(field(a01, p, l))) return fail('bad_number', 2);
  const affiliate = field(a01, 4, 7);
  const period = field(a01, 11, 6);
  const month = Number(period.slice(4));
  if (month < 1 || month > 12) return fail('bad_number', 2);
  const persons: PreetabliPerson[] = [];
  for (let i = 2; i < lines.length - 1; i++) {
    const p = parsePerson(lines[i]!);
    if (!p) return fail('bad_number', i + 1);
    if (field(p.line, 4, 7) !== affiliate || field(p.line, 11, 6) !== period) return fail('mixed_header', i + 1);
    const prev = persons[persons.length - 1];
    if (prev && prev.number >= p.number) return fail('unsorted', i + 1);
    persons.push(p);
  }
  const recap = [[4, 7], [11, 6], [17, 6], [23, 6], [29, 12], [41, 12], [53, 12], [65, 15]] as const;
  if (!recap.every(([p, l]) => DIGITS.test(field(a03, p, l)))) return fail('bad_number', lines.length);
  if (field(a03, 4, 7) !== affiliate || field(a03, 11, 6) !== period) return fail('mixed_header', lines.length);
  const sum = (f: (p: PreetabliPerson) => number | bigint) => persons.reduce((s, p) => s + BigInt(f(p)), 0n);
  const expected = [BigInt(persons.length), sum((p) => p.children), sum((p) => p.afToPay), sum((p) => p.afToDeduct), sum((p) => p.afNet),
    sum((p) => BigInt(p.number))];
  const read = recap.slice(2).map(([p, l]) => BigInt(field(a03, p, l)));
  if (read.some((v, i) => v !== expected[i])) return fail('recap_mismatch', lines.length);
  return {
    ok: true,
    value: {
      transferId: field(a00, 4, 14), affiliate, period, companyName: field(a01, 17, 40).trimEnd(), emissionDate: field(a01, 245, 8),
      dueDate: field(a01, 253, 8), a00, a01, a03, persons, lines,
    },
  };
}

// ---- the BDS ----------------------------------------------------------------------------------------------------

/** One person the month concerns: paid by a posted run, or on the préétabli (the database matches by CNSS number). */
export interface BdsPersonInput {
  employeeId: string;
  name: string;
  cnssNumber: string | null;
  leftOn: string | null;
  /** Posted payslips of the month (valide, in a valide run). */
  payslips: number;
  /** false when a payslip of the month is outside the CNSS (gérant not affiliated, 1011 C23). */
  subject: boolean;
  days: number;
  realCentimes: number;
  cappedCentimes: number;
}

export interface BdsInput {
  year: number;
  month: number;
  /** company_legal_details.cnss_number as typed. */
  companyAffiliate: string | null;
  preetabli: { fileName: string; lines: string[] } | null;
  people: BdsPersonInput[];
  /** Runs of the month: posted (valide), and still open (brouillon / verifie). */
  postedRuns: number;
  openRuns: number;
  /** The database's own totals over the same posted payslips (subject people only). */
  posted: { payslips: number; days: number; realCentimes: number; cappedCentimes: number };
  /** payroll.cnss_capped of the month (null: no legal row). */
  ceilingCentimes: number | null;
  /** The person downloading confirmed the family allowances handed back to the CNSS (asked when their total is > 0). */
  afConfirmed?: boolean;
}

export const BDS_REFUSALS = [
  'company_cnss_missing', 'preetabli_missing', 'preetabli_invalid', 'preetabli_other_month', 'preetabli_other_affiliate',
  'run_not_posted', 'no_posted_run', 'employee_cnss_missing', 'employee_cnss_invalid', 'employee_cnss_duplicate',
  'preetabli_person_unknown', 'preetabli_person_unpaid', 'days_over_26', 'days_missing', 'capped_over_real', 'capped_over_ceiling',
  'entrant_name_invalid', 'field_overflow', 'totals_mismatch', 'ceiling_missing', 'capped_not_min', 'af_unconfirmed',
] as const;
export type BdsRefusalCode = (typeof BDS_REFUSALS)[number];
export interface BdsRefusal {
  code: BdsRefusalCode;
  /** The person concerned, when there is one (a name as Mosaid or the préétabli has it, the CNSS number). */
  name?: string;
  number?: string;
  /** af_unconfirmed: the total handed back, in centimes. */
  amountCentimes?: number;
}

export type BdsSituation = '' | 'SO';
export interface BdsRow {
  kind: 'preetabli' | 'entrant';
  number: string;
  name: string;
  employeeId: string | null;
  situation: BdsSituation;
  days: number;
  realCentimes: number;
  cappedCentimes: number;
  afNetCentimes: number;
  afReverseCentimes: number;
}

export interface BdsTotals {
  b02: number;
  b04: number;
  days: number;
  realCentimes: number;
  cappedCentimes: number;
  afReverseCentimes: number;
}

export interface BdsPlan {
  period: string;
  affiliate: string | null;
  refusals: BdsRefusal[];
  rows: BdsRow[];
  /** Préétabli people with no Mosaid employee; paid employees who are not on the préétabli (entrants) or have no number. */
  unmatched: { preetabli: { number: string; name: string }[]; employees: { employeeId: string; name: string; cnssNumber: string | null }[] };
  totals: BdsTotals;
  fileName: string | null;
  /** The file (latin1 text: one character = one byte), only when nothing is refused. */
  content: string | null;
}

/** "SO" counts 1 in the control sum (spec §3.2: blank 0, SO 1, DE 2, IT 3, IL 4, AT 5, CS 6, MS 7, MP 8). */
const SITUATION_RANK: Record<BdsSituation, number> = { '': 0, SO: 1 };

function lastDay(year: number, month: number): string {
  const d = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${cnssPeriod(year, month).slice(0, 4)}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Builds the records. Throws CnssFieldError when a value does not fit its field. */
function render(pre: Preetabli, rows: BdsRow[]): string {
  const aff = pre.affiliate;
  const per = pre.period;
  const head = (type: string) => `${type}${aff}${per}`;
  const out: string[] = [];
  out.push(`B00${pre.transferId}B0`.padEnd(CNSS_RECORD_LENGTH, ' '));
  out.push(`B01${pre.a01.slice(3)}`);
  const b02 = rows.filter((r) => r.kind === 'preetabli');
  const b04 = rows.filter((r) => r.kind === 'entrant');
  let s3 = { n: 0n, num: 0n, rev: 0n, days: 0n, real: 0n, capped: 0n, ctr: 0n };
  const byNumber = new Map(pre.persons.map((p) => [p.number, p]));
  for (const r of b02) {
    const p = byNumber.get(r.number)!;
    const ctr = BigInt(r.number) + BigInt(r.afReverseCentimes) + BigInt(r.days) + BigInt(r.realCentimes) + BigInt(r.cappedCentimes)
      + BigInt(SITUATION_RANK[r.situation]);
    out.push(text(`B02${p.line.slice(3, 105)}${num(r.afReverseCentimes, 6)}${num(r.days, 2)}${num(r.realCentimes, 13)}`
      + `${num(r.cappedCentimes, 9)}${text(r.situation, 2)}${num(ctr, 19)}`, CNSS_RECORD_LENGTH));
    s3 = { n: s3.n + 1n, num: s3.num + BigInt(r.number), rev: s3.rev + BigInt(r.afReverseCentimes), days: s3.days + BigInt(r.days),
      real: s3.real + BigInt(r.realCentimes), capped: s3.capped + BigInt(r.cappedCentimes), ctr: s3.ctr + ctr };
  }
  // B03 repeats A03's fields (count, children, the three AF totals, the sum of numbers), then adds the employer's.
  out.push(text(`B03${pre.a03.slice(3, 79)}${num(s3.rev, 12)}${num(s3.days, 6)}${num(s3.real, 15)}${num(s3.capped, 13)}${num(s3.ctr, 19)}`,
    CNSS_RECORD_LENGTH));
  let s5 = { n: 0n, num: 0n, days: 0n, real: 0n, capped: 0n, ctr: 0n };
  if (b04.length === 0) {
    // "No entrant": one line, 9 spaces for the number, spaces in text, zeros in numbers (spec §3.3).
    out.push(text(`${head('B04')}${' '.repeat(9)}${' '.repeat(60)}${' '.repeat(8)}${num(0, 2)}${num(0, 13)}${num(0, 9)}${num(0, 19)}`,
      CNSS_RECORD_LENGTH));
  }
  for (const r of b04) {
    const ctr = BigInt(r.number) + BigInt(r.days) + BigInt(r.realCentimes) + BigInt(r.cappedCentimes);
    out.push(text(`${head('B04')}${r.number}${text(r.name, 60)}${' '.repeat(8)}${num(r.days, 2)}${num(r.realCentimes, 13)}`
      + `${num(r.cappedCentimes, 9)}${num(ctr, 19)}`, CNSS_RECORD_LENGTH));
    s5 = { n: s5.n + 1n, num: s5.num + BigInt(r.number), days: s5.days + BigInt(r.days), real: s5.real + BigInt(r.realCentimes),
      capped: s5.capped + BigInt(r.cappedCentimes), ctr: s5.ctr + ctr };
  }
  const recap = (type: string, s: typeof s5) =>
    text(`${head(type)}${num(s.n, 6)}${num(s.num, 15)}${num(s.days, 6)}${num(s.real, 15)}${num(s.capped, 13)}${num(s.ctr, 19)}`, CNSS_RECORD_LENGTH);
  out.push(recap('B05', s5));
  out.push(recap('B06', { n: s3.n + s5.n, num: s3.num + s5.num, days: s3.days + s5.days, real: s3.real + s5.real,
    capped: s3.capped + s5.capped, ctr: s3.ctr + s5.ctr }));
  return out.map((l) => `${l}\n`).join('');
}

/**
 * What the month's BDS would be: every refusal (named, with the person when there is one), the lines, the totals, and
 * the file itself when nothing is refused. The same function runs on the screen (what blocks) and on the server (the
 * download), from the same op answer (payroll.cnss_month).
 */
export function planBds(input: BdsInput): BdsPlan {
  const period = cnssPeriod(input.year, input.month);
  const refusals: BdsRefusal[] = [];
  const rows: BdsRow[] = [];
  const unmatched: BdsPlan['unmatched'] = { preetabli: [], employees: [] };
  const zero: BdsTotals = { b02: 0, b04: 0, days: 0, realCentimes: 0, cappedCentimes: 0, afReverseCentimes: 0 };
  const affiliate = cnssAffiliateOf(input.companyAffiliate);
  const answer = (content: string | null, fileName: string | null): BdsPlan => {
    const sum = (f: (r: BdsRow) => number) => rows.reduce((s, r) => s + f(r), 0);
    const totals: BdsTotals = {
      b02: rows.filter((r) => r.kind === 'preetabli').length, b04: rows.filter((r) => r.kind === 'entrant').length,
      days: sum((r) => r.days), realCentimes: sum((r) => r.realCentimes), cappedCentimes: sum((r) => r.cappedCentimes),
      afReverseCentimes: sum((r) => r.afReverseCentimes),
    };
    return { period, affiliate, refusals, rows, unmatched, totals: rows.length ? totals : zero, fileName, content };
  };

  if (!input.companyAffiliate) refusals.push({ code: 'company_cnss_missing' });
  if (input.openRuns > 0) refusals.push({ code: 'run_not_posted' });
  else if (input.postedRuns === 0) refusals.push({ code: 'no_posted_run' });
  if (!input.preetabli) {
    refusals.push({ code: 'preetabli_missing' });
    return answer(null, null);
  }
  const parsed = parsePreetabli(input.preetabli.lines.join('\n'));
  if (!parsed.ok) {
    refusals.push({ code: 'preetabli_invalid' });
    return answer(null, null);
  }
  const pre = parsed.value;
  if (pre.period !== period) refusals.push({ code: 'preetabli_other_month' });
  if (input.companyAffiliate && pre.affiliate !== affiliate) refusals.push({ code: 'preetabli_other_affiliate' });

  // Match by CNSS number (9 digits). Two employees on one number: refused, never guessed.
  const byNumber = new Map<string, BdsPersonInput>();
  for (const p of input.people) {
    const n = cnssInsuredOf(p.cnssNumber);
    if (n === null) continue;
    if (byNumber.has(n)) refusals.push({ code: 'employee_cnss_duplicate', name: p.name, number: n });
    else byNumber.set(n, p);
  }
  const monthEnd = lastDay(input.year, input.month);
  const declared = (p: BdsPersonInput) => p.payslips > 0 && p.subject;
  const checkPaid = (p: BdsPersonInput, number: string) => {
    const who = { name: p.name, number };
    if (p.days > CNSS_MAX_DAYS) refusals.push({ code: 'days_over_26', ...who });
    else if (p.days < 1 || p.realCentimes <= 0) refusals.push({ code: 'days_missing', ...who });
    if (p.cappedCentimes > p.realCentimes) refusals.push({ code: 'capped_over_real', ...who });
    if (input.ceilingCentimes !== null && p.cappedCentimes > input.ceilingCentimes) refusals.push({ code: 'capped_over_ceiling', ...who });
    // Portal error 1522: the capped salary is the real salary up to the month's ceiling, exactly.
    else if (input.ceilingCentimes !== null && p.cappedCentimes <= p.realCentimes
      && p.cappedCentimes !== Math.min(p.realCentimes, input.ceilingCentimes)) refusals.push({ code: 'capped_not_min', ...who });
  };
  // No ceiling for the month (no payroll.cnss_capped row): the capped salaries cannot be checked, never guessed.
  if (input.ceilingCentimes === null) refusals.push({ code: 'ceiling_missing' });

  const onPreetabli = new Set<string>();
  for (const a of pre.persons) {
    onPreetabli.add(a.number);
    const p = byNumber.get(a.number);
    if (!p) {
      unmatched.preetabli.push({ number: a.number, name: a.name });
      refusals.push({ code: 'preetabli_person_unknown', name: a.name, number: a.number });
      continue;
    }
    const base = { kind: 'preetabli' as const, number: a.number, name: a.name, employeeId: p.employeeId, afNetCentimes: a.afNet,
      afReverseCentimes: a.afNet };
    if (declared(p)) {
      checkPaid(p, a.number);
      rows.push({ ...base, situation: '', days: p.days, realCentimes: p.realCentimes, cappedCentimes: p.cappedCentimes });
    } else if (p.leftOn !== null && p.leftOn <= monthEnd) {
      rows.push({ ...base, situation: 'SO', days: 0, realCentimes: 0, cappedCentimes: 0 });
    } else {
      refusals.push({ code: 'preetabli_person_unpaid', name: a.name, number: a.number });
    }
  }
  const entrants: BdsRow[] = [];
  for (const p of input.people) {
    if (!declared(p)) continue;
    const n = cnssInsuredOf(p.cnssNumber);
    if (n !== null && onPreetabli.has(n)) continue;
    unmatched.employees.push({ employeeId: p.employeeId, name: p.name, cnssNumber: p.cnssNumber });
    if (p.cnssNumber === null || p.cnssNumber.trim() === '') {
      refusals.push({ code: 'employee_cnss_missing', name: p.name });
      continue;
    }
    if (n === null || !cnssInsuredValid(n)) {
      refusals.push({ code: 'employee_cnss_invalid', name: p.name, number: p.cnssNumber });
      continue;
    }
    const name = cnssNameOf(p.name);
    if (name === '') refusals.push({ code: 'entrant_name_invalid', name: p.name, number: n });
    checkPaid(p, n);
    entrants.push({ kind: 'entrant', number: n, name, employeeId: p.employeeId, situation: '', days: p.days, realCentimes: p.realCentimes,
      cappedCentimes: p.cappedCentimes, afNetCentimes: 0, afReverseCentimes: 0 });
  }
  entrants.sort((x, y) => (x.number < y.number ? -1 : x.number > y.number ? 1 : 0));
  rows.push(...entrants);

  // The file's totals must be the posted payslips' totals, as the database counted them on its own.
  const paid = rows.filter((r) => r.situation === '');
  const own = { days: 0, real: 0, capped: 0 };
  for (const r of paid) {
    own.days += r.days;
    own.real += r.realCentimes;
    own.capped += r.cappedCentimes;
  }
  if (refusals.length === 0 && (paid.length !== input.people.filter(declared).length || own.days !== input.posted.days
    || own.real !== input.posted.realCentimes || own.capped !== input.posted.cappedCentimes)) {
    refusals.push({ code: 'totals_mismatch' });
  }
  // The family allowances handed back are never sent by a silent default: the person confirms the amount.
  const afTotal = rows.reduce((s, r) => s + r.afReverseCentimes, 0);
  if (afTotal > 0 && input.afConfirmed !== true) refusals.push({ code: 'af_unconfirmed', amountCentimes: afTotal });
  if (refusals.length > 0) return answer(null, null);

  let content: string;
  try {
    content = render(pre, rows);
  } catch (e) {
    if (!(e instanceof CnssFieldError)) throw e;
    refusals.push({ code: 'field_overflow' });
    return answer(null, null);
  }
  const check = readBds(content);
  if (!check.ok || check.totals.days !== own.days || check.totals.realCentimes !== own.real || check.totals.cappedCentimes !== own.capped
    || check.totals.b02 !== pre.persons.length || check.totals.b04 !== entrants.length) {
    refusals.push({ code: 'totals_mismatch' });
    return answer(null, null);
  }
  return answer(content, bdsFileName(pre.affiliate, pre.period, input.preetabli.fileName));
}

/**
 * DS_<affiliate>_<period>.txt with the period token written as in the préétabli's own name (AFFEBDS_<affiliate>_<token>):
 * the cahier (p.15) writes MMAAAA, the records AAAAMM; whichever order the CNSS used for its file is used back. Any
 * other name: AAAAMM.
 */
export function bdsFileName(affiliate: string, period: string, preetabliName: string): string {
  const mmaaaa = `${period.slice(4)}${period.slice(0, 4)}`;
  const token = /AFFEBDS_[0-9]{7}_([0-9]{6})/i.exec(preetabliName)?.[1];
  return `DS_${affiliate}_${token === mmaaaa ? mmaaaa : period}.txt`;
}

// ---- reading a BDS back (the round trip, and the last check before a download) -----------------------------------

export type BdsRead = { ok: true; totals: BdsTotals } | { ok: false; reason: string; line: number | null };

/**
 * Reads a BDS file and checks it as the portal would on structure and totals (spec §3.1, §3.2): every record 260
 * characters plus LF, B00 B01 B02* B03 B04+ B05 B06 in that order, details ascending by number, each horizontal
 * control sum, B03 / B05 the sums of their lines, B06 = B03 + B05.
 */
export function readBds(content: string): BdsRead {
  const bad = (reason: string, line: number | null): BdsRead => ({ ok: false, reason, line });
  if (!content.endsWith('\n')) return bad('no_final_lf', null);
  if (content.includes('\r')) return bad('cr', null);
  const lines = content.slice(0, -1).split('\n');
  for (let i = 0; i < lines.length; i++) if (lines[i]!.length !== CNSS_RECORD_LENGTH) return bad('length', i + 1);
  const types = lines.map((l) => l.slice(0, 3));
  const order = ['B00', 'B01', 'B02', 'B03', 'B04', 'B05', 'B06'];
  for (let i = 1; i < types.length; i++) if (order.indexOf(types[i]!) < order.indexOf(types[i - 1]!)) return bad('order', i + 1);
  if (!order.every((t) => types.includes(t))) return bad('missing_type', null);
  for (const t of ['B00', 'B01', 'B03', 'B05', 'B06']) if (types.filter((x) => x === t).length !== 1) return bad('count', null);
  const n = (l: string, p: number, len: number) => BigInt(field(l, p, len));
  const at = (t: string) => lines.findIndex((l) => l.startsWith(t));
  const b02 = lines.filter((l) => l.startsWith('B02'));
  const b04 = lines.filter((l) => l.startsWith('B04'));
  const rank: Record<string, bigint> = { '  ': 0n, SO: 1n, DE: 2n, IT: 3n, IL: 4n, AT: 5n, CS: 6n, MS: 7n, MP: 8n };
  const s3 = { n: 0n, ch: 0n, pay: 0n, ded: 0n, net: 0n, num: 0n, rev: 0n, days: 0n, real: 0n, capped: 0n, ctr: 0n };
  let prev = '';
  for (const l of b02) {
    const r = rank[field(l, 136, 2)];
    if (r === undefined) return bad('situation', at('B02') + 1);
    if (field(l, 17, 9) <= prev) return bad('detail_order', null);
    prev = field(l, 17, 9);
    const days = n(l, 112, 2);
    if (days > BigInt(CNSS_MAX_DAYS)) return bad('days', null);
    const ctr = n(l, 17, 9) + n(l, 106, 6) + days + n(l, 114, 13) + n(l, 127, 9) + r;
    if (ctr !== n(l, 138, 19)) return bad('b02_ctr', null);
    s3.n += 1n; s3.ch += n(l, 86, 2); s3.pay += n(l, 88, 6); s3.ded += n(l, 94, 6); s3.net += n(l, 100, 6); s3.num += n(l, 17, 9);
    s3.rev += n(l, 106, 6); s3.days += days; s3.real += n(l, 114, 13); s3.capped += n(l, 127, 9); s3.ctr += ctr;
  }
  const l3 = lines[at('B03')]!;
  const want3 = [s3.n, s3.ch, s3.pay, s3.ded, s3.net, s3.num, s3.rev, s3.days, s3.real, s3.capped, s3.ctr];
  const got3 = ([[17, 6], [23, 6], [29, 12], [41, 12], [53, 12], [65, 15], [80, 12], [92, 6], [98, 15], [113, 13], [126, 19]] as const)
    .map(([p, len]) => n(l3, p, len));
  if (got3.some((v, i) => v !== want3[i])) return bad('b03', at('B03') + 1);
  const s5 = { n: 0n, num: 0n, days: 0n, real: 0n, capped: 0n, ctr: 0n };
  const placeholder = b04.length === 1 && field(b04[0]!, 17, 9) === ' '.repeat(9);
  prev = '';
  if (!placeholder) {
    for (const l of b04) {
      const num = field(l, 17, 9);
      if (!DIGITS.test(num) || num <= prev) return bad('b04_number', null);
      prev = num;
      const days = n(l, 94, 2);
      if (days < 1n || days > BigInt(CNSS_MAX_DAYS)) return bad('days', null);
      const ctr = BigInt(num) + days + n(l, 96, 13) + n(l, 109, 9);
      if (ctr !== n(l, 118, 19)) return bad('b04_ctr', null);
      s5.n += 1n; s5.num += BigInt(num); s5.days += days; s5.real += n(l, 96, 13); s5.capped += n(l, 109, 9); s5.ctr += ctr;
    }
  }
  const recap = (l: string) => ([[17, 6], [23, 15], [38, 6], [44, 15], [59, 13], [72, 19]] as const).map(([p, len]) => n(l, p, len));
  const want5 = [s5.n, s5.num, s5.days, s5.real, s5.capped, s5.ctr];
  if (recap(lines[at('B05')]!).some((v, i) => v !== want5[i])) return bad('b05', at('B05') + 1);
  const want6 = [s3.n + s5.n, s3.num + s5.num, s3.days + s5.days, s3.real + s5.real, s3.capped + s5.capped, s3.ctr + s5.ctr];
  if (recap(lines[at('B06')]!).some((v, i) => v !== want6[i])) return bad('b06', at('B06') + 1);
  const aff = field(lines[1]!, 4, 7);
  const per = field(lines[1]!, 11, 6);
  for (let i = 2; i < lines.length; i++) {
    if (field(lines[i]!, 4, 7) !== aff || field(lines[i]!, 11, 6) !== per) return bad('header', i + 1);
  }
  return {
    ok: true,
    totals: {
      b02: Number(s3.n), b04: Number(s5.n), days: Number(s3.days + s5.days), realCentimes: Number(s3.real + s5.real),
      cappedCentimes: Number(s3.capped + s5.capped), afReverseCentimes: Number(s3.rev),
    },
  };
}
