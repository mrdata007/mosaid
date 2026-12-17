import { createHash } from 'node:crypto';
import { DEFAULT_PRINT_PROFILE, InstrumentGive, InstrumentOutcome, LivePrint, PrintAnswer, PrintHistory, PrinterLookup, PrinterSave,
  PrinterStatus, PrintJobId, PrintSnapshot, SpecimenConfirmation, SpecimenRequest, z } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DbConn } from '../db.js';
import { ApiError } from '../errors.js';
import { enterAsCaller, inTransaction, type ExecDeps } from '../executor.js';
import { decryptStream, unwrapKey, type MasterKey } from '../files/crypto.js';
import { sessionToken, type WebCookies } from '../http.js';
import { placeFields, renderInstrumentPages } from './instrument.js';

interface Deps extends ExecDeps { cookies: WebCookies; ipMax: number; masterKey: MasterKey | null }
type Envelope = { account_id: string; key_id: string; wrapped_key: string; cipher: Buffer };
const batch = z.strictObject({ ids: z.array(PrintJobId.shape.id).min(1).max(25) }).refine(v => new Set(v.ids).size === v.ids.length);
const delivery = z.strictObject({
  snapshot: PrintSnapshot, bookId: PrintJobId.shape.id.nullable(), number: z.string().nullable(),
  layoutId: PrintJobId.shape.id, profileId: PrintJobId.shape.id, revision: z.number().int().positive()
});
function input<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError(400, 'invalid_input');
  return parsed.data;
}
// Older accounts accepted a free-form RIB. An unrecognized shape gets an account-scoped generic layout.
export async function instrumentBankCode(master: MasterKey, companyId: string, e: Envelope): Promise<string | null> {
  const key = unwrapKey(master, companyId, e.key_id, e.wrapped_key), chunks: Buffer[] = [];
  try {
    const source = (async function*() { yield e.cipher; })();
    for await (const chunk of decryptStream(source, key, 'mosaid-bank-rib-v1:' + companyId + ':' + e.account_id)) chunks.push(chunk);
    const clear = Buffer.concat(chunks);
    try {
      const rib = clear.toString('utf8').replace(/[\s-]/g, '');
      return /^\d{24}$/.test(rib) ? rib.slice(0, 3) : null;
    } finally { clear.fill(0); }
  } finally { key.fill(0); for (const chunk of chunks) chunk.fill(0); }
}
const layoutErrors = ['invalid_layout', 'words_too_long', 'payee_too_long', 'print_field_too_long', 'arabic_words_unconfirmed'] as const;
function layoutError(err: unknown): never {
  const code = layoutErrors.find(c => err instanceof Error && err.message === c);
  if (code) throw new ApiError(400, code);
  throw err;
}
/** B4 also calls this in its begin transaction, so a fit error rolls the leaf back to reserved. */
export async function renderInstrumentJobs(conn: Pick<DbConn, 'query'>, ids: string[], scope: 'specimen' | 'live'): Promise<Buffer> {
  if (!batch.safeParse({ ids }).success) throw new ApiError(400, 'invalid_input');
  const jobs = [];
  // Acquire row locks in a stable order even for overlapping batches.
  for (const id of [...ids].sort()) {
    const [row] = await conn.query<{ v: unknown }>('SELECT app.instrument_print_open($1) AS v', [id]);
    const job = delivery.parse(row?.v);
    if ((job.snapshot.mode === 'live') !== (scope === 'live')) throw new ApiError(409, 'invalid_transition');
    jobs.push(job);
  }
  const first = jobs[0]!;
  if (jobs.length > 1 && (!first.bookId || jobs.some(job =>
    job.bookId !== first.bookId || job.layoutId !== first.layoutId ||
    job.profileId !== first.profileId || job.revision !== first.revision))) {
    throw new ApiError(400, 'invalid_input');
  }
  jobs.sort((a, b) => (a.number ?? '').localeCompare(b.number ?? '', 'en', { numeric: true }));
  try {
    return await renderInstrumentPages(jobs.map(job => job.snapshot));
  } catch (err) {
    return layoutError(err);
  }
}

export function registerInstrumentPrintRoutes(app: FastifyInstance, deps: Deps) {
  const options = { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } };
  function asIssuer<T>(req: FastifyRequest, work: (conn: DbConn, companyId: string) => Promise<T>, name = 'issued.print', stepUp = false) {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    return inTransaction(deps.pool, async conn => {
      const { session } = await enterAsCaller(conn, deps, token, { name, shop: false, stepUp }, {}, { requireFullPlan: true });
      return work(conn, session.companyId);
    });
  }
  async function profile(req: FastifyRequest, save: boolean) {
    const p = save ? input(PrinterSave, req.body) : input(PrinterLookup, req.body);
    const settings = 'settings' in p ? p.settings : null;
    return asIssuer(req, async (conn, companyId) => {
      const [e] = await conn.query<Envelope>('SELECT * FROM app.instrument_print_account($1)', [p.bookId]);
      if (!e) throw new ApiError(404, 'not_found');
      if (!deps.masterKey) throw new ApiError(500, 'internal');
      const code = await instrumentBankCode(deps.masterKey, companyId, e);
      const fingerprint = createHash('sha256').update(e.cipher).digest('hex');
      const [row] = await conn.query<{ v: unknown }>('SELECT app.instrument_print_profile($1,$2,$3,$4,$5,$6) AS v',
        [p.bookId, p.printer, code, fingerprint, settings === null ? null : JSON.stringify(settings), JSON.stringify(DEFAULT_PRINT_PROFILE)]);
      const status = PrinterStatus.parse(row?.v);
      // On a bad offset, throw before COMMIT so an existing calibration remains usable.
      try { placeFields(status.layout, status.settings); } catch (err) { layoutError(err); }
      return status;
    });
  }
  app.post('/v1/instrument-print/issue-place', options, req =>
    asIssuer(req, async conn => (await conn.query<{ city: string | null; arabicWordsConfirmed: boolean }>(
      'SELECT app.instrument_issue_place() AS city, app.cheque_words_ar_confirmed() AS "arabicWordsConfirmed"'))[0]!));
  app.post('/v1/instrument-print/profile', options, req => profile(req, false));
  app.post('/v1/instrument-print/profile/save', options, req => profile(req, true));
  app.post('/v1/instrument-print/specimen', options, req => {
    const p = input(SpecimenRequest, req.body);
    return asIssuer(req, async conn => (await conn.query<{ id: string }>('SELECT app.instrument_specimen($1,$2,$3) AS id', [p.profileId, p.mode, p.lang]))[0]!);
  });
  app.post('/v1/instrument-print/:id/confirm', options, req => {
    const { id } = input(PrintJobId, req.params);
    const { checkedAgainstRealLeaf } = input(SpecimenConfirmation, req.body);
    return asIssuer(req, async conn => {
      await conn.query('SELECT app.instrument_specimen_confirm($1,$2)', [id, checkedAgainstRealLeaf]);
      return { ok: true };
    });
  });
  app.post('/v1/instrument-print/live', options, async (req, reply) => {
    const p = input(LivePrint, req.body);
    const bytes = await asIssuer(req, async conn => {
      await conn.query('SELECT app.instrument_live_lock_batch($1::uuid[])',[p.papers.map(paper => paper.paperId)]);
      const jobs: string[] = [];
      // All live pages use one book. Number order also assigns unreserved leaves in the order fed.
      for (const paper of [...p.papers].sort((a,b) => a.number.localeCompare(b.number, 'en', { numeric: true }))) {
        const [job] = await conn.query<{ id: string }>('SELECT app.instrument_live_begin($1,$2,$3,$4,$5) AS id',
          [paper.paperId, p.profileId, paper.number, paper.previousJobId ?? null, paper.reprintReason ?? null]);
        jobs.push(job!.id);
      }
      return deliveredPdf(conn, jobs, 'live');
    }, 'issued.print_live', true);
    return reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', 'inline; filename="instrument.pdf"').type('application/pdf').send(bytes);
  });
  app.post('/v1/instrument-print/reservations', options, req => {
    const { id } = input(PrintJobId, req.body);
    return asIssuer(req, async conn => (await conn.query<{ ids: string[] }>('SELECT app.instrument_supplier_reservations($1) AS ids',[id]))[0]!.ids);
  });
  app.post('/v1/instrument-print/history', options, req => {
    const { id } = input(PrintJobId, req.body);
    return asIssuer(req, async conn => PrintHistory.parse((await conn.query<{ v: unknown }>(
      'SELECT app.instrument_print_history($1) AS v', [id]))[0]!.v));
  });
  app.post('/v1/instrument-print/answer', options, req => {
    const p = input(PrintAnswer, req.body);
    return asIssuer(req, async conn => {
      await conn.query('SELECT app.instrument_print_answer($1,$2,$3,$4,$5)',
        [p.jobId, p.answer, 'reason' in p ? p.reason : null, 'photoFileId' in p ? p.photoFileId : null,
          'receivedHash' in p ? p.receivedHash : null]);
      return { ok: true };
    }, 'issued.print_answer', p.answer !== 'ok');
  });
  app.post('/v1/instrument-print/give', options, req => {
    const p = input(InstrumentGive, req.body);
    return asIssuer(req, async conn => (await conn.query<{ id: string }>('SELECT app.instrument_give($1,$2,$3,$4,$5,$6) AS id',
      [p.clientEventId,p.paperId,p.number,p.handwritten,p.givenTo ?? null,p.receiptFileId ?? null]))[0]!, 'issued.give', !p.handwritten);
  });
  app.post('/v1/instrument-print/outcome', options, req => {
    const p = input(InstrumentOutcome, req.body);
    return asIssuer(req, async conn => (await conn.query<{ id: string }>('SELECT app.instrument_outcome($1,$2,$3,$4,$5,$6,$7) AS id',
      [p.clientEventId,p.paperId,p.outcome,p.on,p.reason ?? null,p.noticeReceivedOn ?? null,p.reasonCode ?? null]))[0]!, 'issued.outcome');
  });
  async function deliveredPdf(conn: DbConn, ids: string[], scope: 'specimen' | 'live') {
    const bytes = await renderInstrumentJobs(conn, ids, scope);
    const hash = createHash('sha256').update(bytes).digest('hex');
    // All rows are already locked. Keep the per-job checks and the supplied order in one round trip.
    await conn.query(`
      SELECT app.instrument_print_delivered(job_id, $2)
      FROM unnest($1::uuid[]) WITH ORDINALITY AS jobs(job_id, ord)
      ORDER BY ord
    `, [ids, hash]);
    return bytes;
  }
  async function pdf(req: FastifyRequest, ids: string[]) {
    return asIssuer(req, conn => deliveredPdf(conn, ids, 'specimen'));
  }
  for (const route of ['/:id/pdf', '/batch/pdf']) {
    app.post('/v1/instrument-print' + route, options, async (req, reply) => {
      const ids = route === '/batch/pdf' ? input(batch, req.body).ids : [input(PrintJobId, req.params).id];
      const bytes = await pdf(req, ids);
      return reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', 'inline; filename="instrument.pdf"').type('application/pdf').send(bytes);
    });
  }
}
