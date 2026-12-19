// Employés: the pure rules of the screens (no React). The data is the "Chantier" group of an employee
// (workers.list / workers.save, C2a): name, face, trade, kind (permanent / journalier / tâcheron), dates, CIN and
// CNSS (each change opens the Checker's identity check) and, behind their own door, the pay basis and day rate
// (wages.view to read: the server sends null without it; wages.edit to change: sending the key at all needs it).
// The ID card photo is never shown here: only the server's identity status.
import { WORKER_TRADES, type OpInput, type OpOutput, type workersList, type workersSave } from '@erp/contract';
import { moneyInput, parseMoney, normalizeDigits } from '../../views/form/parse';
import { tradeLabel } from '../../i18n/trade-label';
import type { ListQueryLike } from '../../views/search/model';
import { localPage, type LocalPage } from '../../views/list/types';

export type Worker = OpOutput<typeof workersList>[number];
export type WorkerSaveInput = OpInput<typeof workersSave>;
/** The record of the form: the row plus whether the reader may change wages (read once in useRecord). */
export type Employee = Worker & { wagesEdit: boolean };

export const WORKER_KINDS = ['permanent', 'journalier', 'tacheron'] as const;
export const PAY_BASES = ['mois', 'jour', 'heure', 'tache'] as const;
export { WORKER_TRADES };

export interface EmployeeDraft {
  displayName: string;
  trade: string;
  workerKind: string;
  hiredOn: string | null;
  leftOn: string | null;
  idNumber: string;
  cnssNumber: string;
  payBasis: string | null;
  /** The day rate as typed ("250,00"); '' = none. */
  dayRate: string;
}

export function toDraft(w: Worker | null): EmployeeDraft {
  return {
    displayName: w?.displayName ?? '',
    trade: w?.trade ?? '',
    workerKind: w?.workerKind ?? 'journalier',
    hiredOn: w?.hiredOn ?? null,
    leftOn: w?.leftOn ?? null,
    idNumber: w?.idNumber ?? '',
    cnssNumber: w?.cnssNumber ?? '',
    payBasis: w?.payBasis ?? null,
    dayRate: w?.dayRateCentimes === null || w?.dayRateCentimes === undefined ? '' : moneyInput(w.dayRateCentimes),
  };
}

const blankToNull = (s: string) => (s.trim() === '' ? null : normalizeDigits(s.trim()));

/** Field errors before saving (keys of views:form.*). */
export function validateDraft(d: EmployeeDraft): Record<string, 'required' | 'invalidNumber' | 'invalidAmount'> {
  const e: Record<string, 'required' | 'invalidNumber' | 'invalidAmount'> = {};
  if (!d.displayName.trim()) e.displayName = 'required';
  if (!(WORKER_KINDS as readonly string[]).includes(d.workerKind)) e.workerKind = 'required';
  // CIN / CNSS: 4 to 30 letters or digits once the separators are dropped (the server drops them too)
  for (const f of ['idNumber', 'cnssNumber'] as const) {
    const v = normalizeDigits(d[f].trim());
    if (v && !/^[A-Za-z0-9 ./-]{4,30}$/.test(v)) e[f] = 'invalidNumber';
  }
  if (d.dayRate.trim() && parseMoney(d.dayRate) === null) e.dayRate = 'invalidAmount';
  return e;
}

/**
 * workers.save for an existing employee: only the keys that changed (absent = unchanged). The pay keys are
 * sent only by someone holding wages.edit, and only when they changed: sending them at all needs the right.
 * Null when nothing changed.
 */
export function workerUpdateInput(d: EmployeeDraft, rec: Employee): WorkerSaveInput | null {
  const out: WorkerSaveInput = { id: rec.id };
  const name = d.displayName.trim();
  if (name !== rec.displayName) out.displayName = name;
  if (d.trade.trim() !== rec.trade) out.trade = d.trade.trim();
  if (d.workerKind !== rec.workerKind) out.workerKind = d.workerKind as Worker['workerKind'];
  if (d.hiredOn !== rec.hiredOn) out.hiredOn = d.hiredOn;
  if (d.leftOn !== rec.leftOn) out.leftOn = d.leftOn;
  if (blankToNull(d.idNumber) !== rec.idNumber) out.idNumber = blankToNull(d.idNumber);
  if (blankToNull(d.cnssNumber) !== rec.cnssNumber) out.cnssNumber = blankToNull(d.cnssNumber);
  if (rec.wagesEdit) {
    if (d.payBasis !== rec.payBasis) out.payBasis = d.payBasis as Worker['payBasis'];
    const rate = d.dayRate.trim() === '' ? null : parseMoney(d.dayRate);
    if (rate !== rec.dayRateCentimes) out.dayRateCentimes = rate;
  }
  return Object.keys(out).length > 1 ? out : null;
}

/** A CIN or CNSS change goes to the Checker (the server opens the identity check). */
export function touchesIdentity(input: WorkerSaveInput | null): boolean {
  return input !== null && ('idNumber' in input || 'cnssNumber' in input);
}

/** workers.save for a new employee (face uploaded first: facePhotoPath required by the server). */
export function workerCreateInput(d: { displayName: string; trade: string; workerKind: string; facePhotoPath: string }): WorkerSaveInput {
  return { id: null, displayName: d.displayName.trim(), trade: d.trade.trim(), workerKind: d.workerKind as Worker['workerKind'], facePhotoPath: d.facePhotoPath };
}

/** 0198 "photo à prendre": the face is still the company's neutral silhouette (made by an import). */
export const isPhotoMissing = (w: Pick<Worker, 'photoMissing'>): boolean => w.photoMissing === true;

/** The list's filters (OR inside a group, AND across groups); archived employees only with "Archivé". */
export function filterWorkers(all: readonly Worker[], filters: readonly string[]): Worker[] {
  const kinds = filters.filter((f) => (WORKER_KINDS as readonly string[]).includes(f));
  const archived = filters.includes('archived');
  const noCnss = filters.includes('no_cnss');
  const noPhoto = filters.includes('photo_missing');
  return all.filter(
    (w) =>
      (archived ? !w.active : w.active) &&
      (kinds.length === 0 || kinds.includes(w.workerKind)) &&
      (!noCnss || w.cnssState === 'a_immatriculer') &&
      (!noPhoto || isPhotoMissing(w)),
  );
}

/** workers.list answers the whole set: filters, search, sort and the page are cut here. */
export function workersPage(all: readonly Worker[], query: ListQueryLike): LocalPage<Worker> {
  return localPage(filterWorkers(all, query.filters), query, {
    search: { name: (w) => w.displayName, trade: (w) => `${w.trade} ${tradeLabel(w.trade)}`, site: (w) => w.siteName ?? '' },
    sort: { name: (w) => w.displayName, trade: (w) => tradeLabel(w.trade), site: (w) => w.siteName ?? '', hiredOn: (w) => w.hiredOn ?? '' },
  });
}

/** The Checker's state of the CIN / CNSS as a banner tone, or null when nothing is pending or refused. */
export function identityBanner(w: Pick<Worker, 'identityStatus'>): { tone: 'info' | 'danger' | 'success'; key: 'waiting' | 'rejected' | 'approved' } | null {
  if (w.identityStatus === 'waiting') return { tone: 'info', key: 'waiting' };
  if (w.identityStatus === 'rejected') return { tone: 'danger', key: 'rejected' };
  return null;
}

/**
 * The form's banner: a refused identity first (it needs fixing), then "photo à prendre", then an identity
 * waiting for the Checker. Keys of employes:*.
 */
export function employeeBanner(
  w: Pick<Worker, 'identityStatus' | 'photoMissing'>,
): { tone: 'info' | 'danger' | 'warning'; key: 'identity.waiting' | 'identity.rejected' | 'photo.banner' } | null {
  const b = identityBanner(w);
  if (b?.key === 'rejected') return { tone: 'danger', key: 'identity.rejected' };
  if (isPhotoMissing(w)) return { tone: 'warning', key: 'photo.banner' };
  return b ? { tone: 'info', key: 'identity.waiting' } : null;
}
