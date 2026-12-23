// The files of the WhatsApp inbox (1612): what is kept, decided by the first bytes and never by a header or a name.
// Photos and PDF (files/sniff.ts) plus the voice formats WhatsApp sends. Then the virus scan, fail closed.
import { createHash } from 'node:crypto';
import { sniffMime, type FileMime } from '../files/sniff.js';
import type { MalwareScanner } from '../inbox/clamav.js';

export type InboxFileMime = FileMime | 'audio/ogg' | 'audio/mpeg' | 'audio/mp4' | 'audio/aac' | 'audio/amr';
export type InboxFileCheck =
  | { ok: true; mime: InboxFileMime; sha256: string }
  /** retry: the scanner did not answer; the file is not kept without its answer. */
  | { ok: false; reason: 'type' | 'too_big' | 'virus' | 'retry' };

const ascii = (b: Buffer, at: number, n: number): string => b.toString('latin1', at, at + n);

/** An MP4 container that holds sound and no picture (the handler type of each track). */
function mp4SoundOnly(b: Buffer): boolean {
  if (ascii(b, 4, 4) !== 'ftyp') return false;
  let sound = false;
  for (let i = b.indexOf('hdlr', 8, 'latin1'); i !== -1; i = b.indexOf('hdlr', i + 4, 'latin1')) {
    const type = ascii(b, i + 12, 4);
    if (type === 'vide') return false;
    if (type === 'soun') sound = true;
  }
  return sound;
}

export function sniffAudio(b: Buffer): Exclude<InboxFileMime, FileMime> | null {
  if (b.length < 12) return null;
  if (ascii(b, 0, 4) === 'OggS') {
    const head = b.subarray(0, 512);
    return head.includes('OpusHead', 0, 'latin1') || head.includes('\u0001vorbis', 0, 'latin1') ? 'audio/ogg' : null;
  }
  if (ascii(b, 0, 6) === '#!AMR\n' || ascii(b, 0, 9) === '#!AMR-WB\n') return 'audio/amr';
  if (ascii(b, 0, 3) === 'ID3') return 'audio/mpeg';
  if (mp4SoundOnly(b)) return 'audio/mp4';
  const [b0, b1, b2] = [b[0] as number, b[1] as number, b[2] as number];
  if (b0 === 0xff && (b1 & 0xf6) === 0xf0) return 'audio/aac'; // ADTS: 12 sync bits, layer 0
  // MPEG audio frame: 11 sync bits, a real version, layer, bit rate and sample rate
  if (b0 === 0xff && (b1 & 0xe0) === 0xe0 && (b1 & 0x18) !== 0x08 && (b1 & 0x06) !== 0 && (b2 & 0xf0) !== 0xf0 && (b2 & 0x0c) !== 0x0c) return 'audio/mpeg';
  return null;
}

export async function checkInboxFile(bytes: Buffer, scanner: MalwareScanner, maxBytes: number): Promise<InboxFileCheck> {
  if (bytes.byteLength > maxBytes) return { ok: false, reason: 'too_big' };
  const mime = sniffMime(bytes) ?? sniffAudio(bytes);
  if (mime === null) return { ok: false, reason: 'type' };
  if (scanner.enabled) {
    const scan = await scanner.scan(bytes);
    if (scan.status === 'infected') return { ok: false, reason: 'virus' };
    if (scan.status !== 'clean') return { ok: false, reason: 'retry' };
  }
  return { ok: true, mime, sha256: createHash('sha256').update(bytes).digest('hex') };
}
