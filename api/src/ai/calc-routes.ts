import { creditStatus, exhausted } from './credits.js';
// POST /v1/ai/calc-run  { clientEventId, task: 'suggest' | 'bordereau' | 'prices', ... }  -> { runId, status, draftId, errorCode, replay }
// (1440-1442, Calculateur de devis phase 4a, Mosaid IA; REVIEW STOP: AI path + company data + outside text.)
//
// Same order as /v1/ai/tender-read, all AS THE CALLER (the person who pressed the button, with their rights):
//  1. no model client on this server -> 503 ai_unavailable (nothing written, nothing sent);
//  2. begin (app.calc_ai_begin): rights, the switch (calc_lines / calc_prices; no row = OFF), plan quota, budget for the worst
//     case, and THE FACTS: the only company data a model may get (see 1441). Same clientEventId again -> the same run;
//  3. prices only: ONE Drive document read and decrypted as the caller (a 'download' line in the Drive log), PDF / jpeg / png /
//     webp, within the size and token limits of the reserve; nothing about the company goes with it;
//  4. ONE call to the model, with a timeout, no tool;
//  5. finish (app.calc_ai_finish): the validated proposal (ai_drafts) or the failure + ONE cost row computed in the database.
// Nothing here writes a business table. A person accepts the proposal later, line by line (calc_ai.* ops, calc.create / calc.save).
// Logs carry ids and codes only, never the description, the tender text, the document or the answer.
import { CalcAiRunAnswer, CalcAiRunBody } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../errors.js';
import { runOp } from '../executor.js';
import { sessionToken } from '../http.js';
import { decryptStream, unwrapKey } from '../files/crypto.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import {
  buildBordereauPrompt,
  buildPricesPrompt,
  buildSuggestPrompt,
  CALC_MAX_OUTPUT_TOKENS,
  parseBordereau,
  parsePrices,
  parseSuggest,
  type CalcAiBordereauFact,
  type CalcAiTemplateFact,
} from './calc-ai.js';
import { IMAGE_MAX_TOKENS, NO_USAGE, ModelCallError, PRICED_MODELS as PRICED, estimateUsage, type ModelAnswer, type ModelClient, type ModelDocument, type ModelDocumentMime, type ModelUsage } from './client.js';
import { countPdfPages, pdfInputTokens, READ_MAX_BYTES, type AiDeps } from './routes.js';

/** The input the 1440 reserve assumes for a price list (app._ai_worst_case('calc_prices'): 150 000 input tokens). */
export const CALC_PRICES_MAX_INPUT_TOKENS = 150_000;
export const CALC_PRICES_MAX_PAGES = 100;
const DOC_MIMES: readonly string[] = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const PRICED_MODELS = new Set<string>(PRICED);
const priced = (answered: string | null, asked: string): string => (answered !== null && PRICED_MODELS.has(answered) ? answered : asked);

interface BeginAnswer {
  runId: string;
  replay: boolean;
  status: 'en_cours' | 'propose' | 'echec';
  draftId: string | null;
  errorCode?: string | null;
  model: string;
  facts?: Record<string, unknown>;
}

export function registerCalcAiRoutes(app: FastifyInstance, deps: AiDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now, aiChannel: true };
  const get = (name: string) => {
    const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
    if (!e) throw new Error(`${name} missing`);
    return e;
  };
  const ops = { begin: get('calc_ai.begin'), finish: get('calc_ai.finish'), docGet: get('drive_documents.get'), fileGet: get('files.get'), openDrive: get('files.open_drive') };
  const timeoutMs = deps.timeoutMs ?? 300_000;

  const finish = (token: string, runId: string, ok: boolean, payload: object | null, flags: string[], errorCode: string | null, model: string | null, u: ModelUsage, asked: string) =>
    runOp(exec, ops.finish, token, {
      runId,
      ok,
      payload,
      flags,
      errorCode,
      model: priced(model, asked),
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      cacheWriteTokens: u.cacheWriteTokens,
      cacheReadTokens: u.cacheReadTokens,
    }) as Promise<{ status: 'propose' | 'echec'; draftId: string | null }>;

  /** One Drive document, decrypted as the caller. */
  async function readDocument(req: FastifyRequest, token: string, documentId: string): Promise<ModelDocument> {
    const d = (await runOp(exec, ops.docGet, token, { id: documentId })) as { fileId: string; mime: string; name: string } | null;
    if (!d || !DOC_MIMES.includes(d.mime)) throw new ApiError(404, 'not_found');
    const row = (await runOp(exec, ops.fileGet, token, { id: d.fileId })) as { companyId: string; mime: string; bytes: number; kind: string; enc: string } | null;
    if (!row || row.mime !== d.mime) throw new ApiError(404, 'not_found');
    if (row.bytes > READ_MAX_BYTES) throw new ApiError(413, 'too_large');
    const raw = await deps.files.get(row.companyId, d.fileId);
    if (!raw) throw new ApiError(404, 'not_found');
    let source: AsyncIterable<Uint8Array> = raw;
    if (row.kind === 'drive' || row.enc !== 'none') {
      const opened = (await runOp(exec, ops.openDrive, token, { id: d.fileId }, { allowWriteWhenReadOnly: true })) as { keyId: string; wrappedKey: string };
      if (!deps.masterKey) {
        raw.destroy();
        req.log.error('files_master_key_missing');
        throw new ApiError(500, 'internal');
      }
      let key: Buffer;
      try {
        key = unwrapKey(deps.masterKey, row.companyId, opened.keyId, opened.wrappedKey);
      } catch {
        raw.destroy();
        req.log.error({ keyId: opened.keyId }, 'file_key_unwrap_failed');
        throw new ApiError(500, 'internal');
      }
      source = decryptStream(raw, key, d.fileId);
    }
    const parts: Buffer[] = [];
    let n = 0;
    for await (const c of source) {
      n += c.length;
      if (n > READ_MAX_BYTES) throw new ApiError(413, 'too_large');
      parts.push(Buffer.from(c));
    }
    const data = Buffer.concat(parts);
    // the bytes must really be what the type says (checked again before sending)
    const magic = (m: string) =>
      m === 'application/pdf' ? data.subarray(0, 5).toString('latin1') === '%PDF-'
      : m === 'image/jpeg' ? data[0] === 0xff && data[1] === 0xd8
      : m === 'image/png' ? data.subarray(1, 4).toString('latin1') === 'PNG'
      : data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP';
    if (!magic(d.mime)) throw new ApiError(404, 'not_found');
    // a fixed title: the file name is the person's and could carry anything (Fable review S5)
    return { mime: d.mime as ModelDocumentMime, data, title: 'price-list' };
  }

  /** One call with a timeout. Never throws anything but ModelCallError; a timeout with no known tokens carries an estimate. */
  async function call(client: ModelClient, req: Parameters<ModelClient['complete']>[0]): Promise<ModelAnswer> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const unknown = (u: ModelUsage) => u.inputTokens + u.outputTokens + u.cacheWriteTokens + u.cacheReadTokens === 0;
    try {
      // the database prices only these models: any other name fails here, before a call, unbilled
      if (!PRICED_MODELS.has(req.model)) throw new ModelCallError('model_error', NO_USAGE);
      return await client.complete(req, ac.signal);
    } catch (e) {
      const code = e instanceof ModelCallError ? e.code : ac.signal.aborted ? 'model_timeout' : 'model_error';
      const u = e instanceof ModelCallError ? e.usage : NO_USAGE;
      throw new ModelCallError(code, code === 'model_timeout' && unknown(u) ? estimateUsage(req) : u);
    } finally {
      clearTimeout(timer);
    }
  }

  app.post('/v1/ai/calc-run', { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const body = CalcAiRunBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ code: 'invalid_input' });
    const client = deps.client;
    if (!client) return reply.code(503).send({ code: 'ai_unavailable' });
    const b = body.data;
    const balance = await creditStatus(exec, token);
    if (balance.throttleState === 'exhausted') return exhausted(reply, balance);
    const b0 = (await runOp(exec, ops.begin, token, {
      clientEventId: b.clientEventId,
      task: b.task,
      text: b.task === 'suggest' ? b.description : null,
      tenderId: b.task === 'bordereau' ? b.tenderId : null,
      from: b.task === 'bordereau' ? b.from : 0,
      documentId: b.task === 'prices' ? b.documentId : null,
    })) as unknown as BeginAnswer;
    if (b0.replay) return CalcAiRunAnswer.parse({ runId: b0.runId, status: b0.status, draftId: b0.draftId, errorCode: b0.errorCode ?? null, replay: true });

    const answerOf = (f: { status: 'propose' | 'echec'; draftId: string | null }, errorCode: string | null) =>
      CalcAiRunAnswer.parse({ runId: b0.runId, status: f.status, draftId: f.draftId, errorCode, replay: false });
    const fail = async (code: string, u: ModelUsage = NO_USAGE, model: string | null = null) => {
      const f = await finish(token, b0.runId, false, null, [], code, model, u, b0.model);
      req.log.warn({ runId: b0.runId, code }, 'ai_calc_run_failed');
      return answerOf(f, code);
    };

    const facts = (b0.facts ?? {}) as Record<string, unknown>;
    let prompt: { system: string; cacheable: string; perCall: string; instruction: string };
    const documents: ModelDocument[] = [];
    if (b.task === 'suggest') {
      prompt = buildSuggestPrompt(facts as { description: string; templates: CalcAiTemplateFact[] });
    } else if (b.task === 'bordereau') {
      prompt = buildBordereauPrompt(facts as unknown as { hasGroups: boolean; lines: CalcAiBordereauFact[] });
    } else {
      prompt = buildPricesPrompt();
      try {
        const doc = await readDocument(req, token, b.documentId);
        const pages = doc.mime === 'application/pdf' ? countPdfPages(doc.data) : 1;
        // pages that cannot be counted: refused (the reserved worst case is never passed blindly)
        if (pages === 0) return fail('document_unreadable');
        const tokens = doc.mime === 'application/pdf' ? pdfInputTokens(doc.data, pages) : IMAGE_MAX_TOKENS;
        if (pages > CALC_PRICES_MAX_PAGES || tokens > CALC_PRICES_MAX_INPUT_TOKENS) return fail('too_large');
        documents.push(doc);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'too_large') return fail('too_large');
        if (e instanceof ApiError && e.code === 'not_found') return fail('document_unreadable');
        await fail('document_unreadable');
        throw e;
      }
    }

    let answer: ModelAnswer;
    try {
      answer = await call(client, { model: b0.model, ...prompt, documents, maxOutputTokens: CALC_MAX_OUTPUT_TOKENS });
    } catch (e) {
      const err = e as ModelCallError;
      return fail(err.code, err.usage, b0.model);
    }
    // After a call that was (maybe) billed: store the proposal, or the failure, with the tokens; one more try as a failure if the write fails.
    try {
      if (answer.stopReason === 'refusal') return await fail('model_refused', answer.usage, answer.model);
      const parsed =
        b.task === 'suggest'
          ? parseSuggest(answer.text, answer.stopReason, facts as { templates: CalcAiTemplateFact[] })
          : b.task === 'bordereau'
            ? parseBordereau(answer.text, answer.stopReason, facts as unknown as { hasGroups: boolean; lines: CalcAiBordereauFact[] }, { tenderId: b.tenderId, estimateId: String(facts.estimateId), from: b.from })
            : parsePrices(answer.text, answer.stopReason, { documentId: b.documentId });
      if (!parsed) return await fail('bad_answer', answer.usage, answer.model);
      const f = await finish(token, b0.runId, true, parsed.payload, parsed.flags, null, answer.model, answer.usage, b0.model);
      req.log.info({ runId: b0.runId, task: b.task, flags: parsed.flags }, 'ai_calc_run_done');
      return answerOf(f, null);
    } catch (e) {
      try {
        return await fail('finish_error', answer.usage, answer.model);
      } catch {
        req.log.error({ runId: b0.runId, model: answer.model, usage: answer.usage }, 'ai_usage_not_recorded');
        throw e;
      }
    }
  });
}
