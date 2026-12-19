// Unit tests for Mosaid Capture contract + ModelCaptureReader + FakeCaptureReader + googleAdapter wiring.
// Zero real model calls, zero network, zero API keys.
import { describe, expect, it } from 'vitest';
import { StockPhotoReading, normalizeWesternDigits } from '@erp/contract';
import { googleAdapter, type HttpFetch } from '../src/ai/router/adapters/google.js';
import {
  CAPTURE_FALLBACK_MODEL,
  CAPTURE_MAX_BYTES,
  CAPTURE_MAX_PAGES,
  CAPTURE_PRIMARY_MODEL,
  FakeCaptureReader,
  ModelCaptureReader,
  captureCheck,
  countLowConfidence,
  parseCaptureReading,
} from '../src/inbox/capture-reader.js';
import type { ReaderPage } from '../src/inbox/reader.js';

const jpeg = (tag = 'ok'): ReaderPage => ({
  mime: 'image/jpeg',
  bytes: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]),
  sha256: 'a'.repeat(64),
});

describe('normalizeWesternDigits', () => {
  it('converts Arabic-Indic and Eastern Arabic digits to ASCII 0-9', () => {
    expect(normalizeWesternDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
    expect(normalizeWesternDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
    expect(normalizeWesternDigits('Facture رقم ٢٠٢٦/١٢ - ١٢٥٠ DH')).toBe('Facture رقم 2026/12 - 1250 DH');
  });
});

describe('parseCaptureReading & countLowConfidence', () => {
  it('normalizes Arabic-Indic digits in receipt fields & ICE and counts confidence < 0.8', () => {
    const parsed = parseCaptureReading('receipt', {
      mode: 'receipt',
      merchantName: 'محطة ٢٠٢٦',
      date: '٢٠٢٦-١٢-١٩',
      currency: 'MAD',
      htCentimes: '٢٠٠٠٠',
      vatCentimes: '٤٠٠٠',
      ttcCentimes: '٢٤٠٠٠',
      vatRateBp: '٢٠٠٠',
      ice: '٠٠١٢٣٤٥٦٧٨٩٠١٢٣',
      categoryHint: 'fuel',
      lines: [{ description: 'Gasoil', qty: '٢٠', unitPriceCentimes: '١٢٠٠', totalCentimes: '٢٤٠٠٠', confidence: 0.72 }],
      confidence: { merchantName: 0.95, date: 0.79, ttcCentimes: 0.8 },
    });
    expect(parsed).not.toBeNull();
    expect(parsed).toMatchObject({
      mode: 'receipt',
      merchantName: 'محطة 2026',
      date: '2026-12-19',
      htCentimes: 20000,
      vatCentimes: 4000,
      ttcCentimes: 24000,
      vatRateBp: 2000,
      ice: '001234567890123',
    });
    // date (0.79) + line[0] (0.72) = 2; ttcCentimes (0.8) is NOT below 0.8.
    expect(countLowConfidence(parsed)).toBe(2);
  });

  it('rejects stock_photo range violating min <= estimate <= max', () => {
    expect(
      StockPhotoReading.safeParse({
        mode: 'stock_photo',
        locationHint: 'Rayon A',
        items: [{ label: 'Cartons', estimate: 20, min: 22, max: 26, unit: 'cartons', confidence: 0.7 }],
        disclaimerCode: 'visual_estimate_only',
        confidence: {},
      }).success,
    ).toBe(false);
    expect(
      parseCaptureReading('stock_photo', {
        mode: 'stock_photo',
        locationHint: 'Rayon A',
        items: [{ label: 'Cartons', estimate: '٢٤', min: '٢٢', max: '٢٦', unit: 'cartons', confidence: 0.75 }],
        disclaimerCode: 'visual_estimate_only',
        confidence: {},
      }),
    ).toMatchObject({
      mode: 'stock_photo',
      disclaimerCode: 'visual_estimate_only',
      items: [{ label: 'Cartons', estimate: 24, min: 22, max: 26, unit: 'cartons', confidence: 0.75 }],
    });
  });

  it('handles handwritten and invoice modes cleanly', () => {
    const hw = parseCaptureReading('handwritten', {
      mode: 'handwritten',
      title: 'Liste',
      date: '٢٠٢٦-١٢-١٩',
      noteText: 'شراء ١٠ أكياس',
      lines: [{ text: 'Ciment', qty: '١٠', unit: 'sacs', amountCentimes: null, confidence: 0.6 }],
      suggestedTarget: 'stock_suggestion',
      confidence: { title: 0.9 },
    });
    expect(hw).toMatchObject({ mode: 'handwritten', date: '2026-12-19', noteText: 'شراء 10 أكياس', suggestedTarget: 'stock_suggestion' });
    expect(countLowConfidence(hw)).toBe(1);

    const inv = parseCaptureReading('invoice', {
      doc_type: 'facture',
      supplier_name: 'Fournisseur A',
      supplier_ice: '٠٠١٢٣٤٥٦٧٨٩٠١٢٣',
      doc_number: 'F-١٠٠',
      date: '٢٠٢٦-١٢-١٩',
      total_ttc: 1200,
      total_tva: 200,
      total_ht: 1000,
      due_date: null,
      confidence: { doc_number: 0.9, date: 0.9, total_ttc: 0.9 },
      lines: [],
    });
    expect(inv).toMatchObject({ class: 'supplier_invoice', fields: { partnerIce: '001234567890123', reference: 'F-100', documentDate: '2026-12-19' } });
  });
});

describe('captureCheck caps', () => {
  it('enforces page count, total bytes, and PDF page count', () => {
    expect(captureCheck([])).toBe('no_pages');
    expect(captureCheck(Array.from({ length: CAPTURE_MAX_PAGES + 1 }, () => jpeg()))).toBe('too_many_pages');
    expect(captureCheck([{ mime: 'image/jpeg', bytes: Buffer.alloc(CAPTURE_MAX_BYTES + 1), sha256: 'b'.repeat(64) }])).toBe('too_large');
    const bigPdf = Buffer.from(`%PDF-1.4\n${'1 0 obj << /Type /Page >> endobj\n'.repeat(CAPTURE_MAX_PAGES + 1)}%%EOF\n`);
    expect(captureCheck([{ mime: 'application/pdf', bytes: bigPdf, sha256: 'c'.repeat(64) }])).toBe('too_many_pages');
    expect(captureCheck([{ mime: 'application/pdf', bytes: Buffer.from('%PDF-1.4\n%%EOF'), sha256: 'd'.repeat(64) }])).toBe('pdf_unreadable');
    expect(captureCheck([jpeg()])).toBeNull();
  });
});

describe('ModelCaptureReader over googleAdapter', () => {
  it('sends page N titles, no temperature/topP/topK/thinkingBudget, counts thoughts tokens in output', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetchFn: HttpFetch = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      mode: 'stock_photo',
                      locationHint: 'Rayon ١',
                      items: [{ label: 'Cartons', estimate: 24, min: 22, max: 26, unit: 'cartons', confidence: 0.7 }],
                      disclaimerCode: 'visual_estimate_only',
                      confidence: { locationHint: 0.9 },
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 150, thoughtsTokenCount: 80, cachedContentTokenCount: 50 },
        }),
      };
    };

    const reader = new ModelCaptureReader(googleAdapter(fetchFn, 'test-key'), { model: CAPTURE_PRIMARY_MODEL });
    const res = await reader.read('stock_photo', [jpeg('secret-filename.jpg')], 'depot', { currentTier: 'pro', throttleState: 'ok' });
    expect(res.model).toBe(CAPTURE_PRIMARY_MODEL);
    expect(res.outputTokens).toBe(230); // 150 + 80 thinking tokens
    expect(res.cacheReadTokens).toBe(50);
    expect(res.lowCount).toBe(1);
    expect(res.reading).toMatchObject({ mode: 'stock_photo', locationHint: 'Rayon 1' });

    const serialized = JSON.stringify(calls[0]!.body);
    expect(calls[0]!.url).toContain(`/${CAPTURE_PRIMARY_MODEL}:generateContent`);
    expect(serialized).toContain('Document : page 1');
    for (const banned of ['temperature', 'topP', 'topK', 'thinkingBudget', 'thinking_budget']) {
      expect(serialized).not.toContain(banned);
    }
    expect(calls[0]!.body.generationConfig).toMatchObject({
      maxOutputTokens: 4096,
      thinkingConfig: { thinkingLevel: 'medium' },
      responseMimeType: 'application/json',
    });

    // Fallback model strictly sends low + 1024
    const fbReader = new ModelCaptureReader(googleAdapter(fetchFn, 'test-key'), { model: CAPTURE_FALLBACK_MODEL, isFallback: true });
    await fbReader.read('stock_photo', [jpeg()], null, { currentTier: 'marches', throttleState: 'ok' });
    expect(calls[1]!.url).toContain(`/${CAPTURE_FALLBACK_MODEL}:generateContent`);
    expect(calls[1]!.body.generationConfig).toMatchObject({
      maxOutputTokens: 1024,
      thinkingConfig: { thinkingLevel: 'low' },
    });
  });

  it('FakeCaptureReader supports all 4 modes with zero network calls', async () => {
    const fake = new FakeCaptureReader();
    for (const mode of ['invoice', 'receipt', 'handwritten', 'stock_photo'] as const) {
      const res = await fake.read(mode, [jpeg()]);
      expect(res.mode).toBe(mode);
    }
  });
});
