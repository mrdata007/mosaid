// Drive (0064) without a database: AES-256-GCM chunk format (crypto.ts) and the type check from the
// bytes (drive-sniff.ts). The ZIP fixtures are built here (stored entries; the check reads only the
// central directory, so contents and CRCs do not matter).
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CHUNK, HEADER_BYTES, decryptStream, encryptStream, newDataKey, parseMasterKey, unwrapKey, wrapKey } from '../src/files/crypto.js';
import { DriveSniffer, zipKind } from '../src/files/drive-sniff.js';
import { DOCX_PARTS, XLSX_PARTS, zip } from './drive-fixtures.js';

async function collect(it: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const p of it) parts.push(p);
  return Buffer.concat(parts);
}
async function* chunked(b: Buffer, size = 7000): AsyncGenerator<Buffer> {
  for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size);
}
const enc = (plain: Buffer, key: Buffer, id: string) => collect(encryptStream(chunked(plain), key, id));
const dec = (sealed: Buffer, key: Buffer, id: string) => collect(decryptStream(chunked(sealed, 5000), key, id));

function sniff(b: Buffer, piece = 3000): string | null {
  const s = new DriveSniffer();
  for (let i = 0; i < b.length; i += piece) s.push(b.subarray(i, i + piece));
  return s.finish();
}

describe('crypto: chunked AES-256-GCM', () => {
  const key = newDataKey();
  const id = '7d1b2c3e-0000-4000-8000-000000000001';

  it('round trip at every size around the chunk border; ciphertext never holds the plain text', async () => {
    for (const n of [1, 100, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK, 3 * CHUNK + 5]) {
      const plain = Buffer.concat([Buffer.from('SECRET-MARKER-'), randomBytes(Math.max(0, n - 14))]).subarray(0, n);
      const sealed = await enc(plain, key, id);
      expect(sealed.length, String(n)).toBe(HEADER_BYTES + plain.length + 16 * Math.max(1, Math.ceil(plain.length / CHUNK)));
      if (n >= 14) expect(sealed.includes(Buffer.from('SECRET-MARKER-'))).toBe(false);
      expect((await dec(sealed, key, id)).equals(plain), String(n)).toBe(true);
    }
  });

  it('fails closed: wrong key, other file id, a changed byte, a dropped last chunk, a swapped chunk, a bad header', async () => {
    const plain = randomBytes(2 * CHUNK + 10);
    const sealed = await enc(plain, key, id);
    await expect(dec(sealed, newDataKey(), id)).rejects.toThrow('decrypt_failed');
    await expect(dec(sealed, key, '7d1b2c3e-0000-4000-8000-000000000002')).rejects.toThrow('decrypt_failed');
    const flipped = Buffer.from(sealed);
    flipped[HEADER_BYTES + 5] = flipped[HEADER_BYTES + 5]! ^ 1;
    await expect(dec(flipped, key, id)).rejects.toThrow('decrypt_failed');
    const sealedChunk = CHUNK + 16;
    // Cut after two full chunks: the new "last" chunk was sealed as not-final.
    await expect(dec(sealed.subarray(0, HEADER_BYTES + 2 * sealedChunk), key, id)).rejects.toThrow('decrypt_failed');
    const a = sealed.subarray(HEADER_BYTES, HEADER_BYTES + sealedChunk);
    const b = sealed.subarray(HEADER_BYTES + sealedChunk, HEADER_BYTES + 2 * sealedChunk);
    const swapped = Buffer.concat([sealed.subarray(0, HEADER_BYTES), b, a, sealed.subarray(HEADER_BYTES + 2 * sealedChunk)]);
    await expect(dec(swapped, key, id)).rejects.toThrow('decrypt_failed');
    const badHeader = Buffer.from(sealed);
    badHeader[0] = 0x58;
    await expect(dec(badHeader, key, id)).rejects.toThrow('decrypt_failed');
    await expect(dec(Buffer.alloc(0), key, id)).rejects.toThrow('decrypt_failed');
  });

  it('wrapped data keys: same master opens; another master, another company or key id does not', () => {
    const m = parseMasterKey(randomBytes(32).toString('base64'), 'k1')!;
    const other = parseMasterKey(randomBytes(32).toString('base64'), 'k1')!;
    const dk = newDataKey();
    const w = wrapKey(m, 'c1', 'key1', dk);
    expect(w).toMatch(/^k1:[A-Za-z0-9+/]{80}$/);
    expect(unwrapKey(m, 'c1', 'key1', w).equals(dk)).toBe(true);
    expect(() => unwrapKey(other, 'c1', 'key1', w)).toThrow('key_unwrap_failed');
    expect(() => unwrapKey(m, 'c2', 'key1', w)).toThrow('key_unwrap_failed');
    expect(() => unwrapKey(m, 'c1', 'key2', w)).toThrow('key_unwrap_failed');
    expect(() => unwrapKey({ ...m, id: 'k2' }, 'c1', 'key1', w)).toThrow('key_unwrap_failed');
  });

  it('master key config: absent -> null; wrong length / not base64 / bad label -> config_invalid naming the variable only', () => {
    expect(parseMasterKey(undefined, undefined)).toBeNull();
    expect(parseMasterKey('', 'k1')).toBeNull();
    const short = randomBytes(16).toString('base64');
    expect(() => parseMasterKey(short, 'k1')).toThrow('config_invalid: FILES_MASTER_KEY');
    try {
      parseMasterKey(short, 'k1');
    } catch (e) {
      expect(String(e)).not.toContain(short);
    }
    expect(() => parseMasterKey('not base64!!', 'k1')).toThrow('config_invalid: FILES_MASTER_KEY');
    expect(() => parseMasterKey(randomBytes(32).toString('base64'), 'bad label')).toThrow('config_invalid: FILES_MASTER_KEY_ID');
    expect(parseMasterKey(randomBytes(32).toString('base64'), undefined)?.id).toBe('k1');
  });
});

describe('drive types from the bytes', () => {
  const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(50)]);
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(50)]);
  const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 data')]);

  it('allowed: pdf, jpeg, png, webp, docx, xlsx, utf-8 text / csv (BOM ok)', () => {
    expect(sniff(PDF)).toBe('application/pdf');
    expect(sniff(JPEG)).toBe('image/jpeg');
    expect(sniff(PNG)).toBe('image/png');
    expect(sniff(WEBP)).toBe('image/webp');
    expect(sniff(zip(DOCX_PARTS))).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(sniff(zip(XLSX_PARTS))).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(sniff(Buffer.from('date;montant\n2026-01-02;1200,50\n'))).toBe('text/plain');
    expect(sniff(Buffer.from('﻿Réunion à 10h — ordre du jour\n', 'utf8'), 5)).toBe('text/plain');
  });

  it('refused: exe (renamed or not), plain zip, docm / xlsm (macros), html, svg, xml, old .doc, binary, bad utf-8, empty', () => {
    expect(sniff(Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 0x90), Buffer.from([0])]))).toBeNull();
    expect(sniff(zip(['a.txt', 'b/c.txt']))).toBeNull();
    expect(sniff(zip([...DOCX_PARTS, 'word/vbaProject.bin']))).toBeNull();
    expect(sniff(zip([...XLSX_PARTS, 'xl/vbaProject.bin']))).toBeNull();
    expect(sniff(zip([...DOCX_PARTS, 'evil.exe']))).toBeNull();
    expect(sniff(zip([...DOCX_PARTS, 'word/activeX/activeX1.xml']))).toBeNull();
    expect(sniff(zip([...DOCX_PARTS, '../escape.xml']))).toBeNull();
    expect(sniff(zip(['word/document.xml']))).toBeNull(); // no [Content_Types].xml
    expect(sniff(Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>'))).toBeNull();
    expect(sniff(Buffer.from('  <svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'))).toBeNull();
    expect(sniff(Buffer.from('<?xml version="1.0"?><a/>'))).toBeNull();
    expect(sniff(Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(100)]))).toBeNull();
    expect(sniff(Buffer.from([0x41, 0x42, 0x00, 0x43]))).toBeNull();
    expect(sniff(Buffer.from([0x41, 0xc3, 0x28, 0x42]))).toBeNull();
    expect(sniff(Buffer.alloc(0))).toBeNull();
  });

  it('a docx whose central directory is not at the end, or a ZIP64 marker -> refused', () => {
    const z = zip(DOCX_PARTS);
    expect(zipKind(Buffer.concat([z, Buffer.from('trailing')]), z.length + 8)).toBeNull();
    const z64 = Buffer.from(z);
    z64.writeUInt16LE(0xffff, z64.length - 22 + 10);
    expect(zipKind(z64, z64.length)).toBeNull();
  });
});
