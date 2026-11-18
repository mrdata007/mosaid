import { formatUSD } from '../doc/cost.js';
import { passesPhase1, summarizeDocs, type DocScore, type Summary } from '../../../../knowledge/src/score.js';
import { GROUPS, type Group } from './truth.js';

export type Verdict = 'PASS' | 'FAIL' | 'INCOMPLETE' | 'NONE';

/** One document in the report: its number in truth.csv order only, never a file name or any value. */
export interface DocRow {
  n: number;
  docType: string;
  group: Group;
  score: DocScore | null;
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
  /** Failure code: refusal, parse_failed (scored wrong), api_error, image_error, cannot_open (not scored). */
  error: string | null;
}

export interface Attempt {
  model: string;
  docs: DocRow[];
  passed: boolean;
}

export interface TypeResult {
  docType: string;
  attempts: Attempt[];
}

/** Errors that are not the model's fault: the document was not read, so it is not scored. */
export const isInfra = (e: string | null): boolean => e === 'api_error' || e === 'image_error' || e === 'cannot_open';

export interface GroupResult {
  group: Group;
  verdict: Verdict;
  why: string[];
  /** Per doc type: model that gave the final reading and its summary for this group. */
  /** `notRead` = documents of the type not read (infra error): the type cannot meet the marks then. */
  types: { docType: string; model: string; docs: number; notRead: number; summary: Summary; passes: boolean }[];
}

const finalAttempt = (t: TypeResult): Attempt | undefined => t.attempts[t.attempts.length - 1];

/** Verdict per group from each doc type's final attempt. `globalWhy` makes every group with documents INCOMPLETE; `expected` = documents planned per group (a group cut before its first read is INCOMPLETE, not NONE). */
export function groupResults(types: TypeResult[], globalWhy: string[], expected: Record<Group, number>): GroupResult[] {
  return GROUPS.map((group): GroupResult => {
    const why: string[] = [];
    const rows: GroupResult['types'] = [];
    let docs = 0;
    for (const t of types) {
      const a = finalAttempt(t);
      if (a === undefined) continue;
      const mine = a.docs.filter((d) => d.group === group);
      if (mine.length === 0) continue;
      docs += mine.length;
      const bad = mine.filter((d) => isInfra(d.error));
      if (bad.length > 0) why.push(`${t.docType}: ${bad.length} document(s) not read (${[...new Set(bad.map((d) => d.error))].join(', ')})`);
      const scores = mine.flatMap((d) => (d.score === null ? [] : [d.score]));
      const summary = summarizeDocs(scores);
      rows.push({ docType: t.docType, model: a.model, docs: mine.length, notRead: bad.length, summary, passes: bad.length === 0 && scores.length > 0 && passesPhase1(summary) });
    }
    if (docs === 0 && expected[group] === 0) return { group, verdict: 'NONE', why: [], types: [] };
    const allWhy = [...globalWhy, ...why];
    if (allWhy.length > 0) return { group, verdict: 'INCOMPLETE', why: allWhy, types: rows };
    return { group, verdict: rows.every((r) => r.passes) ? 'PASS' : 'FAIL', why: [], types: rows };
  });
}

const pct = (r: number): string => `${(r * 100).toFixed(1)}%`;

export interface ReportInput {
  sector: string;
  /** Packs used for every reading, e.g. commun@1.2.0+btp@1.1.0 (the string set-ai-switch --pack-version takes). */
  packVersion: string;
  types: TypeResult[];
  groups: GroupResult[];
  globalWhy: string[];
  /** Doc types of the loaded packs that have no truth rows. */
  untested: string[];
  maxPages: number;
}

export function renderReport(r: ReportInput): string {
  const out: string[] = [`# sector-test: ${r.sector}`, '', `Packs: ${r.packVersion}`, ''];
  out.push('Verdict per group (the exit code follows the printed group only):', '');
  for (const g of r.groups) out.push(`- ${g.group}: ${g.verdict}${g.why.length > 0 ? ` (${g.why.join('; ')})` : ''}`);
  if (r.globalWhy.length > 0) out.push('', `Incomplete because: ${r.globalWhy.join('; ')}`);
  if (r.untested.length > 0) out.push('', `Non testé (no truth rows): ${r.untested.join(', ')}`);
  out.push('', 'Marks: dates and amounts >= 95%, other fields >= 90%, no invented field.');
  for (const g of r.groups) {
    if (g.types.length === 0) continue;
    out.push('', `## Group ${g.group}: ${g.verdict}`, '', '| Doc type | Model (final) | Docs | Dates + amounts | Other fields | Invented | Failed checks | Meets marks |', '|---|---|---|---|---|---|---|---|');
    for (const t of g.types) {
      out.push(`| ${t.docType} | ${t.model} | ${t.docs} | ${pct(t.summary.moneyDateRate)} | ${pct(t.summary.otherRate)} | ${t.summary.invented} | ${t.summary.checkFails} | ${t.notRead > 0 ? 'incomplete' : t.passes ? 'yes' : 'NO'} |`);
    }
  }
  for (const t of r.types) {
    out.push('', `## Doc type ${t.docType}`);
    for (const a of t.attempts) {
      const cost = a.docs.reduce((s, d) => s + d.costUSD, 0);
      out.push('', `### ${a.model}: ${a.passed ? 'passed' : 'did not pass'} (${formatUSD(cost)})`, '', '| Doc | Group | Tokens in | Tokens out | Cost | Invented keys | Missed keys | Failed checks | Error |', '|---|---|---|---|---|---|---|---|---|');
      for (const d of a.docs) {
        const inv = d.score?.invented.join(', ') ?? '';
        const miss = d.score?.missed.join(', ') ?? '';
        const fc = d.score?.checks.filter((c) => c.result === 'fail').map((c) => c.id).join(', ') ?? '';
        out.push(`| #${d.n} | ${d.group} | ${d.inputTokens} | ${d.outputTokens} | ${formatUSD(d.costUSD)} | ${inv || '-'} | ${miss || '-'} | ${fc || '-'} | ${d.error ?? '-'} |`);
      }
    }
  }
  const total = r.types.flatMap((t) => t.attempts).reduce((s, a) => s + a.docs.reduce((x, d) => x + d.costUSD, 0), 0);
  out.push('', `Total cost: ${formatUSD(total)}`, '');
  return out.join('\n');
}

export function reportJson(r: ReportInput): unknown {
  return { sector: r.sector, packVersion: r.packVersion, maxPages: r.maxPages, groups: r.groups, globalWhy: r.globalWhy, untested: r.untested, types: r.types };
}
