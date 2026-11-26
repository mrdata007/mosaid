// Where file bytes live: <root>/<company_id>/<file_id>. No public URL; the API serves a file only
// after reading its row as the caller (routes.ts). Names are uuids checked here again, so a path
// can never leave the root.
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface StagedFile {
  /**
   * Moves the bytes to their final name (replaces nothing: an existing file is kept).
   * Returns true when THIS call published the file, false when a file was already there (kept).
   */
  commit(companyId: string, fileId: string): Promise<boolean>;
  discard(): Promise<void>;
}

export interface FileStore {
  /** Writes the bytes under a temporary name; commit() gives them their final name. */
  stage(data: Buffer): Promise<StagedFile>;
  /**
   * Same, from a stream of chunks (Drive: the encrypted upload, never held in memory). If the source
   * throws, the temporary file is removed and the error is passed on.
   */
  stageStream(chunks: AsyncIterable<Uint8Array>): Promise<StagedFile>;
  put(companyId: string, fileId: string, data: Buffer): Promise<void>;
  get(companyId: string, fileId: string): Promise<Readable | null>;
  exists(companyId: string, fileId: string): Promise<boolean>;
  /** Removes the bytes for good (0101 purge). A file already gone is not an error: false. */
  remove(companyId: string, fileId: string): Promise<boolean>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function diskStore(root: string): FileStore {
  const base = resolve(root);
  const tmpDir = join(base, '.tmp');
  const pathOf = (companyId: string, fileId: string): string => {
    if (!UUID.test(companyId) || !UUID.test(fileId)) throw new Error('bad_file_path');
    return join(base, companyId, fileId);
  };
  const exists = async (companyId: string, fileId: string): Promise<boolean> => {
    try {
      return (await stat(pathOf(companyId, fileId))).isFile();
    } catch {
      return false;
    }
  };
  const staged = (tmp: string): StagedFile => ({
    async commit(companyId, fileId) {
      const final = pathOf(companyId, fileId);
      if (await exists(companyId, fileId)) {
        await rm(tmp, { force: true });
        return false;
      }
      await mkdir(join(base, companyId), { recursive: true });
      await rename(tmp, final);
      return true;
    },
    async discard() {
      await rm(tmp, { force: true });
    },
  });
  const stageStream = async (chunks: AsyncIterable<Uint8Array>): Promise<StagedFile> => {
    await mkdir(tmpDir, { recursive: true });
    const tmp = join(tmpDir, randomBytes(16).toString('hex'));
    try {
      await pipeline(Readable.from(chunks), createWriteStream(tmp, { flags: 'wx' }));
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    return staged(tmp);
  };
  const stage = async (data: Buffer): Promise<StagedFile> => {
    await mkdir(tmpDir, { recursive: true });
    const tmp = join(tmpDir, randomBytes(16).toString('hex'));
    await writeFile(tmp, data, { flag: 'wx' });
    return {
      async commit(companyId, fileId) {
        const final = pathOf(companyId, fileId);
        if (await exists(companyId, fileId)) {
          await rm(tmp, { force: true });
          return false;
        }
        await mkdir(join(base, companyId), { recursive: true });
        await rename(tmp, final);
        return true;
      },
      async discard() {
        await rm(tmp, { force: true });
      },
    };
  };
  return {
    stage,
    stageStream,
    async put(companyId, fileId, data) {
      const s = await stage(data);
      await s.commit(companyId, fileId);
    },
    async get(companyId, fileId) {
      if (!(await exists(companyId, fileId))) return null;
      return createReadStream(pathOf(companyId, fileId));
    },
    exists,
    async remove(companyId, fileId) {
      const had = await exists(companyId, fileId);
      await rm(pathOf(companyId, fileId), { force: true });
      return had;
    },
  };
}

/**
 * All or nothing for a stored file (ops fix, 2026-11-26). The bytes are published under their final
 * name FIRST (written, then renamed), and only then is the `public.files` row registered. A row can
 * therefore never exist without its blob: if the publish fails, no row is ever attempted; if the row
 * fails (quota, plan, rights, database error), the blob this call published is removed again (a file
 * that was already there, from an earlier idempotent attempt, is never touched). A crash between the
 * two steps leaves only an invisible orphan blob, which is harmless (no row points to it).
 * Before this, the row was committed first and the rename came after: a failed rename, a full disk or
 * a restart in between left a row without bytes (a 'face' photo in production).
 */
export async function publishThenRegister<T extends { companyId: string }>(
  store: FileStore,
  staged: StagedFile,
  companyId: string,
  fileId: string,
  register: () => Promise<T>,
  /** An error after which the blob belongs to another registered row and must stay (a lost race on a fixed id). */
  keepBlobOn?: (e: unknown) => boolean,
): Promise<T> {
  let published = false;
  try {
    published = await staged.commit(companyId, fileId);
  } catch (e) {
    await staged.discard();
    throw e;
  }
  const undo = async (e: unknown) => {
    await staged.discard();
    if (published && !keepBlobOn?.(e)) await store.remove(companyId, fileId).catch(() => false);
  };
  try {
    const row = await register();
    if (row.companyId !== companyId) throw new Error('file_company_mismatch');
    return row;
  } catch (e) {
    await undo(e);
    throw e;
  }
}
