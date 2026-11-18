// Marchés publics, win half (plan new-apps §6, Verdict MP1 web brief W10a): the pure rules of the screens. Times are
// Casablanca wall-clock TEXT from the server ('YYYY-MM-DDTHH:MM') and are only re-written for the eye here, never
// converted (ruling 5: no JS date maths; the J-n chip, its colour and "passed" come from the server). Amounts are the
// server's (tender_amounts); the web adds nothing up. The pasted bordereau is read here (cells -> fields) and sent
// whole by tender_lines.import (all or nothing).
import type { OpOutput } from '@erp/contract';
import type { tendersGet, tenderLinesList, tenderRequirementsList, guaranteesGet } from '@erp/contract';
import { parseMoney, parseQty } from '../../views/form/parse';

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
}

/** One caution asked (the tender's, or a bid lot's) and the provisoire that holds it, if any. */
export interface CautionAsked {
  lotId: string | null;
  lotNo: number | null;
  centimes: number;
  guarantee: { id: string; status: string; checkState: string } | null;
}

/** The cautions the gate asks for (F4): the tender's when it has one, and each bid lot's. */
export function cautionsAsked(t: Pick<Tender, 'cautionCentimes' | 'lots'>, provisoires: readonly { id: string; lotId: string | null; status: string; checkState: string }[]): CautionAsked[] {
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
    const notChecked = cautions.filter((c) => c.guarantee?.checkState !== 'approved').length;
    items.push({ id: 'cautionActive', ok: notActive === 0, n: notActive });
    items.push({ id: 'cautionChecked', ok: notChecked === 0, n: notChecked });
  }
  items.push({ id: 'bidChecked', ok: t.checkState === 'approved', n: 0 });
  return items;
}

export const allReady = (items: readonly ReadyItem[]) => items.every((i) => i.ok);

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
  return `${Number.isInteger(n) ? String(n) : String(n).replace('.', ',')} %`;
}
