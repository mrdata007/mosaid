// Marchés AI (0140 / 0141; contract ops/ai.ts): the pure part of the screens. The AI only proposes; the person ticks
// and corrects, and only what is ticked goes to ai_proposals.accept_reading. Amounts are typed in DH and sent in
// centimes (parseMoney: digits only, no arithmetic); dates stay Casablanca wall-clock text (parseLocalText: never
// converted). Lines never carry a price: the AI never prices. USD figures are micro-USD from the server / 1e6.
import { AI_HEADER_FIELDS, type AiReadingSelection, type AiTenderHeader, type AiTenderReading } from '@erp/contract';
import { formatNumber2 } from '../../i18n/format';
import { moneyInput, parseMoney, normalizeNumberText } from '../../views/form/parse';
import { localText, parseLocalText } from './logic';

export type HeaderKey = keyof AiTenderHeader;
export type HeaderKind = 'text' | 'long' | 'money' | 'local' | 'days';

/** The input each header field gets. */
export const HEADER_KIND: Record<HeaderKey, HeaderKind> = {
  reference: 'text',
  buyer_name: 'text',
  object: 'long',
  estimate_centimes: 'money',
  caution_centimes: 'money',
  submission_deadline: 'local',
  opening_at: 'local',
  site_visit_at: 'local',
  offer_validity_days: 'days',
  place: 'text',
  qualification_text: 'long',
};

/** Longest text the server takes per text field (contract AiTenderHeader). */
const TEXT_MAX: Partial<Record<HeaderKey, number>> = { reference: 100, buyer_name: 200, object: 2000, place: 200, qualification_text: 1000 };

const AI_MODEL_FAMILIES: readonly [RegExp, string][] = [
  [/(?:^|[./-])claude(?=$|[.\d/-])/i, 'Claude'],
  [/(?:^|[./-])gemini(?=$|[.\d/-])/i, 'Gemini'],
  [/(?:^|[./-])gpt(?=$|[.\d/-])/i, 'GPT'],
  [/(?:^|[./-])qwen(?=$|[.\d/-])/i, 'Qwen'],
  [/(?:^|[./-])glm(?=$|[.\d/-])/i, 'GLM'],
  [/(?:^|[./-])ergo(?=$|[.\d/-])/i, 'Ergo'],
];

/** Human-friendly AI family label so internal model IDs (e.g. claude-sonnet-5-5, Qwen/Qwen4-35B-A3B) never show raw in UI. */
export function aiModelLabel(raw: string): string {
  const s = raw.trim();
  for (const [pattern, label] of AI_MODEL_FAMILIES) {
    if (pattern.test(s)) return label;
  }
  return s;
}

/** The proposed value as the person sees it in the input. */
export function headerInput(key: HeaderKey, value: unknown): string {
  if (value === undefined || value === null) return '';
  switch (HEADER_KIND[key]) {
    case 'money':
      return moneyInput(value as number);
    case 'local':
      return localText(value as string);
    case 'days':
      return String(value);
    default:
      return String(value);
  }
}

/** The typed text back to the value the op takes; 'invalid' when it is not one (empty included: untick instead). */
export function parseHeaderInput(key: HeaderKey, text: string): string | number | 'invalid' {
  const t = text.trim();
  if (t === '') return 'invalid';
  switch (HEADER_KIND[key]) {
    case 'money': {
      const c = parseMoney(t);
      return c === null || c < 0 || c > 100_000_000_000_000 ? 'invalid' : c;
    }
    case 'local': {
      const v = parseLocalText(t);
      return v === null || v === 'invalid' ? 'invalid' : v;
    }
    case 'days': {
      const td = normalizeNumberText(t);
      if (!/^\d{1,4}$/.test(td)) return 'invalid';
      const n = Number(td);
      return n >= 1 && n <= 3650 ? n : 'invalid';
    }
    default:
      return t.length > (TEXT_MAX[key] ?? 2000) ? 'invalid' : t;
  }
}

export interface ReviewState {
  header: Partial<Record<HeaderKey, { on: boolean; text: string }>>;
  lots: boolean[];
  papers: boolean[];
  lines: boolean[];
}

/** The header fields of a reading, in the contract's order (only those the AI gave). */
export function headerKeys(reading: AiTenderReading): HeaderKey[] {
  return AI_HEADER_FIELDS.filter((k) => reading.header[k] !== undefined);
}

/** Everything ticked, each value as proposed. */
export function initialReview(reading: AiTenderReading, flags: readonly string[] = []): ReviewState {
  // Document-wide warnings require explicit choices, even on intact rows.
  const safe = !flags.some(f => f !== 'champs_ecartes');
  const header: ReviewState['header'] = {};
  for (const k of headerKeys(reading)) header[k] = { on: safe && !reading.dropped.includes(k), text: headerInput(k, reading.header[k]) };
  return { header, lots: reading.lots.map(() => safe), papers: reading.papers.map(() => safe), lines: reading.lines.map(() => safe) };
}

/**
 * Only the ticked parts, the header with the values as the person left them. `bad` = ticked header fields whose text
 * is not a value (nothing is sent then).
 */
export function buildSelection(reading: AiTenderReading, s: ReviewState): { selection: AiReadingSelection; bad: HeaderKey[] } {
  const header: Record<string, unknown> = {};
  const bad: HeaderKey[] = [];
  for (const k of headerKeys(reading)) {
    const h = s.header[k];
    if (!h?.on) continue;
    const v = parseHeaderInput(k, h.text);
    if (v === 'invalid') bad.push(k);
    else header[k] = v;
  }
  return {
    selection: {
      header: header as AiTenderHeader,
      lots: reading.lots.filter((_, i) => s.lots[i]),
      papers: reading.papers.filter((_, i) => s.papers[i]),
      lines: reading.lines.filter((_, i) => s.lines[i]),
    },
    bad,
  };
}

/** Nothing ticked at all. */
export function selectionEmpty(sel: AiReadingSelection): boolean {
  return Object.keys(sel.header).length === 0 && sel.lots.length === 0 && sel.papers.length === 0 && sel.lines.length === 0;
}

/** Micro-USD -> "12,35" (2 decimals; the server's integer divided for display only). */
export function usdText(micro: number): string {
  return formatNumber2(micro / 1_000_000);
}

export const AI_FLAGS = ['consigne_suspecte', 'tronque', 'champs_ecartes'] as const;
export type AiFlagName = (typeof AI_FLAGS)[number];

/** The known flags of a proposal, most serious first (an unknown flag is not drawn). */
export function knownFlags(flags: readonly string[]): AiFlagName[] {
  return AI_FLAGS.filter((f) => flags.includes(f));
}

/** Failure codes of a proposal said in plain words (marches:ai.failure.*); anything else: 'other'. */
export const AI_FAILURES = ['pack_changed', 'too_large', 'document_unreadable', 'model_timeout', 'model_error', 'model_refused', 'bad_answer'] as const;
export function failureKey(code: string | null): string {
  return (AI_FAILURES as readonly string[]).includes(code ?? '') ? (code as string) : 'other';
}

/** The AI buttons of a tender: only to a manager, only while it is open (repéré / étude / préparation). */
export function aiCanRun(t: { canManage: boolean; stage: string }): boolean {
  return t.canManage && (t.stage === 'repere' || t.stage === 'etude' || t.stage === 'preparation');
}
