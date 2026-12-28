// Marchés, the "run" half (MP3: spec docs/superpowers/specs/2026-11-19-mp3-contracts-decomptes.md, Web): the pure
// rules of the contract, attachement, décompte and payment screens. Every amount, cap, date and day count is the
// server's (app.decompte_compute, app.contract_deadline, app.payment_delay): nothing here adds money up. The only
// arithmetic is on quantities typed by a person (an attachement's cumulative = earlier cumulative + this period,
// rounded to the database's 3 decimals) and on rates typed as text (percent -> basis points from the digits).
import type { OpOutput, contractsGet, decomptesGet, attachementsGet, publicPaymentsList } from '@erp/contract';
import { parseMoney, parseQty, normalizeNumberText } from '../../views/form/parse';
import { rateText } from './logic';

export type Contract = NonNullable<OpOutput<typeof contractsGet>>;
export type Decompte = NonNullable<OpOutput<typeof decomptesGet>>;
export type Attachement = NonNullable<OpOutput<typeof attachementsGet>>;
export type PaymentRow = OpOutput<typeof publicPaymentsList>['rows'][number];
export type ClientKind = Contract['clientKind'];
export type ContractStatus = Contract['status'];

/** The statusbar of M-MP-21 (Ajourné / Résilié only when the contract is in them). */
export const CONTRACT_STEPS = ['notifie', 'en_cours', 'recu_provisoire', 'recu_definitif', 'solde'] as const;
export const CONTRACT_EXTRA_STEPS = ['ajourne', 'resilie'] as const;
export const CONTRACT_STATUSES = ['notifie', 'en_cours', 'ajourne', 'recu_provisoire', 'recu_definitif', 'solde', 'resilie'] as const;
export const DECOMPTE_STEPS = ['brouillon', 'propose', 'approuve', 'facture'] as const;
export const ATTACHEMENT_STEPS = ['brouillon', 'remis', 'accepte'] as const;
export const SERVICE_ORDER_KINDS = ['approbation', 'commencement', 'arret', 'reprise', 'prolongation', 'travaux_supplementaires', 'augmentation_masse', 'autre'] as const;
export const DECOMPTE_KINDS = ['provisoire', 'dernier_provisoire', 'definitif'] as const;
export const TERM_SETS = ['travaux_ccag_t_2016', 'fournitures', 'services', 'prive'] as const;
export const CONTRACT_GUARANTEE_KINDS = ['definitive', 'retenue', 'avance', 'autre'] as const;

// ---- private contracts (spec: "Situation n°", "Client", no payment clock) -------------------------------

/** The buyer's word: "Maître d'ouvrage" on a public contract, "Client" on a private one (catalogue key). */
export const partyKey = (kind: ClientKind) => (kind === 'private' ? 'party.private' : 'party.public');
/** "Décompte n° 3" / "Situation n° 3" (catalogue key; the number goes in as {{no}}). */
export const decompteNoKey = (kind: ClientKind) => (kind === 'private' ? 'decompte.noPrivate' : 'decompte.noPublic');
/** The payment clock (décret 2-16-344) exists on public contracts only. */
export const hasPaymentClock = (kind: ClientKind) => kind === 'public';

// ---- buttons by right and status ------------------------------------------------------------------------

export type ContractButton = 'requestTermsCheck' | 'newDecompte' | 'solde' | 'resilie';

export function contractButtons(c: Pick<Contract, 'status' | 'termsCheckState' | 'canManage'>): ContractButton[] {
  if (!c.canManage) return [];
  const out: ContractButton[] = [];
  const closed = c.status === 'solde' || c.status === 'resilie';
  if (!closed && (c.termsCheckState === 'none' || c.termsCheckState === 'rejected')) out.push('requestTermsCheck');
  if (c.status === 'en_cours' || c.status === 'recu_provisoire' || c.status === 'recu_definitif') out.push('newDecompte');
  if (c.status === 'recu_definitif') out.push('solde');
  if (!closed) out.push('resilie');
  return out;
}

export type DecompteButton = 'propose' | 'recordApproved' | 'requestCheck' | 'createInvoice' | 'clock';

/**
 * The décompte form's buttons (M-MP-31): Proposer (brouillon), Saisir les chiffres approuvés (proposé), Demander la
 * vérification (approuvé, not yet approved by the Checker), Créer la facture (approuvé, Checker approved, the
 * contracts.post right: the API asks the PIN), the deposit date of the payment clock (invoiced, public only).
 */
// BTP-001: canEdit is the server's "our side editable" (brouillon AND contracts.manage), so every button after
// "Proposer" follows canManage (contracts.manage whatever the status); gating them on canEdit left a proposed
// décompte with no button at all.
export function decompteButtons(d: Pick<Decompte, 'status' | 'checkState' | 'canEdit' | 'canManage' | 'canPost' | 'clientKind'>): DecompteButton[] {
  const out: DecompteButton[] = [];
  if (d.status === 'brouillon' && d.canEdit) out.push('propose');
  // the buyer's figures: after proposing, and again while approved (a corrected paper) before the invoice
  if ((d.status === 'propose' || d.status === 'approuve') && d.canManage) out.push('recordApproved');
  if (d.status === 'approuve' && d.canManage && (d.checkState === 'none' || d.checkState === 'rejected')) out.push('requestCheck');
  if (d.status === 'approuve' && d.canPost && d.checkState === 'approved') out.push('createInvoice');
  if (d.status === 'facture' && d.canManage && hasPaymentClock(d.clientKind)) out.push('clock');
  return out;
}

export type AttachementButton = 'file' | 'accept' | 'decompte';

export function attachementButtons(a: Pick<Attachement, 'status' | 'canEdit'>, canManage: boolean): AttachementButton[] {
  if (!canManage) return [];
  if (a.status === 'brouillon') return a.canEdit ? ['file'] : [];
  if (a.status === 'remis') return ['accept'];
  return ['decompte'];
}

// ---- figures as text (no arithmetic on money) -----------------------------------------------------------

/** A quantity from the server (a number, 3 decimals kept) as French text: 1234.5 -> "1234,5". */
export function qtyText(n: number | null): string {
  if (n === null) return '';
  return String(Number(n.toFixed(3))).replace('.', ',');
}

/** An attachement line's cumulative: earlier cumulative + this period, at the database's 3 decimals (quantities only). */
export function qtyCum(previous: number, period: number): number {
  return Math.round((previous + period) * 1000) / 1000;
}

/** A quantity typed by a person: >= 0, at most 3 decimals; '' -> 0 when `emptyIsZero`, else null; anything else 'invalid'. */
export function parseLineQty(text: string, emptyIsZero = true): number | null | 'invalid' {
  if (text.trim() === '') return emptyIsZero ? 0 : null;
  const n = parseQty(text);
  if (n === null || n < 0 || !/^\d+([.,]\d{1,3})?$/.test(normalizeNumberText(text))) return 'invalid';
  return n;
}

/** Basis points as the person reads them: 1000 -> "10 %"; null -> ''. */
export const bpText = (bp: number | null) => (bp === null ? '' : rateText(bp));
/** The penalty rate (millionths of the amount per day) as a per mille: 1000 -> "1 ‰". */
export function perMilleText(millionths: number | null): string {
  if (millionths === null) return '';
  const n = millionths / 1000;
  return `${Number.isInteger(n) ? String(n) : String(n).replace('.', ',')} ‰`;
}

/** "10" or "10,5 %" -> basis points from the digits (1050); '' -> null; else 'invalid'. */
export function parseBp(text: string): number | null | 'invalid' {
  const s = text.replace('%', '').trim();
  if (s === '') return null;
  const v = parseMoney(s);
  return v === null || v > 100_000 ? 'invalid' : v;
}

/** "1" (per mille per day) -> 1000 millionths; "0,5" -> 500; '' -> null; else 'invalid'. */
export function parsePerMille(text: string): number | null | 'invalid' {
  const s = text.replace('‰', '').trim();
  if (s === '') return null;
  const v = parseMoney(s);
  return v === null || v > 100_000 ? 'invalid' : v * 10;
}

/** A whole number of days typed ('' -> null). */
export function parseDays(text: string, max = 36_500): number | null | 'invalid' {
  const s = normalizeNumberText(text);
  if (s === '') return null;
  if (!/^\d{1,6}$/.test(s)) return 'invalid';
  const n = Number(s);
  return n > max ? 'invalid' : n;
}

// ---- the terms (Conditions tab) ---------------------------------------------------------------------------

export interface TermsDraft {
  termSet: string;
  cautionDefinitiveBp: string;
  cautionDefinitiveDays: string;
  retenueBp: string;
  retenueCapBp: string;
  retenueBasis: string;
  retenueReplacedByCaution: boolean;
  penaltyPerDay: string;
  penaltyCapBp: string;
  paymentDays: string;
  guaranteeMonths: string;
  revisable: boolean;
  revisionFormula: string;
  advanceTerms: string;
  revisionVatRateBp: string;
  paymentDecree: boolean;
}

const pctInput = (bp: number | null) => (bp === null ? '' : String(bp / 100).replace('.', ','));
const pmInput = (m: number | null) => (m === null ? '' : perMilleText(m).replace(' ‰', ''));
const intInput = (n: number | null) => (n === null ? '' : String(n));

export function termsDraft(t: Contract['terms'] | null): TermsDraft {
  return {
    termSet: t?.termSet ?? '',
    cautionDefinitiveBp: pctInput(t?.cautionDefinitiveBp ?? null),
    cautionDefinitiveDays: intInput(t?.cautionDefinitiveDays ?? null),
    retenueBp: pctInput(t?.retenueBp ?? null),
    retenueCapBp: pctInput(t?.retenueCapBp ?? null),
    retenueBasis: t?.retenueBasis ?? '',
    retenueReplacedByCaution: t?.retenueReplacedByCaution ?? false,
    penaltyPerDay: pmInput(t?.penaltyPerDayMillionths ?? null),
    penaltyCapBp: pctInput(t?.penaltyCapBp ?? null),
    paymentDays: intInput(t?.paymentDays ?? null),
    guaranteeMonths: intInput(t?.guaranteeMonths ?? null),
    revisable: t?.revisable ?? false,
    revisionFormula: t?.revisionFormula ?? '',
    advanceTerms: t?.advanceTerms ?? '',
    revisionVatRateBp: pctInput(t?.revisionVatRateBp ?? null),
    paymentDecree: t?.paymentDecree ?? false,
  };
}

const BP_KEYS = ['cautionDefinitiveBp', 'retenueBp', 'retenueCapBp', 'penaltyCapBp', 'revisionVatRateBp'] as const;
const DAY_KEYS = ['cautionDefinitiveDays', 'paymentDays', 'guaranteeMonths'] as const;

/** The term fields a person typed that cannot be read (field id -> 'invalidNumber'). */
export function termsErrors(d: TermsDraft): Record<string, 'invalidNumber'> {
  const e: Record<string, 'invalidNumber'> = {};
  for (const k of BP_KEYS) if (parseBp(d[k]) === 'invalid') e[k] = 'invalidNumber';
  for (const k of DAY_KEYS) if (parseDays(d[k], k === 'guaranteeMonths' ? 600 : 36_500) === 'invalid') e[k] = 'invalidNumber';
  if (parsePerMille(d.penaltyPerDay) === 'invalid') e.penaltyPerDay = 'invalidNumber';
  return e;
}

/** The terms that changed, as contracts.update_terms takes them (a key absent = unchanged; null = cleared). */
export function termsChanges(d: TermsDraft, t: Contract['terms']): Record<string, unknown> {
  const b = termsDraft(t);
  const out: Record<string, unknown> = {};
  if (d.termSet !== b.termSet) out.termSet = d.termSet || null;
  for (const k of BP_KEYS) if (d[k].trim() !== b[k]) out[k] = parseBp(d[k]);
  for (const k of DAY_KEYS) if (d[k].trim() !== b[k]) out[k] = parseDays(d[k], k === 'guaranteeMonths' ? 600 : 36_500);
  if (d.penaltyPerDay.trim() !== b.penaltyPerDay) out.penaltyPerDayMillionths = parsePerMille(d.penaltyPerDay);
  if (d.retenueBasis !== b.retenueBasis) out.retenueBasis = d.retenueBasis || null;
  for (const k of ['retenueReplacedByCaution', 'revisable', 'paymentDecree'] as const) if (d[k] !== b[k]) out[k] = d[k];
  for (const k of ['revisionFormula', 'advanceTerms'] as const) if (d[k].trim() !== b[k]) out[k] = d[k].trim() || null;
  return out;
}

// ---- payments (M-MP-50) ----------------------------------------------------------------------------------

/** What the interest cell says: the server's estimate, "taux du trimestre manquant", or nothing (private / no decree). */
export function interestCell(r: Pick<PaymentRow, 'clientKind' | 'interestCentimes' | 'missingQuarters'>): { kind: 'amount'; centimes: number } | { kind: 'missing'; quarters: string[] } | { kind: 'none' } {
  if (!hasPaymentClock(r.clientKind)) return { kind: 'none' };
  if (r.missingQuarters.length > 0) return { kind: 'missing', quarters: r.missingQuarters };
  if (r.interestCentimes === null) return { kind: 'none' };
  return { kind: 'amount', centimes: r.interestCentimes };
}

/** The row's state word: paid, late (server's daysLate > 0) or waiting. */
export const paymentState = (r: Pick<PaymentRow, 'paidOn' | 'daysLate'>): 'paid' | 'late' | 'waiting' => (r.paidOn ? 'paid' : r.daysLate > 0 ? 'late' : 'waiting');
