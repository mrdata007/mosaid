// The type of a Drive file, from its bytes only (plan §3 D-3), fed chunk by chunk while the upload
// streams (the plain bytes are never written to disk). Allowed: pdf, jpeg, png, webp (first bytes),
// docx / xlsx (a ZIP whose central directory lists only the parts of a Word / Excel file, no macro
// part), plain text (valid UTF-8, no NUL byte, not starting with '<' so no html / svg / xml).
// Everything else -> null (refused): executables, zip, docm / xlsm (vbaProject.bin), old .doc / .xls,
// html, svg, ...
import type { DRIVE_MIMES } from '@erp/contract';
import { sniffMime } from './sniff.js';

export type DriveMimeType = (typeof DRIVE_MIMES)[number];
type Mime = DriveMimeType;

const HEAD_MAX = 8 * 1024;
/** The ZIP central directory must sit in the last 256 KiB (Office files: a few KiB). */
const TAIL_MAX = 256 * 1024;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const COMMON_PARTS = [/^\[Content_Types\]\.xml$/, /^_rels\//, /^docProps\//, /^customXml\//];
const WORD_PARTS = [...COMMON_PARTS, /^word\//];
const EXCEL_PARTS = [...COMMON_PARTS, /^xl\//];
/** Parts that carry code or embedded programs. */
const FORBIDDEN_PART = /(vbaProject\.bin|vbaData\.xml|\/activeX\/|\/embeddings\/.*\.(bin|exe|dll|js|vbs|bat|cmd|ps1|scr|msi|jar|com|hta)$|\.(exe|dll|js|vbs|bat|cmd|ps1|scr|msi|jar|com|hta)$)/i;

export class DriveSniffer {
  private head: Buffer[] = [];
  private headLen = 0;
  private tail: Buffer[] = [];
  private tailLen = 0;
  private total = 0;
  private text = true;
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });

  push(chunk: Buffer): void {
    this.total += chunk.length;
    if (this.headLen < HEAD_MAX) {
      const part = chunk.subarray(0, HEAD_MAX - this.headLen);
      this.head.push(part);
      this.headLen += part.length;
    }
    this.tail.push(chunk);
    this.tailLen += chunk.length;
    while (this.tail.length > 1 && this.tailLen - this.tail[0]!.length >= TAIL_MAX) {
      this.tailLen -= this.tail.shift()!.length;
    }
    if (this.text) {
      if (chunk.includes(0)) this.text = false;
      else {
        try {
          this.decoder.decode(chunk, { stream: true });
        } catch {
          this.text = false;
        }
      }
    }
  }

  finish(): Mime | null {
    if (this.total === 0) return null;
    const head = Buffer.concat(this.head);
    const simple = sniffMime(head);
    if (simple) return simple;
    if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
      const tail = Buffer.concat(this.tail);
      return zipKind(tail.subarray(Math.max(0, tail.length - TAIL_MAX)), this.total);
    }
    if (this.text) {
      try {
        this.decoder.decode();
      } catch {
        return null;
      }
      const start = head.toString('utf8').replace(/^﻿/, '').trimStart();
      if (start.startsWith('<')) return null;
      return 'text/plain';
    }
    return null;
  }
}

/** docx / xlsx from the ZIP central directory in `tail` (the last bytes of a file of `total` bytes), else null. */
export function zipKind(tail: Buffer, total: number): Mime | null {
  // End of central directory: 22 bytes + comment, at the very end.
  let eocd = -1;
  for (let p = tail.length - 22; p >= Math.max(0, tail.length - 22 - 0xffff); p--) {
    if (tail.readUInt32LE(p) === 0x06054b50 && p + 22 + tail.readUInt16LE(p + 20) === tail.length) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) return null;
  const disk = tail.readUInt16LE(eocd + 4);
  const cdDisk = tail.readUInt16LE(eocd + 6);
  const entries = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || entries === 0 || entries === 0xffff || cdOffset === 0xffffffff) return null;
  const tailStart = total - tail.length;
  const start = cdOffset - tailStart;
  if (start < 0 || start + cdSize > eocd) return null;
  const names: string[] = [];
  let p = start;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > eocd || tail.readUInt32LE(p) !== 0x02014b50) return null;
    const flags = tail.readUInt16LE(p + 8);
    if (flags & 0x1) return null; // encrypted entry
    const nameLen = tail.readUInt16LE(p + 28);
    const extraLen = tail.readUInt16LE(p + 30);
    const commentLen = tail.readUInt16LE(p + 32);
    if (p + 46 + nameLen > eocd) return null;
    names.push(tail.subarray(p + 46, p + 46 + nameLen).toString('utf8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (p !== start + cdSize) return null;
  if (!names.includes('[Content_Types].xml')) return null;
  for (const name of names) {
    if (name.startsWith('/') || name.includes('..') || name.includes('\\') || FORBIDDEN_PART.test(name)) return null;
  }
  const only = (rules: RegExp[]) => names.every((x) => rules.some((r) => r.test(x)));
  if (names.includes('word/document.xml') && only(WORD_PARTS)) return DOCX;
  if (names.includes('xl/workbook.xml') && only(EXCEL_PARTS)) return XLSX;
  return null;
}
