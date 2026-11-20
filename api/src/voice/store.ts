// Where name clips live: <FILES_DIR>/voice/<company_id>/<hash>.mp3 (the path 0111 records). The
// path is built from the company uuid and the sha256 hex only, both checked here: never from the
// name's text, so it can never leave the folder.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export interface VoiceClipStore {
  /** The clip, or null when it is not there. */
  get(companyId: string, hash: string): Promise<Buffer | null>;
  /** Writes the clip (whole, via a temporary name: a reader never sees half a file). */
  put(companyId: string, hash: string, data: Buffer): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;

function check(companyId: string, hash: string): void {
  if (!UUID.test(companyId) || !HASH.test(hash)) throw new Error('bad_voice_clip_path');
}

export function diskVoiceClips(root: string): VoiceClipStore {
  const base = join(resolve(root), 'voice');
  const pathOf = (companyId: string, hash: string): string => {
    check(companyId, hash);
    return join(base, companyId, `${hash}.mp3`);
  };
  return {
    async get(companyId, hash) {
      const p = pathOf(companyId, hash);
      try {
        return await readFile(p);
      } catch (e) {
        if ((e as { code?: string }).code === 'ENOENT') return null;
        throw e;
      }
    },
    async put(companyId, hash, data) {
      const final = pathOf(companyId, hash);
      const dir = join(base, companyId);
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, `.${randomBytes(8).toString('hex')}.tmp`);
      try {
        await writeFile(tmp, data, { flag: 'wx' });
        await rename(tmp, final);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
    },
  };
}

/** Tests: the same rules, in memory. */
export function memoryVoiceClips(): VoiceClipStore {
  const m = new Map<string, Buffer>();
  return {
    async get(companyId, hash) {
      check(companyId, hash);
      return m.get(`${companyId}/${hash}`) ?? null;
    },
    async put(companyId, hash, data) {
      check(companyId, hash);
      m.set(`${companyId}/${hash}`, Buffer.from(data));
    },
  };
}
