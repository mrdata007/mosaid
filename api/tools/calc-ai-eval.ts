// Mosaid IA of the Calculateur: labelled evaluation (phase 4a). Runs every case of tools/calc-ai-eval/cases.ts through the
// SAME prompts and parsers the product uses (src/ai/calc-ai.ts) and scores the answer against the labels:
//   suggest   template hit, quantity error (mean relative error over the labelled variables), parse failures (a template-only
//             answer, with no quantity, is a valid proposal)
//   bordereau (#414: on the sections of the calculation linked to the tender) printed quantities untouched, a guess only where none is
//             printed, a label per section, lines of one trade grouped together / different trades apart, one line per section
//   prices    printed-price row recall and precision (a row counts only with the right price in centimes)
// Prints a table, the tokens and the total cost (USD and DH).
//
//   npm run calc-ai-eval -- --dry-run                     mocked model, nothing paid, no key needed (shows the pipeline)
//   ANTHROPIC_API_KEY=... npm run calc-ai-eval -- --yes-paid [--model claude-sonnet-5-5] [--only suggest|bordereau|prices]
//
// A REAL RUN COSTS MONEY and needs Ali's yes: it needs --yes-paid AND ANTHROPIC_API_KEY in the environment (the key is passed
// to the existing client builder realModelClient only, never printed, never logged). Hard cap 30 DH (--cap-dh, 1 USD = 10 DH,
// --usd-dh): it refuses to start when the ESTIMATED cost is over the cap, and before each call it stops when the spent amount
// plus that call's worst case would pass the cap. Models: only the ones the database prices (PRICED_MODELS).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildBordereauPrompt, buildPricesPrompt, buildSuggestPrompt, parseBordereau, parsePrices, parseSuggest, type CalcAiBordereauFact, type CalcAiTemplateFact } from '../src/ai/calc-ai.js';
import { PRICED_MODELS, type ModelClient, type ModelDocument, type ModelRequest, type ModelUsage } from '../src/ai/client.js';
import { extractJson } from '../src/ai/tender-read.js';
import { BORDEREAU_CASES, PRICES_CASES, SUGGEST_CASES } from './calc-ai-eval/cases.js';

// ---- arguments -------------------------------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const opt = (n: string, d: string) => (argv.includes(n) ? (argv[argv.indexOf(n) + 1] ?? d) : d);
const DRY = flag('--dry-run');
const MODEL = opt('--model', 'claude-sonnet-5-5');
const USD_DH = Number(opt('--usd-dh', '10'));
const CAP_DH = Number(opt('--cap-dh', '30'));
const ONLY = opt('--only', 'all');
const OUT_CAP = 6000; // max output tokens of one eval call (the product uses 16 000): bounds the worst case of a call
if (!Number.isFinite(USD_DH) || USD_DH <= 0 || !Number.isFinite(CAP_DH) || CAP_DH <= 0 || CAP_DH > 30) fail('cap-dh must be between 0 and 30, usd-dh above 0');
if (!(PRICED_MODELS as readonly string[]).includes(MODEL)) fail(`model must be one of: ${PRICED_MODELS.join(', ')}`);
function fail(msg: string): never {
  console.error(`calc-ai-eval: ${msg}`);
  process.exit(2);
}

// ---- cost (USD per million tokens, as app._ai_price in 0140) ---------------------------------------------------------------
function price(model: string, inTok: number) {
  if (model === 'claude-haiku-5-5') return inTok > 100_000 ? { i: 0.5, o: 2.5, w: 0.625, r: 0.05 } : { i: 0.1, o: 0.5, w: 0.125, r: 0.01 };
  if (model === 'claude-sonnet-5-5') return { i: 2, o: 10, w: 2.5, r: 0.1 };
  return { i: 4, o: 20, w: 5, r: 0.2 };
}
const usd = (m: string, u: ModelUsage) => {
  const p = price(m, u.inputTokens + u.cacheWriteTokens + u.cacheReadTokens);
  return (u.inputTokens * p.i + u.outputTokens * p.o + u.cacheWriteTokens * p.w + u.cacheReadTokens * p.r) / 1e6;
};
const dh = (x: number) => x * USD_DH;

// ---- the cases as requests -------------------------------------------------------------------------------------------------
const seed = (k: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../db/seed/calc-templates/${k}.json`, import.meta.url)), 'utf8')) as {
  key: string;
  name: { fr: string; ar: string };
  variables: { key: string; label: { fr: string }; unit?: string }[];
};
const TEMPLATES: CalcAiTemplateFact[] = [
  'atelier_fabrication', 'btp_gros_oeuvre', 'btp_second_oeuvre', 'charpente_metallique', 'libre', 'menuiserie', 'negoce', 'peinture', 'services', 'transport_logistique',
].map((k) => {
  const t = seed(k);
  return { key: t.key, nameFr: t.name.fr, nameAr: t.name.ar, variables: t.variables.map((v) => ({ key: v.key, labelFr: v.label.fr, unit: v.unit ?? null })) };
});

interface Job {
  id: string;
  task: 'suggest' | 'bordereau' | 'prices';
  req: ModelRequest;
  estIn: number;
  estOut: number;
}
const base = { model: MODEL, maxOutputTokens: OUT_CAP };
const chars = (r: { system: string; cacheable: string; perCall: string; instruction: string }) => (r.system.length + r.cacheable.length + r.perCall.length + r.instruction.length) / 3;
const jobs: Job[] = [];
if (ONLY === 'all' || ONLY === 'suggest')
  for (const c of SUGGEST_CASES) {
    const p = buildSuggestPrompt({ description: c.description, templates: TEMPLATES });
    jobs.push({ id: c.id, task: 'suggest', req: { ...base, ...p, documents: [] }, estIn: chars(p), estOut: 250 });
  }
if (ONLY === 'all' || ONLY === 'bordereau')
  for (const c of BORDEREAU_CASES) {
    const p = buildBordereauPrompt({ hasGroups: c.hasGroups, lines: c.lines });
    jobs.push({ id: c.id, task: 'bordereau', req: { ...base, ...p, documents: [] }, estIn: chars(p), estOut: 150 + 70 * c.lines.length });
  }
if (ONLY === 'all' || ONLY === 'prices')
  for (const c of PRICES_CASES) {
    const p = buildPricesPrompt();
    const data = readFileSync(fileURLToPath(new URL(`./calc-ai-eval/samples/${c.file}`, import.meta.url)));
    const doc: ModelDocument = { mime: 'application/pdf', data, title: c.file };
    jobs.push({ id: c.id, task: 'prices', req: { ...base, ...p, documents: [doc] }, estIn: chars(p) + 3000 * c.pages, estOut: 150 + 80 * c.rows.length });
  }
if (jobs.length === 0) fail('nothing to run (--only suggest|bordereau|prices|all)');

// Estimate: the expected tokens with a 2x safety margin, and the worst case (every call to its output cap).
const estimateUsd = jobs.reduce((s, j) => s + usd(MODEL, { inputTokens: j.estIn * 2, outputTokens: j.estOut * 2, cacheWriteTokens: 0, cacheReadTokens: 0 }), 0);
const worstOf = (j: Job) => usd(MODEL, { inputTokens: j.estIn * 2, outputTokens: OUT_CAP, cacheWriteTokens: 0, cacheReadTokens: 0 });

// ---- the model: real (paid) or mocked ---------------------------------------------------------------------------------------
const answerFor = (j: Job): string => {
  // Mock answers = the labels, with a few deliberate mistakes so the table shows what a miss looks like.
  if (j.task === 'suggest') {
    const c = SUGGEST_CASES.find((x) => x.id === j.id)!;
    const t = c.id === 's7' ? 'libre' : c.template;
    const answers = Object.entries(c.answers).map(([key, v]) => ({ key, value: String(c.id === 's3' && key === 'hauteur' ? 2.8 : v).replace('.', ',') }));
    return JSON.stringify({ template_key: t, title: c.description.slice(0, 40), answers });
  }
  if (j.task === 'bordereau') {
    const c = BORDEREAU_CASES.find((x) => x.id === j.id)!;
    const groupOf = (n: number) => c.together.findIndex((set) => set.includes(n));
    return JSON.stringify({
      groups: c.hasGroups ? [] : c.together.map((_, i) => ({ title: `Groupe ${i + 1}` })),
      lines: c.lines
        .filter((l) => !(c.id === 'b3' && l.n === 6)) // a skipped section keeps its title
        .map((l) => ({
          n: l.n,
          group: c.hasGroups ? null : c.id === 'b2' && l.n === 7 ? 0 : groupOf(l.n),
          label: l.designation.slice(0, 80),
          // a quantity only where none is printed (b1 line 7 is deliberately wrong: 3 instead of nothing); printed ones are 'corrected' to show they are ignored
          ...(l.quantity === null ? { quantity: c.id === 'b1' && l.n === 7 ? '3' : (c.guess[l.n] ?? undefined) } : { quantity: '999' }),
        })),
    });
  }
  const c = PRICES_CASES.find((x) => x.id === j.id)!;
  const rows = c.rows.filter((r) => !(c.id === 'p1' && r.ref === 'CLO-50')).map((r) => ({ ref: r.ref, designation: r.designation, unit: r.unit, price: c.id === 'p2' && r.ref === 'RO-01' ? '2,20' : r.price, vat: r.vat, page: 1, box: [60, 100, 940, 140] }));
  return JSON.stringify({ supplier: c.supplier, list_date: '05/12/2026', rows });
};
const mock = (): ModelClient => ({
  async complete(req) {
    const j = jobs.find((x) => x.req === req)!;
    const text = answerFor(j);
    return { text: '```json\n' + text + '\n```', stopReason: 'end_turn', model: MODEL, usage: { inputTokens: Math.round(chars(req) + (req.documents.length ? 3000 : 0)), outputTokens: Math.round(text.length / 3), cacheWriteTokens: 0, cacheReadTokens: 0 } };
  },
});

// ---- scoring -----------------------------------------------------------------------------------------------------------------
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
interface Row { id: string; task: string; cells: string[]; usd: number; calls: number }
const rows: Row[] = [];
const agg = { hit: [] as number[], qerr: [] as number[], parseFail: 0, parseTotal: 0, qexact: [] as number[], label: [] as number[], same: [] as number[], sep: [] as number[], rec: [] as number[], prec: [] as number[], skipped: [] as number[] };

function scoreSuggest(id: string, text: string, stop: string): string[] {
  const c = SUGGEST_CASES.find((x) => x.id === id)!;
  const raw = extractJson(text) as { template_key?: string } | undefined;
  const hit = raw?.template_key === c.template ? 1 : 0;
  agg.hit.push(hit);
  const parsed = parseSuggest(text, stop, { templates: TEMPLATES });
  agg.parseTotal++;
  let qerr = '-';
  if (!parsed) agg.parseFail++;
  const vars = Object.entries(c.answers);
  if (vars.length > 0) {
    const errs = vars.map(([k, v]) => {
      const got = parsed?.payload.lines.find((l) => l.key === k);
      return got ? Math.abs(Number(got.qty) - v) / v : 1;
    });
    const m = errs.reduce((a, b) => a + b, 0) / errs.length;
    agg.qerr.push(m);
    qerr = `${(m * 100).toFixed(0)}%`;
  }
  // A template with no variable (or none the description answers) is a valid, template-only proposal (Fable review M6); only the blank
  // « libre » with nothing to fill, or a made-up template / unusable answer, fails.
  const note = parsed && parsed.payload.lines.length === 0 ? 'ok, template only' : parsed ? 'ok' : 'FAIL';
  return [`${c.lang}/${c.sector}`, `${raw?.template_key ?? '?'} ${hit ? 'HIT' : `MISS (want ${c.template})`}`, `qty err ${qerr}`, `parse ${note}`];
}
function scoreBordereau(id: string, text: string, stop: string): string[] {
  const c = BORDEREAU_CASES.find((x) => x.id === id)!;
  const parsed = parseBordereau(text, stop, { hasGroups: c.hasGroups, lines: c.lines }, { tenderId: '00000000-0000-4000-8000-000000000000', estimateId: '00000000-0000-4000-8000-000000000001', from: 0 });
  agg.parseTotal++;
  if (!parsed) {
    agg.parseFail++;
    return [`${c.lines.length} sections`, '-', '-', 'parse FAIL'];
  }
  // one proposal line per section, in order (the product never makes a line)
  const got = new Map(c.lines.map((l, i) => [l.n, parsed.payload.lines[i]!]));
  const countOk = parsed.payload.lines.length === c.lines.length;
  // quantity: a printed one must come back untouched (no proposal); where none is printed the guess must equal the label's, and be marked
  const qtyOk = c.lines.filter((l) => {
    const g = got.get(l.n)!;
    return l.quantity !== null ? g.qty === null && !g.qtyGuessed : g.qty === (c.guess[l.n] ?? null) && g.qtyGuessed === (g.qty !== null);
  }).length / c.lines.length;
  const labels = c.lines.filter((l) => got.get(l.n)!.label !== null).length / c.lines.length;
  const grp = (n: number) => got.get(n)!.group;
  const within = c.together.flatMap((set) => set.flatMap((x, i) => set.slice(i + 1).map((y) => [x, y] as const)));
  const across = c.together.flatMap((set, i) => c.together.slice(i + 1).flatMap((t) => set.flatMap((x) => t.map((y) => [x, y] as const))));
  agg.qexact.push(qtyOk);
  agg.label.push(labels);
  if (c.hasGroups) return [`${c.lines.length} sections, lots kept`, `qty ok ${(qtyOk * 100).toFixed(0)}% labels ${(labels * 100).toFixed(0)}%`, `groups proposed ${parsed.payload.groups.length} (must be 0)`, countOk ? 'one line per section' : 'LINE COUNT WRONG'];
  const same = within.length ? within.filter(([x, y]) => grp(x) !== null && grp(x) === grp(y)).length / within.length : 1;
  const sep = across.length ? across.filter(([x, y]) => grp(x) !== grp(y)).length / across.length : 1;
  agg.same.push(same);
  agg.sep.push(sep);
  return [`${c.lines.length} sections`, `qty ok ${(qtyOk * 100).toFixed(0)}% labels ${(labels * 100).toFixed(0)}%`, `same-trade ${(same * 100).toFixed(0)}% / apart ${(sep * 100).toFixed(0)}%`, `groups ${parsed.payload.groups.length}${countOk ? '' : ' LINE COUNT WRONG'}`];
}
function scorePrices(id: string, text: string, stop: string): string[] {
  const c = PRICES_CASES.find((x) => x.id === id)!;
  const parsed = parsePrices(text, stop, { documentId: '00000000-0000-4000-8000-000000000000' });
  agg.parseTotal++;
  if (!parsed) {
    agg.parseFail++;
    return [`${c.rows.length} rows`, '-', '-', 'parse FAIL'];
  }
  const key = (ref: string | null, d: string) => (ref ? fold(ref) : `~${fold(d)}`);
  const want = new Map(c.rows.filter((r) => r.cents !== null).map((r) => [key(r.ref, r.designation), r.cents]));
  const unpriced = new Set(c.rows.filter((r) => r.cents === null).map((r) => key(r.ref, r.designation)));
  const proposed = parsed.payload.rows;
  const correct = proposed.filter((r) => want.get(key(r.ref, r.designation)) === r.unitCostCentimes).length;
  const skipped = proposed.filter((r) => unpriced.has(key(r.ref, r.designation))).length;
  const rec = correct / want.size;
  const prec = proposed.length ? correct / proposed.length : 0;
  agg.rec.push(rec);
  agg.prec.push(prec);
  agg.skipped.push(skipped);
  return [`${want.size} priced rows`, `recall ${(rec * 100).toFixed(0)}%`, `precision ${(prec * 100).toFixed(0)}%`, `unpriced row kept: ${skipped}`];
}

// ---- run -------------------------------------------------------------------------------------------------------------------------------
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const pct = (x: number) => (Number.isNaN(x) ? '-' : `${(x * 100).toFixed(0)}%`);

async function main() {
  console.log(`Mosaid IA / Calculateur: labelled evaluation. ${jobs.length} cases, model ${MODEL}${DRY ? ', DRY RUN (mocked answers, nothing paid)' : ', REAL RUN'}.`);
  console.log(`Estimated cost (2x margin): ${estimateUsd.toFixed(4)} USD = ${dh(estimateUsd).toFixed(2)} DH at ${USD_DH} DH per USD. Cap ${CAP_DH} DH.`);
  if (dh(estimateUsd) > CAP_DH) fail(`estimated cost ${dh(estimateUsd).toFixed(2)} DH is over the cap of ${CAP_DH} DH: not started`);
  let client: ModelClient;
  if (DRY) client = mock();
  else {
    if (!flag('--yes-paid')) fail('a real run costs money: add --yes-paid (after Ali’s yes) or use --dry-run');
    const key = process.env.ANTHROPIC_API_KEY?.trim();
    if (!key) fail('ANTHROPIC_API_KEY is not set in the environment');
    const { realModelClient } = await import('../src/ai/anthropic.js');
    client = realModelClient(key);
  }
  let spent = 0;
  let stopped = 0;
  const tokens = { i: 0, o: 0 };
  for (const j of jobs) {
    if (!DRY && dh(spent + worstOf(j)) > CAP_DH) {
      stopped++;
      rows.push({ id: j.id, task: j.task, cells: ['STOPPED: the next call could pass the cap', '', '', ''], usd: 0, calls: 0 });
      continue;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 180_000);
    try {
      const a = await client.complete(j.req, ac.signal);
      const cost = usd(a.model, a.usage);
      spent += cost;
      tokens.i += a.usage.inputTokens + a.usage.cacheWriteTokens + a.usage.cacheReadTokens;
      tokens.o += a.usage.outputTokens;
      const cells = j.task === 'suggest' ? scoreSuggest(j.id, a.text, a.stopReason) : j.task === 'bordereau' ? scoreBordereau(j.id, a.text, a.stopReason) : scorePrices(j.id, a.text, a.stopReason);
      rows.push({ id: j.id, task: j.task, cells, usd: cost, calls: 1 });
    } catch (e) {
      // a failed call may still have been billed: unknown here, counted at the call's worst case
      spent += DRY ? 0 : worstOf(j);
      agg.parseTotal++;
      agg.parseFail++;
      rows.push({ id: j.id, task: j.task, cells: [`CALL FAILED (${e instanceof Error ? e.message.slice(0, 40) : 'error'})`, '', '', ''], usd: DRY ? 0 : worstOf(j), calls: 1 });
    } finally {
      clearTimeout(timer);
    }
    if (!DRY && dh(spent) >= CAP_DH) {
      console.log(`Cap of ${CAP_DH} DH reached: stopping.`);
      break;
    }
  }
  const w = [4, 10, 30, 20, 38, 30];
  const line = (r: string[]) => r.map((c, i) => c.padEnd(w[i] ?? 20)).join(' | ');
  console.log('\n' + line(['case', 'task', 'what', 'score', 'score 2', 'score 3']));
  console.log('-'.repeat(150));
  for (const r of rows) console.log(line([r.id, r.task, r.cells[0] ?? '', r.cells[1] ?? '', r.cells[2] ?? '', r.cells[3] ?? '']) + `  ${(r.usd * USD_DH).toFixed(3)} DH`);
  console.log('\nTotals');
  console.log(`  template hit        ${pct(mean(agg.hit))} (${agg.hit.filter(Boolean).length}/${agg.hit.length})`);
  console.log(`  quantity error      ${pct(mean(agg.qerr))} mean relative error on the labelled variables`);
  console.log(`  bordereau           quantity rule ${pct(mean(agg.qexact))} (printed untouched, guess only where none), labels ${pct(mean(agg.label))}, same-trade ${pct(mean(agg.same))}, apart ${pct(mean(agg.sep))}`);
  console.log(`  price rows          recall ${pct(mean(agg.rec))}, precision ${pct(mean(agg.prec))}, unpriced rows wrongly kept ${agg.skipped.reduce((a, b) => a + b, 0)}`);
  console.log(`  parse failures      ${agg.parseFail}/${agg.parseTotal}${stopped ? `, ${stopped} case(s) not run (cap)` : ''}`);
  console.log(`  tokens              ${tokens.i} in, ${tokens.o} out`);
  console.log(`  TOTAL COST          ${spent.toFixed(4)} USD = ${dh(spent).toFixed(3)} DH${DRY ? ' (mocked tokens: no money was spent)' : ''}`);
}
void main();
