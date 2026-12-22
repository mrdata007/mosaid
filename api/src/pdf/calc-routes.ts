// Calculateur de devis phase 2b: the two PDFs of a calculation.
//
//   POST /v1/calc/:id/annex  { lang? 'fr' | 'ar' }  sales.view (calc.annex_map, quotes.get, documents.legal as the caller)
//        -> { fileName, pdfBase64, bytes, documentId, filed }
//        The customer-safe annex (calc-annex.ts), drawn from the quote as it stands and filed WITH the quote: a Drive
//        document linked to the quote (the existing record-document link: it shows under the quote's Documents), docType
//        calc_annex, in the company's Ventes folder. ONE annex per quote, in the quote's document language (its customer's
//        preferred language, FR by default). lang absent = that language; the other language is answered on request and
//        NEVER stored (filed = false). Asking again files nothing new when the bytes
//        are the same, a new version of the same document when they changed (the quote was sent: number, no draft mark).
//        It is filed when the quote is made or updated (calc.to_quote / calc.update_quote: fileCalcAnnexes, called by the
//        op route right after the write, best effort: a company without Drive rights still gets the quote) and refreshed
//        on every download. Without the Drive rights (drive.view / drive.upload) or a writable Ventes folder, the PDF is
//        answered and filed = false.
//   POST /v1/calc/:id/sheet  { lang? }               calc.price (calc_settings.get is the gate, then calc.get)
//        -> { fileName, pdfBase64, bytes }
//        The owner's internal sheet (calc-sheet.ts): answered and NEVER stored: no file row, no Drive document, never
//        linked to the quote, never on the portal. A calc.use holder (the métreur) is refused 403 forbidden_role.
//
// Both read AS THE CALLER through registry ops (company, rights, AI-channel wall), like the other PDF routes.
import { createHash, randomUUID } from 'node:crypto';
import { CALC_ANNEX_DOC_TYPE, CalcAnnexBody, CalcPdfBody, CalcPdfParams, type CalcEstimate } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { inTransaction, runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { encryptStream, newDataKey, unwrapKey, wrapKey, type MasterKey } from '../files/crypto.js';
import { publishThenRegister, type FileStore } from '../files/store.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { annexDoc, annexFileName, renderAnnex, type AnnexLang, type AnnexMapRow, type AnnexQuote } from './calc-annex.js';
import { renderSheet, sheetFileName, type SheetIndicators } from './calc-sheet.js';
import { loadLetterhead } from './letterhead-load.js';
import { partyOf } from './render.js';

export interface CalcPdfDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
  files: FileStore;
  masterKey: MasterKey | null;
}

type Exec = { pool: DbPool; sessions: SessionResolver; now: () => Date };

const entry = (name: string) => {
  const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
  if (!e) throw new Error(`${name} missing`);
  return e;
};

/** The Drive document type of the filed annex: ONE per quote, in the quote's document language. */
export const annexDocType = CALC_ANNEX_DOC_TYPE;

interface QuoteAnswer extends AnnexQuote {
  customerId: string;
  customerName: string;
}
interface LegalAnswer {
  companyName: string;
  seller: Record<string, unknown> | null;
  buyer: Record<string, unknown> | null;
}

/**
 * Read the annex's inputs as the caller and draw it. lang null = the quote's document language (its customer's preferred
 * language, FR by default). Throws the ops' own errors (not_found without a live quote, forbidden_role).
 */
export async function buildAnnex(exec: Exec & { files: FileStore }, token: string, estimateId: string, wanted: AnnexLang | null) {
  const map = (await runOp(exec, entry('calc.annex_map'), token, { id: estimateId })) as { quoteId: string; lang: AnnexLang; rows: AnnexMapRow[] };
  const lang = wanted ?? map.lang;
  const quote = (await runOp(exec, entry('quotes.get'), token, { quoteId: map.quoteId })) as QuoteAnswer | null;
  if (!quote) return null;
  const legal = (await runOp(exec, entry('documents.legal'), token, { customerId: quote.customerId, invoiceId: null })) as LegalAnswer;
  const doc = annexDoc(quote, map.rows, { company: partyOf(legal.seller, legal.companyName), buyer: partyOf(legal.buyer, quote.customerName) }, lang);
  doc.letterhead = await loadLetterhead(exec, token);
  const bytes = await renderAnnex(doc);
  return { quoteId: map.quoteId, docLang: map.lang, lang, doc, bytes, fileName: annexFileName(doc) };
}

interface DocRow {
  id: string;
  name: string;
  fileId: string;
  docType: string | null;
}

/**
 * File the annex bytes with the quote (Drive document linked to it). Returns the document id, or null when the caller
 * cannot (no drive.view / drive.upload, no writable Ventes folder, no master key). Never throws for those reasons.
 */
export async function fileAnnexWithQuote(
  deps: Pick<CalcPdfDeps, 'pool' | 'sessions' | 'now' | 'files' | 'masterKey'>,
  token: string,
  quoteId: string,
  name: string,
  bytes: Buffer,
): Promise<string | null> {
  if (!deps.masterKey) return null;
  const exec: Exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const docType = annexDocType;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let existing: DocRow | undefined;
  try {
    const recs = (await runOp(exec, entry('drive.record_documents'), token, { recordType: 'quote', recordId: quoteId })) as { rows: DocRow[] };
    existing = recs.rows.find((r) => r.docType === docType);
  } catch {
    return null; // no drive.view
  }
  if (existing) {
    const stored = (await runOp(exec, entry('files.get'), token, { id: existing.fileId })) as { sha256: string } | null;
    try {
      if (existing.name !== name) await runOp(exec, entry('drive_documents.rename'), token, { id: existing.id, name });
      if (!stored || stored.sha256 !== sha256) {
        const fileId = await uploadDriveFile(deps, token, bytes, sha256);
        await runOp(exec, entry('drive_documents.new_version'), token, { clientEventId: randomUUID(), documentId: existing.id, fileId, note: '' });
      }
      return existing.id;
    } catch {
      return null; // locked, no drive.upload, read only
    }
  }
  try {
    const folders = (await runOp(exec, entry('drive_folders.list'), token, { includeArchived: false })) as { id: string; systemKey: string | null; level: string; archived: boolean }[];
    const folder = folders.find((f) => f.systemKey === 'ventes' && f.level === 'write' && !f.archived);
    if (!folder) return null;
    const fileId = await uploadDriveFile(deps, token, bytes, sha256);
    const made = (await runOp(exec, entry('drive_documents.create'), token, {
      clientEventId: randomUUID(),
      folderId: folder.id,
      name,
      fileId,
      linked: { recordType: 'quote', recordId: quoteId },
      docType,
      issuedOn: null,
      expiresOn: null,
    })) as { id: string };
    return made.id;
  } catch {
    return null;
  }
}

/** The bytes as an encrypted Drive file of the caller's company (same path as a Drive upload, one buffer instead of a stream). */
async function uploadDriveFile(
  deps: Pick<CalcPdfDeps, 'pool' | 'sessions' | 'now' | 'files' | 'masterKey'>,
  token: string,
  bytes: Buffer,
  sha256: string,
): Promise<string> {
  const master = deps.masterKey!;
  const exec: Exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const session = await inTransaction(deps.pool, (conn) => deps.sessions(conn, token));
  if (!session) throw new Error('no_session');
  const candidateId = randomUUID();
  const key = (await runOp(exec, entry('files.drive_key'), token, {
    candidateId,
    candidateWrapped: wrapKey(master, session.companyId, candidateId, newDataKey()),
  })) as { keyId: string; wrappedKey: string; companyId: string };
  if (key.companyId !== session.companyId) throw new Error('file_company_mismatch');
  const dk = unwrapKey(master, key.companyId, key.keyId, key.wrappedKey);
  const fileId = randomUUID();
  async function* once(): AsyncGenerator<Buffer> {
    yield bytes;
  }
  let staged: Awaited<ReturnType<FileStore['stageStream']>>;
  try {
    staged = await deps.files.stageStream(encryptStream(once(), dk, fileId));
  } finally {
    dk.fill(0);
  }
  try {
    await publishThenRegister(deps.files, staged, session.companyId, fileId, async () =>
      (await runOp(exec, entry('files.register_drive'), token, { id: fileId, mime: 'application/pdf', bytes: bytes.length, sha256, keyId: key.keyId })) as {
        id: string;
        companyId: string;
      },
    );
  } catch (e) {
    await staged.discard();
    throw e;
  }
  return fileId;
}

/**
 * Called by the op route right after calc.to_quote / calc.update_quote committed: files the ONE annex of the quote, in
 * the quote's document language. Best effort by design: the quote is already made, an annex that cannot be filed is
 * filed on the next download.
 */
export async function fileCalcAnnexes(deps: CalcPdfDeps, token: string, estimateId: string, log?: { warn: (o: object, m: string) => void }): Promise<void> {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now, files: deps.files };
  try {
    const built = await buildAnnex(exec, token, estimateId, null);
    if (built) await fileAnnexWithQuote(deps, token, built.quoteId, built.fileName, built.bytes);
  } catch (e) {
    log?.warn({ err: e instanceof Error ? e.message : 'unknown' }, 'calc_annex_not_filed');
  }
}

export const CALC_PDF_PATH = { annex: '/v1/calc/:id/annex', sheet: '/v1/calc/:id/sheet' } as const;

export function registerCalcPdfRoutes(app: FastifyInstance, deps: CalcPdfDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now, files: deps.files };

  app.post(CALC_PDF_PATH.annex, { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const p = CalcPdfParams.safeParse(req.params);
    const b = CalcAnnexBody.safeParse(req.body ?? {});
    if (!p.success || !b.success) return reply.code(400).send({ code: 'invalid_input' });
    const built = await buildAnnex(exec, token, p.data.id, b.data.lang ?? null);
    if (!built) return reply.code(404).send({ code: 'not_found' });
    // Only the quote's document language is filed (and refreshed); the other language is answered on demand, not stored.
    const documentId = built.lang === built.docLang ? await fileAnnexWithQuote(deps, token, built.quoteId, built.fileName, built.bytes) : null;
    void reply.header('Cache-Control', 'no-store');
    return { fileName: built.fileName, pdfBase64: built.bytes.toString('base64'), bytes: built.bytes.length, documentId, filed: documentId !== null };
  });

  app.post(CALC_PDF_PATH.sheet, { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const p = CalcPdfParams.safeParse(req.params);
    const b = CalcPdfBody.safeParse(req.body ?? {});
    if (!p.success || !b.success) return reply.code(400).send({ code: 'invalid_input' });
    // The gate first: calc_settings.get needs calc.price (and refuses an AI channel). A métreur (calc.use) stops here.
    const settings = (await runOp(exec, entry('calc_settings.get'), token, {})) as { minMarginBp: number };
    const estimate = (await runOp(exec, entry('calc.get'), token, { id: p.data.id })) as CalcEstimate;
    if (!estimate.canPrice) return reply.code(403).send({ code: 'forbidden_role' });
    let indicators: SheetIndicators | null = null;
    try {
      const pv = (await runOp(exec, entry('calc.quote_preview'), token, { id: p.data.id })) as SheetIndicators & { htCentimes: number };
      indicators = { htCentimes: pv.htCentimes, marginBp: pv.marginBp, markupBp: pv.markupBp, belowMinimumMargin: pv.belowMinimumMargin };
    } catch {
      indicators = null; // the sheet still prints, from the calculation's own figures
    }
    let company = null as ReturnType<typeof partyOf> | null;
    if (estimate.customerId) {
      try {
        const legal = (await runOp(exec, entry('documents.legal'), token, { customerId: estimate.customerId, invoiceId: null })) as LegalAnswer;
        company = partyOf(legal.seller, legal.companyName);
      } catch {
        company = null;
      }
    }
    const doc = { lang: b.data.lang, company, estimate, indicators, minMarginBp: settings.minMarginBp, editedAt: deps.now() };
    const bytes = await renderSheet(doc);
    void reply.header('Cache-Control', 'no-store');
    return { fileName: sheetFileName(doc), pdfBase64: bytes.toString('base64'), bytes: bytes.length };
  });
}
