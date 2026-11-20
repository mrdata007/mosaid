/**
 * G-doc option A run: Sonnet reads every document (cascade prompt), the fixed rule in cascade.ts picks the
 * unsure ones, Opus re-reads only those. Two spend gates: the Sonnet step must fit the cap before it starts,
 * and the Opus step's estimate (for the escalated documents only) must fit what is left before it starts.
 */
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { escalationReasons } from './cascade.js';
import { callCostUSD, estimateDoc, estimateModel, formatUSD, targetSize, worstCaseCallUSD } from './cost.js';
import type { DocWithPages } from './labels.js';
import { readDoc, type LoadImage, type ReadResult } from './reader.js';
import { verdictOf, type DocRow, type ModelResult } from './report.js';
import { scoreDoc, summarize } from './score.js';

export const FIRST = 'claude-sonnet-5-5';
export const SECOND = 'claude-opus-5-5';
export const CASCADE_NAME = 'sonnet -> opus';

export interface CascadeCtx {
  client: Anthropic;
  docs: DocWithPages[];
  pagesDir: string;
  loadImage: LoadImage;
  maxUsd: number;
  log: (s: string) => void;
  error: (s: string) => void;
}

export function cascadeEstimate(docs: DocWithPages[]): { first: number; secondAll: number } {
  return { first: estimateModel(FIRST, docs).usd, secondAll: estimateModel(SECOND, docs).usd };
}

interface Read {
  row: DocRow;
  r: ReadResult;
}

const EMPTY = { type: null, ttc: null, ice: null, date: null, number: null };

function result(model: string, rows: DocRow[], cutShort: string[], extra: Partial<ModelResult> = {}): ModelResult {
  const all = summarize(rows.map((r) => r.score));
  const checked = summarize(rows.filter((r) => r.checked).map((r) => r.score));
  const { verdict, why } = verdictOf(all, rows, cutShort);
  return {
    model,
    verdict,
    incompleteWhy: why,
    all,
    checked,
    docs: rows,
    inputTokens: rows.reduce((s, r) => s + r.inputTokens, 0),
    outputTokens: rows.reduce((s, r) => s + r.outputTokens, 0),
    costUSD: rows.reduce((s, r) => s + r.costUSD, 0),
    pagesSent: rows.reduce((s, r) => s + r.pagesSent, 0),
    ...extra,
  };
}

export async function runCascade(ctx: CascadeCtx): Promise<{ results: ModelResult[]; winner: string | null; stopReason: string }> {
  let spent = 0;

  async function readAll(model: string, docs: DocWithPages[], cutShort: string[]): Promise<Map<number, Read>> {
    const out = new Map<number, Read>();
    let apiErrorsInARow = 0;
    for (const [i, d] of docs.entries()) {
      const worst = worstCaseCallUSD(model, estimateDoc(d.pages, model));
      if (spent + worst > ctx.maxUsd) {
        cutShort.push(`budget: next call could pass --max-usd ${formatUSD(ctx.maxUsd)} (spent up to ${formatUSD(spent)})`);
        break;
      }
      const pages = d.pages.map((p) => ({ path: join(ctx.pagesDir, p.name), ...targetSize(p.width, p.height) }));
      const r = await readDoc(ctx.client, model, pages, ctx.loadImage, 'cascade');
      const cost = callCostUSD(model, r.inputTokens, r.outputTokens);
      const billed = r.inputTokens + r.outputTokens > 0;
      spent += billed || r.ok ? cost : r.reason === 'image_error' ? 0 : worst;
      const infra = !r.ok && (r.reason === 'api_error' || r.reason === 'image_error');
      out.set(d.label.row, {
        r,
        row: {
          row: d.label.row,
          pagesSent: d.pages.length,
          pagesTotal: d.label.pages,
          checked: d.label.checkedByAli,
          score: infra ? EMPTY : scoreDoc(d.label, r.ok ? r.answer : null),
          inputTokens: r.inputTokens,
          outputTokens: r.outputTokens,
          costUSD: cost,
          ...(r.ok ? {} : { error: r.reason }),
        },
      });
      ctx.log(`[${i + 1}/${docs.length}] row ${d.label.row}: ${r.ok ? 'ok' : r.reason} (${formatUSD(cost)})`);
      if (infra) ctx.error(`row ${d.label.row}: ${r.ok ? '' : r.detail}`);
      apiErrorsInARow = !r.ok && r.reason === 'api_error' ? apiErrorsInARow + 1 : 0;
      if (apiErrorsInARow >= 3) {
        cutShort.push('stopped after 3 API errors in a row');
        break;
      }
    }
    return out;
  }

  // Step 1: Sonnet on everything.
  ctx.log('');
  ctx.log(`== step 1: ${FIRST} on ${ctx.docs.length} documents ==`);
  const firstCut: string[] = [];
  const first = await readAll(FIRST, ctx.docs, firstCut);
  const firstRows = ctx.docs.flatMap((d) => (first.has(d.label.row) ? [first.get(d.label.row)!.row] : []));
  const sonnet = result(`${FIRST} (step 1 alone)`, firstRows, firstCut);
  if (firstCut.length > 0) {
    return { results: [sonnet], winner: null, stopReason: `step 1 cut short: ${firstCut.join('; ')}` };
  }

  // The rule. A failed Sonnet read always goes to Opus.
  const reasons = new Map<number, string[]>();
  for (const d of ctx.docs) {
    const { r } = first.get(d.label.row)!;
    reasons.set(d.label.row, r.ok ? escalationReasons(r.answer, r.signals!) : [`sonnet_${r.reason}`]);
  }
  const unsure = ctx.docs.filter((d) => reasons.get(d.label.row)!.length > 0);
  const counts: Record<string, number> = {};
  for (const rs of reasons.values()) for (const c of rs) counts[c] = (counts[c] ?? 0) + 1;
  const est = estimateModel(SECOND, unsure).usd;
  ctx.log('');
  ctx.log(`Rule: ${unsure.length}/${ctx.docs.length} documents go to ${SECOND} (${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'})`);
  ctx.log(`Spent so far ${formatUSD(spent)}; ${SECOND} on those: about ${formatUSD(est)}; cap ${formatUSD(ctx.maxUsd)}.`);

  const secondCut: string[] = [];
  let second = new Map<number, Read>();
  if (spent + est > ctx.maxUsd) {
    secondCut.push(`step 2 not run: estimate ${formatUSD(est)} on top of ${formatUSD(spent)} passes --max-usd ${formatUSD(ctx.maxUsd)}`);
  } else if (unsure.length > 0) {
    ctx.log('');
    ctx.log(`== step 2: ${SECOND} on ${unsure.length} documents ==`);
    second = await readAll(SECOND, unsure, secondCut);
  }

  // Combined: Opus's answer replaces Sonnet's for an escalated document; costs add up.
  const combinedRows: DocRow[] = ctx.docs.map((d) => {
    const s = first.get(d.label.row)!.row;
    const rs = reasons.get(d.label.row)!;
    if (rs.length === 0) return { ...s, escalated: false, reasons: [] };
    const o = second.get(d.label.row)?.row;
    if (o === undefined) return { ...s, escalated: true, reasons: rs, error: s.error ?? 'not_escalated_budget' };
    return {
      ...o,
      inputTokens: s.inputTokens + o.inputTokens,
      outputTokens: s.outputTokens + o.outputTokens,
      costUSD: s.costUSD + o.costUSD,
      escalated: true,
      reasons: rs,
    };
  });
  const combined = result(CASCADE_NAME, combinedRows, secondCut, { escalated: unsure.length, reasonCounts: counts });
  const winner = combined.verdict === 'PASS' ? CASCADE_NAME : null;
  const stopReason = winner !== null ? 'passed' : secondCut.length > 0 ? secondCut.join('; ') : `combined reader ${combined.verdict}`;
  return { results: [{ ...sonnet, costCounted: false }, combined], winner, stopReason };
}
