// The Checker's list (plan 4b Block 4 L5; design: a literate person confirms the text and legal fields that
// users who may not read have typed). Pure helpers: the two reads with an open subject type, the list
// filters, the age of a request, the ICE check, the decide refusals and the session history.
//
// Subject types grow with the server (MP1 adds tender_bid / guarantee / company_qualification): the contract's
// enum would turn the WHOLE list into bad_answer on a database that already holds one. The two reads below are
// the contract's own ops (same name, same input) with subjectType opened to any text, so one unknown row shows
// as "Type non pris en charge" and the others still work. checks.decide is the contract's op unchanged.
//
// Event ids: checks.decide carries no clientEventId (0024 decide_text_check): the decision itself is the
// write's key (one check, one decision). By the rule of Comptabilité money.tsx: after an answer whose outcome is
// unknown (network, 5xx) the SAME decision goes again; already_decided means it was written (by this click or
// another person): the check is read again and shown as decided, never sent twice with another choice.
// MP1b: for tender_bid / guarantee / company_qualification the decision carries expectedRev (the check's
// subjectRev); 409 stale = the dossier moved since the page read it: nothing written, locked like money.tsx's
// invalid_event (no "Réessayer"; reload and look again).
import { checksGet, checksWaiting, defineOp, z, type OpOutput } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { recordPath } from '../record-links';

/** checks.waiting with subjectType open (any text). */
export const checksWaitingAny = defineOp({
  name: checksWaiting.name,
  input: checksWaiting.input,
  output: z.array(checksWaiting.output.element.extend({ subjectType: z.string() })),
});

/** checks.get with subjectType open (any text). */
export const checksGetAny = defineOp({
  name: checksGet.name,
  input: checksGet.input,
  output: checksGet.output.unwrap().extend({ subjectType: z.string() }).nullable(),
});

export type WaitingRow = OpOutput<typeof checksWaitingAny>[number];
export type CheckDetail = NonNullable<OpOutput<typeof checksGetAny>>;

/** The subjects this screen knows how to show (contract partners.ts, 0075, 0080; 0068 / 0100: the three Marchés subjects). */
export const KNOWN_SUBJECTS = [
  'supplier_invoice',
  'worker_identity',
  'customer',
  'supplier',
  'invoice',
  'company_legal',
  'tender_bid',
  'guarantee',
  'company_qualification',
  // MP3 (0130 / 0132): the contract's terms, the buyer's approved décompte
  'contract_terms',
  'decompte_approved',
] as const;
export type KnownSubject = (typeof KNOWN_SUBJECTS)[number];
export type Subject = KnownSubject | 'unknown';

export function subjectOf(type: string): Subject {
  return (KNOWN_SUBJECTS as readonly string[]).includes(type) ? (type as KnownSubject) : 'unknown';
}

/**
 * Where the record behind a check opens (pure, L11): the bill, customer, supplier or invoice (documents recordPath),
 * the tender or the caution (Marchés), the worker's employee card; null for a subject with no record screen
 * (company_legal, company_qualification, unknown). The page draws it only when the person may open it.
 */
export function subjectPath(type: string, id: string): string | null {
  const s = subjectOf(type);
  if (s === 'supplier_invoice' || s === 'customer' || s === 'supplier' || s === 'invoice') return recordPath(s, id);
  if (s === 'tender_bid') return `/a/marches/appels-offres/${encodeURIComponent(id)}`;
  if (s === 'guarantee') return `/a/marches/cautions/${encodeURIComponent(id)}`;
  if (s === 'worker_identity') return `/a/employes/employes/${encodeURIComponent(id)}`;
  if (s === 'contract_terms') return `/a/marches/contrats/${encodeURIComponent(id)}`;
  if (s === 'decompte_approved') return `/a/marches/decomptes/${encodeURIComponent(id)}`;
  return null;
}

/** Subjects whose content this screen can read, so the Checker may decide them (company_legal: no read op yet). */
export function decidable(type: string): boolean {
  const s = subjectOf(type);
  return s !== 'unknown' && s !== 'company_legal';
}

/**
 * Marchés subjects (W10b): the server keeps what was asked as a snapshot it does not send; checks.get gives the
 * revision asked (subjectRev) and tenders.get / guarantees.get the current one (bidRev / rev). A different revision =
 * the bid or the caution changed since the request (the server supersedes the waiting check on a new revision): the
 * Checker may not approve it. null = no revision to compare. MP1b (0103): company_qualifications.list carries rev
 * too, and checks.decide sends expectedRev = subjectRev for the three Marchés subjects (409 stale if it moved).
 */
export function revisionChanged(askedRev: number, currentRev: number | null | undefined): boolean {
  return currentRev !== null && currentRev !== undefined && currentRev !== askedRev;
}

// ---- filters ----

export const AGE_FILTERS = ['all', 'today', 'over3', 'over7'] as const;
export type AgeFilter = (typeof AGE_FILTERS)[number];

export interface WaitingFilters {
  /** A subject type, 'unknown' (every type this screen does not know) or 'all'. */
  type: string;
  age: AgeFilter;
  /** A requester id or 'all'. */
  requester: string;
}

export const NO_FILTERS: WaitingFilters = { type: 'all', age: 'all', requester: 'all' };

const DAY_MS = 86_400_000;

/** Whole days since the request (0 = less than 24 h). */
export function ageDays(requestedAt: string, now: Date): number {
  const t = new Date(requestedAt).getTime();
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));
}

export function matchesFilters(r: WaitingRow, f: WaitingFilters, now: Date): boolean {
  if (f.type !== 'all') {
    if (f.type === 'unknown' ? subjectOf(r.subjectType) !== 'unknown' : r.subjectType !== f.type) return false;
  }
  if (f.requester !== 'all' && r.requestedBy !== f.requester) return false;
  const d = ageDays(r.requestedAt, now);
  if (f.age === 'today' && d >= 1) return false;
  if (f.age === 'over3' && d < 3) return false;
  if (f.age === 'over7' && d < 7) return false;
  return true;
}

/** Oldest first (the server's order; kept if the server ever changes it). */
export function filterWaiting(rows: readonly WaitingRow[], f: WaitingFilters, now: Date): WaitingRow[] {
  return rows.filter((r) => matchesFilters(r, f, now)).sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
}

/** The requesters of the list, for the "Demandé par" filter (name, else the id's first block). */
export function requesters(rows: readonly WaitingRow[]): { id: string; name: string }[] {
  const seen = new Map<string, string>();
  for (const r of rows) if (!seen.has(r.requestedBy)) seen.set(r.requestedBy, r.requestedByName ?? r.requestedBy.slice(0, 8));
  return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/** The types present in the list, unknown ones grouped as 'unknown'. */
export function typesIn(rows: readonly WaitingRow[]): Subject[] {
  const s = new Set<Subject>(rows.map((r) => subjectOf(r.subjectType)));
  return [...KNOWN_SUBJECTS, 'unknown' as const].filter((x) => s.has(x));
}

export function parseFilters(p: URLSearchParams): WaitingFilters {
  const age = p.get('age');
  return {
    type: p.get('type') || 'all',
    age: (AGE_FILTERS as readonly string[]).includes(age ?? '') ? (age as AgeFilter) : 'all',
    requester: p.get('by') || 'all',
  };
}

// ---- legal fields ----

/** ICE: 15 digits (spaces ignored). null = not typed. */
export function iceState(ice: string | null): 'missing' | 'ok' | 'bad' {
  if (ice === null || ice.trim() === '') return 'missing';
  return /^\d{15}$/.test(ice.replace(/\s/g, '')) ? 'ok' : 'bad';
}

// ---- decide ----

export const DECIDE_REFUSALS = ['self', 'already_decided', 'not_found', 'forbidden', 'network', 'invalid_input', 'stale', 'other'] as const;
export type DecideRefusal = (typeof DECIDE_REFUSALS)[number];

/**
 * One word for a checks.decide failure. 403 forbidden_role on a check = the server's self-approval guard (0076
 * bills, 0080 worker identity: the person who asked or proposed may not decide; the owner may) — the Checker
 * screen is only opened with text.check, so a missing right is not the likely reason; both say the same
 * sentence's first half and the self case says why.
 */
export function decideRefusalOf(e: unknown): DecideRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'forbidden_role') return 'self';
  if (e.status === 403) return 'forbidden';
  if (e.code === 'already_decided') return 'already_decided';
  if (e.status === 404 || e.code === 'not_found') return 'not_found';
  if (e.code === 'invalid_input') return 'invalid_input';
  // 0103: expectedRev given and the subject's live revision differs (409, nothing written): reload, never retry
  if (e.code === 'stale') return 'stale';
  return 'other';
}

/** The reason of a refusal: required, at most 500 characters (contract checks.decide note). */
export function reasonError(note: string): 'required' | 'tooLong' | null {
  const t = note.trim();
  if (t === '') return 'required';
  if (t.length > 500) return 'tooLong';
  return null;
}

// ---- session history (no list op of decided checks yet: checks.history is missing) ----
// In memory only, for this tab until it is reloaded: browser storage is for screen preferences, never business
// data (no-token-storage test). Only check ids are kept; every row is read again from the server.

const HISTORY_MAX = 50;
let decided: string[] = [];

/** Check ids decided from this tab since it was opened, newest first. */
export function readHistory(): string[] {
  return [...decided];
}

export function rememberDecided(id: string): void {
  decided = [id, ...decided.filter((x) => x !== id)].slice(0, HISTORY_MAX);
}

/** Tests: start from an empty history. */
export function clearHistory(): void {
  decided = [];
}
