// Marchés publics, win half (plan new-apps §6, Verdict MP1 web brief W10a): the pure rules of the screens. Times are
// Casablanca wall-clock TEXT from the server ('YYYY-MM-DDTHH:MM') and are only re-written for the eye here, never
// converted (ruling 5: no JS date maths; the J-n chip, its colour and "passed" come from the server). Amounts are the
// server's (tender_amounts); the web adds nothing up. The pasted bordereau is read here (cells -> fields) and sent
// whole by tender_lines.import (all or nothing).
import { isolated } from '../../i18n/format';
import type { OpOutput } from '@erp/contract';
import type { tendersGet, tenderLinesList, tenderRequirementsList, guaranteesGet } from '@erp/contract';
import { parseMoney, parseQty, normalizeNumberText } from '../../views/form/parse';

export type Tender = NonNullable<OpOutput<typeof tendersGet>>;
export type Lines = OpOutput<typeof tenderLinesList>;
export type Papers = OpOutput<typeof tenderRequirementsList>;
export type Guarantee = NonNullable<OpOutput<typeof guaranteesGet>>;

export const STAGES = ['repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu', 'annule'] as const;
export type Stage = (typeof STAGES)[number];
/** The stages a drag may set (tenders.set_stage); Déposé / Gagné / Perdu have their own buttons (rule 1). */
export const DRAG_STAGES: readonly Stage[] = ['repere', 'etude', 'preparation'];
/** The board's columns (Annulé is a filter of the list, not a column). */
export const BOARD_STAGES: readonly Stage[] = ['repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu'];

export const isOpenStage = (s: Stage) => DRAG_STAGES.includes(s);
/** A filed or closed tender is read-only (rule 9). */
export const isReadOnly = (s: Stage) => !isOpenStage(s);

/** A drop the board refuses before asking the server (rule 1): only between the three open stages. */
export function dropRefusal(from: Stage, to: Stage): 'closed_stage' | null {
  return DRAG_STAGES.includes(from) && DRAG_STAGES.includes(to) ? null : 'closed_stage';
}

// ---- times (text only) -------------------------------------------------------------------------------

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** '2026-12-16T10:00' -> '16/12/2026 10:00' (the server's Casablanca wall-clock, only re-written). */
export function localText(local: string | null): string {
  const m = local ? LOCAL.exec(local) : null;
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : '';
}

/**
 * What a person typed as a Casablanca date + hour -> '2026-12-16T10:00' (the op's LocalDateTime text). Accepts
 * 'jj/mm/aaaa hh:mm' (also '-' or '.', 'h' for ':', hour alone = :00) and the ISO text itself. '' -> null;
 * anything else (or a day that does not exist) -> 'invalid'. No time zone is applied: the text is the wall clock.
 */
export function parseLocalText(text: string): string | null | 'invalid' {
  const s = text.trim();
  if (s === '') return null;
  if (LOCAL.test(s)) return validDay(s.slice(0, 10)) && validHour(s.slice(11)) ? s : 'invalid';
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s+(\d{1,2})(?:[:h](\d{2}))?$/.exec(s);
  if (!m) return 'invalid';
  const day = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const hour = `${m[4]!.padStart(2, '0')}:${m[5] ?? '00'}`;
  return validDay(day) && validHour(hour) ? `${day}T${hour}` : 'invalid';
}

function validDay(iso: string): boolean {
  const [y, mo, d] = iso.split('-').map(Number) as [number, number, number];
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
  return d <= days;
}
function validHour(hm: string): boolean {
  const [h, mi] = hm.split(':').map(Number) as [number, number];
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59;
}

// ---- J-n chip (server's number and colour) ------------------------------------------------------------

export type Chip = 'green' | 'neutral' | 'orange' | 'red' | 'grey';

/** Match app.deadline_chip (0068) if a cached open tender spans a day change.
 * Only the server can say the tender has closed early or within the current day. */
export function deadlineTone(days: number | null, chip: Chip | null): Chip | null {
  if (days === null || chip === null || chip === 'grey') return chip;
  if (days < 0) return 'grey';
  return days > 14 ? 'green' : days >= 8 ? 'neutral' : days >= 3 ? 'orange' : 'red';
}

/** The chip's words: 'J-12', "Aujourd'hui" (J-0), 'Clos' (grey); null without a deadline. Never computed here. */
export function chipWords(daysLeft: number | null, chip: Chip | null): { key: 'days' | 'today' | 'closed'; n: number } | null {
  if (chip === null) return null;
  if (chip === 'grey') return { key: 'closed', n: 0 };
  if (daysLeft === 0) return { key: 'today', n: 0 };
  return { key: 'days', n: daysLeft ?? 0 };
}

/** The deadline has passed on an open bid: the server's grey chip on an open stage (deadline_chip, 0068). */
export function deadlinePassed(t: { stage: Stage; deadlineChip: Chip | null; submissionDeadline: string | null }): boolean {
  return isOpenStage(t.stage) && t.submissionDeadline !== null && t.deadlineChip === 'grey';
}

/** F5 note: 10 to 500 characters once trimmed. */
export function noteOk(note: string): boolean {
  const n = note.trim().length;
  return n >= 10 && n <= 500;
}

// ---- "prêt à déposer ?" (rule 6) ----------------------------------------------------------------------

export type ReadyId = 'go' | 'papers' | 'lines' | 'lotWithoutLine' | 'lineWithoutLot' | 'cautionActive' | 'cautionChecked' | 'bidChecked';
export interface ReadyItem {
  id: ReadyId;
  ok: boolean;
  /** A count for the sentence (papers missing / expired, lines unpriced, lots without a line). */
  n: number;
  /** Papers: some expire before the submission day (orange) rather than missing (red). */
  orange?: boolean;
  /** Checks (MP1b checkRedo): an older revision was approved, this one was never asked ("vérification à refaire"). */
  redo?: boolean;
}

/** One caution asked (the tender's, or a bid lot's) and the provisoire that holds it, if any. */
export interface CautionAsked {
  lotId: string | null;
  lotNo: number | null;
  centimes: number;
  guarantee: { id: string; status: string; checkState: string; checkRedo?: boolean } | null;
}

/** The cautions the gate asks for (F4): the tender's when it has one, and each bid lot's. */
export function cautionsAsked(t: Pick<Tender, 'cautionCentimes' | 'lots'>, provisoires: readonly { id: string; lotId: string | null; status: string; checkState: string; checkRedo?: boolean }[]): CautionAsked[] {
  const live = (lotId: string | null) => provisoires.find((g) => g.lotId === lotId && g.status !== 'liberee' && g.status !== 'saisie') ?? null;
  const out: CautionAsked[] = [];
  if ((t.cautionCentimes ?? 0) > 0) out.push({ lotId: null, lotNo: null, centimes: t.cautionCentimes!, guarantee: live(null) });
  for (const l of t.lots) if (l.weBid && (l.cautionCentimes ?? 0) > 0) out.push({ lotId: l.id, lotNo: l.lotNo, centimes: l.cautionCentimes!, guarantee: live(l.id) });
  return out;
}

/**
 * The filing gate as the reads show it, in the server's order (papers, lines, caution active, bid check, caution
 * checks; plus go): every item the server would refuse is red here first, so tender_not_ready / check_required
 * never arrive as a bare error. Nothing is computed that the server did not answer.
 */
export function readiness(t: Tender, lines: Lines | null, cautions: readonly CautionAsked[]): ReadyItem[] {
  const lotRows = lines?.totals.filter((x) => !x.isTotal && x.lotId !== null) ?? [];
  const noLot = lines?.totals.find((x) => !x.isTotal && x.lotId === null);
  const bidLots = t.lots.filter((l) => l.weBid);
  const lotsWithout = bidLots.filter((l) => !lotRows.some((r) => r.lotId === l.id && r.priceLines > 0)).length;
  const total = lines?.totals.find((x) => x.isTotal);
  const priceLines = total?.priceLines ?? 0;
  const items: ReadyItem[] = [
    { id: 'go', ok: t.goDecision === 'go' && t.stage === 'preparation', n: 0 },
    { id: 'papers', ok: t.papersMissing === 0 && t.papersExpired === 0, n: t.papersMissing + t.papersExpired, orange: t.papersMissing === 0 && t.papersExpired > 0 },
    { id: 'lines', ok: priceLines > 0 && t.unpricedLines === 0, n: t.unpricedLines },
  ];
  if (t.lots.length > 0) {
    items.push({ id: 'lotWithoutLine', ok: lotsWithout === 0, n: lotsWithout });
    items.push({ id: 'lineWithoutLot', ok: (noLot?.priceLines ?? 0) === 0, n: noLot?.priceLines ?? 0 });
  }
  if (cautions.length > 0) {
    const notActive = cautions.filter((c) => c.guarantee?.status !== 'active').length;
    const unchecked = cautions.filter((c) => c.guarantee?.checkState !== 'approved');
    const notChecked = unchecked.length;
    items.push({ id: 'cautionActive', ok: notActive === 0, n: notActive });
    // "à refaire" only when every caution still to check had an older revision approved (else the plain sentence)
    items.push({ id: 'cautionChecked', ok: notChecked === 0, n: notChecked, redo: notChecked > 0 && unchecked.every((c) => c.guarantee?.checkState === 'none' && c.guarantee.checkRedo === true) });
  }
  items.push({ id: 'bidChecked', ok: t.checkState === 'approved', n: 0, redo: t.checkState === 'none' && t.checkRedo });
  return items;
}

export const allReady = (items: readonly ReadyItem[]) => items.every((i) => i.ok);

/** The sentence key of a gate item: ok, "à refaire" (MP1b checkRedo) or not yet. */
export const readyKey = (i: ReadyItem) => `ready.${i.id}.${i.ok ? 'ok' : i.redo ? 'redo' : 'ko'}`;

/**
 * The check's words (tenders.get / guarantees.get, 0103 checkRedo): state none splits into "vérification à refaire"
 * (an older revision was approved, this one never asked) and "pas encore demandée"; the other states as they are.
 */
export function checkWordKey(r: { checkState: 'none' | 'waiting' | 'approved' | 'rejected'; checkRedo: boolean }): string {
  return r.checkState === 'none' && r.checkRedo ? 'checkState.redo' : `checkState.${r.checkState}`;
}

// ---- buttons by right and stage (rule 6) ---------------------------------------------------------------

export type TenderButton = 'go' | 'nogo' | 'requestCheck' | 'file' | 'won' | 'lost' | 'cancel';

export function tenderButtons(t: Pick<Tender, 'stage' | 'goDecision' | 'checkState' | 'canManage' | 'canSubmit'>): TenderButton[] {
  const out: TenderButton[] = [];
  const open = isOpenStage(t.stage);
  if (open && t.canSubmit && t.goDecision !== 'go') out.push('go', 'nogo');
  if (open && t.canManage && (t.checkState === 'none' || t.checkState === 'rejected')) out.push('requestCheck');
  if (t.stage === 'preparation' && t.canSubmit) out.push('file');
  if (t.stage === 'depose' && t.canManage) out.push('won', 'lost');
  if ((open || t.stage === 'depose') && t.canManage) out.push('cancel');
  return out;
}

// ---- pasted bordereau (tender_lines.import) ------------------------------------------------------------

export interface PastedLine {
  kind: 'section' | 'prix';
  priceNo: string | null;
  designation: string;
  unit: string | null;
  quantity: number | null;
  unitPriceCentimes: number | null;
  vatRateBp: number | null;
}
export interface PasteResult {
  lines: PastedLine[];
  /** Row numbers (1-based, as pasted) that could not be read, and why. */
  errors: { row: number; reason: 'designation' | 'quantity' | 'price' | 'rate' | 'tooMany' }[];
}

const cells = (row: string) => (row.includes('\t') ? row.split('\t') : row.split(';')).map((c) => c.trim());

/**
 * Rows copied from a spreadsheet (tab-separated; ';' also read): N° prix · Désignation · Unité · Quantité · Prix
 * unitaire HT · TVA % (optional). A row with a designation and nothing else is a section. A first row whose
 * quantity cell is not a number and that names a column ("Désignation", "Quantité"…) is the header and is skipped.
 * The default rate goes on each price line without its own rate. All or nothing: one bad row = errors, no import.
 */
export function parsePasted(text: string, defaultRateBp: number | null): PasteResult {
  const rows = text.replace(/\r/g, '').split('\n');
  const lines: PastedLine[] = [];
  const errors: PasteResult['errors'] = [];
  rows.forEach((raw, i) => {
    if (raw.trim() === '') return;
    const c = cells(raw);
    const [no = '', designation = '', unit = '', qty = '', price = '', rate = ''] = c;
    if (lines.length === 0 && errors.length === 0 && /d[ée]signation|quantit|unit/i.test(raw) && parseQty(qty) === null) return;
    if (!designation) {
      errors.push({ row: i + 1, reason: 'designation' });
      return;
    }
    if (!unit && !qty && !price) {
      lines.push({ kind: 'section', priceNo: no || null, designation, unit: null, quantity: null, unitPriceCentimes: null, vatRateBp: null });
      return;
    }
    const q = qty ? parseQty(qty) : null;
    if (qty && (q === null || q <= 0)) {
      errors.push({ row: i + 1, reason: 'quantity' });
      return;
    }
    const p = price ? parseMoney(price) : null;
    if (price && p === null) {
      errors.push({ row: i + 1, reason: 'price' });
      return;
    }
    let bp = defaultRateBp;
    if (rate) {
      const r = parseQty(rate.replace('%', ''));
      if (r === null || r < 0 || r > 100) {
        errors.push({ row: i + 1, reason: 'rate' });
        return;
      }
      bp = Math.round(r * 100);
    }
    lines.push({ kind: 'prix', priceNo: no || null, designation, unit: unit || null, quantity: q, unitPriceCentimes: p, vatRateBp: bp });
  });
  if (lines.length > 500) errors.push({ row: 501, reason: 'tooMany' });
  return { lines, errors };
}

/** A pasted line as tender_lines.import takes it (absent keys = not sent). */
export function importFields(l: PastedLine) {
  if (l.kind === 'section') return { kind: 'section' as const, designation: l.designation, ...(l.priceNo ? { priceNo: l.priceNo } : {}) };
  return {
    kind: 'prix' as const,
    designation: l.designation,
    ...(l.priceNo ? { priceNo: l.priceNo } : {}),
    ...(l.unit ? { unit: l.unit } : {}),
    ...(l.quantity !== null ? { quantity: l.quantity } : {}),
    ...(l.unitPriceCentimes !== null ? { unitPriceCentimes: l.unitPriceCentimes } : {}),
    ...(l.vatRateBp !== null ? { vatRateBp: l.vatRateBp } : {}),
  };
}

/** '20 %' from 2000 bp; '5,5 %' from 550. */
export function rateText(bp: number): string {
  const n = bp / 100;
  return isolated(`${Number.isInteger(n) ? String(n) : String(n).replace('.', ',')} %`);
}

/** A whole number typed by a person ("12", " 3 ") within [min, max]; null otherwise (no Number() on free text). */
export function parseWhole(text: string, min: number, max: number): number | null {
  const s = normalizeNumberText(text);
  if (!/^\d{1,15}$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
}

/** A percentage typed by a person ("12,5", "12.5 %") -> basis points (1250) from its digits, like parseMoney; null if not one. */
export function parsePercentBp(text: string): number | null {
  return parseMoney(text.replace('%', ''));
}

// ---- cautions (W10b) -----------------------------------------------------------------------------------

export type GuaranteeButton = 'activate' | 'requestCheck' | 'requestRelease' | 'released' | 'called';

/** The caution form's buttons (server rights in canManage; the status moves of guarantees.* in the contract). */
export function guaranteeButtons(g: Pick<Guarantee, 'status' | 'checkState' | 'canManage'>): GuaranteeButton[] {
  if (!g.canManage) return [];
  const out: GuaranteeButton[] = [];
  if (g.status === 'a_constituer') out.push('activate');
  if (g.status === 'active' && (g.checkState === 'none' || g.checkState === 'rejected')) out.push('requestCheck');
  if (g.status === 'active' || g.status === 'a_liberer') out.push('requestRelease');
  if (g.status === 'active' || g.status === 'a_liberer' || g.status === 'mainlevee_demandee') out.push('released', 'called');
  return out;
}

export interface GuaranteeDraft {
  form: string;
  bank: string;
  reference: string;
  amount: string;
  amountReason: string;
  issuedOn: string | null;
  expectedReleaseOn: string | null;
}

/** The fields that changed, as guarantees.save takes them (a key absent = unchanged; '' = null). */
export function guaranteeFields(d: GuaranteeDraft, r: Guarantee): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  if (d.form !== r.form) f.form = d.form;
  const text = (k: 'bank' | 'reference' | 'amountReason') => {
    const v = d[k].trim();
    if (v !== (r[k] ?? '')) f[k] = v === '' ? null : v;
  };
  text('bank');
  text('reference');
  text('amountReason');
  const amount = parseMoney(d.amount);
  if (amount !== null && amount !== r.amountCentimes) f.amountCentimes = amount;
  if (d.issuedOn !== r.issuedOn) f.issuedOn = d.issuedOn;
  if (d.expectedReleaseOn !== r.expectedReleaseOn) f.expectedReleaseOn = d.expectedReleaseOn;
  return f;
}

// ---- Échéances / Pièces à renouveler (W10b) -----------------------------------------------------------

/** First and last day of a calendar month as ISO texts (calendar arithmetic on the month only; no time zone). */
export function monthRange(year: number, month: number): { from: string; to: string } {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  return { from: `${year}-${mm}-01`, to: `${year}-${mm}-${String(last).padStart(2, '0')}` };
}

/** '2026-12' -> { year: 2026, month: 12 }; anything else -> null. */
export function parseMonth(text: string | null): { year: number; month: number } | null {
  const m = text ? /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text) : null;
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
}

/** The month before / after (month 1..12). */
export function shiftMonth(year: number, month: number, by: -1 | 1): { year: number; month: number } {
  const m = month + by;
  return m < 1 ? { year: year - 1, month: 12 } : m > 12 ? { year: year + 1, month: 1 } : { year, month: m };
}

/** Rows of tenders.calendar grouped by the server's Casablanca day, in day order (the server's order kept inside). */
export function byDay<T extends { day: string }>(rows: readonly T[]): { day: string; rows: T[] }[] {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(r.day, [...(m.get(r.day) ?? []), r]);
  return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([day, rs]) => ({ day, rows: rs }));
}

/** Colour of a paper in "Pièces à renouveler" from the server's daysLeft / expired: red = expired, orange = 30 days or less. */
export function vaultTone(p: { daysLeft: number; expired: boolean }): 'red' | 'orange' | 'green' {
  if (p.expired || p.daysLeft < 0) return 'red';
  return p.daysLeft <= 30 ? 'orange' : 'green';
}

// ---- fix round (real tenders by hand) ------------------------------------------------------------------

/**
 * S2-8: the opening instant (the server's timestamp) is still to come. Only compares two instants for a warning;
 * the server refuses a result before the opening (invalid_date) whatever this says.
 */
export function openingPending(t: { openingAt: string | null }, nowMs: number = Date.now()): boolean {
  if (!t.openingAt) return false;
  const at = Date.parse(t.openingAt);
  return Number.isFinite(at) && at > nowMs;
}

/** S1-2: the buyer link may change at any stage until the tender has a contract, by someone who manages it. */
export const canSetBuyer = (t: Pick<Tender, 'canManage' | 'contractId'>) => t.canManage && t.contractId === null;

export interface BuyerOption {
  id: string;
  name: string;
  publicBuyer: boolean;
}

/**
 * The buyer picker's list: the public buyers first (name order kept), then the other active customers, each once.
 * text filters both by name (any case, accents ignored).
 */
export function buyerOptions(publicBuyers: readonly { id: string; name: string }[], customers: readonly { id: string; name: string }[], text = ''): BuyerOption[] {
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('fr');
  const q = fold(text.trim());
  const hit = (name: string) => q === '' || fold(name).includes(q);
  const seen = new Set(publicBuyers.map((b) => b.id));
  return [...publicBuyers.filter((b) => hit(b.name)).map((b) => ({ id: b.id, name: b.name, publicBuyer: true })), ...customers.filter((c) => !seen.has(c.id) && hit(c.name)).map((c) => ({ id: c.id, name: c.name, publicBuyer: false }))];
}

// The portal writes the buyer as "MENESFC / DPMENSS - DIRECTION PROVINCIALE …": ministry code / service code - name.
const PORTAL_BUYER = /^\s*[A-Z0-9][A-Z0-9._&-]*(?:\s*\/\s*[A-Z0-9][A-Z0-9._&-]*)+\s+-\s+(\S.*)$/u;

/**
 * Test report R5: the buyer's readable name. A display field from the server (buyerDisplayName, when it exists) wins;
 * else the portal form "CODE / SUB - NAME" keeps only NAME; any other text is shown as it is. Null stays null.
 */
export function buyerText(n: { buyerName: string | null; buyerDisplayName?: string | null }): string | null {
  const shown = n.buyerDisplayName?.trim();
  if (shown) return shown;
  if (n.buyerName === null) return null;
  const m = PORTAL_BUYER.exec(n.buyerName);
  return m ? m[1]!.trim() : n.buyerName;
}

/** "Créer le client « X »" is offered when the name typed is not already a customer of the list (same name). */
export function offerCreate(name: string, options: readonly BuyerOption[]): boolean {
  const n = name.trim().toLocaleLowerCase('fr');
  return n !== '' && !options.some((o) => o.name.trim().toLocaleLowerCase('fr') === n);
}

/**
 * S2-3: the Gagné dialog -> tenders.mark_won's lotIds / winningAmountCentimes. Every bid lot ticked = null (the
 * server's "every bid lot"); none ticked = 'noLot'; an amount that is not money = 'badAmount'; empty amount = null
 * (the server takes our TTC on the won lots).
 */
export function wonInput(bidLotIds: readonly string[], chosen: readonly string[], amount: string): { lotIds: string[] | null; winningAmountCentimes: number | null } | 'noLot' | 'badAmount' {
  if (bidLotIds.length > 0 && chosen.length === 0) return 'noLot';
  const a = amount.trim() ? parseMoney(amount) : null;
  if (amount.trim() && (a === null || a <= 0)) return 'badAmount';
  const all = bidLotIds.every((x) => chosen.includes(x));
  return { lotIds: bidLotIds.length === 0 || all ? null : bidLotIds.filter((x) => chosen.includes(x)), winningAmountCentimes: a };
}

/** Variante as the form holds it: '' (not said), 'oui', 'non'. */
export type VariantText = '' | 'oui' | 'non';
export const variantText = (v: boolean | null | undefined): VariantText => (v === true ? 'oui' : v === false ? 'non' : '');
export const variantValue = (t: string): boolean | null => (t === 'oui' ? true : t === 'non' ? false : null);
