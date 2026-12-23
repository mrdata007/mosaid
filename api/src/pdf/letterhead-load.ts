// 1605: reads the company's letterhead for the routes that print (letterhead.ts draws it).
import type { DbPool } from '../db.js';
import { runOp, type SessionResolver } from '../executor.js';
import type { FileStore } from '../files/store.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import type { Letterhead } from './letterhead.js';

export interface LetterheadDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  files: FileStore;
}

/** The stored picture; null when its bytes are gone (the paper is then printed as without a letterhead, never refused). */
export async function readLetterhead(
  files: FileStore,
  row: { companyId: string; fileId: string; companyName?: string; legal?: Record<string, unknown> | null } | null | undefined,
): Promise<Letterhead | null> {
  if (!row) return null;
  const stream = await files.get(row.companyId, row.fileId);
  if (!stream) {
    console.error(`letterhead_bytes_missing file=${row.fileId}`);
    return null;
  }
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return { id: row.fileId, image: Buffer.concat(parts), companyName: row.companyName ?? '', legal: row.legal ?? null };
}

/** The caller's company's letterhead, or null. Read as the caller (any member; the company comes from the session). */
export async function loadLetterhead(deps: LetterheadDeps, token: string): Promise<Letterhead | null> {
  const entry = INTERNAL_REGISTRY.get('documents.letterhead');
  if (!entry) throw new Error('documents.letterhead missing');
  const row = (await runOp({ pool: deps.pool, sessions: deps.sessions, now: deps.now }, entry, token, {})) as Parameters<typeof readLetterhead>[1];
  return readLetterhead(deps.files, row);
}
