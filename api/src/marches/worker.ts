import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditLot, type PvLot } from './audit.js';
import type { Nature } from './amounts.js';

export class MarchesError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

let running = 0;
export async function worker<T>(payload: object): Promise<T> {
  if (running >= 2) throw new MarchesError(503, 'worker_busy');
  running++;
  try {
    return await new Promise<T>((resolve, reject) => {
      // No database login, portal cookies or application secrets in the document process.
      const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        LANG: 'C.UTF-8',
        OPENBLAS_NUM_THREADS: '1',
        OMP_NUM_THREADS: '1',
        PYTHONUTF8: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        HF_HUB_OFFLINE: '1',
        DOCLING_ARTIFACTS_PATH: process.env.DOCLING_ARTIFACTS_PATH,
        MARCHES_EMBEDDING_MODEL: process.env.MARCHES_EMBEDDING_MODEL,
        MARCHES_CALIBRATION_DIR: process.env.MARCHES_CALIBRATION_DIR,
      };
      const child = spawn(process.env.MARCHES_PYTHON || 'python3', ['-m', 'worker.main'], {
        cwd: fileURLToPath(new URL('.', import.meta.url)),
        env,
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 300_000);
      const parts: Buffer[] = [];
      let size = 0;
      child.stdout.on('data', (part: Buffer) => {
        size += part.length;
        if (size <= 24 * 1024 * 1024) parts.push(part);
        else child.kill('SIGKILL');
      });
      child.stdin.on('error', () => {
        /* close/error below settles the request */
      });
      child.once('error', () => {
        clearTimeout(timer);
        reject(new MarchesError(503, 'worker_unavailable'));
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) return reject(new MarchesError(422, 'document_processing_failed'));
        try {
          const result = JSON.parse(Buffer.concat(parts).toString()) as { data?: T; error?: string };
          if (result.error)
            return reject(
              new MarchesError(['invalid_document', 'no_pv_bid_table', 'unknown_or_duplicate_cost_line'].includes(result.error) ? 422 : 503, result.error),
            );
          if (result.data === undefined) throw new Error();
          resolve(result.data);
        } catch {
          reject(new MarchesError(502, 'invalid_worker_response'));
        }
      });
      child.stdin.end(JSON.stringify(payload));
    });
  } finally {
    running--;
  }
}

export interface PvMeta {
  org: string;
  ref: string;
  category: Nature;
  region: string;
  buyer: string;
  openingDate: string;
  mediaType: 'text/html' | 'application/pdf';
  sourceUrl?: string;
  encoding?: string;
}
export async function readPv(bytes: Buffer, meta: object) {
  const result = await worker<{ meta: PvMeta; lots: PvLot[] }>({ operation: 'pv', file: bytes.toString('base64'), meta });
  try {
    return { meta: result.meta, lots: result.lots.map((lot) => ({ ...lot, audit: auditLot(lot) })) };
  } catch {
    throw new MarchesError(422, 'invalid_pv_audit');
  }
}
