// `npm run notice-reader-eval -- --dir <folder>`
// Offline evaluation of the shared notice reader's trade tags (tags 1.2.0): no database, no model, no cost. The folder
// holds a labelled run: notices.json (the public notice fields), ai-items.json (the model's recorded items),
// gold.json (the labeller), disputes.json + verdicts.json (the independent judge). Prints precision / recall of the
// recorded outputs through today's quote check, without and with the post-filters (post-filter.ts). The fixture of the
// 2026-11-27 live run: api/test/fixtures/notice-reader-eval/.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadNoticeTags } from '../../../knowledge/src/notice-tags.js';
import { finalTruth, replay, score, type Dispute, type EvalNotice, type RecordedItem, type Verdict } from '../notice-reader/eval.js';

export function evaluateFolder(dir: string) {
  const read = <T>(f: string): T => JSON.parse(readFileSync(join(dir, f), 'utf8')) as T;
  const notices = read<EvalNotice[]>('notices.json');
  const recorded = new Map(read<{ id: string; items: RecordedItem[] }[]>('ai-items.json').map((x) => [x.id, x.items]));
  const truth = finalTruth(read<Record<string, string[]>>('gold.json'), read<Dispute[]>('disputes.json'), read<Verdict[]>('verdicts.json'));
  const tags = loadNoticeTags(fileURLToPath(new URL('../../../knowledge/', import.meta.url)));
  const before = replay(notices, recorded, tags, { postFilter: false });
  const after = replay(notices, recorded, tags, { postFilter: true });
  return { notices: notices.length, version: tags.version, before: score(before.trades, truth), after: score(after.trades, truth), dropped: after.dropped };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--dir');
  const dir = i > 0 ? process.argv[i + 1] : undefined;
  if (!dir) {
    console.error('usage: notice-reader-eval --dir <folder with notices.json, ai-items.json, gold.json, disputes.json, verdicts.json>');
    process.exit(1);
  }
  const r = evaluateFolder(dir);
  const pct = (x: number) => `${(100 * x).toFixed(1)} %`;
  console.log(`notices ${r.notices}, tags@${r.version}`);
  console.log(`recorded, quote check only : precision ${pct(r.before.precision)} (tp ${r.before.tp}, fp ${r.before.fp}), recall ${pct(r.before.recall)} (fn ${r.before.fn})`);
  console.log(`recorded + post-filters    : precision ${pct(r.after.precision)} (tp ${r.after.tp}, fp ${r.after.fp}), recall ${pct(r.after.recall)} (fn ${r.after.fn})`);
  console.log(`dropped by the post-filters: ${JSON.stringify(r.dropped.postFilter)}`);
  for (const x of r.after.falsePositives) console.log(`  still false positive: ${x}`);
}
