import { creditStatus, exhausted } from './credits.js';
// POST /v1/ai/tender-read  { clientEventId, tenderId, documentIds }  -> { proposalId, status, replay }
// POST /v1/ai/tender-go    { clientEventId, tenderId }               -> { proposalId, status, replay }
// (0140 / 0141, Marchés AI; REVIEW STOP: AI path + company data + outside text.)
//
// Order, all AS THE CALLER (the person who pressed the button, with their rights):
//  1. no model client on this server -> 503 ai_unavailable (nothing written, nothing sent);
//  2. begin (app.ai_tender_*_begin_once): tenders.manage, switch on, open tender, documents of the
//     tender's own folder, budget for the worst case, no other run on the tender -> proposal en_cours
//     (same clientEventId again -> the same proposal, nothing re-run, nothing re-paid);
//  3. tender-read: each PDF read and decrypted as the caller (drive_documents.get, files.open_drive:
//     one 'download' line in the Drive log); over 20 MB in all -> the proposal fails (too_large), no call;
//     the sector packs loaded and their version compared with the switch's (a pack not tested for this
//     company -> fails as pack_changed, no call);
//  4. ONE call to the model, with a timeout, no tool;
//  5. finish (app.ai_proposal_finish): the validated payload or the failure + one cost row computed in
//     the database from the tokens. A failure of the call still records what was billed.
// Nothing here writes a business table: a person applies the proposal later (ai_proposals.accept_reading).
// Logs carry ids and codes only, never document text, prompt or answer.
import { AiRunAnswer, AiTenderGoBody, AiTenderReadBody } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { inflateSync } from 'node:zlib';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { decryptStream, unwrapKey, type MasterKey } from '../files/crypto.js';
import type { FileStore } from '../files/store.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { loadPacksFor, packVersionString } from '../../../knowledge/src/load.js';
import { IMAGE_MAX_TOKENS, NO_USAGE, ModelCallError, PRICED_MODELS as PRICED, estimateUsage, type ModelAnswer, type ModelClient, type ModelDocument, type ModelUsage } from './client.js';
import { buildGoPrompt, GO_MAX_OUTPUT_TOKENS, parseGoAdvice } from './go-advice.js';
import { buildTenderReadPrompt, parseTenderReading, READ_MAX_OUTPUT_TOKENS } from './tender-read.js';

export interface AiDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  files: FileStore;
  masterKey: MasterKey | null;
  /** null = AI not available on this server (503 ai_unavailable). */
  client: ModelClient | null;
  /** Folder of the sector packs (knowledge/). */
  knowledgeRoot: string;
  ipMax: number;
  /** Per call. Default 300 s (a long non-streamed answer may take minutes). */
  timeoutMs?: number;
}

/** All PDFs of one reading together, plain bytes (the provider's request limit is 32 MB once base64-encoded). */
export const READ_MAX_BYTES = 20 * 1024 * 1024;
/** All pages of one reading together: keeps the input under the budget's worst case (0141: 400 000 tokens, ~3 000 a page). */
export const READ_MAX_PAGES = 100;
/** The input the 0141 reserve assumes for one reading (app._ai_worst_case('tender_read'): 400 000 input tokens). */
export const READ_MAX_INPUT_TOKENS = 400_000;
/** A text page as 0141 counts it. */
export const TEXT_PAGE_TOKENS = 3_000;

/**
 * Tender agent spec §8 (scanned PDFs, before V2): a scanned page costs up to IMAGE_MAX_TOKENS (4 784), not ~3 000, so
 * 100 scanned pages (~478k) would pass the 400k reserve. Every page of a PDF holding any page image counts 4 784 tokens
 * (Fable review S6: a scan with an OCR text layer has fonts too). Cautious: a logo makes a long file count as scanned.
 */
export function pdfInputTokens(data: Buffer, pages: number): number {
  const text = data.toString('latin1');
  const hasImages = /\/Subtype\s*\/Image/.test(text);
  return pages * (hasImages ? IMAGE_MAX_TOKENS : TEXT_PAGE_TOKENS);
}

const PAGE_OBJECT = /\/Type\s*\/Page(?![a-z])/g;
/** Bounds for inflating object streams (a "zip bomb" PDF stops here and counts as unreadable). */
const INFLATE_MAX_ONE = 8 * 1024 * 1024;
const INFLATE_MAX_ALL = 32 * 1024 * 1024;

/**
 * Pages of a PDF as its objects say (/Type /Page, not /Pages), including the objects packed in compressed
 * object streams (PDF 1.5+, where a plain search finds none). 0 = could not count: the caller refuses the
 * file, so the 100-page cap is never passed blindly.
 */
export function countPdfPages(data: Buffer): number {
  const text = data.toString('latin1');
  const plain = (text.match(PAGE_OBJECT) ?? []).length;
  if (plain > 0) return plain;
  let pages = 0;
  let inflated = 0;
  const STREAM = /stream\r?\n/g;
  for (let m = STREAM.exec(text); m !== null; m = STREAM.exec(text)) {
    if (text.slice(m.index - 9, m.index) === 'end') continue;
    const dict = text.slice(Math.max(0, m.index - 600), m.index);
    const open = dict.lastIndexOf('<<');
    if (open < 0 || !/\/Type\s*\/ObjStm/.test(dict.slice(open)) || !/\/FlateDecode/.test(dict.slice(open))) continue;
    const start = m.index + m[0].length;
    const end = text.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const out = inflateSync(data.subarray(start, end), { maxOutputLength: INFLATE_MAX_ONE });
      inflated += out.length;
      if (inflated > INFLATE_MAX_ALL) return 0;
      pages += (out.toString('latin1').match(PAGE_OBJECT) ?? []).length;
    } catch {
      // A stream that does not inflate (or is too big) is skipped.
    }
    STREAM.lastIndex = end + 9;
  }
  return pages;
}

// The timeout estimate lives in client.ts (shared by every provider); kept exported here for callers.
export { estimateUsage };

interface BeginAnswer {
  proposalId: string;
  replay: boolean;
  status: string;
  model: string;
  packVersion: string | null;
  examples?: { fieldKey: string; readValue: string | null; fixedValue: string | null }[];
  documents?: { id: string; name: string }[];
  facts?: Record<string, unknown>;
}

/** Models whose price the database knows (0140 app._ai_price). Another name from the provider is logged as the switch's model. */
const PRICED_MODELS = new Set<string>(PRICED);
const priced = (answered: string | null, asked: string): string => (answered !== null && PRICED_MODELS.has(answered) ? answered : asked);

export function registerAiRoutes(app: FastifyInstance, deps: AiDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now, aiChannel: true };
  const get = (name: string) => {
    const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
    if (!e) throw new Error(`${name} missing`);
    return e;
  };
  const ops = {
    readBegin: get('ai.tender_read_begin'),
    goBegin: get('ai.tender_go_begin'),
    finish: get('ai.finish'),
    docGet: get('drive_documents.get'),
    fileGet: get('files.get'),
    openDrive: get('files.open_drive'),
  };
  const timeoutMs = deps.timeoutMs ?? 300_000;

  const finish = (token: string, proposalId: string, ok: boolean, payload: object | null, flags: string[], errorCode: string | null, model: string | null, u: ModelUsage, asked: string) =>
    runOp(exec, ops.finish, token, {
      proposalId,
      ok,
      payload,
      flags,
      errorCode,
      model: priced(model, asked),
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      cacheWriteTokens: u.cacheWriteTokens,
      cacheReadTokens: u.cacheReadTokens,
    }) as Promise<{ status: string }>;

  /** One PDF of the tender folder, decrypted as the caller. */
  async function readPdf(req: FastifyRequest, token: string, documentId: string): Promise<ModelDocument> {
    const d = (await runOp(exec, ops.docGet, token, { id: documentId })) as { fileId: string; mime: string; name: string } | null;
    if (!d || d.mime !== 'application/pdf') throw new ApiError(404, 'not_found');
    const row = (await runOp(exec, ops.fileGet, token, { id: d.fileId })) as { companyId: string; mime: string; bytes: number; kind: string; enc: string } | null;
    if (!row || row.mime !== 'application/pdf') throw new ApiError(404, 'not_found');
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
    // The bytes must really be a PDF (the type was checked at upload; checked again before sending).
    if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new ApiError(404, 'not_found');
    return { mime: 'application/pdf', data, title: d.name.slice(0, 200) };
  }

  /** One call with a timeout. Never throws anything but ModelCallError; a timeout with no known tokens carries an estimate. */
  async function call(client: ModelClient, req: Parameters<ModelClient['complete']>[0]): Promise<ModelAnswer> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const unknown = (u: ModelUsage) => u.inputTokens + u.outputTokens + u.cacheWriteTokens + u.cacheReadTokens === 0;
    try {
      // Marchés runs on Claude only (0219 prices a Gemini model for the inbox reader, so the database
      // alone no longer refuses one in a switch): any other model fails here, before a call, unbilled.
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

  /**
   * After a call that was (maybe) billed: store the proposal, or the failure, with the tokens. If that
   * write fails (session ended during the call, database blip), one more try as a failure with the
   * same tokens; if that fails too, the ids and token counts go to the log (the 15-minute rule then
   * records the worst case) and the error goes to the caller.
   */
  async function settle(
    req: FastifyRequest,
    b: BeginAnswer,
    answer: ModelAnswer,
    kind: 'read' | 'go',
    fail: (code: string, u?: ModelUsage, model?: string | null) => Promise<{ proposalId: string; status: string; replay: boolean }>,
  ) {
    const token = sessionToken(req, deps.cookies) as string;
    try {
      if (answer.stopReason === 'refusal') return await fail('model_refused', answer.usage, answer.model);
      const parsed = kind === 'read' ? parseTenderReading(answer.text, answer.stopReason) : parseGoAdvice(answer.text, answer.stopReason);
      if (!parsed) return await fail('bad_answer', answer.usage, answer.model);
      const payload = 'reading' in parsed ? parsed.reading : parsed.advice;
      const f = await finish(token, b.proposalId, true, payload, parsed.flags, null, answer.model, answer.usage, b.model);
      req.log.info({ proposalId: b.proposalId, flags: parsed.flags }, `ai_tender_${kind}_done`);
      return AiRunAnswer.parse({ proposalId: b.proposalId, status: f.status, replay: false });
    } catch (e) {
      try {
        return await fail('finish_error', answer.usage, answer.model);
      } catch {
        req.log.error({ proposalId: b.proposalId, model: answer.model, usage: answer.usage }, 'ai_usage_not_recorded');
        throw e;
      }
    }
  }

  app.post('/v1/ai/tender-read', { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const body = AiTenderReadBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ code: 'invalid_input' });
    const client = deps.client;
    if (!client) return reply.code(503).send({ code: 'ai_unavailable' });
    const balance = await creditStatus(exec, token);
    if (balance.throttleState === 'exhausted') return exhausted(reply, balance);
    if (!balance.xhighAllowed) return reply.code(403).send({ code: 'ai_xhigh_disabled' });
    const b = (await runOp(exec, ops.readBegin, token, body.data)) as unknown as BeginAnswer;
    if (b.replay) return AiRunAnswer.parse({ proposalId: b.proposalId, status: b.status, replay: true });

    const fail = async (code: string, u: ModelUsage = NO_USAGE, model: string | null = null) => {
      const f = await finish(token, b.proposalId, false, null, [], code, model, u, b.model);
      req.log.warn({ proposalId: b.proposalId, code }, 'ai_tender_read_failed');
      return AiRunAnswer.parse({ proposalId: b.proposalId, status: f.status, replay: false });
    };

    let packs;
    try {
      packs = loadPacksFor(deps.knowledgeRoot, ['btp']);
    } catch {
      req.log.error('knowledge_packs_unreadable');
      return fail('pack_changed');
    }
    // Only the pack version Ali tested and switched on for this company is used.
    if (b.packVersion !== packVersionString(packs)) return fail('pack_changed');

    const documents: ModelDocument[] = [];
    let total = 0;
    let pages = 0;
    let tokens = 0;
    try {
      for (const d of b.documents ?? []) {
        const doc = await readPdf(req, token, d.id);
        total += doc.data.length;
        const docPages = countPdfPages(doc.data);
        // Pages that cannot be counted: refused (the cap is never passed blindly).
        if (docPages === 0) return fail('document_unreadable');
        pages += docPages;
        tokens += pdfInputTokens(doc.data, docPages);
        // also the tokens: scanned pages at their ceiling never pass the reserved worst case (no call is made)
        if (total > READ_MAX_BYTES || pages > READ_MAX_PAGES || tokens > READ_MAX_INPUT_TOKENS) return fail('too_large');
        documents.push(doc);
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'too_large') return fail('too_large');
      if (e instanceof ApiError && e.code === 'not_found') return fail('document_unreadable');
      await fail('document_unreadable');
      throw e;
    }

    const prompt = buildTenderReadPrompt(
      packs,
      (b.examples ?? []).map((x) => ({ field_key: x.fieldKey, read_value: x.readValue ?? '', fixed_value: x.fixedValue ?? '' })),
    );
    let answer: ModelAnswer;
    try {
      answer = await call(client, { model: b.model, ...prompt, documents, maxOutputTokens: READ_MAX_OUTPUT_TOKENS });
    } catch (e) {
      const err = e as ModelCallError;
      return fail(err.code, err.usage, b.model);
    }
    return settle(req, b, answer, 'read', fail);
  });

  app.post('/v1/ai/tender-go', { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const body = AiTenderGoBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ code: 'invalid_input' });
    const client = deps.client;
    if (!client) return reply.code(503).send({ code: 'ai_unavailable' });
    const balance = await creditStatus(exec, token);
    if (balance.throttleState === 'exhausted') return exhausted(reply, balance);
    const b = (await runOp(exec, ops.goBegin, token, body.data)) as unknown as BeginAnswer;
    if (b.replay) return AiRunAnswer.parse({ proposalId: b.proposalId, status: b.status, replay: true });

    const fail = async (code: string, u: ModelUsage = NO_USAGE, model: string | null = null) => {
      const f = await finish(token, b.proposalId, false, null, [], code, model, u, b.model);
      req.log.warn({ proposalId: b.proposalId, code }, 'ai_tender_go_failed');
      return AiRunAnswer.parse({ proposalId: b.proposalId, status: f.status, replay: false });
    };
    const prompt = buildGoPrompt(b.facts ?? {});
    let answer: ModelAnswer;
    try {
      answer = await call(client, { model: b.model, ...prompt, documents: [], maxOutputTokens: GO_MAX_OUTPUT_TOKENS });
    } catch (e) {
      const err = e as ModelCallError;
      return fail(err.code, err.usage, b.model);
    }
    return settle(req, b, answer, 'go', fail);
  });
}
