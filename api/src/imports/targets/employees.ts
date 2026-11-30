// T5 "Employés et journaliers" (plan 2026-11-19 §3 T5, D6; 0198 "photo à prendre") -> workers.save
// (employees.edit). Pure except lookups(), which reads workers.list (employees.view) as the caller.
//
// Each new person gets the company's neutral silhouette: facePhotoPath 'placeholder:face' (0198,
// contract PHOTO_PLACEHOLDER_FACE; create only, never a login face, listed by employees.missing_photo
// until a real face is saved). A CIN / CNSS opens the Checker's identity check in the database, as
// the form.
//   Nom*        -> displayName (the op owns the 80 limit: invalid_input, as the form)
//   Matricule   key only (no column in the database): makes two people of the same name importable
//   Type        permanent / journalier / tâcheron; empty = the option workerKind (the list the button
//               was pressed in), else permanent
//   CIN         personal: 4-20 letters / digits after spaces, dots, dashes, slashes (upper-cased, as the
//               server). Never in a key in clear (personalKey: sha256 salted with the company), never in
//               an issue's params (the engine masks params too: second lock)
//   N° CNSS     personal, as typed (the op checks it)
//   Date d'embauche, Base de paie (wages.edit), Taux journalier (wages.edit, MAD -> centimes),
//   Coût horaire (wages.edit, see below)
// Key: mat:<matricule> (hashed with personalKey when it looks like a CIN: many firms use the CIN as
// matricule), else cin:<sha256>, else name:<folded name>. In the file: the same key twice ->
// duplicate_in_file; the same name twice with neither matricule nor CIN -> add_matricule ("ajoutez
// un matricule"). In the ERP: same CIN -> exists; a line with only a name and exactly one person of
// that name -> exists; several -> ambiguous_match.
// Coût horaire (wages.edit, MAD -> centimes): a second step employees.set_wage, chained on the new
// employee's id (workers.save's output), in the same savepoint: refused -> the whole line undone.
import { cellText, EMPLOYEES_IMPORT_META, parseDate, parseMoney, WorkerKind, z, type ImportCell } from '@erp/contract';
import { personalKey } from '../jobs.js';
import { foldName } from './partners.js';
import type { FieldCells, ImportIssue, ImportStep, ImportTarget, LookupContext, ParsedLine } from './types.js';

/** 0198: the silhouette on create (contract PHOTO_PLACEHOLDER_FACE). */
export const SILHOUETTE = 'placeholder:face';

type Kind = z.infer<typeof WorkerKind>;
type Basis = 'mois' | 'jour' | 'heure' | 'tache';

export interface EmployeeRecord {
  displayName: string;
  matricule: string | null;
  workerKind: Kind;
  trade: string | null;
  idNumber: string | null;
  cnssNumber: string | null;
  hiredOn: string | null;
  payBasis: Basis | null;
  dayRateCentimes: number | null;
  hourlyCostCentimes: number | null;
}

export interface EmployeeLookups {
  companyId: string;
  /** normalised CIN -> id */
  byCin: ReadonlyMap<string, string>;
  /** folded name -> ids */
  byName: ReadonlyMap<string, readonly string[]>;
}

const EmployeeOptions = z.strictObject({ workerKind: WorkerKind.optional() });
type EmployeeOptions = z.infer<typeof EmployeeOptions>;

const meta = EMPLOYEES_IMPORT_META;
const L = (key: string): string => meta.fields.find((f) => f.key === key)?.labelFr ?? key;
const text = (v: ImportCell | undefined): string | null => (v === undefined ? null : cellText(v));

/** A CIN as the server stores it: spaces, dots, dashes, slashes dropped, letters upper-cased. */
export const normCin = (s: string): string => s.replace(/[\s.\-/  ]/g, '').toUpperCase();
const CIN_OK = /^[A-Z0-9]{4,20}$/;
/** A CIN-shaped value (1-2 letters, 5-8 digits, after spaces / dashes): many firms use the CIN as matricule. */
const CIN_SHAPE = /^[A-Za-z]{1,2}\d{5,8}$/;

/** The replay key of a matricule: in clear, unless it looks like a CIN (then hashed, never stored in clear). */
export function matriculeKey(companyId: string, matricule: string): string {
  const m = matricule.replace(/[\s\-  ]/g, '').toUpperCase();
  return CIN_SHAPE.test(m) ? personalKey(companyId, 'mat', m) : `mat:${matricule.replace(/\s+/g, '').toUpperCase()}`;
}

const KIND_WORDS: Readonly<Record<string, Kind>> = {
  permanent: 'permanent',
  permanents: 'permanent',
  permanente: 'permanent',
  cdi: 'permanent',
  mensuel: 'permanent',
  salarie: 'permanent',
  رسمي: 'permanent',
  journalier: 'journalier',
  journaliere: 'journalier',
  journaliers: 'journalier',
  jour: 'journalier',
  occasionnel: 'journalier',
  مياوم: 'journalier',
  tacheron: 'tacheron',
  tacherons: 'tacheron',
  tache: 'tacheron',
  'a la tache': 'tacheron',
};
const BASIS_WORDS: Readonly<Record<string, Basis>> = {
  mois: 'mois',
  mensuel: 'mois',
  'au mois': 'mois',
  jour: 'jour',
  journalier: 'jour',
  'a la journee': 'jour',
  journee: 'jour',
  heure: 'heure',
  horaire: 'heure',
  "a l'heure": 'heure',
  tache: 'tache',
  'a la tache': 'tache',
};

function parseRow(cells: FieldCells, lookups: EmployeeLookups, options: EmployeeOptions): ParsedLine<EmployeeRecord> {
  const refuse = (issue: ImportIssue): ParsedLine<EmployeeRecord> => ({ ok: false, issues: [issue] });

  const displayName = text(cells.displayName);
  if (displayName === null) return refuse({ code: 'required_missing', params: { field: L('displayName') } });

  // Reject here: names and matricules become lookup keys capped by imports.refs_find (one bad row must not crash the chunk).
  if (displayName.length > 80) return refuse({ code: 'invalid_input', params: { field: L('displayName'), length: displayName.length, max: 80 } });
  const matRaw = text(cells.matricule);
  if (matRaw !== null && matRaw.length > 40) return refuse({ code: 'invalid_input', params: { field: L('matricule'), length: matRaw.length, max: 40 } });
  const matricule = matRaw === null ? null : matRaw.replace(/\s+/g, '').toUpperCase();

  let workerKind: Kind = options.workerKind ?? 'permanent';
  const kindText = text(cells.workerKind);
  if (kindText !== null) {
    const k = KIND_WORDS[foldName(kindText)];
    if (!k) return refuse({ code: 'invalid_value', params: { field: L('workerKind'), reason: 'permanent, journalier ou tâcheron' } });
    workerKind = k;
  }

  // CIN: the value never goes into a message
  let idNumber: string | null = null;
  const cinText = text(cells.idNumber);
  if (cinText !== null) {
    const c = normCin(cinText);
    if (!CIN_OK.test(c)) return refuse({ code: 'invalid_value', params: { field: L('idNumber'), reason: '4 à 20 lettres ou chiffres' } });
    idNumber = c;
  }
  const cnssNumber = text(cells.cnssNumber);

  let hiredOn: string | null = null;
  if (text(cells.hiredOn) !== null) {
    const d = parseDate(cells.hiredOn ?? null);
    if (!d.ok) return refuse({ code: 'invalid_value', params: { field: L('hiredOn'), reason: 'JJ/MM/AAAA ou AAAA-MM-JJ' } });
    hiredOn = d.date;
  }

  let payBasis: Basis | null = null;
  const basisText = text(cells.payBasis);
  if (basisText !== null) {
    const b = BASIS_WORDS[foldName(basisText)];
    if (!b) return refuse({ code: 'invalid_value', params: { field: L('payBasis'), reason: 'mois, jour, heure ou tâche' } });
    payBasis = b;
  }

  let dayRateCentimes: number | null = null;
  if (text(cells.dayRateCentimes) !== null) {
    const m = parseMoney(cells.dayRateCentimes ?? null);
    if (!m.ok) return refuse({ code: 'invalid_value', params: { field: L('dayRateCentimes'), reason: m.reason } });
    dayRateCentimes = m.centimes;
  }

  let hourlyCostCentimes: number | null = null;
  if (text(cells.hourlyCostCentimes) !== null) {
    const m = parseMoney(cells.hourlyCostCentimes ?? null);
    if (!m.ok) return refuse({ code: 'invalid_value', params: { field: L('hourlyCostCentimes'), reason: m.reason } });
    hourlyCostCentimes = m.centimes;
  }

  const folded = foldName(displayName);
  if (matricule === null && idNumber === null) {
    const same = lookups.byName.get(folded) ?? [];
    if (same.length > 1) return refuse({ code: 'ambiguous_match', params: { count: same.length } });
  }
  const key = matricule !== null ? matriculeKey(lookups.companyId, matricule) : idNumber !== null ? personalKey(lookups.companyId, 'cin', idNumber) : `name:${folded}`;
  return {
    ok: true,
    record: { displayName, matricule, workerKind, trade: text(cells.trade), idNumber, cnssNumber, hiredOn, payBasis, dayRateCentimes, hourlyCostCentimes },
    key,
  };
}

export const employeesTarget: ImportTarget<EmployeeRecord, EmployeeLookups, EmployeeOptions> = {
  meta,
  entity: 'employee',
  options: EmployeeOptions,

  async lookups(ctx: LookupContext): Promise<EmployeeLookups> {
    const byCin = new Map<string, string>();
    const byName = new Map<string, string[]>();
    // without employees.view nobody is visible: every line goes to the op (forbidden_role, as the form)
    if (ctx.permissions.has('employees.view')) {
      const rows = await ctx.read<{ id: string; displayName: string; idNumber: string | null }[]>('workers.list', {});
      for (const r of rows) {
        if (r.idNumber) byCin.set(normCin(r.idNumber), r.id);
        const k = foldName(r.displayName);
        byName.set(k, [...(byName.get(k) ?? []), r.id]);
      }
    }
    return { companyId: ctx.companyId, byCin, byName };
  },

  parseRow,

  fileChecks(lines) {
    const first = new Map<string, number>();
    const firstCin = new Map<string, number>();
    const out: { line: number; issue: ImportIssue }[] = [];
    for (const l of lines) {
      const r = l.record;
      const seen = first.get(l.key);
      // the same CIN under two matricules: the database would refuse the second (duplicate_id_number)
      const seenCin = r.idNumber !== null ? firstCin.get(r.idNumber) : undefined;
      if (seen === undefined) first.set(l.key, l.line);
      if (r.idNumber !== null && seenCin === undefined) firstCin.set(r.idNumber, l.line);
      if (seen !== undefined) {
        const issue: ImportIssue =
          r.matricule !== null
            ? { code: 'duplicate_in_file', params: { field: L('matricule'), firstLine: seen } }
            : r.idNumber !== null
              ? { code: 'duplicate_in_file', params: { field: L('idNumber'), firstLine: seen } }
              : { code: 'add_matricule', params: { field: L('displayName'), firstLine: seen } };
        out.push({ line: l.line, issue });
      } else if (seenCin !== undefined) {
        out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: L('idNumber'), firstLine: seenCin } } });
      }
    }
    return out;
  },

  existing(record, lookups) {
    if (record.idNumber !== null) return lookups.byCin.get(record.idNumber) ?? null;
    if (record.matricule !== null) return null;
    const same = lookups.byName.get(foldName(record.displayName)) ?? [];
    return same.length === 1 ? same[0]! : null;
  },

  steps(record) {
    const input: Record<string, unknown> = { id: null, displayName: record.displayName, facePhotoPath: SILHOUETTE, workerKind: record.workerKind };
    for (const k of ['trade', 'idNumber', 'cnssNumber', 'hiredOn', 'payBasis', 'dayRateCentimes'] as const) {
      if (record[k] !== null) input[k] = record[k];
    }
    const steps: ImportStep[] = [{ op: 'workers.save', input }];
    const hourly = record.hourlyCostCentimes;
    if (hourly !== null) {
      steps.push({ op: 'employees.set_wage', input: (prev: readonly unknown[]) => ({ employeeId: (prev[0] as { id: string }).id, hourlyCostCentimes: hourly }) });
    }
    return steps;
  },
};
