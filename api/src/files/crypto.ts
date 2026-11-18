// Drive encryption at rest (plan 2026-11-18 §3 D-2, Ali's decision 3). node:crypto only.
//
// Keys
//   master key   32 bytes, from the environment (FILES_MASTER_KEY, base64; FILES_MASTER_KEY_ID a short
//                label). Lives only in the server environment and in Ali's two sealed copies. Never in
//                git, the database or a log line.
//   data key     32 random bytes per company, stored WRAPPED in company_file_keys:
//                '<master id>:' + base64(iv 12 | AES-256-GCM(master, data key) 32 | tag 16), with
//                AAD 'mosaid-file-key-v1:<company id>:<key id>' (a row moved to another company or id
//                does not open).
//   file key     HKDF-SHA256(data key, salt = 16 random bytes of the file, info = 'mosaid-drive-file-v1:<file id>'):
//                every file has its own key, so the chunk counter below is a safe nonce, and bytes
//                copied under another file id do not open.
// File format (on disk, also in the backup)
//   header  'MSDRV1\0\0' (8) | salt (16)
//   chunks  AES-256-GCM of at most 64 KiB of plain text each: ciphertext | tag (16).
//           nonce = 8 zero bytes | uint32 BE chunk index; AAD = uint32 BE chunk index | final flag (1 byte).
//   Every chunk is checked before its bytes leave; a chunk dropped at the end, a swapped or changed
//   chunk, or a wrong key -> 'decrypt_failed' (the reader stops; nothing unchecked is ever returned).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export interface MasterKey {
  /** Label stored in front of each wrapped key ([A-Za-z0-9_-]{1,32}). */
  id: string;
  key: Buffer;
}

export const MAGIC = Buffer.from('MSDRV1\0\0', 'latin1');
export const SALT_BYTES = 16;
export const HEADER_BYTES = MAGIC.length + SALT_BYTES;
export const CHUNK = 64 * 1024;
const TAG = 16;
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

/** null when FILES_MASTER_KEY is not set; throws (naming the variable, never the value) when it is set but wrong. */
export function parseMasterKey(b64: string | undefined, id: string | undefined): MasterKey | null {
  if (b64 === undefined || b64 === '') return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error('config_invalid: FILES_MASTER_KEY');
  const key = Buffer.from(b64, 'base64');
  if (key.length !== 32) throw new Error('config_invalid: FILES_MASTER_KEY');
  const label = id ?? 'k1';
  if (!KEY_ID.test(label)) throw new Error('config_invalid: FILES_MASTER_KEY_ID');
  return { id: label, key };
}

export const newDataKey = (): Buffer => randomBytes(32);

const wrapAad = (companyId: string, keyId: string) => Buffer.from(`mosaid-file-key-v1:${companyId}:${keyId}`, 'utf8');

export function wrapKey(master: MasterKey, companyId: string, keyId: string, dataKey: Buffer): string {
  if (dataKey.length !== 32) throw new Error('bad_data_key');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', master.key, iv);
  c.setAAD(wrapAad(companyId, keyId));
  const ct = Buffer.concat([c.update(dataKey), c.final()]);
  return `${master.id}:${Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64')}`;
}

/** The company's data key, or Error('key_unwrap_failed') (another master key, a changed row, ...). */
export function unwrapKey(master: MasterKey, companyId: string, keyId: string, wrapped: string): Buffer {
  const i = wrapped.indexOf(':');
  if (i < 1 || wrapped.slice(0, i) !== master.id) throw new Error('key_unwrap_failed');
  const raw = Buffer.from(wrapped.slice(i + 1), 'base64');
  if (raw.length !== 12 + 32 + TAG) throw new Error('key_unwrap_failed');
  try {
    const d = createDecipheriv('aes-256-gcm', master.key, raw.subarray(0, 12));
    d.setAAD(wrapAad(companyId, keyId));
    d.setAuthTag(raw.subarray(12 + 32));
    return Buffer.concat([d.update(raw.subarray(12, 12 + 32)), d.final()]);
  } catch {
    throw new Error('key_unwrap_failed');
  }
}

const fileKey = (dataKey: Buffer, salt: Buffer, fileId: string): Buffer =>
  Buffer.from(hkdfSync('sha256', dataKey, salt, Buffer.from(`mosaid-drive-file-v1:${fileId}`, 'utf8'), 32));

function nonce(i: number): Buffer {
  const n = Buffer.alloc(12);
  n.writeUInt32BE(i, 8);
  return n;
}
function aad(i: number, final: boolean): Buffer {
  const a = Buffer.alloc(5);
  a.writeUInt32BE(i, 0);
  a[4] = final ? 1 : 0;
  return a;
}

function sealChunk(key: Buffer, i: number, final: boolean, plain: Buffer): Buffer {
  const c = createCipheriv('aes-256-gcm', key, nonce(i));
  c.setAAD(aad(i, final));
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}

function openChunk(key: Buffer, i: number, final: boolean, sealed: Buffer): Buffer {
  if (sealed.length < TAG) throw new Error('decrypt_failed');
  try {
    const d = createDecipheriv('aes-256-gcm', key, nonce(i));
    d.setAAD(aad(i, final));
    d.setAuthTag(sealed.subarray(sealed.length - TAG));
    return Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG)), d.final()]);
  } catch {
    throw new Error('decrypt_failed');
  }
}

/** Encrypts a stream of plain bytes for `fileId` (one chunk held back so the last one is marked final). */
export async function* encryptStream(source: AsyncIterable<Uint8Array>, dataKey: Buffer, fileId: string): AsyncGenerator<Buffer> {
  const salt = randomBytes(SALT_BYTES);
  const key = fileKey(dataKey, salt, fileId);
  yield Buffer.concat([MAGIC, salt]);
  let buf = Buffer.alloc(0);
  let pending: Buffer | null = null;
  let i = 0;
  for await (const part of source) {
    buf = buf.length === 0 ? Buffer.from(part) : Buffer.concat([buf, part]);
    while (buf.length >= CHUNK) {
      if (pending) yield sealChunk(key, i++, false, pending);
      pending = buf.subarray(0, CHUNK);
      buf = buf.subarray(CHUNK);
    }
  }
  if (buf.length > 0) {
    if (pending) yield sealChunk(key, i++, false, pending);
    pending = buf;
  }
  yield sealChunk(key, i, true, pending ?? Buffer.alloc(0));
}

/** Decrypts what encryptStream wrote; every chunk is checked before it is yielded. */
export async function* decryptStream(source: AsyncIterable<Uint8Array>, dataKey: Buffer, fileId: string): AsyncGenerator<Buffer> {
  let buf = Buffer.alloc(0);
  let key: Buffer | null = null;
  let i = 0;
  const sealed = CHUNK + TAG;
  for await (const part of source) {
    buf = buf.length === 0 ? Buffer.from(part) : Buffer.concat([buf, part]);
    if (!key) {
      if (buf.length < HEADER_BYTES) continue;
      if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('decrypt_failed');
      key = fileKey(dataKey, buf.subarray(MAGIC.length, HEADER_BYTES), fileId);
      buf = buf.subarray(HEADER_BYTES);
    }
    // Strictly more than one sealed chunk buffered: this one is not the last.
    while (buf.length > sealed) {
      yield openChunk(key, i++, false, buf.subarray(0, sealed));
      buf = buf.subarray(sealed);
    }
  }
  if (!key || buf.length < TAG) throw new Error('decrypt_failed');
  yield openChunk(key, i, true, buf);
}

/** Backup copy of a file stored WITHOUT app encryption (photos, PDFs from before 0064): a key from the master key per company. */
export const backupKey = (master: MasterKey, companyId: string): Buffer =>
  Buffer.from(hkdfSync('sha256', master.key, Buffer.alloc(0), Buffer.from(`mosaid-backup-v1:${companyId}`, 'utf8'), 32));
