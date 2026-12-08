// Bank text marks on the bordereau de remise: matching by name / RIB code, unknown bank = plain text.
import { describe, expect, it } from 'vitest';
import { copyFileSync, mkdtempSync, openSync, readdirSync, readSync, closeSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { bankLogoFile, drawBankMark, findBankMark, ribBankCode } from '../src/pdf/bank-marks.js';
import { renderRemittanceSlip, type RemittanceSlipDoc } from '../src/pdf/remittance-slip.js';
import { pdfPages, pdfTextLayer } from './pdf-text.js';

function slip(bankName: string | null, bankAccount: string | null): RemittanceSlipDoc {
  return {
    company: { name: 'Atelier Atlas SARL', lines: ['24 Bd Zerktouni, Casablanca'] },
    status: 'done',
    displayNumber: 'REM-2026-0001',
    bankName,
    bankAccount,
    depositedOn: '2026-11-18',
    totalCentimes: 150_000,
    totalWordsFr: 'mille cinq cents dirhams',
    note: null,
    creationDate: new Date('2026-11-18T09:30:00Z'),
    lines: [
      {
        method: 'cheque',
        instrumentNumber: '1000001',
        bankName: 'Banque Populaire',
        drawerName: null,
        customerName: 'Client Test',
        dueDate: '2026-11-30',
        paidOn: '2026-11-18',
        amountCentimes: 150_000,
      },
    ],
  };
}

describe('bank marks', () => {
  it('matches by bank name', () => {
    expect(findBankMark('Attijariwafa bank')?.key).toBe('attijariwafa');
    expect(findBankMark('BMCE Bank of Africa')?.key).toBe('bmce');
    expect(findBankMark('Banque Populaire de Casablanca')?.key).toBe('bp');
    expect(findBankMark('Crédit Agricole du Maroc')?.key).toBe('cam');
    expect(findBankMark('CIH Bank')?.key).toBe('cih');
    expect(findBankMark('Société Générale Maroc')?.key).toBe('sgma');
  });

  it('matches by the 3-digit RIB bank code, with or without spaces', () => {
    expect(ribBankCode('007 780 00012345678901 89')).toBe('007');
    expect(ribBankCode('007780000123456789018 9'.replace(' ', ''))).toBe('007');
    expect(findBankMark(null, '007 780 00012345678901 89')?.key).toBe('attijariwafa');
    expect(findBankMark(null, '230 780 00012345678901 89')?.key).toBe('cih');
    expect(findBankMark(null, '145 780 00012345678901 89')?.key).toBe('bp');
    expect(findBankMark(null, '225 780 00012345678901 89')?.key).toBe('cam');
  });

  it('name wins over the RIB code, and unknown banks give no mark', () => {
    expect(findBankMark('CIH Bank', '007 780 00012345678901 89')?.key).toBe('cih');
    expect(findBankMark('Banque Imaginaire', '999 780 00012345678901 89')).toBeNull();
    expect(findBankMark(null, null)).toBeNull();
    expect(ribBankCode('masqué ****8901')).toBeNull();
  });

  it('draws the mark on the slip; unknown bank still renders with its name as text', async () => {
    const known = await renderRemittanceSlip(slip('Attijariwafa bank', '007 780 00012345678901 89'));
    expect(pdfPages(known)).toBe(1);
    expect(pdfTextLayer(known)).toContain('Banque destinataire : Attijariwafa bank');

    // Attijariwafa has a logo file: drawn as an image, not as the text badge.
    expect(known.toString('latin1')).toContain('/Subtype /Image');
    expect(pdfTextLayer(known)).not.toContain('ATTIJARIWAFA BANK');

    // Société Générale has no logo file yet: the text badge is drawn, no image.
    const noLogo = await renderRemittanceSlip(slip('Société Générale Maroc', null));
    expect(pdfTextLayer(noLogo)).toContain('SOCIÉTÉ GÉNÉRALE');
    expect(noLogo.toString('latin1')).not.toContain('/Subtype /Image');

    const unknown = await renderRemittanceSlip(slip('Banque Imaginaire', null));
    expect(pdfPages(unknown)).toBe(1);
    expect(pdfTextLayer(unknown)).toContain('Banque Imaginaire');
    expect(pdfTextLayer(unknown)).not.toContain('ATTIJARIWAFA');

    const none = await renderRemittanceSlip(slip(null, null));
    expect(pdfPages(none)).toBe(1);

    const again = await renderRemittanceSlip(slip('Attijariwafa bank', '007 780 00012345678901 89'));
    expect(again.equals(known)).toBe(true);
  });
});

function readFileHead(p: string, buf: Buffer): Buffer {
  const fd = openSync(p, 'r');
  try {
    readSync(fd, buf, 0, buf.length, 0);
  } finally {
    closeSync(fd);
  }
  return buf;
}

function drawOnly(bank: string, logoDir?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ compress: false });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    drawBankMark(doc, bank, null, 40, 40, 150, 30, logoDir);
    doc.end();
  });
}

describe('bank logo files', () => {
  const logosDir = fileURLToPath(new URL('../src/pdf/bank-logos/', import.meta.url));

  it('every shipped logo is a real PNG under 50 KB', () => {
    const files = readdirSync(logosDir).filter((f) => f.endsWith('.png'));
    expect(files.length).toBeGreaterThanOrEqual(7);
    for (const f of files) {
      const p = join(logosDir, f);
      expect(statSync(p).size).toBeLessThan(50 * 1024);
      const head = Buffer.alloc(8);
      const fd = readFileHead(p, head);
      expect(fd.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    }
  });

  it('a present logo file is drawn as an image; a missing one falls back to the text badge', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bank-logos-'));
    try {
      expect(bankLogoFile('cih', dir)).toBeNull();
      const missing = await drawOnly('CIH Bank', dir);
      expect(missing.toString('latin1')).not.toContain('/Subtype /Image');
      expect(pdfTextLayer(missing)).toContain('CIH BANK');

      copyFileSync(join(logosDir, 'cih.png'), join(dir, 'cih.png'));
      expect(bankLogoFile('cih', dir)).toBe(join(dir, 'cih.png'));
      const present = await drawOnly('CIH Bank', dir);
      expect(present.toString('latin1')).toContain('/Subtype /Image');
      expect(pdfTextLayer(present)).not.toContain('CIH BANK');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
