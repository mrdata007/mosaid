// Reprise des cumuls (1177-1179): the pure parts of the screen. The form's text fields -> the figures the server checks
// again (contract openingYtdProblem), the CSV template and its reading (one line per person, the same columns as the
// form), the person a CSV line names (CIN or CNSS number), and the refusals in this screen's words.
import { moroccoDay, OPENING_CSV_COLUMNS, openingYtdProblem, type OpeningYtdFigures, type OpeningYtdPerson } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { moneyInput, parseMoney, normalizeNumberText } from '../../views/form/parse';

/** The form's fields, in its order (amounts in dirhams as typed; months and days as whole numbers). */
export const OPENING_FIELDS = ['monthsPaid', 'grossCentimes', 'grossTaxableCentimes', 'fraisProCentimes', 'netTaxableCentimes', 'irCentimes',
  'daysDeclared', 'familyDeductedCentimes', 'exemptTransport', 'exemptPanier', 'exemptRepresentation', 'exemptOther', 'cnssEmployeeCentimes',
  'amoEmployeeCentimes', 'cimrEmployeeCentimes', 'insuranceEmployeeCentimes'] as const;
export type OpeningField = (typeof OPENING_FIELDS)[number];
export type OpeningForm = Record<OpeningField, string>;
const COUNTS: readonly OpeningField[] = ['monthsPaid', 'daysDeclared'];
/** Optional: empty means 0 (exempt amounts, CIMR, insurance, family reductions). */
const OPTIONAL: readonly OpeningField[] = ['familyDeductedCentimes', 'exemptTransport', 'exemptPanier', 'exemptRepresentation', 'exemptOther',
  'cimrEmployeeCentimes', 'insuranceEmployeeCentimes'];

export const emptyOpeningForm = (): OpeningForm => Object.fromEntries(OPENING_FIELDS.map((f) => [f, ''])) as OpeningForm;

/** A stored row back into the form (a correction starts from the current version). */
export function formOfRow(o: NonNullable<OpeningYtdPerson['opening']>): OpeningForm {
  const m = (c: number) => moneyInput(c);
  return {
    monthsPaid: String(o.monthsPaid), grossCentimes: m(o.grossCentimes), grossTaxableCentimes: m(o.grossTaxableCentimes),
    fraisProCentimes: m(o.fraisProCentimes), netTaxableCentimes: m(o.netTaxableCentimes), irCentimes: m(o.irCentimes),
    daysDeclared: String(o.daysDeclared), familyDeductedCentimes: m(o.familyDeductedCentimes),
    exemptTransport: o.exempt.transport ? m(o.exempt.transport) : '', exemptPanier: o.exempt.panier ? m(o.exempt.panier) : '',
    exemptRepresentation: o.exempt.representation ? m(o.exempt.representation) : '', exemptOther: o.exempt.other ? m(o.exempt.other) : '',
    cnssEmployeeCentimes: m(o.cnssEmployeeCentimes), amoEmployeeCentimes: m(o.amoEmployeeCentimes), cimrEmployeeCentimes: m(o.cimrEmployeeCentimes),
    insuranceEmployeeCentimes: m(o.insuranceEmployeeCentimes),
  };
}

export type FiguresResult =
  | { ok: true; figures: OpeningYtdFigures }
  | { ok: false; bad: OpeningField[]; problem: ReturnType<typeof openingYtdProblem> };

/** The form -> the figures, or the fields that are wrong and the first rule broken (same rules as the server). */
export function figuresOf(form: OpeningForm): FiguresResult {
  const bad: OpeningField[] = [];
  const v = {} as Record<OpeningField, number>;
  for (const f of OPENING_FIELDS) {
    const raw = form[f].trim();
    // money goes to parseMoney as typed: it reads the Arabic decimal mark itself (a pre-normalised "." + 3 digits would be a thousands mark)
    const text = COUNTS.includes(f) ? normalizeNumberText(raw) : raw;
    if (text === '' && OPTIONAL.includes(f)) {
      v[f] = 0;
      continue;
    }
    const n = COUNTS.includes(f) ? (/^\d{1,3}$/.test(text) ? Number(text) : null) : parseMoney(text);
    if (n === null || n < 0 || n > 100_000_000_000) bad.push(f);
    else v[f] = n;
  }
  if (!bad.includes('monthsPaid') && (v.monthsPaid < 1 || v.monthsPaid > 11)) bad.push('monthsPaid');
  if (!bad.includes('daysDeclared') && v.daysDeclared > 286) bad.push('daysDeclared');
  if (bad.length > 0) return { ok: false, bad, problem: null };
  const exempt: OpeningYtdFigures['exempt'] = {};
  if (v.exemptTransport) exempt.transport = v.exemptTransport;
  if (v.exemptPanier) exempt.panier = v.exemptPanier;
  if (v.exemptRepresentation) exempt.representation = v.exemptRepresentation;
  if (v.exemptOther) exempt.other = v.exemptOther;
  const figures: OpeningYtdFigures = {
    monthsPaid: v.monthsPaid, grossCentimes: v.grossCentimes, grossTaxableCentimes: v.grossTaxableCentimes, fraisProCentimes: v.fraisProCentimes,
    netTaxableCentimes: v.netTaxableCentimes, irCentimes: v.irCentimes, daysDeclared: v.daysDeclared, familyDeductedCentimes: v.familyDeductedCentimes,
    exempt, cnssEmployeeCentimes: v.cnssEmployeeCentimes, amoEmployeeCentimes: v.amoEmployeeCentimes, cimrEmployeeCentimes: v.cimrEmployeeCentimes,
    insuranceEmployeeCentimes: v.insuranceEmployeeCentimes,
  };
  const problem = openingYtdProblem(figures);
  return problem ? { ok: false, bad: [], problem } : { ok: true, figures };
}

/** The CSV column of each form field (after cin_ou_cnss and nom). */
const CSV_FIELD: Record<(typeof OPENING_CSV_COLUMNS)[number], OpeningField | null> = {
  cin_ou_cnss: null, nom: null, mois: 'monthsPaid', brut: 'grossCentimes', brut_imposable: 'grossTaxableCentimes', frais_pro: 'fraisProCentimes',
  net_imposable: 'netTaxableCentimes', ir: 'irCentimes', jours_cnss: 'daysDeclared', reductions_famille: 'familyDeductedCentimes',
  exo_transport: 'exemptTransport', exo_panier: 'exemptPanier', exo_representation: 'exemptRepresentation', exo_autres: 'exemptOther',
  cnss: 'cnssEmployeeCentimes', amo: 'amoEmployeeCentimes', cimr: 'cimrEmployeeCentimes', assurance: 'insuranceEmployeeCentimes',
};

/** The template: the header, then one line per person still to enter (identified by CIN, else CNSS number). Separator ";". */
export function csvTemplate(people: readonly OpeningYtdPerson[]): string {
  const lines = [OPENING_CSV_COLUMNS.join(';')];
  for (const p of people) {
    if (p.locked || p.state !== 'missing') continue;
    const who = p.idNumber ?? p.cnssNumber ?? '';
    lines.push([who, p.displayName.replace(/[;\r\n"]/g, ' '), ...Array(OPENING_CSV_COLUMNS.length - 2).fill('')].join(';'));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export type CsvLine =
  | { line: number; ok: true; employeeId: string; name: string; figures: OpeningYtdFigures }
  | { line: number; ok: false; who: string; error: 'unknown_person' | 'locked' | 'columns' | 'figures' | 'duplicate'; problem?: string };

const norm = (s: string) => s.replace(/[\s.-]/g, '').toUpperCase();

/** Reads the CSV (";" or "," between columns when the amounts use the other, a header line first). Each line is either
 *  a person and figures ready to send, or the reason it is refused. */
export function readOpeningCsv(text: string, people: readonly OpeningYtdPerson[]): { header: boolean; lines: CsvLine[] } {
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (rows.length === 0) return { header: false, lines: [] };
  const sep = rows[0]!.includes(';') ? ';' : ',';
  const head = rows[0]!.split(sep).map((h) => h.trim().toLowerCase());
  const header = OPENING_CSV_COLUMNS.every((c, i) => head[i] === c);
  if (!header) return { header: false, lines: [] };
  const seen = new Set<string>();
  const lines: CsvLine[] = [];
  rows.slice(1).forEach((raw, i) => {
    const line = i + 2;
    const cells = raw.split(sep).map((c) => c.trim());
    const who = cells[0] ?? '';
    if (cells.length !== OPENING_CSV_COLUMNS.length) return lines.push({ line, ok: false, who, error: 'columns' });
    const key = norm(who);
    const p = key === '' ? undefined : people.find((x) => (x.idNumber && norm(x.idNumber) === key) || (x.cnssNumber && norm(x.cnssNumber) === key));
    if (!p) return lines.push({ line, ok: false, who, error: 'unknown_person' });
    if (p.locked) return lines.push({ line, ok: false, who, error: 'locked' });
    if (seen.has(p.employeeId)) return lines.push({ line, ok: false, who, error: 'duplicate' });
    seen.add(p.employeeId);
    const form = emptyOpeningForm();
    OPENING_CSV_COLUMNS.forEach((c, k) => {
      const f = CSV_FIELD[c];
      if (f) form[f] = cells[k] ?? '';
    });
    const r = figuresOf(form);
    if (!r.ok) return lines.push({ line, ok: false, who, error: 'figures', problem: r.problem ?? r.bad.join(', ') });
    lines.push({ line, ok: true, employeeId: p.employeeId, name: p.displayName, figures: r.figures });
  });
  return { header, lines };
}

/** The refusals this screen says in its own words; anything else is the app's general sentence. */
export const OPENING_REFUSALS = ['opening_ytd_locked', 'opening_ytd_exempt_over', 'invalid_input', 'not_found', 'forbidden_role', 'value_changed'] as const;
export type OpeningRefusal = (typeof OPENING_REFUSALS)[number] | 'network' | 'other';
export function openingRefusalOf(e: unknown): OpeningRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  return (OPENING_REFUSALS as readonly string[]).includes(e.code) ? (e.code as OpeningRefusal) : 'other';
}

/** The year the screen shows: ?y=YYYY, else this year in Morocco. */
export function openingYearOf(param: string | null, today = new Date()): number {
  const n = param && /^\d{4}$/.test(param) ? Number(param) : NaN;
  return n >= 2000 && n <= 2100 ? n : Number(moroccoDay(today).slice(0, 4));
}
