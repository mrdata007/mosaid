// 1483 Bank letters (POST /v1/bank-letters/*): « Ordre de virement » (OV-YYYY-NNNN) and « Demande de chéquier /
// carnet d'effets » (DC-YYYY-NNNN). The permission is the database's (supplier_payments.record for the transfer order and
// a supplier's RIB, cheques.issue for the book request, supplier_payments.view for the lists); no PIN: a letter moves no
// money and changes no payment status. The letter is made, numbered and logged in ONE transaction with its PDF render
// and its print record, so a letter that cannot be drawn gives its number back (gap-free). A reprint keeps the number,
// asks a reason and is one more row in bank_letter_prints. The company's own RIB is sealed: it is unsealed here, for the
// PDF only, and checked against the fingerprint kept with the letter (a changed RIB refuses a reprint: rib_changed).
import { createHash, createHmac, hkdfSync, randomUUID } from 'node:crypto';
import {
  BankLetterOk, BankLetterParams, BankLetterReprintBody, BankLetterRows, BankLettersListBody, BookOverviews, BookPreview,
  BookPreviewBody, BookRequestBody, ribDigits, SupplierRibBody, TransferCandidates, TransferOrderBody, TransferPreview, TransferPreviewBody, z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DbConn } from '../db.js';
import { ApiError } from '../errors.js';
import { enterAsCaller, inTransaction, type ExecDeps } from '../executor.js';
import { encryptStream, newDataKey, unwrapKey, wrapKey, type MasterKey } from '../files/crypto.js';
import { sessionToken, type WebCookies } from '../http.js';
import { unsealRib } from '../payroll/bank-file.js';
import type { FileStore } from '../files/store.js';
import { renderBankLetter, type BankLetterDoc } from './bank-letter.js';
import { readLetterhead } from './letterhead-load.js';

interface Deps extends ExecDeps {
  cookies: WebCookies;
  ipMax: number;
  masterKey: MasterKey | null;
  files: FileStore;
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
  wrappedKeys: Record<string, string>;
}
/** A line of an order as the database holds it: the beneficiary's RIB is SEALED (blob + last4), never in clear. */
interface SealedLine {
  paymentId?: string;
  supplierId: string;
  beneficiary: string;
  bankName: string | null;
  hasRib?: boolean;
  ribLast4: string | null;
  ribKeyId: string | null;
  ribEncB64: string | null;
  amountCentimes: number;
  paymentNumber?: string;
  reference: string;
}

function input<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError(400, 'invalid_input');
  return parsed.data;
}

/**
 * Fingerprint of the debit RIB kept with the letter: an HMAC keyed from the files master key (never a bare hash of a
 * 24-digit number, which anyone could brute-force), scoped to the company.
 */
function fingerprint(master: MasterKey, companyId: string, rib: string): string {
  const key = Buffer.from(hkdfSync('sha256', master.key, Buffer.alloc(0), Buffer.from('mosaid-bank-letter-fp-v1'), 32));
  try {
    return createHmac('sha256', key).update([companyId, rib].join(':')).digest('hex');
  } finally {
    key.fill(0);
  }
}

/** A beneficiary's RIB, unsealed and checked (24 digits, MOD 97 key); null when the supplier has none or it does not open. */
async function lineRib(master: MasterKey, companyId: string, l: SealedLine, keys: Record<string, string>): Promise<string | null> {
  if (!l.ribEncB64 || !l.ribKeyId || !keys[l.ribKeyId]) return null;
  try {
    return ribDigits(await unsealRib(master, companyId, 'supplier', l.supplierId, l.ribKeyId, keys[l.ribKeyId]!, l.ribEncB64));
  } catch {
    return null;
  }
}

/** Seals a supplier's RIB with the company's data key (made here when the company has none yet). */
async function sealSupplierRib(conn: DbConn, master: MasterKey, companyId: string, supplierId: string, rib: string): Promise<[string, Buffer, string]> {
  const candidateId = randomUUID();
  const candidate = newDataKey();
  let candidateWrapped: string;
  try {
    candidateWrapped = wrapKey(master, companyId, candidateId, candidate);
  } finally {
    candidate.fill(0);
  }
  const [stored] = await conn.query<{ key_id: string; wrapped_key: string; company_id: string }>(
    'SELECT key_id::text, wrapped_key, company_id::text FROM app._bank_letter_supplier_key($1, $2)', [candidateId, candidateWrapped]);
  if (!stored || stored.company_id !== companyId) throw new ApiError(500, 'internal');
  const dataKey = unwrapKey(master, companyId, stored.key_id, stored.wrapped_key);
  const plain = Buffer.from(rib, 'utf8');
  try {
    const chunks: Buffer[] = [];
    const context = ['mosaid-supplier-rib-v1', companyId, supplierId].join(':');
    for await (const part of encryptStream((async function* () { yield plain; })(), dataKey, context)) chunks.push(part);
    return [stored.key_id, Buffer.concat(chunks), rib.slice(-4)];
  } finally {
    plain.fill(0);
    dataKey.fill(0);
  }
}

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

/** The reason recorded when the same request is sent again and the PDF is handed out once more. */
const REPLAY_REASON = 'renvoi';

const one = async <T>(conn: Pick<DbConn, 'query'>, sql: string, args: unknown[]): Promise<T> =>
  (await conn.query<{ v: T }>(sql, args))[0]!.v;

/** The snapshot of a stored letter + the unsealed debit RIB -> the PDF's data. */
function docOf(l: Letter, rib: string, lineRibs: string[]): BankLetterDoc {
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
      lines: (s.lines as Record<string, any>[]).map((x, i) => ({
        beneficiary: String(x.beneficiary),
        bankName: x.bankName ?? null,
        rib: lineRibs[i]!,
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
  async function draw(conn: DbConn, companyId: string, l: Letter): Promise<Buffer> {
    const rib = await debitRib(deps.masterKey, companyId, l.envelope);
    if (fingerprint(deps.masterKey!, companyId, rib) !== l.debitRibFp) throw new ApiError(409, 'rib_changed', l.envelope.label);
    const lineRibs: string[] = [];
    if (l.kind === 'transfer_order') {
      // Every beneficiary RIB is opened and checked here; a bad one refuses the whole letter (its number goes back).
      for (const x of l.snapshot.lines as SealedLine[]) {
        const r = await lineRib(deps.masterKey!, companyId, x, l.wrappedKeys);
        if (!r) throw new ApiError(409, 'rib_invalid', x.beneficiary);
        lineRibs.push(r);
      }
    }
    const letterhead = await readLetterhead(deps.files, await one(conn, 'SELECT app.company_letterhead() AS v', []));
    return renderBankLetter({ ...docOf(l, rib, lineRibs), letterhead });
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
    return asCaller(req, 'bank_letters.transfer_preview', async (conn, companyId) => {
      if (!deps.masterKey) throw new ApiError(500, 'internal');
      const pre = await one<{ debit: unknown; lines: SealedLine[]; wrappedKeys: Record<string, string>; totalCentimes: number; totalWordsFr: string; defaultCity: string | null }>(
        conn, 'SELECT app._bank_letter_transfer_preview($1::uuid[]) AS v', [p.paymentIds]);
      // Only what the screen needs: the RIB is opened here for the person who may make the order; never the sealed
      // envelope, never the legal block.
      const lines = [];
      for (const l of pre.lines) {
        const rib = await lineRib(deps.masterKey, companyId, l, pre.wrappedKeys);
        lines.push({ paymentId: l.paymentId, supplierId: l.supplierId, beneficiary: l.beneficiary, bankName: l.bankName, rib, ribLast4: l.ribLast4,
          ribOk: rib !== null, amountCentimes: l.amountCentimes, paymentNumber: l.paymentNumber, reference: l.reference });
      }
      return TransferPreview.parse({ debit: pre.debit, lines, totalCentimes: pre.totalCentimes, totalWordsFr: pre.totalWordsFr, defaultCity: pre.defaultCity });
    });
  });

  // ---- a supplier's RIB (sealed like every RIB; adding the first needs no PIN, REPLACING one asks the PIN) ------------
  app.post('/v1/bank-letters/supplier-rib', options, async (req) => {
    const p = input(SupplierRibBody, req.body);
    if (!deps.masterKey) throw new ApiError(500, 'internal');
    const master = deps.masterKey;
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    // Is there a RIB already? (own transaction: the PIN requirement depends on it)
    const replacing = await inTransaction(deps.pool, async (conn) => {
      await enterAsCaller(conn, deps, token, { name: 'bank_letters.supplier_rib_probe', shop: false, stepUp: false }, {});
      return one<boolean>(conn, 'SELECT app.bank_letters_supplier_rib_exists($1) AS v', [p.supplierId]);
    });
    return inTransaction(deps.pool, async (conn) => {
      const { session } = await enterAsCaller(conn, deps, token, { name: 'bank_letters.supplier_rib', shop: false, stepUp: replacing }, {});
      const [keyId, enc, last4] = await sealSupplierRib(conn, master, session.companyId, p.supplierId, p.rib);
      await conn.query('SELECT app.bank_letters_supplier_rib_set($1,$2,$3,$4,$5,$6)', [p.supplierId, keyId, enc, last4, p.bankName ?? null, replacing]);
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
        [p.clientEventId, p.paymentIds, p.city, p.letterDate ?? null, p.agency ?? null, fingerprint(deps.masterKey!, companyId, rib)]);
      const letter = await getLetter(conn, made.id);
      const bytes = await draw(conn, companyId, letter);
      // A re-sent request (same clientEventId) hands the PDF out again: never silently, it is a print with its reason.
      await conn.query('SELECT app._bank_letter_print_record($1,$2,$3)', [made.id, made.replay ? REPLAY_REASON : null, sha(bytes)]);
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
        [p.clientEventId, p.bookId, p.quantity, p.city, p.letterDate ?? null, p.agency ?? null, fingerprint(deps.masterKey!, companyId, rib)]);
      const letter = await getLetter(conn, made.id);
      const bytes = await draw(conn, companyId, letter);
      await conn.query('SELECT app._bank_letter_print_record($1,$2,$3)', [made.id, made.replay ? REPLAY_REASON : null, sha(bytes)]);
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
      const bytes = await draw(conn, companyId, letter);
      await conn.query('SELECT app._bank_letter_print_record($1,$2,$3)', [id, reason, sha(bytes)]);
      return { bytes, number: letter.displayNumber };
    });
    return sendPdf(reply, out.bytes, out.number, id);
  });
}
