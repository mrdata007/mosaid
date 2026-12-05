// W5-5 API unit & HTTP integration tests:
//   - HMAC upload link tokens (sign, parse, verify, tamper, version rotation)
//   - ClamAV clamd INSTREAM scanner over real loopback TCP (OK, FOUND, bad reply, connection refused fail-closed)
//   - Server-side RH keyword gatekeeper (FR + AR strong, 2 weak, 1 weak + CIN, negative Moroccan CNSS-footer
//     supplier invoice stays 'clear', fail-closed 'unknown' when no readable text, local OCR hook)
//   - Public endpoints GET/POST /v1/public/inbox-upload/:token (kill switch, company switch, headers,
//     tampered/expired/revoked/rotated tokens, magic-byte sniffing, 5 MB limit, ClamAV infected/unavailable,
//     per-IP rate limit, per-link daily cap, zero leakage)
//   - Config validation (INBOX_PUBLIC default off, INBOX_READER default off, INBOX_LINK_SECRET required when on)
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { loadConfig } from '../src/config.js';
import { catalog, copyBusinessRows, prepareCopy, withoutBusinessTriggers } from '../src/cli/company-copy-data.js';
import { copyTables } from '../src/cli/company-copy-policy.js';
import type { DbPool } from '../src/db.js';
import { newDataKey, parseMasterKey, wrapKey, type MasterKey } from '../src/files/crypto.js';
import { diskStore } from '../src/files/store.js';
import { createClamAvScanner, type MalwareScanner } from '../src/inbox/clamav.js';
import { evaluateHrGate, extractPdfTextLayer } from '../src/inbox/hr-gatekeeper.js';
import { parseInboxLinkToken, signInboxLinkToken, verifyInboxLinkToken } from '../src/inbox/link-token.js';
import type { DocReader } from '../src/inbox/reader.js';
import { runInboxGateOnce } from '../src/inbox/gate-worker.js';
import { runInboxOnce } from '../src/inbox/worker.js';
import { aiChannel } from '../src/ai/channel.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const LINK_SECRET = 'inbox-link-secret-for-w5-5-tests-minimum-32-chars-ok';

/** Builds a minimal valid PDF containing a text layer (optionally FlateDecode compressed). */
function makeTextPdf(text: string, compressed = false): Buffer {
  const utf8Bytes = Buffer.from(text, 'utf8');
  // Encode as UTF-16BE hex string when non-ASCII (e.g. Arabic) is present, else literal ASCII string
  const isAscii = [...text].every((ch) => ch.charCodeAt(0) < 128);
  let streamContent: Buffer;
  if (isAscii) {
    const escaped = text.replace(/([()\\])/g, '\\$1');
    streamContent = Buffer.from(`BT /F1 12 Tf (${escaped}) Tj ET`, 'latin1');
  } else {
    const be = Buffer.alloc(2 + text.length * 2);
    be[0] = 0xfe;
    be[1] = 0xff;
    for (let i = 0; i < text.length; i++) be.writeUInt16BE(text.charCodeAt(i), 2 + i * 2);
    streamContent = Buffer.from(`BT /F1 12 Tf <${be.toString('hex')}> Tj ET`, 'latin1');
  }
  const payload = compressed ? deflateSync(streamContent) : streamContent;
  const filter = compressed ? '/Filter /FlateDecode ' : '';
  // A real PDF declares the font it selects (/F1): standard Helvetica, WinAnsi (font dictionary rule).
  const head = Buffer.from(
    `%PDF-1.4\n2 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj\n` +
      `1 0 obj << ${filter}/Length ${payload.length} >>\nstream\n`,
    'latin1',
  );
  const tail = Buffer.from(`\nendstream\nendobj\n%%EOF\n`, 'latin1');
  void utf8Bytes;
  return Buffer.concat([head, payload, tail]);
}

const IMAGE_ONLY_PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /XObject /Subtype /Image /Length 4 >>\nstream\nABCD\nendstream\nendobj\n%%EOF\n');
const MIN_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg-image-bytes')]);

describe('HMAC upload link tokens', () => {
  it('signs, parses, verifies, and rejects tampered / rotated / bad tokens', () => {
    const id = randomUUID();
    const tok1 = signInboxLinkToken(id, 1, LINK_SECRET);
    const tok2 = signInboxLinkToken(id, 2, LINK_SECRET);
    expect(tok1).not.toBe(tok2);
    expect(parseInboxLinkToken(tok1)?.id).toBe(id);
    expect(verifyInboxLinkToken(tok1, id, 1, LINK_SECRET)).toBe(true);
    expect(verifyInboxLinkToken(tok1, id, 2, LINK_SECRET)).toBe(false); // rotated
    expect(verifyInboxLinkToken(tok1, randomUUID(), 1, LINK_SECRET)).toBe(false);
    expect(verifyInboxLinkToken(`${tok1.slice(0, -2)}AA`, id, 1, LINK_SECRET)).toBe(false); // tampered
    expect(verifyInboxLinkToken(tok1, id, 1, `${LINK_SECRET}-other`)).toBe(false);
    expect(parseInboxLinkToken('not-a-valid-token')).toBeNull();
  });
});

describe('ClamAV INSTREAM scanner (real loopback node:net)', () => {
  async function withMockClamd(reply: string, fn: (port: number) => Promise<void>) {
    let receivedCmd = '';
    let receivedBytes = 0;
    const srv: Server = createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        if (!receivedCmd && buf.length >= 10) {
          receivedCmd = buf.subarray(0, 10).toString('ascii');
        }
        // Check for 0x00000000 terminator at end of INSTREAM
        if (buf.length >= 14 && buf.readUInt32BE(buf.length - 4) === 0) {
          receivedBytes = buf.length - 10 - 4;
          sock.end(reply);
        }
      });
    });
    await new Promise<void>((res) => srv.listen(0, '127.0.0.1', () => res()));
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      await fn(port);
      expect(receivedCmd).toBe('zINSTREAM\0');
      expect(receivedBytes).toBeGreaterThan(0);
    } finally {
      await new Promise<void>((res) => srv.close(() => res()));
    }
  }

  it('handles clean, infected, unexpected reply, and connection refused (fail-closed)', async () => {
    await withMockClamd('stream: OK\0', async (port) => {
      const s = createClamAvScanner({ host: '127.0.0.1', port, timeoutMs: 2000 });
      expect(s.enabled).toBe(true);
      expect(await s.scan(Buffer.from('clean payload'))).toEqual({ status: 'clean' });
    });

    await withMockClamd('stream: Eicar-Signature FOUND\0', async (port) => {
      const s = createClamAvScanner({ host: '127.0.0.1', port, timeoutMs: 2000 });
      expect(await s.scan(Buffer.from('eicar payload'))).toEqual({ status: 'infected', signature: 'Eicar-Signature' });
    });

    await withMockClamd('ERROR: broken\0', async (port) => {
      const s = createClamAvScanner({ host: '127.0.0.1', port, timeoutMs: 2000 });
      const res = await s.scan(Buffer.from('payload'));
      expect(res.status).toBe('error');
    });

    // Unreachable port -> fail-closed error
    const dead = createClamAvScanner({ host: '127.0.0.1', port: 1, timeoutMs: 1000 });
    const deadRes = await dead.scan(Buffer.from('payload'));
    expect(deadRes.status).toBe('error');
  });
});

describe('RH keyword gatekeeper (no AI model)', () => {
  it('routes document_rh tile, FR/AR strong terms, 2 weak terms, and 1 weak + CIN to hr', async () => {
    expect((await evaluateHrGate({ typeTile: 'document_rh', mime: 'image/jpeg', bytes: MIN_JPEG })).gate).toBe('hr');

    const frStrong = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: makeTextPdf('Bulletin de paie - Novembre 2026 - Net a payer 5400 DH', true),
    });
    expect(frStrong.gate).toBe('hr');

    const arStrong = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: makeTextPdf('ورقة الأداء لشهر نونبر 2026', false),
    });
    expect(arStrong.gate).toBe('hr');

    const twoWeak = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: makeTextPdf('Releve CNSS et cotisation CIMR du personnel 2026'),
    });
    expect(twoWeak.gate).toBe('hr');

    const weakPlusCin = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: makeTextPdf('Declaration CNSS matricule 12345678 titulaire BK456789'),
    });
    expect(weakPlusCin.gate).toBe('hr');
    expect(weakPlusCin.hasCinPattern).toBe(true);
  });

  it('NEGATIVE TEST: Moroccan supplier invoice with a single CNSS footer stays clear', async () => {
    const invoicePdf = makeTextPdf(
      'FACTURE N FA202601 - QUINCAILLERIE ATLAS SARL - ICE: 001525874000023 - IF: 12345678 - RC: 987654 - CNSS: 4455667 - Total TTC: 12 400,00 DH',
      true,
    );
    const res = await evaluateHrGate({ typeTile: 'facture', filename: 'facture_atlas_2026.pdf', mime: 'application/pdf', bytes: invoicePdf });
    expect(res.gate).toBe('clear');
    expect(res.matchedTerms).toEqual(['cnss']);
    expect(res.hasCinPattern).toBe(false);
  });

  it('FAILS CLOSED to unknown when no readable text can be extracted, and supports local OCR hook', async () => {
    expect((await evaluateHrGate({ mime: 'application/pdf', bytes: IMAGE_ONLY_PDF })).gate).toBe('unknown');
    expect((await evaluateHrGate({ mime: 'image/jpeg', bytes: MIN_JPEG })).gate).toBe('unknown');

    // Local OCR hook returning HR text -> hr; returning realistic invoice text -> clear
    expect(
      (await evaluateHrGate({ mime: 'image/jpeg', bytes: MIN_JPEG, localOcr: async () => 'Contrat de travail CDI' })).gate,
    ).toBe('hr');
    expect(
      (
        await evaluateHrGate({
          mime: 'image/jpeg',
          bytes: MIN_JPEG,
          localOcr: async () => 'Facture fournisseur Atlas Materiaux SARL livraison ciment montant total 12400 DH',
        })
      ).gate,
    ).toBe('clear');
  });

  it('FAILS CLOSED on DCTDecode image-only PDF (even with fake BT..ET bytes), Identity-H/CID payslip PDF, encrypted PDF, and sparse garbage', async () => {
    // Repro 1: Image-only DCTDecode PDF containing deceptive BT (Facture...) Tj ET bytes inside compressed image stream
    const dctImagePayload = Buffer.from(
      '\xff\xd8\xff\xe0\x00\x10JFIF BT (FACTURE FOURNISSEUR ATLAS MATERIAUX SARL TOTAL TTC 12000 DH) Tj ET \xff\xd9',
      'latin1',
    );
    const dctImagePdf = Buffer.concat([
      Buffer.from(
        `%PDF-1.4\n1 0 obj << /Type /XObject /Subtype /Image /Filter /DCTDecode /Width 100 /Height 100 /Length ${dctImagePayload.length} >>\nstream\n`,
        'latin1',
      ),
      dctImagePayload,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const dctRes = await evaluateHrGate({ mime: 'application/pdf', bytes: dctImagePdf });
    expect(dctRes.gate).toBe('unknown');

    // Repro 2: Identity-H / CID subset-font payslip PDF (glyph IDs in hex inside FlateDecode stream)
    const cidStream = deflateSync(Buffer.from('BT /F0 11 Tf <002100420033004400550066007700200031003200330034> Tj ET', 'latin1'));
    const cidPdf = Buffer.concat([
      Buffer.from(
        `%PDF-1.4\n1 0 obj << /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Calibri /Encoding /Identity-H /DescendantFonts [2 0 R] >> endobj\n` +
          `2 0 obj << /Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+Calibri >> endobj\n` +
          `3 0 obj << /Filter /FlateDecode /Length ${cidStream.length} >>\nstream\n`,
        'latin1',
      ),
      cidStream,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const cidRes = await evaluateHrGate({ mime: 'application/pdf', bytes: cidPdf });
    expect(cidRes.gate).toBe('unknown');
    expect(cidRes.reason).toBe('pdf_cid_font');

    // Repro 3: Encrypted PDF -> fails closed to unknown
    const encPdf = Buffer.from(
      '%PDF-1.4\n1 0 obj << /Filter /Standard /V 2 /R 3 >> endobj\ntrailer << /Encrypt 1 0 R >>\n%%EOF\n',
      'latin1',
    );
    const encRes = await evaluateHrGate({ mime: 'application/pdf', bytes: encPdf });
    expect(encRes.gate).toBe('unknown');
    expect(encRes.reason).toBe('pdf_encrypted');

    // Repro 4: Short / garbage text (< 40 chars or < 5 real words) -> fails closed to unknown
    const shortPdf = makeTextPdf('OK 12345');
    expect((await evaluateHrGate({ mime: 'application/pdf', bytes: shortPdf })).gate).toBe('unknown');

    // Repro 5 (Fable Case A): /Type /ObjStm compressed Type0/Identity-H payslip with hex glyph IDs -> pdf_cid_font
    const gid = (ch: string) => (ch === ' ' ? 3 : ch.charCodeAt(0) - 29);
    const hexWord = (w: string) => `<${[...w].map((c) => gid(c).toString(16).padStart(4, '0')).join('')}>`;
    const payslip = ['Bulletin de paie', 'Salarie Ahmed Benali', 'Cotisation cnss', 'Retenue cimr', 'Net a payer'];
    const caseAContent = deflateSync(
      Buffer.from('BT /F1 11 Tf ' + payslip.map((l) => `[${l.split(' ').map(hexWord).join(' -278 ')}] TJ`).join(' ') + ' ET', 'latin1'),
    );
    const caseAObjStm = deflateSync(
      Buffer.from(
        '5 0 << /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Arial /Encoding /Identity-H /DescendantFonts [6 0 R] >>',
        'latin1',
      ),
    );
    const caseAPdf = Buffer.concat([
      Buffer.from(`%PDF-1.7\n4 0 obj << /Filter /FlateDecode /Length ${caseAContent.length} >>\nstream\n`, 'latin1'),
      caseAContent,
      Buffer.from(`\nendstream\nendobj\n7 0 obj << /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${caseAObjStm.length} >>\nstream\n`, 'latin1'),
      caseAObjStm,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const caseARes = await evaluateHrGate({ mime: 'application/pdf', bytes: caseAPdf });
    expect(caseARes.gate).toBe('unknown');
    expect(caseARes.reason).toBe('pdf_cid_font');

    // Repro 6: Corrupted / un-inflatable /Type /ObjStm -> fails closed to unknown ('pdf_objstm')
    const badObjStmPdf = Buffer.from(
      '%PDF-1.7\n1 0 obj << /Type /ObjStm /Filter /FlateDecode /Length 6 >>\nstream\nNOTZIP\nendstream\nendobj\n%%EOF\n',
      'latin1',
    );
    const badObjRes = await evaluateHrGate({ mime: 'application/pdf', bytes: badObjStmPdf });
    expect(badObjRes.gate).toBe('unknown');
    expect(badObjRes.reason).toBe('pdf_objstm');

    // Repro 7 (Fable Case B): Symbolic TrueType subset (shifted glyph IDs as literal strings) -> unrecognised_text
    const escLit = (s: string) => s.replace(/([()\\])/g, '\\$1');
    const litWord = (w: string) => `(${escLit([...w].map((c) => String.fromCharCode(gid(c))).join(''))})`;
    const caseBContent = deflateSync(
      Buffer.from('BT /F1 11 Tf ' + payslip.map((l) => `[${l.split(' ').map(litWord).join(' -278 ')}] TJ`).join(' ') + ' ET', 'latin1'),
    );
    const caseBPdf = Buffer.concat([
      Buffer.from(
        '%PDF-1.4\n5 0 obj << /Type /Font /Subtype /TrueType /BaseFont /ABCDEF+Arial /FirstChar 3 /LastChar 93 >> endobj\n' +
          `4 0 obj << /Filter /FlateDecode /Length ${caseBContent.length} >>\nstream\n`,
        'latin1',
      ),
      caseBContent,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const caseBRes = await evaluateHrGate({ mime: 'application/pdf', bytes: caseBPdf });
    expect(caseBRes.gate).toBe('unknown');
    // Fable round 4: the subset TrueType with no standard encoding is now refused by the font dictionary
    // rule first; the same content behind a font that CLAIMS WinAnsi still fails the language check.
    expect(caseBRes.reason).toBe('pdf_custom_font');
    const caseBLying = Buffer.from(
      caseBPdf.toString('latin1').replace('/FirstChar 3 /LastChar 93', '/Encoding /WinAnsiEncoding'),
      'latin1',
    );
    const caseBLyingRes = await evaluateHrGate({ mime: 'application/pdf', bytes: caseBLying });
    expect([caseBLyingRes.gate, caseBLyingRes.reason]).toEqual(['unknown', 'unrecognised_text']);

    // Repro 8 (S3): Full-page scanned image XObject (/Width >= 1000 and /Height >= 1000) -> pdf_scanned_page
    // even if the PDF also has a plausible text watermark, unless an HR term already matched.
    const watermarkStream = Buffer.from(
      'BT /F1 10 Tf (Facture fournisseur Atlas Materiaux SARL date 2026-11-01 montant total TTC 1500 DH) Tj ET',
      'latin1',
    );
    const largeScanPdf = Buffer.concat([
      Buffer.from(
        `%PDF-1.4\n3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj\n` +
          `1 0 obj << /Type /XObject /Subtype /Image /Filter /DCTDecode /Width 1240 /Height 1754 /Length 4 >>\nstream\nABCD\nendstream\nendobj\n` +
          `2 0 obj << /Length ${watermarkStream.length} >>\nstream\n`,
        'latin1',
      ),
      watermarkStream,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const scanRes = await evaluateHrGate({ mime: 'application/pdf', bytes: largeScanPdf });
    expect(scanRes.gate).toBe('unknown');
    expect(scanRes.reason).toBe('pdf_scanned_page');
    // Same large scan with an HR filename -> 'hr' still wins over 'pdf_scanned_page'
    const scanHrRes = await evaluateHrGate({ filename: 'bulletin_de_paie_scan.pdf', mime: 'application/pdf', bytes: largeScanPdf });
    expect(scanHrRes.gate).toBe('hr');
  });

  // Fable 2026-12-04 re-check fixtures (C:\dev\erp-data\reviews\repro-298-gatekeeper-2.mjs).
  const PAYSLIP_LINES = [
    'Bulletin de paie', 'Periode : novembre 2026', 'Nom et prenom : Ahmed Benali', 'Date d entree : 01/03/2019',
    'Matricule CNSS 123456789', 'Salaire de base 6 500,00', 'Prime d anciennete 650,00', 'Cotisation CNSS 4,48 % 291,20',
    'Cotisation AMO 2,26 % 146,90', 'Retenue CIMR 6 % 390,00', 'Total des retenues 1 228,10', 'Net a payer 5 921,90',
    'Le present bulletin doit etre conserve sans limitation de duree',
  ];
  const INVOICE_LINES = [
    'Facture N FA-2026-0412', 'Date : 12/11/2026', 'Client : Atelier du Nord SARL', 'Designation Quantite Prix unitaire Montant',
    'Ciment CPJ 45 20 75,00 1 500,00', 'Total HT 1 500,00', 'TVA 20 % 300,00', 'Total TTC 1 800,00',
  ];
  const escPdf = (s: string) => s.replace(/([()\\])/g, '\\$1');
  const pdfStream = (n: number, dict: string, data: Buffer) =>
    Buffer.concat([Buffer.from(`${n} 0 obj\n<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
  // F1 and F2 both declared as standard WinAnsi fonts, so the coded-text fixtures below exercise the
  // string / language checks even when the font dictionaries claim a standard encoding (worst case).
  const PDF_HEAD = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n' +
      '2 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n',
    'latin1',
  );
  const PDF_EOF = Buffer.from('%%EOF\n', 'latin1');
  const plainContent = (lines: string[]) => 'BT /F1 11 Tf 50 780 Td\n' + lines.map((l) => `(${escPdf(l)}) Tj 0 -16 Td`).join('\n') + '\nET';
  const flateLatin = (s: string) => deflateSync(Buffer.from(s, 'latin1'));
  /** Kerned TJ arrays (pdfTeX / Word style): each letter gap split with probability p, small kerning numbers. */
  const kernedContent = (lines: string[], p: number, seed0: number) => {
    let seed = seed0;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    return 'BT /F1 11 Tf 50 780 Td\n' + lines.map((l) => {
      const parts: string[] = [];
      let cur = '';
      for (let i = 0; i < l.length; i++) {
        cur += l[i];
        if (i < l.length - 1 && l[i] !== ' ' && l[i + 1] !== ' ' && rnd() < p) {
          parts.push(cur);
          cur = '';
        }
      }
      parts.push(cur);
      return '[' + parts.map((x) => `(${escPdf(x)})`).join(` ${-(5 + Math.floor(rnd() * 60))} `) + '] TJ 0 -16 Td';
    }).join('\n') + '\nET';
  };

  it('Fable S1: a kerned payslip (TJ arrays split inside words, 20 % and 50 %, fixed seeds) is hr, never clear', async () => {
    for (const p of [0.2, 0.5]) {
      for (let k = 1; k <= 40; k++) {
        const pdf = Buffer.concat([PDF_HEAD, pdfStream(4, '/Filter /FlateDecode', flateLatin(kernedContent(PAYSLIP_LINES, p, k * 7919))), PDF_EOF]);
        const res = await evaluateHrGate({ mime: 'application/pdf', bytes: pdf, filename: 'doc.pdf' });
        expect([p, k, res.gate]).toEqual([p, k, 'hr']);
      }
    }
    // Inside one TJ array strings join without a space; a gap <= -200 is a word space.
    const tj = Buffer.concat([PDF_HEAD, pdfStream(4, '', Buffer.from('BT [(Fac) -30 (ture) -250 (four) 12 (nisseur)] TJ ET', 'latin1')), PDF_EOF]);
    expect(extractPdfTextLayer(tj)).toBe('Facture fournisseur');
    // One glyph per show operator: the despaced strong-term match still finds the payslip.
    const perGlyph = 'BT /F1 11 Tf\n' + PAYSLIP_LINES.map((l, y) => [...l].map((c, x) => (c === ' ' ? '' : `1 0 0 1 ${50 + x * 6} ${780 - y * 16} Tm (${escPdf(c)}) Tj`)).join('\n')).join('\n') + '\nET';
    const perGlyphRes = await evaluateHrGate({ mime: 'application/pdf', bytes: Buffer.concat([PDF_HEAD, pdfStream(4, '/Filter /FlateDecode', flateLatin(perGlyph)), PDF_EOF]) });
    expect(perGlyphRes.gate).toBe('hr');
    // Arabic strong term split by kerning is found too.
    const arSplit = await evaluateHrGate({ mime: 'image/jpeg', bytes: MIN_JPEG, note: 'كشف ال راتب نونبر' });
    expect(arSplit.gate).toBe('hr');
    // An ordinary (non-kerned) invoice stays clear.
    const invoice = await evaluateHrGate({ mime: 'application/pdf', bytes: Buffer.concat([PDF_HEAD, pdfStream(4, '/Filter /FlateDecode', flateLatin(plainContent(INVOICE_LINES))), PDF_EOF]) });
    expect(invoice.gate).toBe('clear');
  });

  it('Fable S1: invoice page + payslip page in a stream the parser cannot read (or cannot recognise) is unknown, never clear', async () => {
    const inv = pdfStream(4, '/Filter /FlateDecode', flateLatin(plainContent(INVOICE_LINES)));
    const a85 = (buf: Buffer) => {
      let out = '';
      for (let i = 0; i < buf.length; i += 4) {
        const c = buf.subarray(i, i + 4);
        const n = c.length;
        let v = Buffer.concat([c, Buffer.alloc(4 - n)]).readUInt32BE(0);
        if (v === 0 && n === 4) {
          out += 'z';
          continue;
        }
        const d: string[] = [];
        for (let j = 0; j < 5; j++) {
          d.unshift(String.fromCharCode((v % 85) + 33));
          v = Math.floor(v / 85);
        }
        out += d.slice(0, n + 1).join('');
      }
      return out + '~>';
    };
    const gid = (ch: string) => (ch === ' ' ? 3 : ch.charCodeAt(0) - 29);
    const lit = (w: string) => '(' + escPdf([...w].map((c) => String.fromCharCode(gid(c))).join('')) + ')';
    const glyph = 'BT /F2 11 Tf 50 780 Td\n' + PAYSLIP_LINES.map((l) => '[' + l.split(' ').map(lit).join(' -278 ') + '] TJ 0 -16 Td').join('\n') + '\nET';
    const cases: Array<[string, Buffer, string]> = [
      ['ASCII85 + Flate', pdfStream(5, '/Filter [/ASCII85Decode /FlateDecode]', Buffer.from(a85(flateLatin(plainContent(PAYSLIP_LINES))), 'latin1')), 'pdf_unread_stream'],
      ['LZWDecode', pdfStream(5, '/Filter /LZWDecode', Buffer.from([0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01])), 'pdf_unread_stream'],
      ['over 2 MiB inflated', pdfStream(5, '/Filter /FlateDecode', flateLatin(plainContent(PAYSLIP_LINES) + '\n' + '% filler\n'.repeat(260000))), 'pdf_unread_stream'],
      ['3 KB stream dictionary', pdfStream(5, '/Filter /FlateDecode /PieceInfo << /X (' + 'x'.repeat(3000) + ') >>', flateLatin(plainContent(PAYSLIP_LINES))), 'pdf_unread_stream'],
      ['glyph-id simple font page', pdfStream(5, '/Filter /FlateDecode', flateLatin(glyph)), 'unrecognised_text'],
    ];
    expect((await evaluateHrGate({ mime: 'application/pdf', bytes: Buffer.concat([PDF_HEAD, inv, PDF_EOF]) })).gate).toBe('clear');
    for (const [name, second, reason] of cases) {
      const res = await evaluateHrGate({ mime: 'application/pdf', bytes: Buffer.concat([PDF_HEAD, inv, second, PDF_EOF]), filename: 'doc.pdf' });
      expect([name, res.gate, res.reason]).toEqual([name, 'unknown', reason]);
    }
    // A compressed body that itself ends in 0x0a / 0x0d is still read (only one EOL before endstream is stripped).
    let eolBodies = 0;
    let crBodies = 0;
    for (let k = 0; k < 2000 && (eolBodies < 3 || crBodies < 1); k++) {
      const body = flateLatin(plainContent([...INVOICE_LINES, `Reference ${'A'.repeat(k % 600)}${k}`]));
      const last = body[body.length - 1];
      if (last !== 0x0a && last !== 0x0d) continue;
      eolBodies++;
      expect((await evaluateHrGate({ mime: 'application/pdf', bytes: Buffer.concat([PDF_HEAD, pdfStream(4, '/Filter /FlateDecode', body), PDF_EOF]) })).gate).toBe('clear');
      if (last === 0x0d) {
        crBodies++;
        // Indirect /Length + body ending in 0x0d + "\r\n" before endstream: the inflate retry still reads it.
        const indirect = Buffer.concat([
          PDF_HEAD,
          Buffer.from('4 0 obj\n<< /Filter /FlateDecode /Length 9 0 R >>\nstream\n', 'latin1'),
          body,
          Buffer.from('\r\nendstream\nendobj\n9 0 obj ' + body.length + ' endobj\n', 'latin1'),
          PDF_EOF,
        ]);
        expect((await evaluateHrGate({ mime: 'application/pdf', bytes: indirect })).gate).toBe('clear');
      }
    }
    expect(eolBodies).toBeGreaterThanOrEqual(3);
    expect(crBodies).toBeGreaterThanOrEqual(1);
  });

  it('Fable re-check: weak terms / CIN at tight TJ gaps, low-code hex and literal subset pages, many pages, and split text blocks are never clear', async () => {
    const pdfOf = (...streams: Buffer[]) => Buffer.concat([PDF_HEAD, ...streams, PDF_EOF]);
    const invoiceStream = (n: number) => pdfStream(n, '/Filter /FlateDecode', flateLatin(plainContent(INVOICE_LINES)));
    // Weak terms placed by TJ gaps tighter than -200 (-120, -180): still matched as words.
    for (const g of [-120, -180]) {
      const weakLines = ['Affiliation CNSS 1234567', 'Cotisation AMO 2,26 %', 'Retraite CIMR 6 %'];
      const content = 'BT /F1 11 Tf 50 780 Td\n' +
        INVOICE_LINES.map((l) => `(${escPdf(l)}) Tj 0 -16 Td`).join('\n') + '\n' +
        weakLines.map((l) => '[' + l.split(' ').map((w) => `(${escPdf(w)})`).join(` ${g} `) + '] TJ 0 -16 Td').join('\n') + '\nET';
      const res = await evaluateHrGate({ mime: 'application/pdf', bytes: pdfOf(pdfStream(4, '/Filter /FlateDecode', flateLatin(content))) });
      expect([g, res.gate]).toEqual([g, 'hr']);
      // Weak term + CIN at a tight gap too.
      const cin = 'BT ' + INVOICE_LINES.map((l) => `(${escPdf(l)}) Tj`).join(' ') + ` [(CIN) ${g} (BK456789) ${g} (CNSS)] TJ ET`;
      const cinRes = await evaluateHrGate({ mime: 'application/pdf', bytes: pdfOf(pdfStream(4, '', Buffer.from(cin, 'latin1'))) });
      expect([g, cinRes.gate]).toEqual([g, 'hr']);
    }
    // Payslip page in 1-byte hex codes (subset font numbered from 1) next to a readable invoice page.
    const code = (ch: string) => (ch === ' ' ? 1 : (ch.toLowerCase().charCodeAt(0) % 26) + 2);
    const hexPage = 'BT /F2 11 Tf ' + PAYSLIP_LINES.map((l) => `<${[...l].map((c) => code(c).toString(16).padStart(2, '0')).join('')}> Tj`).join(' ') + ' ET';
    const hexRes = await evaluateHrGate({ mime: 'application/pdf', bytes: pdfOf(invoiceStream(4), pdfStream(5, '/Filter /FlateDecode', flateLatin(hexPage))) });
    expect([hexRes.gate, hexRes.reason]).toEqual(['unknown', 'unrecognised_text']);
    // 12 readable invoice pages + 1 payslip page in literal codes 1..27: never clear.
    const litPage = 'BT /F2 11 Tf ' + PAYSLIP_LINES.map((l) => `(${escPdf([...l].map((c) => String.fromCharCode(code(c))).join(''))}) Tj`).join(' ') + ' ET';
    const many = Array.from({ length: 12 }, (_, i) => invoiceStream(10 + i));
    const manyRes = await evaluateHrGate({ mime: 'application/pdf', bytes: pdfOf(...many, pdfStream(40, '/Filter /FlateDecode', flateLatin(litPage))) });
    expect([manyRes.gate, manyRes.reason]).toEqual(['unknown', 'unrecognised_text']);
    // A text block cut across two streams (BT in one, ET in the next), no HR term: unread -> unknown.
    const firstHalf = pdfStream(5, '', Buffer.from('BT /F1 11 Tf (Releve des operations du mois) Tj', 'latin1'));
    const secondHalf = pdfStream(6, '', Buffer.from('(Montant total du releve 1 200,00) Tj ET', 'latin1'));
    const splitRes = await evaluateHrGate({ mime: 'application/pdf', bytes: pdfOf(invoiceStream(4), firstHalf, secondHalf) });
    expect([splitRes.gate, splitRes.reason]).toEqual(['unknown', 'pdf_unread_stream']);
    // "ET" / "BT" inside a string never cuts a block: an upper-case invoice stays readable and clear.
    const caps = 'BT /F1 11 Tf (FACTURE ET DEVIS BT 2026) Tj ' + INVOICE_LINES.map((l) => `(${escPdf(l)}) Tj`).join(' ') + ' ET';
    const capsRes = await evaluateHrGate({ mime: 'application/pdf', bytes: pdfOf(pdfStream(4, '', Buffer.from(caps, 'latin1'))) });
    expect(capsRes.gate).toBe('clear');
    expect(extractPdfTextLayer(pdfOf(pdfStream(4, '', Buffer.from(caps, 'latin1'))))).toContain('FACTURE ET DEVIS BT 2026');
  });

  // Fable round 3 (head 4c0c8151): structural rule. A text stream only counts toward 'clear' when every
  // byte was consumed as a known token and every shown string is readable.
  it('Fable round 3: a text stream where the tokenizer loses its place, or with any unreadable shown string, is never clear', async () => {
    const pdfOf = (...streams: Buffer[]) => Buffer.concat([PDF_HEAD, ...streams, PDF_EOF]);
    const invoiceStream = pdfStream(4, '/Filter /FlateDecode', flateLatin(plainContent(INVOICE_LINES)));
    const payslipOps = PAYSLIP_LINES.map((l) => `(${escPdf(l)}) Tj 0 -16 Td`).join('\n');
    const binImage = (len: number) => {
      const b = Buffer.alloc(len);
      for (let k = 0; k < len; k++) b[k] = (k * 131 + 7) & 0xff;
      return b.toString('latin1').replace(/EI/g, 'E!');
    };
    const verdict = async (body: string, flate = true) =>
      evaluateHrGate({ mime: 'application/pdf', bytes: pdfOf(invoiceStream, pdfStream(5, flate ? '/Filter /FlateDecode' : '', flate ? flateLatin(body) : Buffer.from(body, 'latin1'))) });
    const notClear = (name: string, r: { gate: string }) => expect([name, r.gate === 'clear']).toEqual([name, false]);

    // Item 1: losing place in the stream.
    const lostCases: Array<[string, string]> = [
      ['inline image, no white space before EI', `q BI /W 4 /H 4 /BPC 8 /CS /G ID ${binImage(16)}EI Q\nBT /F1 11 Tf 50 700 Td\n${payslipOps}\nET`],
      ['3 KB inline image, no white space before EI', `q BI /W 64 /H 48 /BPC 8 /CS /G ID ${binImage(3072)}EI Q\nBT /F1 11 Tf 50 700 Td\n${payslipOps}\nET`],
      ['inline image without any EI', `q BI /W 4 /H 4 /BPC 8 /CS /G ID ${binImage(16)}\nBT /F1 11 Tf 50 700 Td\n${payslipOps}\nET`],
      ['stray "<" operand', `q <\nBT /F1 11 Tf 50 700 Td\n${payslipOps}\nET Q`],
      ['literal never closed', `BT /F1 11 Tf 50 700 Td (Releve\n${payslipOps.replace(/[()]/g, '')}\nET`],
      ['array never closed', `BT /F1 11 Tf 50 700 Td [(Releve) -20\n${payslipOps.replace(/[()]/g, '')}\nET`],
      ['unknown operator', `BT /F1 11 Tf 50 700 Td (Releve des operations) Tj 0 -16 Td (Montant 1 200,00 DH) Tj XYZ (Total net) Tj ET`],
    ];
    for (const [name, body] of lostCases) {
      notClear(name, await verdict(body));
      notClear(`${name} (unfiltered)`, await verdict(body, false));
    }
    const noHrTerms = await verdict('BT /F1 11 Tf (Releve des operations du mois) Tj ( Total 1 200,00) Tj ET q <\nBT /F1 11 Tf (Montant total du releve) Tj ET Q');
    expect([noHrTerms.gate, noHrTerms.reason]).toEqual(['unknown', 'pdf_unread_stream']);

    // A binary embedded font program next to the invoice carries no text signature and is not judged.
    const font = Buffer.alloc(60_000);
    for (let k = 0; k < font.length; k++) font[k] = (k * 2654435761) >>> 24;
    const withFont = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: pdfOf(invoiceStream, pdfStream(6, '/Length1 60000 /Filter /FlateDecode', deflateSync(font))),
    });
    expect(withFont.gate).toBe('clear');

    // Item 2: ONE stream = readable invoice lines + payslip lines in coded fonts.
    const code = (ch: string) => (ch === ' ' ? 1 : (ch.toLowerCase().charCodeAt(0) % 26) + 2);
    const readable = INVOICE_LINES.map((l) => `(${escPdf(l)}) Tj 0 -16 Td`).join('\n');
    const codedHex = PAYSLIP_LINES.map((l) => `<${[...l].map((c) => code(c).toString(16).padStart(2, '0')).join('')}> Tj 0 -16 Td`).join('\n');
    const codedHigh = PAYSLIP_LINES.map((l) => `(${escPdf([...l].map((c) => String.fromCharCode(160 + (c.charCodeAt(0) % 90))).join(''))}) Tj 0 -16 Td`).join('\n');
    for (const [name, coded] of [['1-byte hex low codes', codedHex], ['codes 160..249', codedHigh]] as const) {
      const r = await evaluateHrGate({
        mime: 'application/pdf',
        bytes: pdfOf(pdfStream(4, '/Filter /FlateDecode', flateLatin(`BT /F1 11 Tf 50 780 Td\n${readable}\n/F2 11 Tf\n${coded}\nET`))),
      });
      expect([name, r.gate, r.reason]).toEqual([name, 'unknown', 'unrecognised_text']);
    }
    // Real French with accents (UTF-8 or WinAnsi bytes) stays readable.
    const accents = 'BT /F1 11 Tf ' + [...INVOICE_LINES, 'Échéance : réglée à réception', 'Désignation : élément préfabriqué'].map((l) => `(${escPdf(Buffer.from(l, 'latin1').toString('latin1'))}) Tj`).join(' ') + ' ET';
    expect((await evaluateHrGate({ mime: 'application/pdf', bytes: pdfOf(pdfStream(4, '', Buffer.from(accents, 'latin1'))) })).gate).toBe('clear');
  });

  it('Fable round 3 fuzz: random truncation or garbage inserted into a payslip stream next to an invoice is never clear', async () => {
    let seed = 20261204;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const invoiceStream = pdfStream(4, '/Filter /FlateDecode', flateLatin(plainContent(INVOICE_LINES)));
    const payslip = plainContent(PAYSLIP_LINES);
    const firstOperator = payslip.indexOf('BT') + 2;
    const pool = ['(', ')', '<', '>', '[', ']', '{', '}', '/', '%', 'ID', 'EI', 'BT', 'ET', ' Tj ', '\\', '\x00', '\x01', '\x1f', '\x7f', '\xff', '\x95', 'q', 'Q'];
    const tally: Record<string, number> = {};
    for (let k = 0; k < 300; k++) {
      let body: string;
      if (k % 3 === 0) {
        // Truncated anywhere after the BT operator (what is left of the payslip is still in the file).
        body = payslip.slice(0, firstOperator + Math.floor(rnd() * (payslip.length - firstOperator)));
      } else {
        body = payslip;
        const inserts = 1 + Math.floor(rnd() * 3);
        for (let x = 0; x < inserts; x++) {
          const at = Math.floor(rnd() * body.length);
          let junk = '';
          const len = 1 + Math.floor(rnd() * 6);
          for (let y = 0; y < len; y++) junk += rnd() < 0.5 ? pool[Math.floor(rnd() * pool.length)] : String.fromCharCode(Math.floor(rnd() * 256));
          body = body.slice(0, at) + junk + body.slice(at);
        }
      }
      const flate = k % 2 === 0;
      const stream = pdfStream(5, flate ? '/Filter /FlateDecode' : '', flate ? flateLatin(body) : Buffer.from(body, 'latin1'));
      const r = await evaluateHrGate({ mime: 'application/pdf', bytes: Buffer.concat([PDF_HEAD, invoiceStream, stream, PDF_EOF]) });
      tally[r.gate] = (tally[r.gate] ?? 0) + 1;
      if (r.gate === 'clear') expect({ k, body: JSON.stringify(body).slice(0, 400) }).toBe('never clear');
    }
    expect(tally.clear ?? 0).toBe(0);
    expect((tally.hr ?? 0) + (tally.unknown ?? 0)).toBe(300);
  });

  // Fable round 4 (head 005f578c), repro-298-gatekeeper-6.mjs.
  it("Fable round 4 path A: text shown only with ' or \" after the tokenizer loses its place, no Tf in the stream, is never clear", async () => {
    const invoiceStream = pdfStream(4, '/Filter /FlateDecode', flateLatin(plainContent(INVOICE_LINES)));
    const quoteOps = (op: string) => PAYSLIP_LINES.map((l) => `(${escPdf(l)}) ${op}`).join('\n');
    const cases: Array<[string, string]> = [
      ['image data holding "EI " by chance', `q BI /W 4 /H 4 /BPC 8 /CS /G ID \x01\x02EI \x03\x04\x05 EI Q\nBT 50 700 Td 16 TL\n${quoteOps("'")}\nET`],
      ['unknown operator', `q 1 0 0 1 0 0 cm zz\nBT 50 700 Td 16 TL\n${quoteOps("'")}\nET Q`],
      ["stray '}'", `q }\nBT 50 700 Td 16 TL\n${quoteOps("'")}\nET Q`],
      ['high byte operand', `q 1 0 0 1 0 0 cm \xe9\xe9\nBT 50 700 Td 16 TL\n${quoteOps('0 0 "')}\nET Q`],
    ];
    for (const [name, body] of cases) {
      for (const flate of [true, false]) {
        const r = await evaluateHrGate({
          mime: 'application/pdf',
          bytes: Buffer.concat([PDF_HEAD, invoiceStream, pdfStream(5, flate ? '/Filter /FlateDecode' : '', flate ? flateLatin(body) : Buffer.from(body, 'latin1')), PDF_EOF]),
        });
        expect([name, flate, r.gate === 'clear']).toEqual([name, flate, false]);
      }
    }
    // A binary 60 KB font program next to the invoice still carries no text and stays clear.
    const font = Buffer.alloc(60_000);
    for (let k = 0; k < font.length; k++) font[k] = (k * 2654435761) >>> 24;
    const withFont = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: Buffer.concat([PDF_HEAD, invoiceStream, pdfStream(6, '/Length1 60000 /Filter /FlateDecode', deflateSync(font)), PDF_EOF]),
    });
    expect(withFont.gate).toBe('clear');
  });

  it('Fable round 4 path B: font dictionary rule (custom / Type3 / no standard encoding / undeclared font) -> unknown pdf_custom_font', async () => {
    const F1_ONLY = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n', 'latin1');
    const shift = (s: string) => [...s].map((c) => String.fromCharCode(c === ' ' ? 0x20 : 0x21 + ((c.charCodeAt(0) + 3) % 90))).join('');
    const tj = (lines: string[]) => lines.map((l) => `(${escPdf(l)}) Tj 0 -16 Td`).join('\n');
    const mixed = 'BT /F1 11 Tf 50 780 Td\n' + tj(INVOICE_LINES) + '\n/F2 11 Tf\n' + tj(PAYSLIP_LINES.map(shift)) + '\nET';
    const fontObj = (dict: string) => Buffer.from(`2 0 obj\n<< /Type /Font ${dict} >>\nendobj\n`, 'latin1');
    const run = (head: Buffer, extra: Buffer | null, content: string) =>
      evaluateHrGate({ mime: 'application/pdf', bytes: Buffer.concat([head, ...(extra ? [extra] : []), pdfStream(4, '/Filter /FlateDecode', flateLatin(content)), PDF_EOF]) });
    const cases: Array<[string, Buffer | null]> = [
      ['F2 used but never declared (ASCII-range coded body next to readable lines)', null],
      ['F2 with /Encoding << /Differences >>', fontObj('/Subtype /Type1 /BaseFont /ABCDEF+CMR10 /Encoding << /Type /Encoding /Differences [33 /B /u /l] >>')],
      ['F2 with an indirect encoding', fontObj('/Subtype /Type1 /BaseFont /ABCDEF+CMR10 /Encoding 9 0 R')],
      ['F2 Type3', fontObj('/Subtype /Type3 /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs 9 0 R /Encoding 10 0 R')],
      ['F2 subset TrueType, no encoding, with ToUnicode', fontObj('/Subtype /TrueType /BaseFont /ABCDEF+Arial /ToUnicode 9 0 R')],
      ['F2 non-standard-14 Type1, no encoding', fontObj('/Subtype /Type1 /BaseFont /MyFont')],
      ['F2 Symbol (built-in codes are not letters)', fontObj('/Subtype /Type1 /BaseFont /Symbol')],
    ];
    for (const [name, extra] of cases) {
      const r = await run(F1_ONLY, extra, mixed);
      expect([name, r.gate, r.reason]).toEqual([name, 'unknown', 'pdf_custom_font']);
    }
    // Same untrusted font even when the stream holds only an invoice -> unknown (it may hide RH words).
    const custom = await run(F1_ONLY, fontObj('/Subtype /Type3 /CharProcs 9 0 R'), plainContent(INVOICE_LINES));
    expect([custom.gate, custom.reason]).toEqual(['unknown', 'pdf_custom_font']);
    // Trusted fonts: WinAnsi / MacRoman / Standard by name, or a standard-14 text font with no encoding.
    for (const dict of ['/Subtype /TrueType /BaseFont /ABCDEF+Arial /Encoding /WinAnsiEncoding', '/Subtype /Type1 /BaseFont /Times-Roman', '/Subtype /Type1 /BaseFont /Courier /Encoding /MacRomanEncoding']) {
      const content = 'BT /F1 11 Tf 50 780 Td\n' + tj(INVOICE_LINES.slice(0, 4)) + '\n/F2 11 Tf\n' + tj(INVOICE_LINES.slice(4)) + '\nET';
      const r = await run(F1_ONLY, fontObj(dict), content);
      expect([dict, r.gate]).toEqual([dict, 'clear']);
    }
    // A font dictionary inside an object stream is judged too.
    const objStm = deflateSync(Buffer.from('2 0 << /Type /Font /Subtype /Type1 /BaseFont /X /Encoding << /Differences [1 /a] >> >>', 'latin1'));
    const inObjStm = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: Buffer.concat([F1_ONLY, pdfStream(4, '/Filter /FlateDecode', flateLatin(plainContent(INVOICE_LINES))), pdfStream(7, '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', objStm), PDF_EOF]),
    });
    expect([inObjStm.gate, inObjStm.reason]).toEqual(['unknown', 'pdf_custom_font']);
  });
});

describe('Public upload HTTP endpoints (/v1/public/inbox-upload/:token)', () => {
  let t: TestDb;
  let C: InvoicingCo;
  let pool: DbPool;
  let dir: string;
  let master: MasterKey;
  let scannerMode: 'clean' | 'infected' | 'error' = 'clean';

  const mockScanner: MalwareScanner = {
    enabled: true,
    async scan() {
      if (scannerMode === 'infected') return { status: 'infected', signature: 'Eicar-Test' };
      if (scannerMode === 'error') return { status: 'error', reason: 'clamd_down' };
      return { status: 'clean' };
    },
  };

  let app: ReturnType<typeof buildServer>;
  let appOff: ReturnType<typeof buildServer>;
  const tok = (r: Role) => `C-${r}`;

  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'Atelier Public Upload SARL');
    dir = mkdtempSync(join(tmpdir(), 'erp-w5-5-pub-'));
    master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
    pool = poolFor(t, 4);
    const map: Record<string, { userId: string; companyId: string; deviceId: string }> = {
      [tok('owner')]: { userId: C.co.userIds.owner, companyId: C.co.companyId, deviceId: C.co.deviceId },
      [tok('achats')]: { userId: C.co.userIds.achats, companyId: C.co.companyId, deviceId: C.co.deviceId },
    };
    app = buildServer({
      db: pool,
      config: testConfig({
        filesDir: dir,
        filesMasterKey: master,
        inboxPublic: 'on',
        inboxLinkSecret: LINK_SECRET,
        inboxPublicIpMaxPerMin: 10,
      }),
      sessions: fakeSessions(map),
      malwareScanner: mockScanner,
    });
    await app.ready();

    appOff = buildServer({
      db: pool,
      config: testConfig({ filesDir: dir, filesMasterKey: master, inboxPublic: 'off' }),
      sessions: fakeSessions(map),
    });
    await appOff.ready();
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    await appOff?.close();
    await pool?.end();
    await t?.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function op<T>(name: string, token: string, payload: object = {}) {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
    return { status: res.statusCode, body: res.json() as { data?: T; code?: string } };
  }

  it('enforces server kill switch, company switch, GET minimal metadata & headers, ClamAV fail-closed, and rate limit', async () => {
    const linkRes = await op<{ id: string; token: string | null }>('inbox_links.create', tok('owner'), {
      label: 'Fournisseurs BTP',
    });
    expect(linkRes.status).toBe(200);
    const link = linkRes.body.data!;
    expect(link.token).toBeTruthy();

    // Server kill switch off -> 503
    const offGet = await appOff.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}` });
    expect(offGet.statusCode).toBe(503);
    expect((offGet.json() as { code: string }).code).toBe('inbox_public_off');

    // Company switch default false -> 404
    const disabledGet = await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}` });
    expect(disabledGet.statusCode).toBe(404);

    // Owner enables companies.inbox_public
    expect((await op('company.set_inbox_public', tok('owner'), { on: true })).status).toBe(200);

    // GET returns ONLY companyName, label, maxFileBytes + strict privacy headers
    const okGet = await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}` });
    expect(okGet.statusCode).toBe(200);
    expect(Object.keys(okGet.json() as object).sort()).toEqual(['companyName', 'label', 'maxFileBytes']);
    expect(okGet.json()).toEqual({ companyName: 'Atelier Public Upload SARL', label: 'Fournisseurs BTP', maxFileBytes: 5 * 1024 * 1024 });
    expect(okGet.headers['cache-control']).toBe('no-store');
    expect(okGet.headers['referrer-policy']).toBe('no-referrer');
    expect(okGet.headers['x-robots-tag']).toContain('noindex');

    // Tampered token -> 404
    expect((await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}x` })).statusCode).toBe(404);

    // Wrong magic bytes -> 400 invalid_file
    const badFile = await app.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${link.token}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('MZ\x90\x00not-a-pdf'),
    });
    expect(badFile.statusCode).toBe(400);
    expect((badFile.json() as { code: string }).code).toBe('invalid_file');

    // ClamAV infected -> 400 infected_file, nothing written
    scannerMode = 'infected';
    const infRes = await app.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${link.token}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: makeTextPdf('Facture test infectee'),
    });
    expect(infRes.statusCode).toBe(400);
    expect((infRes.json() as { code: string }).code).toBe('infected_file');

    // ClamAV down -> 503 scanner_unavailable (strict fail-closed)
    scannerMode = 'error';
    const errRes = await app.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${link.token}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: makeTextPdf('Facture scanner down'),
    });
    expect(errRes.statusCode).toBe(503);
    expect((errRes.json() as { code: string }).code).toBe('scanner_unavailable');

    // Clean upload -> 201 { ok: true, received: true }, runs RH gate immediately
    scannerMode = 'clean';
    const okPost = await app.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${link.token}`,
      headers: {
        'content-type': 'application/octet-stream',
        'x-inbox-type': 'facture',
        'x-inbox-filename': encodeURIComponent('facture_01.pdf'),
        'x-inbox-sender-name': encodeURIComponent('Youssef Livreur'),
      },
      payload: makeTextPdf('FACTURE FOURNISSEUR N FA202612 - Atlas Materiaux SARL - CNSS 1234567 - Total TTC 5000 DH'),
    });
    expect(okPost.statusCode).toBe(201);
    expect(okPost.json()).toEqual({ ok: true, received: true });

    // Confirm tmp folder is clean
    let tmp: string[] = [];
    try {
      tmp = readdirSync(join(dir, '.tmp'));
    } catch {
      tmp = [];
    }
    expect(tmp).toEqual([]);

    // Rotate invalidates old token immediately
    const rot = await op<{ token: string }>('inbox_links.rotate', tok('owner'), { id: link.id });
    expect(rot.status).toBe(200);
    expect(rot.body.data!.token).not.toBe(link.token);
    expect((await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${rot.body.data!.token}` })).statusCode).toBe(200);

    // Per-IP rate limit (10/min) triggers 429 on burst from fresh IP
    let hit429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await app.inject({
        method: 'GET',
        url: `/v1/public/inbox-upload/${rot.body.data!.token}`,
        remoteAddress: '198.51.100.77',
      });
      if (r.statusCode === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });

  it('#374: the optional sender phone must be a Moroccan or an international (+CC) number; a doubled 20-digit phone is refused and nothing is stored; Moroccan is stored as 0XXXXXXXXX, international as +CC...', async () => {
    expect((await op('company.set_inbox_public', tok('owner'), { on: true })).status).toBe(200);
    const link = (await op<{ id: string; token: string }>('inbox_links.create', tok('owner'), { label: 'Telephone' })).body.data!;
    scannerMode = 'clean';
    const stored = async () =>
      (
        await t.asAdmin((q) =>
          q<{ external_sender: { phone?: string } }>(`SELECT external_sender FROM inbox_items WHERE upload_link_id = $1::uuid ORDER BY received_at`, [link.id]),
        )
      ).map((r) => r.external_sender.phone ?? null);
    let n = 0;
    const post = async (phone: string | null) =>
      app.inject({
        method: 'POST',
        url: `/v1/public/inbox-upload/${link.token}`,
        remoteAddress: `203.0.113.${50 + n}`, // the public route is rate limited per IP: one address per call
        headers: {
          'content-type': 'application/octet-stream',
          'x-inbox-type': 'facture',
          ...(phone === null ? {} : { 'x-inbox-sender-phone': encodeURIComponent(phone) }),
        },
        payload: makeTextPdf(`FACTURE FOURNISSEUR N FA20261${++n} - Atlas Materiaux SARL - Total TTC ${1000 + n} DH`),
      });

    // what an Android Arabic keyboard used to put in the field (the same ten digits twice, in Arabic-Indic digits too)
    for (const bad of ['06123456780612345678', '٠٦١٢٣٤٥٦٧٨٠٦١٢٣٤٥٦٧٨', 'abc', '0612', '+12345678901234567890', '+212612345678212612345678', '0033123']) {
      const r = await post(bad);
      expect([bad, r.statusCode, (r.json() as { code?: string }).code]).toEqual([bad, 400, 'invalid_phone']);
    }
    expect(await stored()).toEqual([]);

    for (const good of ['0612345678', '06 12 34 56 78', '+212 6 12 34 56 78', '00212612345678', '٠٦١٢٣٤٥٦٧٨', '+33 1 23 45 67 89', '0033123456789']) {
      const r = await post(good);
      expect([good, r.statusCode]).toEqual([good, 201]);
    }
    expect((await post(null)).statusCode).toBe(201); // no phone is fine
    expect((await stored()).map((x) => x ?? 'none').sort()).toEqual(['+33123456789', '+33123456789', '0612345678', '0612345678', '0612345678', '0612345678', '0612345678', 'none']);
  });

  it('member upload (POST /v1/op/inbox.upload) runs RH gatekeeper inline: clear invoice PDF, HR payslip PDF -> RH Drive, image-only -> unknown', async () => {
    const uploadAndSubmit = async (bytes: Buffer, note: string | null = null) => {
      const fid = randomUUID();
      const up = await app.inject({
        method: 'POST',
        url: `/v1/files?id=${fid}&kind=inbox`,
        headers: { ...bearer(tok('achats')), 'content-type': 'application/octet-stream' },
        payload: bytes,
      });
      expect(up.statusCode, up.body).toBe(200);
      const sub = await op<{ id: string }>('inbox.upload', tok('achats'), {
        clientEventId: randomUUID(),
        fileIds: [fid],
        ...(note ? { note } : {}),
      });
      expect(sub.status).toBe(200);
      const itemId = sub.body.data!.id;
      const rows = await t.asAdmin((q) =>
        q<{ hr_gate: string; status: string; hr_drive_document_id: string | null }>(
          `SELECT hr_gate, status, hr_drive_document_id::text FROM inbox_items WHERE id = $1`,
          [itemId],
        ),
      );
      return { itemId, ...rows[0]! };
    };

    const inv = await uploadAndSubmit(
      makeTextPdf('FACTURE FOURNISSEUR N FA202655 - Atlas Materiaux SARL - CNSS 4455667 - Total TTC 8500.00 DH'),
    );
    expect(inv.hr_gate).toBe('clear');
    expect(inv.status).toBe('received');

    const payslip = await uploadAndSubmit(
      makeTextPdf('BULLETIN DE PAIE - Novembre 2026 - Salarie Test - Net a payer 6200.00 DH'),
    );
    expect(payslip.hr_gate).toBe('hr');
    expect(payslip.status).toBe('not_read');
    expect(payslip.hr_drive_document_id).toMatch(/^[0-9a-f-]{36}$/);

    const photo = await uploadAndSubmit(MIN_JPEG);
    expect(photo.hr_gate).toBe('unknown');
    expect(photo.status).toBe('needs_check');

    // Clone-company SQL verification: cloning a company that has external + HR-routed + clear + unknown inbox items
    // succeeds with zero FK violations, disables inbox_public on the clone, and omits external & HR-routed inbox items.
    const targetId = randomUUID();
    const tables = await catalog(t.db);
    await t.db.exec('BEGIN');
    try {
      await prepareCopy(t.db, C.co.companyId, targetId);
      const cloneKeyId = randomUUID();
      await t.db.query('INSERT INTO copy_key VALUES ($1,$2)', [
        cloneKeyId,
        wrapKey(master, targetId, cloneKeyId, newDataKey()),
      ]);
      await withoutBusinessTriggers(t.db, ['companies', ...copyTables], () =>
        copyBusinessRows(t.db, tables, C.co.companyId, targetId, 'Atelier Public Upload (copie test)'),
      );
      const cloneCo = await t.db.query<{ inbox_public: boolean }>('SELECT inbox_public FROM public.companies WHERE id = $1', [targetId]);
      expect(cloneCo[0]!.inbox_public).toBe(false);
      const cloneItems = await t.db.query<{ external: boolean; hr_gate: string; hr_drive_document_id: string | null }>(
        'SELECT external, hr_gate, hr_drive_document_id::text FROM public.inbox_items WHERE company_id = $1',
        [targetId],
      );
      expect(cloneItems.length).toBeGreaterThanOrEqual(2); // clear + unknown internal items copied
      expect(cloneItems.some((r) => r.external)).toBe(false);
      expect(cloneItems.some((r) => r.hr_gate === 'hr' || r.hr_drive_document_id !== null)).toBe(false);
      const cloneLinks = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.inbox_upload_links WHERE company_id = $1', [targetId]);
      expect(cloneLinks[0]!.n).toBe(0);
      await t.db.exec('ROLLBACK');
    } catch (e) {
      await t.db.exec('ROLLBACK');
      throw e;
    }
  });

  it('worker pre-pass gates pending inbox items via auth.inbox_pending_gate_ids BEFORE intake.next_jobs (payslip -> RH with 0 reader calls; clear invoice -> read)', async () => {
    const uploadPending = async (bytes: Buffer) => {
      const fid = randomUUID();
      const up = await app.inject({
        method: 'POST',
        url: `/v1/files?id=${fid}&kind=inbox`,
        headers: { ...bearer(tok('achats')), 'content-type': 'application/octet-stream' },
        payload: bytes,
      });
      expect(up.statusCode, up.body).toBe(200);
      // Insert directly as hr_gate = 'pending', status = 'received' (simulating pre-W5-5 pending item or transient inline gate skip)
      const [row] = await t.asAdmin((q) =>
        q<{ id: string }>(
          `WITH ins AS (
             INSERT INTO inbox_items (company_id, channel, sender_user_id, status, hr_gate, client_event_id, next_attempt_at)
             VALUES ($1, 'upload', $2, 'received', 'pending', gen_random_uuid(), now())
             RETURNING id
           )
           INSERT INTO inbox_item_files (company_id, item_id, file_id, page_no)
           SELECT $1, id, $3, 1 FROM ins
           RETURNING item_id::text AS id`,
          [C.co.companyId, C.co.userIds.achats, fid],
        ),
      );
      return row!.id;
    };

    const pendingPayslipId = await uploadPending(
      makeTextPdf('BULLETIN DE PAIE - Decembre 2026 - Salarie Prepass - Net a payer 7100.00 DH'),
    );
    const pendingInvoiceId = await uploadPending(
      makeTextPdf('FACTURE FOURNISSEUR N FA202688 - Atlas Materiaux SARL - date 2026-12-01 - Total TTC 4200.00 DH'),
    );

    const readIds: string[] = [];
    const reader: DocReader = {
      async read(pages) {
        readIds.push(pages[0]!.sha256);
        return {
          model: 'fake',
          inputTokens: 10,
          outputTokens: 10,
          costMicroUsd: 0,
          reading: { class: 'other', fields: {}, confidence: {}, lines: [] },
        };
      },
    };

    // Exactly as main.ts runs them: the reader round inside aiChannel, the gate on its own timer outside it.
    const readerRound = () => aiChannel(runInboxOnce)({ pool, files: diskStore(dir), masterKey: master, reader, batch: 20 });
    const gateTick = () => runInboxGateOnce({ pool, files: diskStore(dir), masterKey: master, batch: 100 });

    // Reader first (order does not matter for safety): pending items are never claimed.
    const before = await readerRound();
    expect(before[pendingPayslipId]).toBeUndefined();
    expect(before[pendingInvoiceId]).toBeUndefined();
    // Fable S2: a gate round on the AI channel could never file an RH document -> refused, nothing changed.
    await expect(aiChannel(gateTick)()).rejects.toThrow('inbox_gate_in_ai_channel');

    const gated = await gateTick();
    expect(gated[pendingPayslipId]).toBe('hr');
    expect(gated[pendingInvoiceId]).toBe('clear');

    readIds.length = 0;
    const out = await readerRound();
    // Payslip was filed under RH by the gate and NEVER handed to the reader; invoice was cleared and read.
    expect(out[pendingPayslipId]).toBeUndefined();
    expect(out[pendingInvoiceId]).toBeDefined();

    const states = await t.asAdmin((q) =>
      q<{ id: string; hr_gate: string; status: string; hr_drive_document_id: string | null }>(
        `SELECT id::text, hr_gate, status, hr_drive_document_id::text FROM inbox_items WHERE id = ANY($1::uuid[])`,
        [[pendingPayslipId, pendingInvoiceId]],
      ),
    );
    const byId = new Map(states.map((s) => [s.id, s]));
    expect(byId.get(pendingPayslipId)?.hr_gate).toBe('hr');
    expect(byId.get(pendingPayslipId)?.status).toBe('not_read');
    expect(byId.get(pendingPayslipId)?.hr_drive_document_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(byId.get(pendingInvoiceId)?.hr_gate).toBe('clear');
  });

  it('P1-7 upgrade + retry: a pre-W5-5 payslip (proposed / needs_check, clear / pre_w5_5) gets a fresh local verdict after inbox.retry -> RH, zero reader calls; an invoice -> clear -> read once', async () => {
    const preW55 = async (bytes: Buffer, status: 'proposed' | 'needs_check') => {
      const fid = randomUUID();
      const up = await app.inject({
        method: 'POST',
        url: `/v1/files?id=${fid}&kind=inbox`,
        headers: { ...bearer(tok('achats')), 'content-type': 'application/octet-stream' },
        payload: bytes,
      });
      expect(up.statusCode, up.body).toBe(200);
      // The way the 1222 backfill leaves an item read before W5-5: 'clear' / 'pre_w5_5', never screened.
      const [row] = await t.asAdmin((q) =>
        q<{ id: string }>(
          `WITH ins AS (
             INSERT INTO inbox_items (company_id, channel, sender_user_id, status, class, check_reason, hr_gate, hr_gate_reason, client_event_id)
             VALUES ($1, 'upload', $2, $4, 'other', CASE WHEN $4 = 'needs_check' THEN 'unreadable' END, 'clear', 'pre_w5_5', gen_random_uuid())
             RETURNING id
           )
           INSERT INTO inbox_item_files (company_id, item_id, file_id, page_no)
           SELECT $1, id, $3, 1 FROM ins
           RETURNING item_id::text AS id`,
          [C.co.companyId, C.co.userIds.achats, fid, status],
        ),
      );
      return row!.id;
    };
    const state = async (id: string) =>
      (await t.asAdmin((q) =>
        q<{ hr_gate: string; hr_gate_reason: string | null; status: string; hr_drive_document_id: string | null }>(
          `SELECT hr_gate, hr_gate_reason, status, hr_drive_document_id::text FROM inbox_items WHERE id = $1`,
          [id],
        ),
      ))[0]!;

    const payslipProposed = await preW55(makeTextPdf('BULLETIN DE PAIE - Octobre 2026 - Salarie Upgrade - Net a payer 6900.00 DH', true), 'proposed');
    const payslipCheck = await preW55(makeTextPdf('FICHE DE PAIE - Septembre 2026 - Salarie Upgrade - Net a payer 6100.00 DH'), 'needs_check');
    const invoice = await preW55(makeTextPdf('FACTURE FOURNISSEUR N FA202699 - Atlas Materiaux SARL - date 2026-10-01 - Total TTC 3100.00 DH'), 'needs_check');

    for (const id of [payslipProposed, payslipCheck, invoice]) {
      expect((await op('inbox.retry', tok('achats'), { id })).status).toBe(200);
      expect(await state(id)).toMatchObject({ hr_gate: 'pending', hr_gate_reason: null, status: 'received' });
    }

    const reads: string[] = [];
    const counting: DocReader = {
      async read(pages) {
        reads.push(pages[0]!.sha256);
        return { model: 'fake', inputTokens: 1, outputTokens: 1, costMicroUsd: 0, reading: { class: 'other', fields: {}, confidence: {}, lines: [] } };
      },
    };
    const readerRound = () => aiChannel(runInboxOnce)({ pool, files: diskStore(dir), masterKey: master, reader: counting, batch: 20 });

    // intake.next_jobs hands none of them to the model before the fresh local verdict.
    const early = await readerRound();
    for (const id of [payslipProposed, payslipCheck, invoice]) expect(early[id]).toBeUndefined();

    const gated = await runInboxGateOnce({ pool, files: diskStore(dir), masterKey: master, batch: 100 });
    expect(gated[payslipProposed]).toBe('hr');
    expect(gated[payslipCheck]).toBe('hr');
    expect(gated[invoice]).toBe('clear');

    reads.length = 0;
    const out = await readerRound();
    expect(out[payslipProposed]).toBeUndefined();
    expect(out[payslipCheck]).toBeUndefined();
    expect(out[invoice]).toBeDefined();
    const again = await readerRound();
    expect(again[invoice]).toBeUndefined();

    for (const id of [payslipProposed, payslipCheck]) {
      const s = await state(id);
      expect(s.hr_gate).toBe('hr');
      expect(s.status).toBe('not_read');
      expect(s.hr_drive_document_id).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect((await state(invoice)).hr_gate).toBe('clear');
    // Only the invoice reached a reader (the payslip page hashes never did).
    const shas = await t.asAdmin((q) =>
      q<{ id: string; sha256: string }>(
        `SELECT i.item_id::text AS id, f.sha256 FROM inbox_item_files i JOIN files f ON f.company_id = i.company_id AND f.id = i.file_id WHERE i.item_id = ANY($1::uuid[])`,
        [[payslipProposed, payslipCheck, invoice]],
      ),
    );
    const shaOf = new Map(shas.map((r) => [r.id, r.sha256]));
    expect(reads).toContain(shaOf.get(invoice));
    expect(reads).not.toContain(shaOf.get(payslipProposed));
    expect(reads).not.toContain(shaOf.get(payslipCheck));
  });

  it('Fable re-check: the gate timer judges a public-link item on the sender tile and file name (pending, readable invoice bytes -> hr, filed under RH)', async () => {
    const [link] = await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text FROM inbox_upload_links WHERE company_id = $1 ORDER BY created_at LIMIT 1`, [C.co.companyId]),
    );
    expect(link?.id).toBeTruthy();
    // The state between auth.inbox_public_submit (commits 'pending') and the inline verdict: the timer may
    // take the item there, or after any failure in between.
    const publicPending = async (sender: Record<string, string>) => {
      const fid = randomUUID();
      const up = await app.inject({
        method: 'POST',
        url: `/v1/files?id=${fid}&kind=inbox`,
        headers: { ...bearer(tok('achats')), 'content-type': 'application/octet-stream' },
        payload: makeTextPdf(`FACTURE FOURNISSEUR N FA2026${Math.floor(Math.random() * 1e6)} - Atlas Materiaux SARL - date 2026-11-20 - Total TTC 2300.00 DH`),
      });
      expect(up.statusCode, up.body).toBe(200);
      const [row] = await t.asAdmin((q) =>
        q<{ id: string }>(
          `WITH ins AS (
             INSERT INTO inbox_items (company_id, channel, sender_user_id, external, external_sender, upload_link_id, client_event_id, status, hr_gate, next_attempt_at)
             VALUES ($1, 'upload_link', NULL, true, $2::jsonb, $3, gen_random_uuid(), 'received', 'pending', now())
             RETURNING id
           )
           INSERT INTO inbox_item_files (company_id, item_id, file_id, page_no)
           SELECT $1, id, $4, 1 FROM ins
           RETURNING item_id::text AS id`,
          [C.co.companyId, JSON.stringify(sender), link!.id, fid],
        ),
      );
      return row!.id;
    };
    const byTile = await publicPending({ name: 'Expediteur Fictif', typeTile: 'document_rh', filename: 'scan.pdf' });
    const byName = await publicPending({ name: 'Expediteur Fictif', typeTile: 'autre', filename: 'bulletin de paie.pdf' });
    const control = await publicPending({ name: 'Expediteur Fictif', typeTile: 'facture', filename: 'facture.pdf' });

    const gated = await runInboxGateOnce({ pool, files: diskStore(dir), masterKey: master, batch: 100 });
    expect(gated[byTile]).toBe('hr');
    expect(gated[byName]).toBe('hr');
    expect(gated[control]).toBe('clear');
    const rows = await t.asAdmin((q) =>
      q<{ id: string; hr_gate: string; hr_gate_reason: string; hr_drive_document_id: string | null }>(
        `SELECT id::text, hr_gate, hr_gate_reason, hr_drive_document_id::text FROM inbox_items WHERE id = ANY($1::uuid[])`,
        [[byTile, byName]],
      ),
    );
    const m = new Map(rows.map((r) => [r.id, r]));
    expect(m.get(byTile)).toMatchObject({ hr_gate: 'hr', hr_gate_reason: 'tile:document_rh' });
    expect(m.get(byName)).toMatchObject({ hr_gate: 'hr', hr_gate_reason: 'strong:bulletin de paie' });
    for (const id of [byTile, byName]) expect(m.get(id)!.hr_drive_document_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('Fable S3 gate back-off: a pending item that never gets a verdict backs off (never blocks the queue), then becomes unknown / gate_error, never clear', async () => {
    const gateTick = (batch: number) => runInboxGateOnce({ pool, files: diskStore(dir), masterKey: master, batch });
    // Drain whatever earlier tests left pending, so this item is the head of the queue.
    await gateTick(100);
    // An item with no page rows: the gate can never judge it. Oldest of all, so it heads the queue.
    const [stuck] = await t.asAdmin((q) =>
      q<{ id: string }>(
        `INSERT INTO inbox_items (company_id, channel, sender_user_id, status, hr_gate, client_event_id, next_attempt_at, received_at)
         VALUES ($1, 'upload', $2, 'received', 'pending', gen_random_uuid(), now(), now() - interval '1 day')
         RETURNING id::text`,
        [C.co.companyId, C.co.userIds.achats],
      ),
    );
    const fid = randomUUID();
    const up = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${fid}&kind=inbox`,
      headers: { ...bearer(tok('achats')), 'content-type': 'application/octet-stream' },
      payload: makeTextPdf('FACTURE FOURNISSEUR N FA202677 - Atlas Materiaux SARL - date 2026-12-02 - Total TTC 1900.00 DH'),
    });
    expect(up.statusCode, up.body).toBe(200);
    const [later] = await t.asAdmin((q) =>
      q<{ id: string }>(
        `WITH ins AS (
           INSERT INTO inbox_items (company_id, channel, sender_user_id, status, hr_gate, client_event_id, next_attempt_at)
           VALUES ($1, 'upload', $2, 'received', 'pending', gen_random_uuid(), now()) RETURNING id
         )
         INSERT INTO inbox_item_files (company_id, item_id, file_id, page_no) SELECT $1, id, $3, 1 FROM ins RETURNING item_id::text AS id`,
        [C.co.companyId, C.co.userIds.achats, fid],
      ),
    );
    const state = async () =>
      (await t.asAdmin((q) =>
        q<{ hr_gate: string; hr_gate_reason: string | null; status: string; hr_gate_failures: number; due: boolean }>(
          `SELECT hr_gate, hr_gate_reason, status, hr_gate_failures, (hr_gate_next_at IS NULL OR hr_gate_next_at <= now()) AS due
             FROM inbox_items WHERE id = $1`,
          [stuck!.id],
        ),
      ))[0]!;

    // One item per round: the stuck head backs off, so the next round reaches the later item.
    expect(await gateTick(1)).toEqual({ [stuck!.id]: 'backoff' });
    expect(await state()).toMatchObject({ hr_gate: 'pending', hr_gate_failures: 1, due: false });
    expect(await gateTick(1)).toEqual({ [later!.id]: 'clear' });

    // Failures 2..5 back off (made due by hand between rounds); the 6th makes it unknown / gate_error.
    for (let k = 2; k <= 6; k++) {
      await t.asAdmin((q) => q(`UPDATE inbox_items SET hr_gate_next_at = now() - interval '1 second' WHERE id = $1`, [stuck!.id]));
      const out = await gateTick(100);
      expect([k, out[stuck!.id]]).toEqual([k, k < 6 ? 'backoff' : 'unknown']);
    }
    expect(await state()).toMatchObject({ hr_gate: 'unknown', hr_gate_reason: 'gate_error', status: 'needs_check', hr_gate_failures: 6 });
    // Never handed to the reader.
    const reads: string[] = [];
    const out = await aiChannel(runInboxOnce)({
      pool,
      files: diskStore(dir),
      masterKey: master,
      reader: { async read(pages) { reads.push(pages[0]!.sha256); return { model: 'fake', inputTokens: 1, outputTokens: 1, costMicroUsd: 0, reading: { class: 'other', fields: {}, confidence: {}, lines: [] } }; } },
      batch: 50,
    });
    expect(out[stuck!.id]).toBeUndefined();
  });

  it('config defaults INBOX_PUBLIC=off and INBOX_READER=off, and requires INBOX_LINK_SECRET + ClamAV (or explicit override) when INBOX_PUBLIC=on', () => {
    const base = {
      DATABASE_URL: 'postgres://x/y',
      PIN_PEPPER: 'p'.repeat(40),
      FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
      WEB_ORIGINS: 'https://app.mosaid.ma',
    };
    const def = loadConfig(base);
    expect(def.inboxPublic).toBe('off');
    expect(def.inboxReader).toBe('off');
    expect(() => loadConfig({ ...base, INBOX_PUBLIC: 'on' })).toThrow(/INBOX_LINK_SECRET/);
    expect(() => loadConfig({ ...base, INBOX_PUBLIC: 'on', INBOX_LINK_SECRET: 'too-short' })).toThrow(/INBOX_LINK_SECRET/);
    // Without ClamAV or explicit override, INBOX_PUBLIC=on refuses boot naming CLAMAV_HOST
    expect(() => loadConfig({ ...base, INBOX_PUBLIC: 'on', INBOX_LINK_SECRET: LINK_SECRET })).toThrow(/CLAMAV_HOST/);
    // With CLAMAV_HOST, CLAMAV_SOCKET, or explicit INBOX_PUBLIC_ALLOW_UNSCANNED=on, boot succeeds
    expect(loadConfig({ ...base, INBOX_PUBLIC: 'on', INBOX_LINK_SECRET: LINK_SECRET, CLAMAV_HOST: '127.0.0.1' }).inboxPublic).toBe('on');
    expect(
      loadConfig({ ...base, INBOX_PUBLIC: 'on', INBOX_LINK_SECRET: LINK_SECRET, CLAMAV_SOCKET: '/var/run/clamav/clamd.ctl' }).inboxPublic,
    ).toBe('on');
    expect(
      loadConfig({ ...base, INBOX_PUBLIC: 'on', INBOX_LINK_SECRET: LINK_SECRET, INBOX_PUBLIC_ALLOW_UNSCANNED: 'on' }).inboxPublicAllowUnscanned,
    ).toBe('on');
  });
});
