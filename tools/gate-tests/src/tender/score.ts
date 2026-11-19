import { FIELD_KIND, SCORED, type Field, type Kind, type PriceLine, type TenderLabel } from './labels.js';

/** What the model answers per document kind (see reader.ts schemas). */
export interface RCAnswer {
  deadline_date: string | null;
  deadline_time: string | null;
  caution_provisoire: number | null;
  estimation: number | null;
  qualification: string | null;
  visite: string | null;
  ouverture_date: string | null;
  papers: string[];
}
export interface CPSAnswer {
  penalty_per_mille: number | null;
  payment_days: number | null;
}
export interface BPUAnswer {
  price_lines: { no: string; unit: string; quantity: number | null }[];
}
export interface AnswerMap {
  RC: RCAnswer;
  CPS: CPSAnswer;
  BPU: BPUAnswer;
}

/** Per kind: undefined = no such file; 'unread' = API or image error (not scored); null = model failed (scored wrong); else the answer. */
export type KindResult<K extends Kind> = AnswerMap[K] | null | 'unread' | undefined;
export type Results = { [K in Kind]?: KindResult<K> };

/** Pass marks [Call, Ali to confirm]: money and dates must be right, lists a bit less strict. */
export const PASS_MARKS: Record<Field, number> = {
  deadline_date: 0.95,
  deadline_time: 0.95,
  caution: 0.95,
  estimation: 0.95,
  qualification: 0.9,
  visite: 0.9,
  ouverture: 0.9,
  penalty: 0.95,
  payment_days: 0.95,
  papers: 0.9,
  price_lines: 0.9,
};

export const FIELD_NAMES: Record<Field, string> = {
  deadline_date: 'deadline day',
  deadline_time: 'deadline hour',
  caution: 'caution provisoire',
  estimation: 'estimate',
  qualification: 'qualification / classe',
  visite: 'site visit',
  ouverture: 'opening day',
  penalty: 'penalty rate',
  payment_days: 'payment days',
  papers: 'papers list (exact set)',
  price_lines: 'price lines (all no., unit, qty)',
};

const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
const alnum = (s: string): string => fold(s).replace(/[^a-z0-9]/g, '');

/** "10h30", "10:30", "10 h", "10H00" -> "10:30"; null when not a time. */
export function normTime(s: string): string | null {
  const m = /^\s*(\d{1,2})\s*(?:[h:.]\s*(\d{2})?)\s*$/i.exec(s);
  if (m === null) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? '0');
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

const sameNum = (a: number | null | undefined, b: number): boolean => a !== null && a !== undefined && Math.abs(a - b) < 0.005;

export function sameLines(got: PriceLine[], want: PriceLine[]): boolean {
  if (got.length !== want.length) return false;
  const key = (l: PriceLine): string => `${alnum(l.no)}|${alnum(l.unit)}|${l.quantity === null ? '' : String(Math.round(l.quantity * 1000) / 1000)}`;
  const a = got.map(key).sort();
  const b = want.map(key).sort();
  return a.every((k, i) => k === b[i]);
}

export function samePapers(got: string[], want: string[]): boolean {
  const a = [...new Set(got.map(alnum))].sort();
  const b = [...new Set(want.map(alnum))].sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/** Per field: true/false when it applies, null when it does not (no label, no file, or file not read). */
export type TenderScore = Record<Field, boolean | null>;

export function scoreTender(label: TenderLabel, res: Results): TenderScore {
  const out = {} as TenderScore;
  const rc = res.RC === 'unread' ? null : res.RC;
  const cps = res.CPS === 'unread' ? null : res.CPS;
  const bpu = res.BPU === 'unread' ? null : res.BPU;
  for (const f of SCORED) {
    const want = label[f];
    const r = res[FIELD_KIND[f]];
    if (want === null || r === undefined || r === 'unread') {
      out[f] = null;
      continue;
    }
    if (r === null) {
      out[f] = false;
      continue;
    }
    switch (f) {
      case 'deadline_date':
        out[f] = rc?.deadline_date?.trim() === want;
        break;
      case 'deadline_time': {
        const got = rc?.deadline_time == null ? null : normTime(rc.deadline_time);
        out[f] = got !== null && got === normTime(want as string);
        break;
      }
      case 'caution':
        out[f] = sameNum(rc?.caution_provisoire, want as number);
        break;
      case 'estimation':
        out[f] = sameNum(rc?.estimation, want as number);
        break;
      case 'qualification':
        out[f] = rc?.qualification != null && alnum(rc.qualification) === alnum(want as string);
        break;
      case 'visite':
        out[f] = rc?.visite != null && alnum(rc.visite) === alnum(want as string);
        break;
      case 'ouverture':
        out[f] = rc?.ouverture_date?.trim() === want;
        break;
      case 'penalty':
        out[f] = sameNum(cps?.penalty_per_mille, want as number);
        break;
      case 'payment_days':
        out[f] = cps?.payment_days === want;
        break;
      case 'papers':
        out[f] = rc != null && samePapers(rc.papers, want as string[]);
        break;
      case 'price_lines':
        out[f] = bpu != null && sameLines(bpu.price_lines, want as PriceLine[]);
        break;
    }
  }
  return out;
}

export interface FieldRate {
  correct: number;
  n: number;
  rate: number | null;
}
export type Summary = Record<Field, FieldRate>;

export function summarize(scores: TenderScore[]): Summary {
  const out = {} as Summary;
  for (const f of SCORED) {
    const app = scores.map((s) => s[f]).filter((v): v is boolean => v !== null);
    const correct = app.filter(Boolean).length;
    out[f] = { correct, n: app.length, rate: app.length === 0 ? null : correct / app.length };
  }
  return out;
}

/** Every field with data meets its mark; no data at all does not pass. */
export function passes(s: Summary): boolean {
  const withData = SCORED.filter((f) => s[f].n > 0);
  return withData.length > 0 && withData.every((f) => (s[f].rate ?? 0) >= PASS_MARKS[f]);
}
