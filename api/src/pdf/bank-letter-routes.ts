// 1483 Bank letters (POST /v1/bank-letters/*): « Ordre de virement » (OV-YYYY-NNNN) and « Demande de chéquier /
// carnet d'effets » (DC-YYYY-NNNN). The permission is the database's (supplier_payments.record for the transfer order and
// a supplier's RIB, cheques.issue for the book request, supplier_payments.view for the lists); no PIN: a letter moves no
// money and changes no payment status. The letter is made, numbered and logged in ONE transaction with its PDF render
// and its print record, so a letter that cannot be drawn gives its number back (gap-free). A reprint keeps the number,
// asks a reason and is one more row in bank_letter_prints. The company's own RIB is sealed: it is unsealed here, for the
// PDF only, and checked against the fingerprint kept with the letter (a changed RIB refuses a reprint: rib_changed).
import { createHash } from 'node:crypto';
import {
  BankLetterOk, BankLetterParams, BankLetterReprintBody, BankLetterRows, BankLettersListBody, BookOverviews, BookPreview,
  BookPreviewBody, BookRequestBody, ribDigits, SupplierRibBody, TransferCandidates, TransferOrderBody, TransferPreview, TransferPreviewBody, z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DbConn } from '../db.js';
import { ApiError } from '../errors.js';
import { enterAsCaller, inTransaction, type ExecDeps } from '../executor.js';
import type { MasterKey } from '../files/crypto.js';
import { sessionToken, type WebCookies } from '../http.js';
import { unsealRib } from '../payroll/bank-file.js';
import { renderBankLetter, type BankLetterDoc } from './bank-letter.js';

interface Deps extends ExecDeps {
  cookies: WebCookies;
  ipMax: number;
  masterKey: MasterKey | null;
}

interface Envelope {
  id: string;
  label: string;
  rib_key_id: string | null;
  rib_enc_b64: string | null;
  wrapped_key: string | null;
}
interface Letter {
  id: string;
  kind: 'transfer_order' | 'book_request';
  displayNumber: string;
  snapshot: Record<string, any>;
  debitRibFp: string;
  createdAt: string;
  printCount: number;
  envelope: Envelope;
}

function input<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError(400, 'invalid_input');
  return parsed.data;
}

const fingerprint = (companyId: string, rib: string): string => createHash('sha256').update(`${companyId}:${rib}`).digest('hex');

/** The debit account's RIB, unsealed and checked (24 digits, MOD 97 key): never leaves this module but in the PDF. */
async function debitRib(master: MasterKey | null, companyId: string, e: Envelope): Promise<string> {
  if (!master) throw new ApiError(500, 'internal');
  if (!e.rib_enc_b64 || !e.rib_key_id || !e.wrapped_key) throw new ApiError(409, 'rib_missing', e.label);
  let plain: string;
  try {
    plain = await unsealRib(master, companyId, 'bank', e.id, e.rib_key_id, e.wrapped_key, e.rib_enc_b64);
  } catch {
    throw new ApiError(409, 'rib_invalid', e.label);
  }
  const rib = ribDigits(plain);
  if (!rib) throw new ApiError(409, 'rib_invalid', e.label);
  return rib;
}

const one = async <T>(conn: Pick<DbConn, 'query'>, sql: string, args: unknown[]): Promise<T> =>
  (await conn.query<{ v: T }>(sql, args))[0]!.v;

/** The snapshot of a stored letter + the unsealed debit RIB -> the PDF's data. */
function docOf(l: Letter, rib: string): BankLetterDoc {
  const s = l.snapshot;
  const common = {
    displayNumber: l.displayNumber,
    companyName: String(s.companyName ?? ''),
    company: (s.company ?? null) as Record<string, unknown> | null,
    city: String(s.city),
    letterDate: String(s.letterDate),
    bankName: String(s.debit.bankName),
    agency: typeof s.agency === 'string' && s.agency !== '' ? s.agency : null,
    debitRib: rib,
    creationDate: new Date(l.createdAt),
  };
  if (l.kind === 'transfer_order') {
    return {
      ...common,
      kind: 'transfer_order',
      lines: (s.lines as Record<string, any>[]).map((x) => ({
        beneficiary: String(x.beneficiary),
        bankName: x.bankName ?? null,
        rib: String(x.rib),
        reference: String(x.reference),
        amountCentimes: Number(x.amountCentimes),
      })),
      totalCentimes: Number(s.totalCentimes),
      totalWordsFr: String(s.totalWordsFr),
    };
  }
  return {
    ...common,
    kind: 'book_request',
    bookKind: s.book.kind,
    quantity: Number(s.quantity),
    series: String(s.book.series ?? ''),
    firstNumber: String(s.book.firstNumber),
    lastNumber: String(s.book.lastNumber),
    freeLeaves: Number(s.freeLeaves),
  };
}

export function registerBankLetterRoutes(app: FastifyInstance, deps: Deps): void {
  const options = { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } };
  function asCaller<T>(req: FastifyRequest, name: string, work: (conn: DbConn, companyId: string) => Promise<T>): Promise<T> {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    return inTransaction(deps.pool, async (conn) => {
      const { session } = await enterAsCaller(conn, deps, token, { name, shop: false, stepUp: false }, {});
      return work(conn, session.companyId);
    });
  }
  const sendPdf = (reply: import('fastify').FastifyReply, bytes: Buffer, number: string, id: string) =>
    reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Bank-Letter-Number', number)
      .header('X-Bank-Letter-Id', id)
      .header('Content-Disposition', `inline; filename="${number}.pdf"`)
      .type('application/pdf')
      .send(bytes);

  /** Draws a stored letter: unseal, compare with the fingerprint, render. */
  async function draw(companyId: string, l: Letter): Promise<Buffer> {
    const rib = await debitRib(deps.masterKey, companyId, l.envelope);
    if (fingerprint(companyId, rib) !== l.debitRibFp) throw new ApiError(409, 'rib_changed', l.envelope.label);
    return renderBankLetter(docOf(l, rib));
  }
  const getLetter = (conn: DbConn, id: string) => one<Letter>(conn, 'SELECT app._bank_letter_get($1) AS v', [id]);
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

  // ---- supplier transfers an order can be made from --------------------------------------------------------------
  app.post('/v1/bank-letters/transfer-candidates', options, (req) =>
    asCaller(req, 'bank_letters.transfer_candidates', async (conn) =>
      TransferCandidates.parse(await one(conn, 'SELECT app.bank_letters_transfer_candidates() AS v', []))));

  // ---- preview: lines, RIB status, totals, words (refusals: mixed accounts, not a transfer, already in an order) ----
  app.post('/v1/bank-letters/transfer-order/preview', options, (req) => {
    const p = input(TransferPreviewBody, req.body);
    return asCaller(req, 'bank_letters.transfer_preview', async (conn) => {
      const pre = await one<Record<string, unknown>>(conn, 'SELECT app._bank_letter_transfer_preview($1::uuid[]) AS v', [p.paymentIds]);
      // Only what the screen needs: never the sealed envelope, never the legal block.
      return TransferPreview.parse({ debit: pre.debit, lines: pre.lines, totalCentimes: pre.totalCentimes, totalWordsFr: pre.totalWordsFr, defaultCity: pre.defaultCity });
    });
  });

  // ---- a supplier's RIB -----------------------------------------------------------------------------------------
  app.post('/v1/bank-letters/supplier-rib', options, (req) => {
    const p = input(SupplierRibBody, req.body);
    return asCaller(req, 'bank_letters.supplier_rib', async (conn) => {
      await conn.query('SELECT app.bank_letters_supplier_rib_set($1,$2,$3)', [p.supplierId, p.rib, p.bankName ?? null]);
      return BankLetterOk.parse({ ok: true });
    });
  });

  // ---- make the transfer order (first print: number given now) --------------------------------------------------
  app.post('/v1/bank-letters/transfer-order', options, async (req, reply) => {
    const p = input(TransferOrderBody, req.body);
    const out = await asCaller(req, 'bank_letters.transfer_order', async (conn, companyId) => {
      const envelope = await one<Envelope>(conn, 'SELECT app._bank_letter_transfer_envelope($1::uuid[]) AS v', [p.paymentIds]);
      const rib = await debitRib(deps.masterKey, companyId, envelope);
      const made = await one<{ id: string; replay: boolean }>(conn, 'SELECT app._bank_letter_issue_transfer($1,$2::uuid[],$3,$4::date,$5,$6) AS v',
        [p.clientEventId, p.paymentIds, p.city, p.letterDate ?? null, p.agency ?? null, fingerprint(companyId, rib)]);
      const letter = await getLetter(conn, made.id);
      const bytes = await draw(companyId, letter);
      if (!made.replay) await conn.query('SELECT app._bank_letter_print_record($1,NULL,$2)', [made.id, sha(bytes)]);
      return { bytes, number: letter.displayNumber, id: made.id };
    });
    return sendPdf(reply, out.bytes, out.number, out.id);
  });

  // ---- books with their free leaves, preview and request ---------------------------------------------------------
  app.post('/v1/bank-letters/books', options, (req) =>
    asCaller(req, 'bank_letters.books', async (conn) => BookOverviews.parse(await one(conn, 'SELECT app.bank_letters_books() AS v', []))));

  app.post('/v1/bank-letters/book-request/preview', options, (req) => {
    const p = input(BookPreviewBody, req.body);
    return asCaller(req, 'bank_letters.book_preview', async (conn) => {
      const pre = await one<Record<string, unknown>>(conn, 'SELECT app._bank_letter_book_preview($1) AS v', [p.bookId]);
      return BookPreview.parse({ debit: pre.debit, book: pre.book, freeLeaves: pre.freeLeaves, defaultCity: pre.defaultCity });
    });
  });

  app.post('/v1/bank-letters/book-request', options, async (req, reply) => {
    const p = input(BookRequestBody, req.body);
    const out = await asCaller(req, 'bank_letters.book_request', async (conn, companyId) => {
      const pre = await one<{ envelope: Envelope }>(conn, 'SELECT app._bank_letter_book_preview($1) AS v', [p.bookId]);
      const rib = await debitRib(deps.masterKey, companyId, pre.envelope);
      const made = await one<{ id: string; replay: boolean }>(conn, 'SELECT app._bank_letter_issue_book($1,$2,$3,$4,$5::date,$6,$7) AS v',
        [p.clientEventId, p.bookId, p.quantity, p.city, p.letterDate ?? null, p.agency ?? null, fingerprint(companyId, rib)]);
      const letter = await getLetter(conn, made.id);
      const bytes = await draw(companyId, letter);
      if (!made.replay) await conn.query('SELECT app._bank_letter_print_record($1,NULL,$2)', [made.id, sha(bytes)]);
      return { bytes, number: letter.displayNumber, id: made.id };
    });
    return sendPdf(reply, out.bytes, out.number, out.id);
  });

  // ---- the letters made -----------------------------------------------------------------------------------------
  app.post('/v1/bank-letters/list', options, (req) => {
    const p = input(BankLettersListBody, req.body);
    return asCaller(req, 'bank_letters.list', async (conn) => BankLetterRows.parse(await one(conn, 'SELECT app.bank_letters_list($1) AS v', [p.kind])));
  });

  // ---- reprint: same number, a reason is asked -------------------------------------------------------------------
  app.post('/v1/bank-letters/:id/reprint', options, async (req, reply) => {
    const { id } = input(BankLetterParams, req.params);
    const { reason } = input(BankLetterReprintBody, req.body);
    const out = await asCaller(req, 'bank_letters.reprint', async (conn, companyId) => {
      const letter = await getLetter(conn, id);
      const bytes = await draw(companyId, letter);
      await conn.query('SELECT app._bank_letter_print_record($1,$2,$3)', [id, reason, sha(bytes)]);
      return { bytes, number: letter.displayNumber };
    });
    return sendPdf(reply, out.bytes, out.number, id);
  });
}
