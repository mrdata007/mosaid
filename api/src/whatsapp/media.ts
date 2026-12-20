// Capture Slice 2 — WhatsApp media validation, ClamAV scanning, and encrypted storage.
// Security rules:
//   - Hard 5 MB byte cap (FILE_MAX_BYTES = 5,242,880).
//   - Strict magic-byte MIME sniffer (JPEG, PNG, WebP, PDF ONLY); ignores spoofed Content-Type.
//   - Fail-closed ClamAV scan hook via api/src/inbox/clamav.ts.
//   - Encrypted AES-256-GCM (aesgcm-v1) into public.files (kind = 'inbox') using company data key.
import { createHash, randomUUID } from 'node:crypto';
import type { DbConn, DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import { encryptStream, newDataKey, unwrapKey, wrapKey, type MasterKey } from '../files/crypto.js';
import { sniffMime, type FileMime } from '../files/sniff.js';
import { publishThenRegister, type FileStore } from '../files/store.js';
import { disabledMalwareScanner, type MalwareScanner } from '../inbox/clamav.js';

export const WHATSAPP_MAX_MEDIA_BYTES = 5 * 1024 * 1024;

export type WhatsAppMediaErrorCode =
  | 'empty_media'
  | 'media_too_large'
  | 'unsupported_media_type'
  | 'infected_file'
  | 'scanner_unavailable'
  | 'master_key_missing'
  | 'key_unwrap_failed';

export class WhatsAppMediaError extends Error {
  constructor(readonly code: WhatsAppMediaErrorCode, readonly signature?: string) {
    super(code);
    this.name = 'WhatsAppMediaError';
  }
}

export interface ValidatedWhatsAppMedia {
  bytes: Buffer;
  mime: FileMime;
  sha256: string;
}

/**
 * Validates raw inbound WhatsApp media bytes WITHOUT trusting reported HTTP Content-Type:
 *   1. Non-empty and <= maxBytes (default 5 MB).
 *   2. Magic-byte MIME sniff (JPEG / PNG / WebP / PDF only).
 *   3. ClamAV scan when scanner.enabled is true (fail-closed on infected or scanner error).
 */
export async function validateWhatsAppMedia(
  bytes: Buffer,
  scanner: MalwareScanner = disabledMalwareScanner,
  maxBytes: number = WHATSAPP_MAX_MEDIA_BYTES,
): Promise<ValidatedWhatsAppMedia> {
  if (!Buffer.isBuffer(bytes) || bytes.byteLength === 0) {
    throw new WhatsAppMediaError('empty_media');
  }
  if (bytes.byteLength > maxBytes) {
    throw new WhatsAppMediaError('media_too_large');
  }

  // Strictly sniff magic bytes — spoofed Content-Type / reportedMime is ignored.
  const mime = sniffMime(bytes);
  if (!mime) {
    throw new WhatsAppMediaError('unsupported_media_type');
  }

  if (scanner.enabled) {
    const scan = await scanner.scan(bytes);
    if (scan.status === 'infected') {
      throw new WhatsAppMediaError('infected_file', scan.signature);
    }
    if (scan.status === 'error') {
      throw new WhatsAppMediaError('scanner_unavailable');
    }
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { bytes, mime, sha256 };
}

export interface StoreWhatsAppMediaInput {
  pool: DbPool;
  files: FileStore;
  masterKey: MasterKey | null;
  companyId: string;
  userId: string;
  media: ValidatedWhatsAppMedia;
  /**
   * Optional transactional hook run immediately after `auth.whatsapp_register_file` inside the
   * SAME DB transaction (e.g. `auth.whatsapp_ingest_once`). If it throws, both the DB row and
   * the published blob are rolled back atomically. Returning `{ skipFile: true }` rolls back
   * the file registration & blob cleanly (e.g. concurrent duplicate message race).
   */
  ingestInTx?: (conn: Pick<DbConn, 'query'>, fileId: string) => Promise<{ itemId: string | null; skipFile?: boolean }>;
}

export interface StoredWhatsAppMedia {
  fileId: string | null;
  itemId: string | null;
  mime: FileMime;
  bytes: number;
  sha256: string;
  keyId: string;
}

class DuplicateSkipRollback extends Error {
  constructor(readonly itemId: string | null) {
    super('duplicate_skip');
  }
}

/**
 * Encrypts validated media with the company's AES-256-GCM data key (aesgcm-v1), publishes the
 * encrypted blob first, and registers the `public.files` row (`kind = 'inbox'`) under `app_auth`.
 * When `ingestInTx` is provided, file registration and inbox ingest share ONE transaction so no
 * orphan `public.files` row or orphan disk blob can ever remain on failure or duplicate race.
 */
export async function storeEncryptedWhatsAppMedia(input: StoreWhatsAppMediaInput): Promise<StoredWhatsAppMedia> {
  const { pool, files, masterKey, companyId, userId, media, ingestInTx } = input;
  if (!masterKey) {
    throw new WhatsAppMediaError('master_key_missing');
  }

  const fileId = randomUUID();
  const candidateKeyId = randomUUID();
  const candidateWrapped = wrapKey(masterKey, companyId, candidateKeyId, newDataKey());

  const keyRows = await inTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return conn.query<{ key_id: string; wrapped_key: string; company_id: string }>(
      'SELECT key_id::text, wrapped_key, company_id::text FROM auth.whatsapp_upload_key($1::uuid, $2::uuid, $3::uuid, $4::text)',
      [companyId, userId, candidateKeyId, candidateWrapped],
    );
  });

  const keyRow = keyRows[0];
  if (!keyRow || keyRow.company_id !== companyId) {
    throw new WhatsAppMediaError('key_unwrap_failed');
  }

  let dataKey: Buffer;
  try {
    dataKey = unwrapKey(masterKey, keyRow.company_id, keyRow.key_id, keyRow.wrapped_key);
  } catch {
    throw new WhatsAppMediaError('key_unwrap_failed');
  }

  async function* once(): AsyncGenerator<Buffer> {
    yield media.bytes;
  }

  const staged = await files.stageStream(encryptStream(once(), dataKey, fileId));
  let itemId: string | null = null;
  try {
    await publishThenRegister(files, staged, companyId, fileId, async () => {
      await inTransaction(pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        await conn.query(
          `SELECT auth.whatsapp_register_file(
             $1::uuid, $2::uuid, $3::uuid, $4::text, $5::integer, $6::text, $7::uuid
           )`,
          [companyId, userId, fileId, media.mime, media.bytes.byteLength, media.sha256, keyRow.key_id],
        );
        if (ingestInTx) {
          const res = await ingestInTx(conn, fileId);
          itemId = res.itemId;
          if (res.skipFile) {
            throw new DuplicateSkipRollback(res.itemId);
          }
        }
      });
      return { companyId };
    });
  } catch (err) {
    if (err instanceof DuplicateSkipRollback) {
      return {
        fileId: null,
        itemId: err.itemId,
        mime: media.mime,
        bytes: media.bytes.byteLength,
        sha256: media.sha256,
        keyId: keyRow.key_id,
      };
    }
    await staged.discard();
    throw err;
  }

  return {
    fileId,
    itemId,
    mime: media.mime,
    bytes: media.bytes.byteLength,
    sha256: media.sha256,
    keyId: keyRow.key_id,
  };
}
