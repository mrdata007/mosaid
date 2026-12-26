// Marchés › Analyse (plan 2026-11-19 marches-recommendations §3.5 M-MP-60): the pure part. The server sends the cuts
// as keys + counts (marches_reco.patterns / price_position); the French sentence is built here from the catalogue
// (marches:analyse.*). A rate is shown only when the server sent one (null under 5 decided: "trop peu pour un taux");
// a median only when it sent one (null under 3 rows: the rows are listed). No date maths: dates are 'YYYY-MM-DD'
// text, typed as jj/mm/aaaa and turned into that text (views/form/parse). Amounts TTC unless the row says HT.
import { ANALYSE_MONTHS } from '@erp/contract';
import type { marchesRecoHistoryList, marchesRecoHistorySave, marchesRecoOverview, marchesRecoPatterns, marchesRecoPricePosition, OpInput, OpOutput } from '@erp/contract';
import { formatNumber2 } from '../../i18n/format';
import { dateText, parseDateText, parseMoney, normalizeNumberText } from '../../views/form/parse';
import { mt } from './ui';

export type Patterns = OpOutput<typeof marchesRecoPatterns>;
export type PatternCut = Patterns['natureBand'][number];
export type PricePosition = OpOutput<typeof marchesRecoPricePosition>;
export type PriceCut = PricePosition['family'][number];
export type HistoryRow = OpOutput<typeof marchesRecoHistoryList>['rows'][number];
export type HistoryFields = OpInput<typeof marchesRecoHistorySave>['fields'];
export type CutKind = 'natureBand' | 'buyerType' | 'family' | 'zone' | 'procedure';
export const CUTS: readonly CutKind[] = ['natureBand', 'buyerType', 'family', 'zone', 'procedure'];
export const PRICE_CUTS: readonly ('family' | 'natureBand' | 'buyerType')[] = ['family', 'natureBand', 'buyerType'];
export type AnalyseTab = 'ensemble' | 'marche' | 'acheteurs' | 'contrats' | 'resultats' | 'prix' | 'anciens';
export const TABS: readonly AnalyseTab[] = ['ensemble', 'marche', 'acheteurs', 'contrats', 'resultats', 'prix', 'anciens'];
/** The tabs read over a period and a nature (1626); the others say everything they have. */
export const PERIOD_TABS: readonly AnalyseTab[] = ['ensemble', 'marche', 'acheteurs'];
export type AnalysePeriod = Required<OpInput<typeof marchesRecoOverview>>;
const NATURES = ['travaux', 'fournitures', 'services'] as const;
const PROCEDURES = ['aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre'] as const;
const BANDS = ['b0', 'b1', 'b2', 'b3', 'b4'] as const;

export function tabOf(param: string | null): AnalyseTab {
  return (TABS as readonly string[]).includes(param ?? '') ? (param as AnalyseTab) : 'ensemble';
}

/** The period (?mois=) and the nature (?nature=) of the address; 12 months and every nature when absent or unknown. */
export function periodOf(params: URLSearchParams): AnalysePeriod {
  const months = ANALYSE_MONTHS.find((m) => String(m) === params.get('mois')) ?? 12;
  const nature = NATURES.find((n) => n === params.get('nature')) ?? null;
  return { months, nature };
}

/** "1,5" from 1.5; "8" from 8 (one decimal at most, French comma). */
/** One decimal, as shown; signs are read on this value (never "−0 %"). */
export const round1 = (n: number) => Math.round(n * 10) / 10 || 0;

export function pctText(n: number): string {
  const r = Math.abs(round1(n));
  return Number.isInteger(r) ? String(r) : String(r).replace('.', ',');
}

/** The words of a cut's key: 'travaux|b1' -> "Travaux, 500 000 à 2 M DH"; 'inconnu' / 'autre' / 'inconnue' in plain words. */
export function cutName(kind: CutKind, key: string): string {
  switch (kind) {
    case 'natureBand': {
      const [nature = '', band = ''] = key.split('|');
      const n = (NATURES as readonly string[]).includes(nature) ? mt(`nature.${nature}`) : nature;
      const b = (BANDS as readonly string[]).includes(band) ? mt(`reco.band.${band}`) : mt('analyse.key.bandUnknown');
      return mt('analyse.key.natureBand', { nature: n, band: b });
    }
    case 'buyerType':
      return mt(`analyse.key.buyerType.${key}`, { defaultValue: key });
    case 'procedure':
      return (PROCEDURES as readonly string[]).includes(key) ? mt(`procedure.${key}`) : mt('analyse.key.procedureUnknown');
    case 'family':
    case 'zone':
      return key === 'autre' ? mt('analyse.key.autre') : key;
  }
}

/** "Travaux, 500 000 à 2 M DH : 3 gagnés sur 10 (30 %)", or "… — trop peu pour un taux" when the rate is null. */
export function rateSentence(kind: CutKind, c: PatternCut): string {
  const cut = cutName(kind, c.key);
  return c.ratePct === null ? mt('analyse.rate.sentenceFew', { cut, count: c.won, decided: c.decided }) : mt('analyse.rate.sentence', { cut, count: c.won, decided: c.decided, pct: c.ratePct });
}

/** The sentences on top of Gagné / perdu: the nature × size cuts with results, most decided first (4 at most). */
export function topSentences(p: Patterns, max = 4): string[] {
  return [...p.natureBand]
    .filter((c) => c.decided > 0)
    .sort((a, b) => b.decided - a.decided || a.key.localeCompare(b.key))
    .slice(0, max)
    .map((c) => rateSentence('natureBand', c));
}

/** "Voirie : votre prix est en médiane 8 % au-dessus du moins-disant (6 dossiers)" (en dessous when negative). */
export function priceSentence(kind: 'family' | 'natureBand' | 'buyerType', c: PriceCut): string {
  const cut = cutName(kind, c.key);
  if (c.medianGapPct === null) return mt('analyse.price.few', { cut, count: c.n });
  const m = round1(c.medianGapPct);
  if (m === 0) return mt('analyse.price.level', { cut, count: c.n });
  return mt(m > 0 ? 'analyse.price.above' : 'analyse.price.below', { cut, count: c.n, pct: pctText(c.medianGapPct) });
}

/** "+8 %" / "−5,5 %" for a gap. */
export function gapText(n: number | null): string {
  if (n === null) return '';
  const v = round1(n);
  return mt('analyse.price.gap', { sign: v > 0 ? '+' : v < 0 ? '−' : '', pct: pctText(v) });
}

// ---- old results: the form ------------------------------------------------------------------------------

export interface HistoryDraft {
  decidedOn: string;
  result: 'gagne' | 'perdu';
  nature: 'travaux' | 'fournitures' | 'services';
  procedure: string;
  reference: string;
  buyerName: string;
  buyerType: string;
  place: string;
  object: string;
  estimate: string;
  ours: string;
  winner: string;
  basis: 'ht' | 'ttc';
  rank: string;
  note: string;
}
export type HistoryError = 'decidedOn' | 'buyerName' | 'object' | 'estimate' | 'ours' | 'winner' | 'rank';

const amountText = (c: number | null) => (c === null ? '' : formatNumber2(c / 100));

export function historyDraft(r: HistoryRow | null): HistoryDraft {
  return {
    decidedOn: dateText(r?.decidedOn ?? null),
    result: r?.result === 'gagne' ? 'gagne' : 'perdu',
    nature: r?.nature ?? 'travaux',
    procedure: r?.procedure ?? '',
    reference: r?.reference ?? '',
    buyerName: r?.buyerName ?? '',
    buyerType: r?.buyerType ?? '',
    place: r?.place ?? '',
    object: r?.object ?? '',
    estimate: amountText(r?.estimateCentimes ?? null),
    ours: amountText(r?.ourAmountCentimes ?? null),
    winner: amountText(r?.winningAmountCentimes ?? null),
    // Q4: TTC unless said
    basis: r?.amountsBasis ?? 'ttc',
    rank: r?.ourRank === null || r?.ourRank === undefined ? '' : String(r.ourRank),
    note: r?.note ?? '',
  };
}

function amountOf(text: string): number | null | 'invalid' {
  if (!text.trim()) return null;
  const c = parseMoney(text);
  return c === null || c > 100_000_000_000_000 ? 'invalid' : c;
}

/** The fields to save, or what is wrong. */
export function historyFields(d: HistoryDraft): { ok: true; fields: HistoryFields } | { ok: false; errors: HistoryError[] } {
  const errors: HistoryError[] = [];
  const day = parseDateText(d.decidedOn);
  if (day === null || day === 'invalid') errors.push('decidedOn');
  if (!d.buyerName.trim()) errors.push('buyerName');
  if (!d.object.trim()) errors.push('object');
  const estimate = amountOf(d.estimate);
  const ours = amountOf(d.ours);
  const winner = amountOf(d.winner);
  if (estimate === 'invalid') errors.push('estimate');
  if (ours === 'invalid') errors.push('ours');
  if (winner === 'invalid') errors.push('winner');
  let rank: number | null = null;
  if (d.rank.trim()) {
    rank = /^\d{1,3}$/.test(normalizeNumberText(d.rank)) ? Number(normalizeNumberText(d.rank)) : NaN;
    if (!Number.isInteger(rank) || rank < 1 || rank > 999 || (d.result === 'gagne' && rank !== 1)) errors.push('rank');
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    fields: {
      decidedOn: day as string,
      nature: d.nature,
      procedure: (d.procedure || null) as HistoryFields['procedure'],
      reference: d.reference.trim() || null,
      buyerName: d.buyerName.trim(),
      buyerType: (d.buyerType || null) as HistoryFields['buyerType'],
      place: d.place.trim() || null,
      object: d.object.trim(),
      estimateCentimes: estimate as number | null,
      ourAmountCentimes: ours as number | null,
      winningAmountCentimes: winner as number | null,
      amountsBasis: d.basis,
      result: d.result,
      ourRank: rank,
      note: d.note.trim() || null,
    },
  };
}

// ---- old results: pasted from a spreadsheet --------------------------------------------------------------

export interface HistoryPaste {
  rows: HistoryFields[];
  /** Row numbers (1-based, as pasted) that could not be read, and why. */
  errors: { row: number; reason: 'date' | 'result' | 'nature' | 'buyer' | 'object' | 'amount' | 'basis' | 'tooMany' }[];
}

/**
 * The records of a spreadsheet paste, cell by cell, as Excel writes them: a tab between cells (';' when the paste has
 * no tab); a cell in double quotes may hold the separator, a line break, or a quote written twice ("").
 */
export function pasteRecords(text: string): string[][] {
  const t = text.replace(/\r\n?/g, '\n');
  const sep = t.includes('\t') ? '\t' : ';';
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let fresh = true;
  const endCell = () => {
    row.push(cell.trim());
    cell = '';
    fresh = true;
  };
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && fresh && cell.trim() === '') {
      quoted = true;
      cell = '';
      fresh = false;
    } else if (ch === sep) endCell();
    else if (ch === '\n') {
      endCell();
      out.push(row);
      row = [];
    } else {
      cell += ch;
      if (ch.trim()) fresh = false;
    }
  }
  if (cell !== '' || row.length > 0) {
    endCell();
    out.push(row);
  }
  return out;
}
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

/**
 * Rows copied from a spreadsheet (tab-separated; ';' also read): Date · Résultat · Nature · Acheteur · Objet ·
 * Estimation · Votre montant · Montant de l'attributaire · Base (HT / TTC, TTC when empty). A first row naming the
 * columns ("Date", "Objet"…) is the header and is skipped. All or nothing: one bad row = errors, nothing imported.
 */
export function parseHistoryPaste(text: string): HistoryPaste {
  const rows: HistoryFields[] = [];
  const errors: HistoryPaste['errors'] = [];
  pasteRecords(text).forEach((c, i) => {
      const raw = c.join(' ');
      if (raw.trim() === '') return;
      const [date = '', result = '', nature = '', buyer = '', object = '', est = '', ours = '', winner = '', basis = ''] = c;
      const row = i + 1;
      if (rows.length === 0 && errors.length === 0 && /date/i.test(date) && /objet|acheteur/i.test(raw)) return;
      const day = parseDateText(date);
      if (day === null || day === 'invalid') return void errors.push({ row, reason: 'date' });
      const r = fold(result);
      const res = r.startsWith('gagn') ? 'gagne' : r.startsWith('perdu') ? 'perdu' : null;
      if (!res) return void errors.push({ row, reason: 'result' });
      const nat = NATURES.find((n) => fold(nature).startsWith(n.slice(0, 5)));
      if (!nat) return void errors.push({ row, reason: 'nature' });
      if (!buyer) return void errors.push({ row, reason: 'buyer' });
      if (!object) return void errors.push({ row, reason: 'object' });
      const [e, o, w] = [amountOf(est), amountOf(ours), amountOf(winner)];
      if (e === 'invalid' || o === 'invalid' || w === 'invalid') return void errors.push({ row, reason: 'amount' });
      const b = fold(basis);
      if (b && b !== 'ht' && b !== 'ttc') return void errors.push({ row, reason: 'basis' });
      rows.push({
        decidedOn: day,
        nature: nat,
        procedure: null,
        reference: null,
        buyerName: buyer.slice(0, 200),
        buyerType: null,
        place: null,
        object: object.slice(0, 2000),
        estimateCentimes: e,
        ourAmountCentimes: o,
        winningAmountCentimes: w,
        amountsBasis: b === 'ht' ? 'ht' : 'ttc',
        result: res,
        ourRank: res === 'gagne' ? 1 : null,
        note: null,
      });
    });
  if (rows.length > 500) errors.push({ row: 501, reason: 'tooMany' });
  return { rows, errors };
}
