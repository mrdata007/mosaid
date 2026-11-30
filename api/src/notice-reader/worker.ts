// One run of the shared notice reader (tender agent V1, task A1 notice_tags; spec §3a, §9, §10 R1 / R2 / R4 / R12).
// No company data anywhere: the notices' public fields in, codes and source spans out. Order per notice:
//   0. (once) Casablanca offset on 2026-12-01 must be 0 in Node AND in the database, else the run refuses to start;
//   1. the steering pattern (FR / EN / AR) on the notice text -> `ecarte`, NO call, no cost;
//   2. the request built and cut to 12 000 input tokens (`tronque` when cut; lots past the cut not shown);
//      --dry-run stops here (no reserve, no call, nothing written);
//   3. reserve the worst case in the database (daily / monthly caps): refused -> the run stops (budget) or skips;
//   4. ONE call, no tool, a timeout; a failure still records what was billed (a timeout = the worst case);
//   5. the answer: not the schema -> echec; consigne true -> ecarte; else every item through the quote check;
//   6. finish: the database checks every span again and stores the reading only if the notice text did not change.
// Logs: ids, codes and counts only (never notice text, prompt or answer).
import { noticeTagsVersion, type NoticeTags } from '../../../knowledge/src/notice-tags.js';
import { ModelCallError, NO_USAGE, type ModelClient, type ModelUsage } from '../ai/client.js';
import { aiChannel } from '../ai/channel.js';
import { buildRequest, parseAnswer, requestTokens, INPUT_MAX_TOKENS } from './prompt.js';
import { postFilter } from './post-filter.js';
import { checkItems, tagRules } from './quote-check.js';
import { sourceTexts, steeringText } from './steering.js';
import type { Outcome, ReaderStore, ReadStatus } from './store.js';
import { nodeTzOk } from './tz.js';

export interface WorkerDeps {
  store: ReaderStore;
  /** null only with dryRun (no call can be made). */
  client: ModelClient | null;
  tags: NoticeTags;
  log: (line: string) => void;
  alert: (line: string) => void;
  /** At most this many notices (the database caps it again at ai_platform_budget.max_per_run, <= 400). */
  limit: number;
  dryRun?: boolean;
  timeoutMs?: number;
  /** Node's own time-zone check (tests replace it). */
  nodeTz?: () => boolean;
}

export interface RunSummary {
  started: boolean;
  refused: string | null;
  claimed: number;
  called: number;
  byStatus: Record<string, number>;
  dropped: number;
  stale: number;
  skipped: number;
  stoppedFor: string | null;
}

export const CALL_TIMEOUT_MS = 60_000;
/** Fable review S2: this many failed calls in a row (the provider down, a bad key) stop the run. */
export const MAX_ERRORS_IN_A_ROW = 5;

export const runNoticeReader = aiChannel(async (deps: WorkerDeps): Promise<RunSummary> => {
  const s: RunSummary = { started: false, refused: null, claimed: 0, called: 0, byStatus: {}, dropped: 0, stale: 0, skipped: 0, stoppedFor: null };
  if (!(deps.nodeTz ?? nodeTzOk)()) {
    s.refused = 'tz_node';
    deps.alert('ALERT notice reader refused: Node time-zone data does not know Casablanca = UTC+0 on 2026-12-01 (update Node / ICU tzdata)');
    return s;
  }
  if (!(await deps.store.tzOk())) {
    s.refused = 'tz_db';
    deps.alert('ALERT notice reader refused: the database time-zone data does not know Casablanca = UTC+0 on 2026-12-01');
    return s;
  }
  if (!deps.dryRun && deps.client === null) {
    s.refused = 'no_client';
    deps.alert('ALERT notice reader refused: no model client (NOTICE_READER_ANTHROPIC_KEY)');
    return s;
  }
  s.started = true;
  let errorsInARow = 0;
  const rules = tagRules(deps.tags);
  const claimed = await deps.store.claim(deps.limit);
  s.claimed = claimed.length;
  // the list the switch names must be the list on disk (a reading stores the switch's version)
  const version = noticeTagsVersion(deps.tags);
  if (claimed.some((c) => c.packVersion !== version)) {
    s.refused = 'pack_changed';
    s.started = false;
    deps.alert(`ALERT notice reader refused: the switch names another tags version than knowledge/commun/notice-tags.yaml (${version}); set the switch first`);
    return s;
  }
  const count = (st: string) => (s.byStatus[st] = (s.byStatus[st] ?? 0) + 1);

  for (const c of claimed) {
    // 1. steering text in the notice: ecarte without any call
    if (steeringText(sourceTexts(c.source as { notice: Record<string, unknown>; lots?: Record<string, unknown>[] }))) {
      if (deps.dryRun) {
        count('ecarte');
        continue;
      }
      const r = await deps.store.finish({ usageId: null, noticeId: c.noticeId, sha: c.sha, outcome: 'ok', status: 'ecarte', items: [], dropped: 0, usage: NO_USAGE });
      if (r.stored) count('ecarte');
      else s.stale++;
      deps.log(`notice reader: ${c.noticeId} ecarte (steering pattern, no call)`);
      continue;
    }
    // 2. the request, cut to fit
    const built = buildRequest(c.source, deps.tags, c.model);
    if (requestTokens(built.request) > INPUT_MAX_TOKENS) {
      // cannot happen (buildRequest cuts); never call above the reserved worst case
      s.skipped++;
      continue;
    }
    if (deps.dryRun) {
      count(built.cut ? 'tronque' : 'lu');
      continue;
    }
    // 3. reserve the worst case
    let usageId: string;
    try {
      usageId = await deps.store.reserve(c.noticeId, c.sha);
    } catch (e) {
      const code = e instanceof Error ? e.message : 'error';
      if (code === 'ai_budget_exceeded' || code === 'ai_off') {
        s.stoppedFor = code;
        deps.log(`notice reader: stopped (${code})`);
        break;
      }
      // busy (another run), already_read (another run finished it), not_found (closed meanwhile): skip
      s.skipped++;
      continue;
    }
    // 4. one call
    s.called++;
    let outcome: Outcome = 'ok';
    let usage: ModelUsage = NO_USAGE;
    let text = '';
    let stopReason = '';
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), deps.timeoutMs ?? CALL_TIMEOUT_MS);
    try {
      const a = await deps.client!.complete(built.request, ac.signal);
      usage = a.usage;
      text = a.text;
      stopReason = a.stopReason;
      if (a.stopReason === 'refusal') outcome = 'refus';
    } catch (e) {
      if (e instanceof ModelCallError) {
        usage = e.usage;
        outcome = e.code === 'model_timeout' ? 'timeout' : e.code === 'model_refused' ? 'refus' : 'echec';
        // an error before any token (not a timeout) was not billed: no cost, not a try (Fable S2)
        const none = usage.inputTokens + usage.outputTokens + usage.cacheWriteTokens + usage.cacheReadTokens === 0;
        if (outcome === 'echec' && none) outcome = 'unbilled';
      } else {
        outcome = ac.signal.aborted ? 'timeout' : 'echec';
      }
    } finally {
      clearTimeout(timer);
    }
    // 5. the answer
    let status: ReadStatus = 'echec';
    let items: ReturnType<typeof checkItems>['items'] = [];
    let dropped = 0;
    if (outcome === 'ok') {
      const parsed = stopReason === 'max_tokens' ? null : parseAnswer(text);
      if (parsed === null) {
        outcome = 'echec';
      } else if (parsed.consigne) {
        status = 'ecarte';
      } else {
        const r = checkItems(c.source, parsed.items, rules, built.lotsIncluded);
        // tags 1.2.0: the judge's sure false positives dropped after the model (post-filter.ts)
        const pf = postFilter(c.source, r.items, rules);
        items = pf.items;
        dropped = r.dropped + pf.reasons.length;
        status = built.cut ? 'tronque' : 'lu';
      }
    }
    errorsInARow = outcome === 'ok' ? 0 : errorsInARow + 1;
    // 6. finish
    try {
      const r = await deps.store.finish({ usageId, noticeId: c.noticeId, sha: c.sha, outcome, status, items, dropped, usage });
      if (outcome === 'unbilled') count('unbilled');
      else if (r.stored) {
        count(status);
        s.dropped += dropped;
      } else s.stale++;
    } catch (e) {
      // the database refused the reading (a span that does not check): nothing stored; the call is closed as a
      // failed try so its cost is counted and the notice is not retried forever
      deps.alert(`ALERT notice reader: finish refused for ${c.noticeId} (${e instanceof Error ? e.message.slice(0, 40) : 'error'})`);
      try {
        await deps.store.finish({ usageId, noticeId: c.noticeId, sha: c.sha, outcome: 'echec', status: 'echec', items: [], dropped: 0, usage });
        count('echec');
      } catch {
        s.skipped++;
      }
    }
    if (errorsInARow >= MAX_ERRORS_IN_A_ROW) {
      s.stoppedFor = 'errors_in_a_row';
      deps.alert(`ALERT notice reader: ${MAX_ERRORS_IN_A_ROW} failed calls in a row; run stopped`);
      break;
    }
  }
  deps.log(
    `notice reader: claimed ${s.claimed}, called ${s.called}, ` +
      Object.entries(s.byStatus).map(([k, v]) => `${k} ${v}`).join(', ') +
      `, dropped items ${s.dropped}, stale ${s.stale}, skipped ${s.skipped}${s.stoppedFor ? `, stopped: ${s.stoppedFor}` : ''}${deps.dryRun ? ' (dry run: no call)' : ''}`,
  );
  return s;
});
