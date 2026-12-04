// ClamAV (clamd) INSTREAM scanner using node:net only (zero npm packages).
// Ali's decision (W5-5c): clean ClamAV scanner hook on the external upload pipeline with strict
// fail-closed behaviour when enabled (clamd down / timeout / bad answer -> error -> HTTP 503;
// infected -> HTTP 400/422 infected_file; never stores or registers the file).
//
// Wire protocol (clamd INSTREAM):
//   1. Send `zINSTREAM\0`
//   2. Send chunks: [uint32 BE length][chunk bytes] ...
//   3. Terminate with [0x00, 0x00, 0x00, 0x00]
//   4. Read null-terminated reply: `stream: OK` or `stream: <sig> FOUND`
import { createConnection, type Socket } from 'node:net';

export type ClamScanResult =
  | { status: 'clean' }
  | { status: 'infected'; signature: string }
  | { status: 'error'; reason: string };

export interface MalwareScanner {
  readonly enabled: boolean;
  scan(bytes: Buffer): Promise<ClamScanResult>;
}

export interface ClamAvConfig {
  host?: string;
  port?: number;
  socketPath?: string;
  timeoutMs?: number;
}

const CHUNK_SIZE = 64 * 1024;
const MAX_REPLY_BYTES = 4096;
const INSTREAM_CMD = Buffer.from('zINSTREAM\0', 'ascii');
const ZERO_LEN = Buffer.alloc(4, 0);

/** Disabled scanner (when neither CLAMAV_HOST nor CLAMAV_SOCKET is configured). */
export const disabledMalwareScanner: MalwareScanner = {
  enabled: false,
  async scan(): Promise<ClamScanResult> {
    return { status: 'clean' };
  },
};

/** Parses a clamd INSTREAM response line into a strict ClamScanResult (fail-closed on unknown answers). */
export function parseClamdReply(raw: string): ClamScanResult {
  const line = raw.replace(/\0+$/, '').trim();
  if (line === 'stream: OK') return { status: 'clean' };
  const found = /^stream:\s+(.+)\s+FOUND$/.exec(line);
  if (found && found[1]) return { status: 'infected', signature: found[1].trim() };
  return { status: 'error', reason: line ? `clamd_unexpected:${line.slice(0, 80)}` : 'clamd_empty_reply' };
}

/** Builds a fail-closed clamd INSTREAM scanner over TCP (host/port) or Unix socket. */
export function createClamAvScanner(cfg: ClamAvConfig): MalwareScanner {
  const timeoutMs = cfg.timeoutMs ?? 10_000;
  if (!cfg.socketPath && !cfg.host) return disabledMalwareScanner;

  return {
    enabled: true,
    scan(bytes: Buffer): Promise<ClamScanResult> {
      return new Promise((resolve) => {
        let settled = false;
        let sock: Socket | null = null;
        const done = (res: ClamScanResult) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          sock?.destroy();
          resolve(res);
        };

        const timer = setTimeout(() => done({ status: 'error', reason: 'clamd_timeout' }), timeoutMs);
        timer.unref?.();

        try {
          sock = cfg.socketPath
            ? createConnection({ path: cfg.socketPath })
            : createConnection({ host: cfg.host!, port: cfg.port ?? 3310 });
        } catch (err) {
          done({ status: 'error', reason: `clamd_connect:${(err as Error).message}` });
          return;
        }

        const chunks: Buffer[] = [];
        let replyBytes = 0;

        sock.on('error', (err) => {
          done({ status: 'error', reason: `clamd_socket:${err.message}` });
        });

        sock.on('connect', () => {
          if (!sock) return;
          sock.write(INSTREAM_CMD);
          for (let off = 0; off < bytes.length; off += CHUNK_SIZE) {
            const slice = bytes.subarray(off, Math.min(off + CHUNK_SIZE, bytes.length));
            const hdr = Buffer.allocUnsafe(4);
            hdr.writeUInt32BE(slice.length, 0);
            sock.write(hdr);
            sock.write(slice);
          }
          sock.write(ZERO_LEN);
        });

        sock.on('data', (chunk: Buffer) => {
          replyBytes += chunk.length;
          if (replyBytes > MAX_REPLY_BYTES) {
            done({ status: 'error', reason: 'clamd_reply_too_large' });
            return;
          }
          chunks.push(chunk);
          if (chunk.includes(0) || chunk.includes(0x0a)) {
            const text = Buffer.concat(chunks).toString('utf8');
            done(parseClamdReply(text));
          }
        });

        sock.on('end', () => {
          if (settled) return;
          const text = Buffer.concat(chunks).toString('utf8');
          done(parseClamdReply(text));
        });
      });
    },
  };
}
