// Offline evaluation of the shared notice reader's trade tags (tags 1.2.0): replays RECORDED model outputs (no call,
// no cost) through today's quote check and post-filters, and scores the trade codes per notice against the final
// truth of a labelled run. Final truth = the labeller's gold set with the independent judge's verdicts applied on the
// disputed (notice, code) pairs. This measures the code side only (quote check + post-filters on outputs recorded with
// an older prompt); the real number of a new prompt needs a paid re-run on the same notices.
import type { NoticeTags } from '../../../knowledge/src/notice-tags.js';
import { postFilter, type PostFilterReason } from './post-filter.js';
import { checkItems, tagRules, type AnswerItem, type NoticeSource } from './quote-check.js';

export interface EvalNotice {
  id: string;
  object: string | null;
  qualification_text?: string | null;
  activity_domains?: string | null;
  agrements?: string | null;
  meeting?: string | null;
  lots?: { lotNo: number; object?: string | null; qualification_text?: string | null; agrements?: string | null }[];
}
export interface RecordedItem {
  code: string;
  kind: 'trade' | 'req';
  span: string;
  field: string;
  lotNo: number | null;
}
export interface Dispute {
  case: number;
  notice_id: string;
  code: string;
}
export interface Verdict {
  case: number;
  applies: boolean;
}

const str = (v: string | null | undefined) => (typeof v === 'string' && v !== '' ? v : undefined);

/** A labelled notice as the reader's source (same fields as notice_reader.claim gives). */
export function toSource(n: EvalNotice): NoticeSource {
  const notice: NoticeSource['notice'] = {};
  for (const k of ['object', 'qualification_text', 'activity_domains', 'agrements', 'meeting'] as const) {
    const v = str(n[k]);
    if (v) notice[k] = v;
  }
  const lots = (n.lots ?? []).map((l) => {
    const o: NonNullable<NoticeSource['lots']>[number] = { lot_no: l.lotNo };
    for (const k of ['object', 'qualification_text', 'agrements'] as const) {
      const v = str(l[k]);
      if (v) o[k] = v;
    }
    return o;
  });
  return lots.length > 0 ? { notice, lots } : { notice };
}

/** Gold codes per notice, the judge's verdicts applied on the disputed pairs (applies = in, else out). */
export function finalTruth(gold: Record<string, string[]>, disputes: readonly Dispute[], verdicts: readonly Verdict[]): Map<string, Set<string>> {
  const truth = new Map(Object.entries(gold).map(([k, v]) => [k, new Set(v)]));
  const byCase = new Map(verdicts.map((v) => [v.case, v.applies]));
  for (const d of disputes) {
    const applies = byCase.get(d.case);
    if (applies === undefined) throw new Error(`no verdict for case ${d.case}`);
    const s = truth.get(d.notice_id) ?? new Set<string>();
    if (applies) s.add(d.code);
    else s.delete(d.code);
    truth.set(d.notice_id, s);
  }
  return truth;
}

export interface Replayed {
  trades: Map<string, Set<string>>;
  dropped: { quote: number; postFilter: Record<PostFilterReason, number> };
}

/** Recorded outputs -> quote check (today's lists) -> post-filters (unless off) -> trade codes per notice. */
export function replay(notices: readonly EvalNotice[], recorded: Map<string, readonly RecordedItem[]>, tags: NoticeTags, opts: { postFilter: boolean }): Replayed {
  const rules = tagRules(tags);
  const trades = new Map<string, Set<string>>();
  const dropped: Replayed['dropped'] = { quote: 0, postFilter: { category_only: 0, road_drainage: 0, study_service: 0, road_not_building: 0, framing_only: 0 } };
  for (const n of notices) {
    const src = toSource(n);
    const answer: AnswerItem[] = (recorded.get(n.id) ?? []).map((i) => ({ code: i.code, lot: i.lotNo, field: i.field, quote: i.span }));
    const checked = checkItems(src, answer, rules, new Set((src.lots ?? []).map((l) => l.lot_no)));
    dropped.quote += checked.reasons.filter((r) => r !== 'duplicate').length;
    let items = checked.items;
    if (opts.postFilter) {
      const pf = postFilter(src, items, rules);
      items = pf.items;
      for (const r of pf.reasons) dropped.postFilter[r]++;
    }
    trades.set(n.id, new Set(items.filter((i) => i.kind === 'trade').map((i) => i.code)));
  }
  return { trades, dropped };
}

export interface Score {
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  falsePositives: string[];
  falseNegatives: string[];
}

/** Micro-averaged precision / recall of the trade codes per notice. */
export function score(pred: Map<string, Set<string>>, truth: Map<string, Set<string>>): Score {
  let tp = 0;
  const falsePositives: string[] = [];
  const falseNegatives: string[] = [];
  for (const id of new Set([...pred.keys(), ...truth.keys()])) {
    const p = pred.get(id) ?? new Set<string>();
    const t = truth.get(id) ?? new Set<string>();
    for (const c of p) (t.has(c) ? tp++ : falsePositives.push(`${id}:${c}`));
    for (const c of t) if (!p.has(c)) falseNegatives.push(`${id}:${c}`);
  }
  const fp = falsePositives.length;
  const fn = falseNegatives.length;
  return { tp, fp, fn, precision: tp + fp === 0 ? 1 : tp / (tp + fp), recall: tp + fn === 0 ? 1 : tp / (tp + fn), falsePositives, falseNegatives };
}
