// W5-5b (1222): Runs the server-side RH keyword gatekeeper (NO AI model) immediately after
// a member submits an inbox item via POST /v1/op/inbox.upload.
// Decrypts the item's uploaded pages in memory, evaluates FR+AR strong/weak terms + CIN pattern +
// strict PDF/text plausibility, and persists the one-way verdict via auth.inbox_apply_hr_gate.
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import { decryptStream, unwrapKey, type MasterKey } from '../files/crypto.js';
import type { FileStore } from '../files/store.js';
import { evaluateHrGatePages, type HrGatePage, type HrTerm, type LocalOcrHook, type PublicDocTypeTile } from './hr-gatekeeper.js';

const TILES: ReadonlySet<string> = new Set<PublicDocTypeTile>(['facture', 'bon_livraison', 'document_rh', 'autre']);

interface GatePageRow {
  company_id: string;
  file_id: string;
  page_no: number;
  mime: string;
  key_id: string;
  wrapped_key: string;
  note: string | null;
  type_tile: string | null;
  filename: string | null;
}

async function collect(it: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const b of it) parts.push(b);
  return Buffer.concat(parts);
}

export interface MemberInboxGateDeps {
  pool: DbPool;
  files: FileStore;
  masterKey: MasterKey;
  itemId: string;
  localOcr?: LocalOcrHook | null;
}

/**
 * Evaluates a freshly uploaded member inbox item (still hr_gate = 'pending') and persists the verdict.
 * No-op ('skipped') if the item is already gated (e.g. replay of inbox.upload) or binned; otherwise
 * returns the verdict written ('clear' | 'hr' | 'unknown').
 * Fails closed to 'unknown' if any page cannot be decrypted or yields implausible text (unless an HR
 * keyword hit in the note or another page routes it straight to 'hr').
 */
export async function runMemberInboxHrGate(deps: MemberInboxGateDeps): Promise<string> {
  const rows = await inTransaction(deps.pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return conn.query<GatePageRow>(
      `SELECT company_id::text, file_id::text, page_no, mime, key_id::text, wrapped_key, note, type_tile, filename
         FROM auth.inbox_item_gate_pages($1::uuid)`,
      [deps.itemId],
    );
  });
  if (rows.length === 0) return 'skipped';

  const pages: HrGatePage[] = [];
  for (const row of rows) {
    let bytes: Buffer = Buffer.alloc(0);
    let dk: Buffer | null = null;
    try {
      const raw = await deps.files.get(row.company_id, row.file_id);
      if (raw) {
        dk = unwrapKey(deps.masterKey, row.company_id, row.key_id, row.wrapped_key);
        bytes = await collect(decryptStream(raw, dk, row.file_id));
      }
    } catch {
      // Fail closed: empty buffer still checks note for HR hits, otherwise produces 'unknown'.
      bytes = Buffer.alloc(0);
    } finally {
      dk?.fill(0);
    }
    pages.push({ mime: row.mime, bytes });
  }

  const terms = await inTransaction(deps.pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return conn.query<HrTerm>('SELECT term, lang, strength FROM auth.inbox_hr_terms_list()');
  });

  // Same inputs as the inline public-link gate (inbox-upload.ts): the sender's type tile and file name.
  const tile = rows[0]!.type_tile;
  const verdict = await evaluateHrGatePages({
    typeTile: tile && TILES.has(tile) ? (tile as PublicDocTypeTile) : null,
    filename: rows[0]!.filename,
    note: rows[0]!.note,
    pages,
    terms,
    localOcr: deps.localOcr ?? null,
  });

  await inTransaction(deps.pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    await conn.query('SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, $2::text, $3::text)', [
      deps.itemId,
      verdict.gate,
      verdict.reason,
    ]);
  });
  return verdict.gate;
}
