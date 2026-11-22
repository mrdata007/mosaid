import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAgainstUbl } from '../src/einvoice/validate.js';
import { describe, expect, it } from 'vitest';
import {
  bpToPercent,
  centimesToDecimal,
  EinvoiceError,
  escapeXml,
  invoiceToUbl,
  type EinvoiceInput,
} from '../src/einvoice/index.js';
import { DGI_PROFILE } from '../src/einvoice/profile.js';

/** Parse a decimal string "1234.56" back to integer centimes without floats. */
function decimalToCentimes(dec: string): number {
  const m = /^(-?)(\d+)\.(\d{2})$/.exec(dec.trim());
  if (!m) throw new Error(`Not a 2-decimal amount: ${dec}`);
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (Number(m[2]) * 100 + Number(m[3]));
}

/** Extract text of the first matching tag (direct or nested). */
function firstTagText(xml: string, tag: string): string | null {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`);
  const m = re.exec(xml);
  return m ? m[1]! : null;
}

/** Extract all matching blocks for a tag. */
function allTagBlocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push(m[1]!);
  }
  return out;
}

function unescapeXml(s: string): string {
  return s
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

const FAKE_SELLER = {
  legal_name: 'Atlas Matériaux SARL',
  legal_form: 'SARL',
  capital_text: '100 000 DH',
  ice: '001234567000089',
  tax_id: '12345678',
  trade_register: '123456',
  trade_register_city: 'Casablanca',
  professional_tax: '34567890',
  cnss_number: '9876543',
  address: '42 Boulevard Zerktouni, Maârif',
  city: 'Casablanca',
  phone: '+212522000000',
  email: 'facturation@atlas-materiaux.example',
};

const FAKE_BUYER = {
  name: 'Bâtiment Maghreb SA',
  legal_name: 'Bâtiment Maghreb SA',
  ice: '002345678000012',
  tax_id: '87654321',
  trade_register: '654321',
  trade_register_city: 'Rabat',
  address: '15 Avenue Mohammed V',
  city: 'Rabat',
  is_company: true,
};

/** Ledger plan Task 4 invoice: 1 000,00 @ 20% + 500,00 @ 10% => HT 1 500,00, TVA 250,00, TTC 1 750,00. */
function makeTask4Invoice(overrides: Partial<EinvoiceInput> = {}): EinvoiceInput {
  return {
    kind: 'invoice',
    status: 'posted',
    number: 1,
    year: 2026,
    displayNumber: 'FA-2026-0001',
    invoiceDate: '2026-03-15',
    dueDate: '2026-04-14',
    deliveryDate: '2026-03-14',
    currency: 'MAD',
    paymentTermsText: 'Paiement à 30 jours fin de mois',
    sellerLegal: FAKE_SELLER,
    buyerLegal: FAKE_BUYER,
    htCentimes: 150000,
    vatCentimes: 25000,
    ttcCentimes: 175000,
    lines: [
      {
        position: 1,
        description: 'Ciment CPJ 45 (sac 50 kg)',
        qty: '10.000',
        unitUblCode: 'C62',
        unitPriceCentimes: 10000,
        vatRateBp: 2000,
        htCentimes: 100000,
        vatCentimes: 20000,
        ttcCentimes: 120000,
      },
      {
        position: 2,
        description: 'Transport chantier',
        qty: '1.000',
        unitUblCode: 'C62',
        unitPriceCentimes: 50000,
        vatRateBp: 1000,
        htCentimes: 50000,
        vatCentimes: 5000,
        ttcCentimes: 55000,
      },
    ],
    vatTotals: [
      { vatRateBp: 2000, htCentimes: 100000, vatCentimes: 20000 },
      { vatRateBp: 1000, htCentimes: 50000, vatCentimes: 5000 },
    ],
    ...overrides,
  };
}

/** Half credit note of Task 4 invoice: 500,00 @ 20% => HT 500,00, TVA 100,00, TTC 600,00. */
function makeTask4CreditNote(overrides: Partial<EinvoiceInput> = {}): EinvoiceInput {
  return {
    kind: 'credit_note',
    status: 'posted',
    number: 1,
    year: 2026,
    displayNumber: 'AV-2026-0001',
    invoiceDate: '2026-03-20',
    dueDate: null,
    currency: 'MAD',
    sellerLegal: FAKE_SELLER,
    buyerLegal: FAKE_BUYER,
    htCentimes: 50000,
    vatCentimes: 10000,
    ttcCentimes: 60000,
    correctsInvoiceId: '11111111-1111-4111-8111-111111111111',
    correctedInvoiceDisplayNumber: 'FA-2026-0001',
    correctedInvoiceDate: '2026-03-15',
    lines: [
      {
        position: 1,
        description: 'Retour Ciment CPJ 45 (sac 50 kg)',
        qty: '5.000',
        unitUblCode: 'C62',
        unitPriceCentimes: 10000,
        vatRateBp: 2000,
        htCentimes: 50000,
        vatCentimes: 10000,
        ttcCentimes: 60000,
      },
    ],
    vatTotals: [{ vatRateBp: 2000, htCentimes: 50000, vatCentimes: 10000 }],
    ...overrides,
  };
}

function assertXmlTotalsMatchCentimes(xml: string, input: EinvoiceInput): void {
  const lmt = firstTagText(xml, 'cac:LegalMonetaryTotal');
  expect(lmt).not.toBeNull();
  const documentDiscount = (input.documentDiscounts ?? []).reduce((sum, discount) => sum + discount.amountCentimes, 0);
  expect(decimalToCentimes(firstTagText(lmt!, 'cbc:LineExtensionAmount')!)).toBe(input.htCentimes + documentDiscount);
  expect(decimalToCentimes(firstTagText(lmt!, 'cbc:TaxExclusiveAmount')!)).toBe(input.htCentimes);
  expect(decimalToCentimes(firstTagText(lmt!, 'cbc:TaxInclusiveAmount')!)).toBe(input.ttcCentimes);
  expect(decimalToCentimes(firstTagText(lmt!, 'cbc:PayableAmount')!)).toBe(input.ttcCentimes);

  const taxTotal = firstTagText(xml, 'cac:TaxTotal');
  expect(taxTotal).not.toBeNull();
  expect(decimalToCentimes(firstTagText(taxTotal!, 'cbc:TaxAmount')!)).toBe(input.vatCentimes);

  const subtotals = allTagBlocks(taxTotal!, 'cac:TaxSubtotal');
  expect(subtotals.length).toBe(input.vatTotals.length);

  let sumSubHt = 0;
  let sumSubVat = 0;
  for (let i = 0; i < input.vatTotals.length; i++) {
    const expected = input.vatTotals[i]!;
    const sub = subtotals[i]!;
    const gotHt = decimalToCentimes(firstTagText(sub, 'cbc:TaxableAmount')!);
    const gotVat = decimalToCentimes(firstTagText(sub, 'cbc:TaxAmount')!);
    const gotPct = firstTagText(sub, 'cbc:Percent')!;
    expect(gotHt).toBe(expected.htCentimes);
    expect(gotVat).toBe(expected.vatCentimes);
    expect(gotPct).toBe(bpToPercent(expected.vatRateBp));
    sumSubHt += gotHt;
    sumSubVat += gotVat;
  }
  expect(sumSubHt).toBe(input.htCentimes);
  expect(sumSubVat).toBe(input.vatCentimes);

  const lineTag = input.kind === 'credit_note' ? 'cac:CreditNoteLine' : 'cac:InvoiceLine';
  const lineBlocks = allTagBlocks(xml, lineTag);
  expect(lineBlocks.length).toBe(input.lines.length);
  let sumLineHt = 0;
  for (let i = 0; i < input.lines.length; i++) {
    const lineHt = decimalToCentimes(firstTagText(lineBlocks[i]!, 'cbc:LineExtensionAmount')!);
    expect(lineHt).toBe(input.lines[i]!.htCentimes);
    sumLineHt += lineHt;
  }
  expect(sumLineHt - documentDiscount).toBe(input.htCentimes);
}

describe('UBL discounts', () => {
  const base = makeTask4Invoice();
  const discountedLine = {
    ...base.lines[0]!,
    lineDiscount: { grossUnitPriceCentimes: 10000, amountCentimes: 10010 },
    unitPriceCentimes: 8999,
    htCentimes: 89990,
    vatCentimes: 17998,
    ttcCentimes: 107988,
  };

  it.each([
    { name: 'one line discount', lineDiscount: true, documentDiscount: false, ht: 139990, vat: 22998, payable: 162988 },
    { name: 'document discount', lineDiscount: false, documentDiscount: true, ht: 142487, vat: 23748, payable: 166235 },
    { name: 'both discounts across two VAT rates', lineDiscount: true, documentDiscount: true, ht: 132477, vat: 21746, payable: 154223 },
    { name: 'both discounts across two VAT rates on a credit note', lineDiscount: true, documentDiscount: true, ht: 132477, vat: 21746, payable: 154223, isCreditNote: true },
  ])('renders $name and reconciles the posted totals', async (scenario) => {
    const fixture = scenario.isCreditNote ? makeTask4CreditNote : makeTask4Invoice;
    const input = fixture({
      lines: [scenario.lineDiscount ? discountedLine : base.lines[0]!, base.lines[1]!],
      documentDiscounts: scenario.documentDiscount
        ? [{ amountCentimes: 5008, vatRateBp: 2000 }, { amountCentimes: 2505, vatRateBp: 1000 }]
        : undefined,
      htCentimes: scenario.ht,
      vatCentimes: scenario.vat,
      ttcCentimes: scenario.payable,
      vatTotals: [
        {
          vatRateBp: 2000,
          htCentimes: (scenario.lineDiscount ? 89990 : 100000) - (scenario.documentDiscount ? 5008 : 0),
          vatCentimes: scenario.documentDiscount ? (scenario.lineDiscount ? 16996 : 18998) : 17998,
        },
        {
          vatRateBp: 1000,
          htCentimes: scenario.documentDiscount ? 47495 : 50000,
          vatCentimes: scenario.documentDiscount ? 4750 : 5000,
        },
      ],
    });

    const xml = invoiceToUbl(input);
    assertXmlTotalsMatchCentimes(xml, input);
    const lineTag = scenario.isCreditNote ? 'cac:CreditNoteLine' : 'cac:InvoiceLine';
    const line = allTagBlocks(xml, lineTag)[0]!;
    const lineAllowances = allTagBlocks(line, 'cac:AllowanceCharge');
    expect(lineAllowances.map((allowance) => firstTagText(allowance, 'cbc:Amount')))
      .toEqual(scenario.lineDiscount ? ['100.10'] : []);
    if (scenario.lineDiscount) {
      expect(firstTagText(lineAllowances[0]!, 'cbc:ChargeIndicator')).toBe('false');
      expect(firstTagText(line, 'cbc:PriceAmount')).toBe('100.00');
    }

    const documentAllowances = allTagBlocks(xml.slice(0, xml.indexOf('<cac:TaxTotal>')), 'cac:AllowanceCharge');
    expect(documentAllowances.map((allowance) => [
      firstTagText(allowance, 'cbc:ChargeIndicator'),
      firstTagText(allowance, 'cbc:Amount'),
      firstTagText(allowance, 'cbc:Percent'),
    ])).toEqual(scenario.documentDiscount ? [['false', '50.08', '20'], ['false', '25.05', '10']] : []);
    const monetaryTotal = firstTagText(xml, 'cac:LegalMonetaryTotal')!;
    expect(firstTagText(monetaryTotal, 'cbc:AllowanceTotalAmount')).toBe(scenario.documentDiscount ? '75.13' : null);
    expect(decimalToCentimes(firstTagText(monetaryTotal, 'cbc:PayableAmount')!))
      .toBe(scenario.ht + scenario.vat);
    const result = await validateAgainstUbl(xml, scenario.isCreditNote ? 'credit_note' : 'invoice');
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  const zeroRated = {
    ...base.lines[0]!,
    qty: '1.000',
    unitPriceCentimes: 500,
    vatRateBp: 0,
    htCentimes: 500,
    vatCentimes: 0,
    ttcCentimes: 500,
  };
  const exemption = 'Exonération de test';
  const mixedZeroRateCreditNote = makeTask4CreditNote({
    lines: [{ ...zeroRated, vatExemptionNote: exemption }, { ...zeroRated, position: 2 }],
    documentDiscounts: [{ amountCentimes: 151, vatRateBp: 0, vatExemptionNote: exemption }],
    htCentimes: 849,
    vatCentimes: 0,
    ttcCentimes: 849,
  });

  it.each([
    { name: 'combined', vatTotals: [{ vatRateBp: 0, htCentimes: 849, vatCentimes: 0 }] },
    {
      name: 'combined with an exemption note',
      vatTotals: [{ vatRateBp: 0, htCentimes: 849, vatCentimes: 0, vatExemptionNote: exemption }],
    },
    {
      name: 'separate',
      vatTotals: [
        { vatRateBp: 0, htCentimes: 349, vatCentimes: 0, vatExemptionNote: exemption },
        { vatRateBp: 0, htCentimes: 500, vatCentimes: 0 },
      ],
    },
  ])('applies an exempt document discount to the exempt base with $name subtotals', async ({ vatTotals }) => {
    const xml = invoiceToUbl({ ...mixedZeroRateCreditNote, vatTotals });

    const subtotals = allTagBlocks(xml, 'cac:TaxSubtotal');
    expect(subtotals.map((subtotal) => [
      firstTagText(subtotal, 'cbc:ID'), firstTagText(subtotal, 'cbc:TaxableAmount'),
    ])).toEqual([['E', '3.49'], ['Z', '5.00']]);
    const result = await validateAgainstUbl(xml, 'credit_note');
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it.each([
    {
      name: 'discount applied to the zero-rated base',
      vatTotals: [
        { vatRateBp: 0, htCentimes: 500, vatCentimes: 0, vatExemptionNote: exemption },
        { vatRateBp: 0, htCentimes: 349, vatCentimes: 0 },
      ],
    },
    {
      name: 'multiple unlabelled subtotals for mixed bases',
      vatTotals: [
        { vatRateBp: 0, htCentimes: 349, vatCentimes: 0 },
        { vatRateBp: 0, htCentimes: 500, vatCentimes: 0 },
      ],
    },
  ])('refuses 0% subtotals with $name even when totals balance', ({ vatTotals }) => {
    expect(() => invoiceToUbl({ ...mixedZeroRateCreditNote, vatTotals }))
      .toThrow(expect.objectContaining({ code: 'einvoice_invalid_input' }));
  });

  const singleZeroRateSubtotal = { vatRateBp: 0, htCentimes: 400, vatCentimes: 0 };
  const singleZeroRateCreditNote = {
    ...mixedZeroRateCreditNote,
    htCentimes: 400,
    ttcCentimes: 400,
  };

  it.each([
    { name: 'zero-rated', lineNote: undefined, subtotalNote: undefined, category: 'Z' },
    { name: 'exempt with an inherited reason', lineNote: exemption, subtotalNote: undefined, category: 'E' },
    { name: 'exempt with a supplied reason', lineNote: exemption, subtotalNote: exemption, category: 'E' },
  ])('reconciles a single $name subtotal after a discount', async ({ lineNote, subtotalNote, category }) => {
    const xml = invoiceToUbl({
      ...singleZeroRateCreditNote,
      lines: [{ ...zeroRated, vatExemptionNote: lineNote }],
      documentDiscounts: [{ amountCentimes: 100, vatRateBp: 0, vatExemptionNote: lineNote }],
      vatTotals: [{ ...singleZeroRateSubtotal, vatExemptionNote: subtotalNote }],
    });

    const subtotal = firstTagText(xml, 'cac:TaxSubtotal')!;
    expect(firstTagText(subtotal, 'cbc:ID')).toBe(category);
    expect(firstTagText(subtotal, 'cbc:TaxableAmount')).toBe('4.00');
    expect(firstTagText(subtotal, 'cbc:TaxExemptionReason')).toBe(lineNote ?? null);
    const result = await validateAgainstUbl(xml, 'credit_note');
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('refuses a single exempt subtotal for zero-rated lines and discount', () => {
    expect(() => invoiceToUbl({
      ...singleZeroRateCreditNote,
      lines: [zeroRated],
      documentDiscounts: [{ amountCentimes: 100, vatRateBp: 0 }],
      vatTotals: [{ ...singleZeroRateSubtotal, vatExemptionNote: exemption }],
    })).toThrow(expect.objectContaining({ code: 'einvoice_invalid_input' }));
  });

  it('refuses a zero-rated discount on an exempt-only subtotal', () => {
    expect(() => invoiceToUbl({
      ...singleZeroRateCreditNote,
      lines: [{ ...zeroRated, vatExemptionNote: exemption }],
      documentDiscounts: [{ amountCentimes: 100, vatRateBp: 0 }],
      vatTotals: [singleZeroRateSubtotal],
    })).toThrow(expect.objectContaining({ code: 'einvoice_invalid_input' }));
  });

  it('refuses VAT charged on a separate 0% subtotal even when header totals balance', () => {
    expect(() => invoiceToUbl({
      ...mixedZeroRateCreditNote,
      vatCentimes: 1,
      ttcCentimes: 850,
      vatTotals: [
        { vatRateBp: 0, htCentimes: 349, vatCentimes: 1, vatExemptionNote: exemption },
        { vatRateBp: 0, htCentimes: 500, vatCentimes: 0 },
      ],
    })).toThrow(expect.objectContaining({
      code: 'einvoice_invalid_input',
      message: '0% VAT subtotals must have zero VAT',
    }));
  });

  it('refuses inconsistent allowances and mismatched VAT bases even when header totals balance', () => {
    expect(() => invoiceToUbl({
      ...base,
      lines: [{ ...base.lines[0]!, lineDiscount: discountedLine.lineDiscount }, base.lines[1]!],
    })).toThrow(expect.objectContaining({ code: 'einvoice_invalid_input' }));

    const documentDiscounts = [{ amountCentimes: 100, vatRateBp: 1000 }];
    const adjusted = {
      ...base,
      documentDiscounts,
      htCentimes: 149900,
      ttcCentimes: 174900,
      vatTotals: [{ ...base.vatTotals[0]!, htCentimes: 99900 }, base.vatTotals[1]!],
    };
    expect(() => invoiceToUbl(adjusted))
      .toThrow(expect.objectContaining({ code: 'einvoice_invalid_input' }));
    expect(() => invoiceToUbl({
      ...adjusted, documentDiscounts: [{ amountCentimes: 100, vatRateBp: 1400 }],
    })).toThrow(expect.objectContaining({ code: 'einvoice_invalid_input' }));
  });
});

describe('einvoice helpers', () => {
  it('escapes XML special characters, strips illegal XML 1.0 control chars, and preserves Arabic and French Unicode', () => {
    expect(escapeXml(`A & B <C> "D" 'E'`)).toBe('A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;');
    expect(escapeXml('شركة النور & الشركاء <الدار البيضاء>')).toBe(
      'شركة النور &amp; الشركاء &lt;الدار البيضاء&gt;',
    );
    expect(escapeXml('Éléments déjà vérifiés')).toBe('Éléments déjà vérifiés');
    expect(escapeXml('line1\u0000\u0008\t\nline2')).toBe('line1\t\nline2');
  });

  it('strips lone UTF-16 surrogates in escapeXml without breaking valid surrogate pairs', () => {
    expect(escapeXml('hello \uD800 world')).toBe('hello  world');
    expect(escapeXml('hello \uDC00 world')).toBe('hello  world');
    expect(escapeXml('reversed \uDC00\uD800 pair')).toBe('reversed  pair');
    expect(escapeXml('emoji 😀 & crane 🏗️')).toBe('emoji 😀 &amp; crane 🏗️');
    expect(escapeXml('\uD800\uD83D\uDE00\uDC00')).toBe('😀');
  });

  it('formats integer centimes to exact 2-decimal strings without floats', () => {
    expect(centimesToDecimal(0)).toBe('0.00');
    expect(centimesToDecimal(1)).toBe('0.01');
    expect(centimesToDecimal(5)).toBe('0.05');
    expect(centimesToDecimal(50)).toBe('0.50');
    expect(centimesToDecimal(100)).toBe('1.00');
    expect(centimesToDecimal(150000)).toBe('1500.00');
    expect(centimesToDecimal(175000)).toBe('1750.00');
    expect(centimesToDecimal(99999999999)).toBe('999999999.99');
  });

  it('formats basis points to exact UBL percent strings without floats', () => {
    expect(bpToPercent(0)).toBe('0');
    expect(bpToPercent(700)).toBe('7');
    expect(bpToPercent(1000)).toBe('10');
    expect(bpToPercent(1400)).toBe('14');
    expect(bpToPercent(2000)).toBe('20');
    expect(bpToPercent(550)).toBe('5.5');
    expect(bpToPercent(2025)).toBe('20.25');
  });
});

describe('einvoice UBL 2.1 generation & OASIS XSD validation', () => {
  it('generates valid UBL 2.1 Invoice for the ledger plan Task 4 invoice (1 750,00 MAD)', async () => {
    const input = makeTask4Invoice();
    const xml = invoiceToUbl(input);

    expect(xml).toContain('xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"');
    expect(xml).toContain(`<cbc:ID>${input.displayNumber}</cbc:ID>`);
    expect(xml).toContain(`<cbc:CustomizationID>${DGI_PROFILE.customizationId}</cbc:CustomizationID>`);
    expect(xml).toContain('<cbc:DueDate>2026-04-14</cbc:DueDate>');
    expect(xml).toContain('<cbc:Note>Paiement à 30 jours fin de mois</cbc:Note>');
    // Payment means from allocations: never emitted
    expect(xml).not.toContain('<cac:PaymentMeans');

    assertXmlTotalsMatchCentimes(xml, input);

    const res = await validateAgainstUbl(xml, 'invoice');
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('generates valid UBL 2.1 CreditNote for the half credit note (600,00 MAD) referencing the invoice', async () => {
    const input = makeTask4CreditNote();
    const xml = invoiceToUbl(input);

    expect(xml).toContain('xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"');
    expect(xml).toContain('<cbc:ID>AV-2026-0001</cbc:ID>');
    expect(xml).toContain('<cac:BillingReference>');
    expect(xml).toContain('<cac:InvoiceDocumentReference>');
    expect(xml).toContain('<cbc:ID>FA-2026-0001</cbc:ID>');
    expect(xml).not.toContain('<cac:PaymentMeans');

    assertXmlTotalsMatchCentimes(xml, input);

    const res = await validateAgainstUbl(xml, 'credit_note');
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('escapes customer name with &, < and Arabic letters and validates against XSD', async () => {
    const rawName = 'شركة النور & الشركاء <الدار البيضاء>';
    const input = makeTask4Invoice({
      buyerLegal: {
        ...FAKE_BUYER,
        name: rawName,
        legal_name: rawName,
      },
    });
    const xml = invoiceToUbl(input);

    expect(xml).toContain(escapeXml(rawName));
    expect(xml).not.toContain(rawName);
    const customerBlock = firstTagText(xml, 'cac:AccountingCustomerParty')!;
    expect(unescapeXml(firstTagText(customerBlock, 'cbc:RegistrationName')!)).toBe(rawName);

    const res = await validateAgainstUbl(xml, 'invoice');
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('refuses draft and cancelled invoices with einvoice_not_posted', () => {
    for (const status of ['draft', 'cancelled'] as const) {
      try {
        invoiceToUbl(makeTask4Invoice({ status }));
        expect.unreachable(`Expected einvoice_not_posted for status=${status}`);
      } catch (err) {
        expect(err).toBeInstanceOf(EinvoiceError);
        expect((err as EinvoiceError).code).toBe('einvoice_not_posted');
      }
    }
  });

  it('refuses décompte holdbacks and VAT withheld at source with einvoice_holdback_unsupported', () => {
    try {
      invoiceToUbl(
        makeTask4Invoice({
          holdbacks: [{ kind: 'retenue_garantie', amountCentimes: 15000 }],
        }),
      );
      expect.unreachable('Expected einvoice_holdback_unsupported for holdbacks');
    } catch (err) {
      expect(err).toBeInstanceOf(EinvoiceError);
      expect((err as EinvoiceError).code).toBe('einvoice_holdback_unsupported');
    }

    try {
      invoiceToUbl(makeTask4Invoice({ vatWithheldCentimes: 15000 }));
      expect.unreachable('Expected einvoice_holdback_unsupported for vatWithheldCentimes');
    } catch (err) {
      expect(err).toBeInstanceOf(EinvoiceError);
      expect((err as EinvoiceError).code).toBe('einvoice_holdback_unsupported');
    }
  });

  it('refuses opening balance documents with einvoice_unsupported_kind', () => {
    try {
      invoiceToUbl(makeTask4Invoice({ kind: 'opening' }));
      expect.unreachable('Expected einvoice_unsupported_kind');
    } catch (err) {
      expect(err).toBeInstanceOf(EinvoiceError);
      expect((err as EinvoiceError).code).toBe('einvoice_unsupported_kind');
    }
  });

  it('refuses line HT sum mismatch against invoice HT total with einvoice_invalid_input', () => {
    const base = makeTask4Invoice();
    const tamperedLines = base.lines.map((l, idx) =>
      idx === 0 ? { ...l, htCentimes: l.htCentimes + 1, ttcCentimes: l.ttcCentimes + 1 } : l,
    );
    try {
      invoiceToUbl({ ...base, lines: tamperedLines });
      expect.unreachable('Expected einvoice_invalid_input for line HT sum mismatch');
    } catch (err) {
      expect(err).toBeInstanceOf(EinvoiceError);
      expect((err as EinvoiceError).code).toBe('einvoice_invalid_input');
    }
  });

  it('refuses vatTotals VAT sum mismatch against invoice VAT total with einvoice_invalid_input', () => {
    const base = makeTask4Invoice();
    const tamperedVatTotals = base.vatTotals.map((vt, idx) =>
      idx === 0 ? { ...vt, vatCentimes: vt.vatCentimes + 1 } : vt,
    );
    try {
      invoiceToUbl({ ...base, vatTotals: tamperedVatTotals });
      expect.unreachable('Expected einvoice_invalid_input for vatTotals VAT sum mismatch');
    } catch (err) {
      expect(err).toBeInstanceOf(EinvoiceError);
      expect((err as EinvoiceError).code).toBe('einvoice_invalid_input');
    }
  });

  it('refuses HT + VAT !== TTC mismatch with einvoice_invalid_input', () => {
    const base = makeTask4Invoice();
    try {
      invoiceToUbl({ ...base, ttcCentimes: base.ttcCentimes + 1 });
      expect.unreachable('Expected einvoice_invalid_input for HT + VAT !== TTC');
    } catch (err) {
      expect(err).toBeInstanceOf(EinvoiceError);
      expect((err as EinvoiceError).code).toBe('einvoice_invalid_input');
    }
  });

  it('refuses malformed correctedInvoiceDate instead of silently dropping it (R2-EINV-002)', () => {
    for (const bad of ['not-a-date', '15/03/2026', '2026-02-30', '2026-13-01', '   ']) {
      try {
        invoiceToUbl(makeTask4CreditNote({ correctedInvoiceDate: bad }));
        expect.unreachable(`Expected einvoice_invalid_input for correctedInvoiceDate=${bad}`);
      } catch (err) {
        expect(err).toBeInstanceOf(EinvoiceError);
        expect((err as EinvoiceError).code).toBe('einvoice_invalid_input');
      }
    }
    // Null or omitted correctedInvoiceDate remains allowed
    const xmlNoDate = invoiceToUbl(makeTask4CreditNote({ correctedInvoiceDate: null }));
    expect(xmlNoDate).toContain('<cac:BillingReference>');
    expect(xmlNoDate).not.toContain('<cac:InvoiceDocumentReference>\n      <cbc:ID>FA-2026-0001</cbc:ID>\n      <cbc:IssueDate>');
  });

  it('validates calendar dates strictly on invoiceDate, dueDate, and deliveryDate (R2-EINV-002)', () => {
    for (const badDate of ['2026-02-30', '2026-02-29', '2026-13-01', '2026-00-10', '2026-04-31']) {
      for (const patch of [
        { invoiceDate: badDate },
        { dueDate: badDate },
        { deliveryDate: badDate },
      ]) {
        try {
          invoiceToUbl(makeTask4Invoice(patch));
          expect.unreachable(`Expected einvoice_invalid_input for ${JSON.stringify(patch)}`);
        } catch (err) {
          expect(err).toBeInstanceOf(EinvoiceError);
          expect((err as EinvoiceError).code).toBe('einvoice_invalid_input');
        }
      }
    }
    // Leap day is valid
    const leapXml = invoiceToUbl(makeTask4Invoice({ invoiceDate: '2024-02-29', dueDate: '2024-03-30', deliveryDate: '2024-02-29' }));
    expect(leapXml).toContain('<cbc:IssueDate>2024-02-29</cbc:IssueDate>');
  });

  it('validates currency against ^[A-Z]{3}$ (R2-EINV-002)', () => {
    for (const badCurrency of ['mad', 'MA', 'MADD', '123', 'MA1']) {
      try {
        invoiceToUbl(makeTask4Invoice({ currency: badCurrency }));
        expect.unreachable(`Expected einvoice_invalid_input for currency=${JSON.stringify(badCurrency)}`);
      } catch (err) {
        expect(err).toBeInstanceOf(EinvoiceError);
        expect((err as EinvoiceError).code).toBe('einvoice_invalid_input');
      }
    }
    expect(invoiceToUbl(makeTask4Invoice({ currency: 'EUR' }))).toContain('<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>');
    expect(invoiceToUbl(makeTask4Invoice({ currency: undefined }))).toContain('<cbc:DocumentCurrencyCode>MAD</cbc:DocumentCurrencyCode>');
    // An empty or blank currency falls back to MAD, like an omitted one (the DB column defaults to MAD).
    expect(invoiceToUbl(makeTask4Invoice({ currency: '' }))).toContain('<cbc:DocumentCurrencyCode>MAD</cbc:DocumentCurrencyCode>');
    expect(invoiceToUbl(makeTask4Invoice({ currency: '   ' }))).toContain('<cbc:DocumentCurrencyCode>MAD</cbc:DocumentCurrencyCode>');
  });

  it('refuses empty sellerLegal (missing legal_name and name) with einvoice_invalid_input (R2-EINV-002)', () => {
    for (const badSeller of [{}, { legal_name: '', name: null }, { legal_name: '   ', name: '  ' }]) {
      try {
        invoiceToUbl(makeTask4Invoice({ sellerLegal: badSeller }));
        expect.unreachable(`Expected einvoice_invalid_input for sellerLegal=${JSON.stringify(badSeller)}`);
      } catch (err) {
        expect(err).toBeInstanceOf(EinvoiceError);
        expect((err as EinvoiceError).code).toBe('einvoice_invalid_input');
      }
    }
    // Seller with only `name` set is accepted
    const xmlWithNameOnly = invoiceToUbl(makeTask4Invoice({ sellerLegal: { name: 'Atelier Atlas' } }));
    expect(xmlWithNameOnly).toContain('<cbc:RegistrationName>Atelier Atlas</cbc:RegistrationName>');
  });

  it('escapes DOCTYPE and XML entity text in inputs and still validates against OASIS XSD', async () => {
    const xxePayload = '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>&xxe;';
    const base = makeTask4Invoice();
    const input = makeTask4Invoice({
      paymentTermsText: xxePayload,
      buyerLegal: {
        ...FAKE_BUYER,
        name: xxePayload,
        legal_name: xxePayload,
      },
      lines: base.lines.map((l, idx) => (idx === 0 ? { ...l, description: xxePayload } : l)),
    });
    const xml = invoiceToUbl(input);

    expect(xml).not.toContain('<!DOCTYPE');
    expect(xml).not.toContain('<!ENTITY');
    expect(xml).not.toContain('&xxe;');
    expect(xml).toContain(escapeXml(xxePayload));

    const res = await validateAgainstUbl(xml, 'invoice');
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('copies stored centimes verbatim without recomputing from qty * unitPrice', async () => {
    // Example: stored HT = 333 centimes, stored VAT = 67 centimes (even if unitPrice*qty or round(333*0.20)=67)
    // Intentionally test a 1-centime difference (e.g. décompte running-total VAT = 68 instead of 67).
    const input = makeTask4Invoice({
      displayNumber: 'FA-2026-0099',
      htCentimes: 333,
      vatCentimes: 68,
      ttcCentimes: 401,
      lines: [
        {
          position: 1,
          description: 'Ligne avec TVA figée en base',
          qty: '1.000',
          unitUblCode: 'C62',
          unitPriceCentimes: 333,
          vatRateBp: 2000,
          htCentimes: 333,
          vatCentimes: 68,
          ttcCentimes: 401,
        },
      ],
      vatTotals: [{ vatRateBp: 2000, htCentimes: 333, vatCentimes: 68 }],
    });
    const xml = invoiceToUbl(input);
    assertXmlTotalsMatchCentimes(xml, input);
    const res = await validateAgainstUbl(xml, 'invoice');
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('inherits 0% vatExemptionNote from lines when vatTotals comes directly from invoice_vat_totals', async () => {
    const input = makeTask4Invoice({
      displayNumber: 'FA-2026-0098',
      htCentimes: 50000,
      vatCentimes: 0,
      ttcCentimes: 50000,
      lines: [
        {
          position: 1,
          description: 'Service exonéré',
          qty: '1.000',
          unitUblCode: 'C62',
          unitPriceCentimes: 50000,
          vatRateBp: 0,
          htCentimes: 50000,
          vatCentimes: 0,
          ttcCentimes: 50000,
          vatExemptionNote: 'Exonération art. 91 CGI',
        },
      ],
      // No vatExemptionNote on vatTotals (matches public.invoice_vat_totals view)
      vatTotals: [{ vatRateBp: 0, htCentimes: 50000, vatCentimes: 0 }],
    });
    const xml = invoiceToUbl(input);
    expect(xml).toContain('<cbc:ID>E</cbc:ID>');
    expect(xml).toContain('<cbc:TaxExemptionReason>Exonération art. 91 CGI</cbc:TaxExemptionReason>');
    const res = await validateAgainstUbl(xml, 'invoice');
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('refuses negative monetary centimes on header, lines, and vatTotals (including CreditNote)', () => {
    const assertInvalid = (input: EinvoiceInput, label: string) => {
      try {
        invoiceToUbl(input);
        expect.unreachable(`Expected einvoice_invalid_input for ${label}`);
      } catch (err) {
        expect(err).toBeInstanceOf(EinvoiceError);
        expect((err as EinvoiceError).code).toBe('einvoice_invalid_input');
      }
    };

    // Negative CreditNote (double-negative)
    assertInvalid(
      makeTask4CreditNote({
        htCentimes: -50000,
        vatCentimes: -10000,
        ttcCentimes: -60000,
        lines: [
          {
            position: 1,
            description: 'Retour Ciment',
            qty: '5.000',
            unitUblCode: 'C62',
            unitPriceCentimes: 10000,
            vatRateBp: 2000,
            htCentimes: -50000,
            vatCentimes: -10000,
            ttcCentimes: -60000,
          },
        ],
        vatTotals: [{ vatRateBp: 2000, htCentimes: -50000, vatCentimes: -10000 }],
      }),
      'negative credit note header/lines/vatTotals',
    );

    // Negative line.unitPriceCentimes (BR-27 violation)
    const base = makeTask4Invoice();
    assertInvalid(
      {
        ...base,
        lines: base.lines.map((l, idx) => (idx === 0 ? { ...l, unitPriceCentimes: -100 } : l)),
      },
      'negative line.unitPriceCentimes',
    );

    // Negative line.htCentimes balanced by another line so header sums still match
    assertInvalid(
      makeTask4Invoice({
        htCentimes: 50000,
        vatCentimes: 10000,
        ttcCentimes: 60000,
        lines: [
          {
            position: 1,
            description: 'Article',
            qty: '1.000',
            unitUblCode: 'C62',
            unitPriceCentimes: 100000,
            vatRateBp: 2000,
            htCentimes: 100000,
            vatCentimes: 20000,
            ttcCentimes: 120000,
          },
          {
            position: 2,
            description: 'Remise négative',
            qty: '1.000',
            unitUblCode: 'C62',
            unitPriceCentimes: 50000,
            vatRateBp: 2000,
            htCentimes: -50000,
            vatCentimes: -10000,
            ttcCentimes: -60000,
          },
        ],
        vatTotals: [{ vatRateBp: 2000, htCentimes: 50000, vatCentimes: 10000 }],
      }),
      'negative line.htCentimes',
    );

    // Negative vt.htCentimes / vt.vatCentimes balanced across vatTotals
    assertInvalid(
      makeTask4Invoice({
        htCentimes: 100000,
        vatCentimes: 20000,
        ttcCentimes: 120000,
        lines: [
          {
            position: 1,
            description: 'Article',
            qty: '1.000',
            unitUblCode: 'C62',
            unitPriceCentimes: 100000,
            vatRateBp: 2000,
            htCentimes: 100000,
            vatCentimes: 20000,
            ttcCentimes: 120000,
          },
        ],
        vatTotals: [
          { vatRateBp: 2000, htCentimes: 150000, vatCentimes: 30000 },
          { vatRateBp: 2000, htCentimes: -50000, vatCentimes: -10000 },
        ],
      }),
      'negative vatTotals amounts',
    );
  });

  it('refuses empty vatTotals even when invoice totals are 0', () => {
    const input = makeTask4Invoice({
      displayNumber: 'FA-2026-0097',
      htCentimes: 0,
      vatCentimes: 0,
      ttcCentimes: 0,
      lines: [
        {
          position: 1,
          description: 'Échantillon gratuit',
          qty: '1.000',
          unitUblCode: 'C62',
          unitPriceCentimes: 0,
          vatRateBp: 0,
          htCentimes: 0,
          vatCentimes: 0,
          ttcCentimes: 0,
        },
      ],
      vatTotals: [],
    });
    try {
      invoiceToUbl(input);
      expect.unreachable('Expected einvoice_invalid_input for empty vatTotals');
    } catch (err) {
      expect(err).toBeInstanceOf(EinvoiceError);
      expect((err as EinvoiceError).code).toBe('einvoice_invalid_input');
    }
  });

  it('never emits TaxExemptionReason on standard-rated VAT subtotals (vatRateBp > 0)', async () => {
    const input = makeTask4Invoice({
      displayNumber: 'FA-2026-0096',
      htCentimes: 100000,
      vatCentimes: 20000,
      ttcCentimes: 120000,
      lines: [
        {
          position: 1,
          description: 'Prestation taxable 20%',
          qty: '1.000',
          unitUblCode: 'C62',
          unitPriceCentimes: 100000,
          vatRateBp: 2000,
          htCentimes: 100000,
          vatCentimes: 20000,
          ttcCentimes: 120000,
          vatExemptionNote: 'Note erronée sur taux standard',
        },
      ],
      vatTotals: [
        {
          vatRateBp: 2000,
          htCentimes: 100000,
          vatCentimes: 20000,
          vatExemptionNote: 'Note erronée sur taux standard',
        },
      ],
    });
    const xml = invoiceToUbl(input);
    const taxTotal = firstTagText(xml, 'cac:TaxTotal')!;
    const subtotals = allTagBlocks(taxTotal, 'cac:TaxSubtotal');
    expect(subtotals).toHaveLength(1);
    expect(firstTagText(subtotals[0]!, 'cbc:ID')).toBe('S');
    expect(subtotals[0]!).not.toContain('<cbc:TaxExemptionReason>');

    const res = await validateAgainstUbl(xml, 'invoice');
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('splits mixed 0% lines (E with vatExemptionNote + Z without) into separate E and Z TaxSubtotals and validates XSD', async () => {
    const input = makeTask4Invoice({
      displayNumber: 'FA-2026-0095',
      htCentimes: 250000,
      vatCentimes: 20000,
      ttcCentimes: 270000,
      lines: [
        {
          position: 1,
          description: 'Prestation standard 20%',
          qty: '1.000',
          unitUblCode: 'C62',
          unitPriceCentimes: 100000,
          vatRateBp: 2000,
          htCentimes: 100000,
          vatCentimes: 20000,
          ttcCentimes: 120000,
        },
        {
          position: 2,
          description: 'Exportation exonérée',
          qty: '1.000',
          unitUblCode: 'C62',
          unitPriceCentimes: 90000,
          vatRateBp: 0,
          htCentimes: 90000,
          vatCentimes: 0,
          ttcCentimes: 90000,
          vatExemptionNote: 'Exonération art. 92 CGI (export)',
        },
        {
          position: 3,
          description: 'Fourniture taux zéro sans note',
          qty: '1.000',
          unitUblCode: 'C62',
          unitPriceCentimes: 60000,
          vatRateBp: 0,
          htCentimes: 60000,
          vatCentimes: 0,
          ttcCentimes: 60000,
        },
      ],
      // Single 0% row as returned by public.invoice_vat_totals
      vatTotals: [
        { vatRateBp: 2000, htCentimes: 100000, vatCentimes: 20000 },
        { vatRateBp: 0, htCentimes: 150000, vatCentimes: 0 },
      ],
    });

    const xml = invoiceToUbl(input);

    // Every line's ClassifiedTaxCategory/ID must have a matching TaxSubtotal
    const lineBlocks = allTagBlocks(xml, 'cac:InvoiceLine');
    const lineCats = lineBlocks.map((b) => firstTagText(firstTagText(b, 'cac:ClassifiedTaxCategory')!, 'cbc:ID'));
    expect(lineCats).toEqual(['S', 'E', 'Z']);

    const taxTotal = firstTagText(xml, 'cac:TaxTotal')!;
    const subtotals = allTagBlocks(taxTotal, 'cac:TaxSubtotal');
    expect(subtotals).toHaveLength(3);

    const parsedSubs = subtotals.map((s) => ({
      catId: firstTagText(firstTagText(s, 'cac:TaxCategory')!, 'cbc:ID'),
      ht: decimalToCentimes(firstTagText(s, 'cbc:TaxableAmount')!),
      vat: decimalToCentimes(firstTagText(s, 'cbc:TaxAmount')!),
      pct: firstTagText(s, 'cbc:Percent'),
      reason: firstTagText(s, 'cbc:TaxExemptionReason'),
    }));

    expect(parsedSubs).toEqual([
      { catId: 'S', ht: 100000, vat: 20000, pct: '20', reason: null },
      { catId: 'E', ht: 90000, vat: 0, pct: '0', reason: 'Exonération art. 92 CGI (export)' },
      { catId: 'Z', ht: 60000, vat: 0, pct: '0', reason: null },
    ]);

    const res = await validateAgainstUbl(xml, 'invoice');
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('OASIS XSD validator rejects invalid UBL XML (negative sanity check)', async () => {
    const validXml = invoiceToUbl(makeTask4Invoice());
    // Remove required <cbc:ID> from the root Invoice
    const brokenXml = validXml.replace(/<cbc:ID>FA-2026-0001<\/cbc:ID>/, '');
    const res = await validateAgainstUbl(brokenXml, 'invoice');
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThan(0);
  });

  describe('10+ invoice shapes checked to the centime and validated against OASIS UBL 2.1 XSD', () => {
    const shapes: Array<{ name: string; input: EinvoiceInput }> = [
      {
        name: '1. single rate (20%)',
        input: makeTask4Invoice({
          displayNumber: 'FA-2026-0010',
          htCentimes: 250000,
          vatCentimes: 50000,
          ttcCentimes: 300000,
          lines: [
            {
              position: 1,
              description: 'Prestation de conseil',
              qty: '1.000',
              unitUblCode: 'C62',
              unitPriceCentimes: 250000,
              vatRateBp: 2000,
              htCentimes: 250000,
              vatCentimes: 50000,
              ttcCentimes: 300000,
            },
          ],
          vatTotals: [{ vatRateBp: 2000, htCentimes: 250000, vatCentimes: 50000 }],
        }),
      },
      {
        name: '2. multi rate (20% + 10% Task 4)',
        input: makeTask4Invoice(),
      },
      {
        name: '3. exempt line (0% with exemption note -> category E)',
        input: makeTask4Invoice({
          displayNumber: 'FA-2026-0011',
          htCentimes: 120000,
          vatCentimes: 0,
          ttcCentimes: 120000,
          lines: [
            {
              position: 1,
              description: 'Exportation de marchandises hors Maroc',
              qty: '1.000',
              unitUblCode: 'C62',
              unitPriceCentimes: 120000,
              vatRateBp: 0,
              htCentimes: 120000,
              vatCentimes: 0,
              ttcCentimes: 120000,
              vatExemptionNote: 'Exonération de TVA — art. 92 du CGI (export)',
            },
          ],
          vatTotals: [
            {
              vatRateBp: 0,
              htCentimes: 120000,
              vatCentimes: 0,
              vatExemptionNote: 'Exonération de TVA — art. 92 du CGI (export)',
            },
          ],
        }),
      },
      {
        name: '4. credit note (half of Task 4)',
        input: makeTask4CreditNote(),
      },
      {
        name: '5. zero-rated line (0% without exemption note -> category Z)',
        input: makeTask4Invoice({
          displayNumber: 'FA-2026-0012',
          htCentimes: 85000,
          vatCentimes: 0,
          ttcCentimes: 85000,
          lines: [
            {
              position: 1,
              description: 'Fourniture taux zéro',
              qty: '2.000',
              unitUblCode: 'C62',
              unitPriceCentimes: 42500,
              vatRateBp: 0,
              htCentimes: 85000,
              vatCentimes: 0,
              ttcCentimes: 85000,
            },
          ],
          vatTotals: [{ vatRateBp: 0, htCentimes: 85000, vatCentimes: 0 }],
        }),
      },
      {
        name: '6. long description (500+ chars with quotes, ampersands, newlines)',
        input: makeTask4Invoice({
          displayNumber: 'FA-2026-0013',
          htCentimes: 75000,
          vatCentimes: 15000,
          ttcCentimes: 90000,
          lines: [
            {
              position: 1,
              description:
                `Travaux d'aménagement & finition "Lot 3 <Bâtiment Nord>" — ` +
                'Fourniture et pose complète incluant préparation des supports, enduit, peinture acrylique deux couches, ' +
                'nettoyage de fin de chantier et évacuation des gravats. '.repeat(5),
              qty: '1.000',
              unitUblCode: 'C62',
              unitPriceCentimes: 75000,
              vatRateBp: 2000,
              htCentimes: 75000,
              vatCentimes: 15000,
              ttcCentimes: 90000,
            },
          ],
          vatTotals: [{ vatRateBp: 2000, htCentimes: 75000, vatCentimes: 15000 }],
        }),
      },
      {
        name: '7. many lines (20 lines across 4 Moroccan VAT rates: 20%, 14%, 10%, 7%)',
        input: (() => {
          const rates = [2000, 1400, 1000, 700];
          const lines = Array.from({ length: 20 }, (_, idx) => {
            const rate = rates[idx % rates.length]!;
            const ht = (idx + 1) * 10000;
            const vat = Math.round((ht * rate) / 10000);
            return {
              position: idx + 1,
              description: `Article n° ${idx + 1}`,
              qty: '1.000',
              unitUblCode: 'C62',
              unitPriceCentimes: ht,
              vatRateBp: rate,
              htCentimes: ht,
              vatCentimes: vat,
              ttcCentimes: ht + vat,
            };
          });
          const byRate = new Map<number, { ht: number; vat: number }>();
          for (const l of lines) {
            const cur = byRate.get(l.vatRateBp) ?? { ht: 0, vat: 0 };
            cur.ht += l.htCentimes;
            cur.vat += l.vatCentimes;
            byRate.set(l.vatRateBp, cur);
          }
          const vatTotals = [...byRate.entries()].map(([vatRateBp, v]) => ({
            vatRateBp,
            htCentimes: v.ht,
            vatCentimes: v.vat,
          }));
          const htCentimes = lines.reduce((s, l) => s + l.htCentimes, 0);
          const vatCentimes = lines.reduce((s, l) => s + l.vatCentimes, 0);
          return makeTask4Invoice({
            displayNumber: 'FA-2026-0014',
            htCentimes,
            vatCentimes,
            ttcCentimes: htCentimes + vatCentimes,
            lines,
            vatTotals,
          });
        })(),
      },
      {
        name: '8. foreign-letter names (Arabic + Amazigh/French + XML metachars)',
        input: makeTask4Invoice({
          displayNumber: 'FA-2026-0015',
          sellerLegal: {
            ...FAKE_SELLER,
            legal_name: 'مؤسسة الأطلس & البناء "المغرب"',
            address: 'شارع محمد الخامس <الدار البيضاء>',
          },
          buyerLegal: {
            ...FAKE_BUYER,
            name: `شركة الأمل & الإخوة 'الرباط' <ش.م>`,
            legal_name: `شركة الأمل & الإخوة 'الرباط' <ش.م>`,
          },
        }),
      },
      {
        name: '9. due date and payment terms missing',
        input: makeTask4Invoice({
          displayNumber: 'FA-2026-0016',
          dueDate: null,
          deliveryDate: null,
          paymentTermsText: null,
        }),
      },
      {
        name: '10. fractional quantities, 1-centime precision, null unit code fallback (C62)',
        input: makeTask4Invoice({
          displayNumber: 'FA-2026-0017',
          htCentimes: 334,
          vatCentimes: 67,
          ttcCentimes: 401,
          lines: [
            {
              position: 1,
              description: 'Sable lavé en vrac',
              qty: '0.334',
              unitUblCode: 'KGM',
              unitPriceCentimes: 1000,
              vatRateBp: 2000,
              htCentimes: 333,
              vatCentimes: 67,
              ttcCentimes: 400,
            },
            {
              position: 2,
              description: 'Ajustement symbolique',
              qty: '1.000',
              unitUblCode: null,
              unitPriceCentimes: 1,
              vatRateBp: 0,
              htCentimes: 1,
              vatCentimes: 0,
              ttcCentimes: 1,
            },
          ],
          vatTotals: [
            { vatRateBp: 2000, htCentimes: 333, vatCentimes: 67 },
            { vatRateBp: 0, htCentimes: 1, vatCentimes: 0 },
          ],
        }),
      },
      {
        name: '11. individual (non-company) buyer with no ICE/IF/RC',
        input: makeTask4Invoice({
          displayNumber: 'FA-2026-0018',
          buyerLegal: {
            name: 'Karim Bennani',
            legal_name: 'Karim Bennani',
            address: '12 Rue des Orangers',
            city: 'Fès',
            is_company: false,
            ice: null,
            tax_id: null,
            trade_register: null,
          },
        }),
      },
    ];

    for (const s of shapes) {
      it(`matches stored centimes and validates XSD: ${s.name}`, async () => {
        const xml = invoiceToUbl(s.input);
        assertXmlTotalsMatchCentimes(xml, s.input);
        const res = await validateAgainstUbl(xml, s.input.kind === 'credit_note' ? 'credit_note' : 'invoice');
        expect(res.errors).toEqual([]);
        expect(res.valid).toBe(true);
      });
    }
  });

  it('validates distinct legal motifs and a certified Art. 117 withholding offline', async () => {
    const sample = makeTask4Invoice();
    const base = { ...sample.lines[0]!, qty:'1', vatRateBp:0, htCentimes:100, vatCentimes:0, ttcCentimes:100, unitPriceCentimes:100 };
    const input = { ...sample, htCentimes:300, vatCentimes:20, ttcCentimes:320,
      lines:[{...base,position:1,vatExemptionCode:'CGI-91',vatExemptionNote:'Article 91'},
             {...base,position:2,vatExemptionCode:'CGI-92',vatExemptionNote:'Article 92'},
             {...base,position:3,vatRateBp:2000,vatCentimes:20,ttcCentimes:120}],
      vatTotals:[{vatRateBp:0,htCentimes:200,vatCentimes:0},{vatRateBp:2000,htCentimes:100,vatCentimes:20}],
      rasWithholding:{amountCentimes:15,certificateReference:'AR&117',withheldOn:'2026-09-01'},
    };
    const xml=invoiceToUbl(input);
    expect(xml.match(/<cac:TaxSubtotal>/g)).toHaveLength(3);
    for (const code of ['CGI-91','CGI-92']) expect(xml.split('<cbc:TaxExemptionReasonCode>'+code+'</cbc:TaxExemptionReasonCode>')).toHaveLength(3);
    expect(xml).toContain('AR&amp;117');
    expect(xml).toContain('<cac:WithholdingTaxTotal>');
    expect(xml).toContain('<cbc:PayableAmount currencyID="MAD">3.05</cbc:PayableAmount>');
    expect((await validateAgainstUbl(xml,'invoice')).errors).toEqual([]);
    const {rasWithholding, ...document} = input;
    expect(() => invoiceToUbl({...input, holdbacks: [{kind: 'retenue_source', amountCentimes: 16}]})).toThrow();
    const split = invoiceToUbl({...document, holdbacks: [{kind: 'retenue_source', amountCentimes: 15}],
      vatWithheldCentimes: 15, rasWithholdings: [
      {...rasWithholding, amountCentimes: 7}, {...rasWithholding, certificateReference: 'RAS-2', amountCentimes: 8},
    ]});
    expect(split).toContain('RAS-2');
    expect(split).toContain('AR&amp;117');
    expect(split).toContain('<cbc:PayableAmount currencyID="MAD">3.05</cbc:PayableAmount>');
    expect((await validateAgainstUbl(split,'invoice')).errors).toEqual([]);
    expect(()=>invoiceToUbl({...input,rasWithholding:{...input.rasWithholding,amountCentimes:21}})).toThrow();
  });

  it.each([
    { kind: 'invoice', categorizedTotals: false },
    { kind: 'credit_note', categorizedTotals: false },
    { kind: 'invoice', categorizedTotals: true },
    { kind: 'credit_note', categorizedTotals: true },
  ] as const)('renders mixed explicit VAT treatment on a $kind with categorized totals $categorizedTotals', async ({ kind, categorizedTotals }) => {
    const factory = kind === 'credit_note' ? makeTask4CreditNote : makeTask4Invoice;
    const sample = factory();
    const zero = { ...sample.lines[0]!, qty: '1', vatRateBp: 0, vatCentimes: 0 };
    const outside = { vatRateBp: 0, vatOutOfScope: true, vatExemptionNote: 'Hors champ' };
    // The text alone is ambiguous. The issued boolean is the source of category O.
    const exempt = { vatRateBp: 0, vatOutOfScope: false, vatExemptionNote: 'Hors champ' };
    const input = factory({
      lines: [
        { ...zero, ...outside, unitPriceCentimes: 502, htCentimes: 502, ttcCentimes: 502,
          lineDiscount: { grossUnitPriceCentimes: 509, amountCentimes: 7 } },
        { ...zero, ...exempt, position: 2, unitPriceCentimes: 603, htCentimes: 603, ttcCentimes: 603 },
        { ...zero, position: 3, unitPriceCentimes: 704, htCentimes: 704, ttcCentimes: 704 },
        { ...zero, position: 4, vatRateBp: 2000, unitPriceCentimes: 805, htCentimes: 805, vatCentimes: 161, ttcCentimes: 966 },
      ],
      documentDiscounts: [{ ...outside, amountCentimes: 11 }, { ...exempt, amountCentimes: 12 }],
      vatTotals: [
        ...(categorizedTotals
          ? [
            { ...outside, htCentimes: 491, vatCentimes: 0 },
            { ...exempt, htCentimes: 591, vatCentimes: 0 },
            { vatRateBp: 0, htCentimes: 704, vatCentimes: 0 },
          ]
          : [{ vatRateBp: 0, htCentimes: 1786, vatCentimes: 0 }]),
        { vatRateBp: 2000, htCentimes: 805, vatCentimes: 161 },
      ],
      htCentimes: 2591, vatCentimes: 161, ttcCentimes: 2752,
    });
    const xml = invoiceToUbl(input);
    const categoryId = (block: string) => firstTagText(block, 'cbc:ID');
    const lineTag = kind === 'credit_note' ? 'cac:CreditNoteLine' : 'cac:InvoiceLine';
    const lines = allTagBlocks(xml, lineTag);
    expect(lines.map((line) => categoryId(firstTagText(line, 'cac:ClassifiedTaxCategory')!))).toEqual(['O', 'E', 'Z', 'S']);
    expect(firstTagText(firstTagText(lines[0]!, 'cac:AllowanceCharge')!, 'cbc:Amount')).toBe('0.07');
    const header = xml.slice(0, xml.indexOf('<cac:TaxTotal>'));
    expect(allTagBlocks(header, 'cac:AllowanceCharge').map((allowance) => [
      firstTagText(allowance, 'cbc:Amount'), categoryId(allowance),
    ])).toEqual([['0.11', 'O'], ['0.12', 'E']]);
    expect(allTagBlocks(xml, 'cac:TaxSubtotal').map((subtotal) => [
      categoryId(subtotal), firstTagText(subtotal, 'cbc:TaxableAmount'), firstTagText(subtotal, 'cbc:TaxAmount'),
    ])).toEqual([['O', '4.91', '0.00'], ['E', '5.91', '0.00'], ['Z', '7.04', '0.00'], ['S', '8.05', '1.61']]);
    const total = firstTagText(xml, 'cac:LegalMonetaryTotal')!;
    expect(firstTagText(total, 'cbc:AllowanceTotalAmount')).toBe('0.23');
    expect(firstTagText(total, 'cbc:PayableAmount')).toBe('27.52');
    const result = await validateAgainstUbl(xml, kind);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
    const [outOfScopeLine, ...otherLines] = input.lines;
    expect(() => invoiceToUbl({ ...input, lines: [
      { ...outOfScopeLine!, vatExemptionCode: 'CGI-91' }, ...otherLines,
    ] })).toThrow('cannot claim an exemption code');
    expect(() => invoiceToUbl({ ...input, lines: [
      { ...outOfScopeLine!, vatExemptionNote: ' ' }, ...otherLines,
    ] })).toThrow('requires its factual basis');
    expect(() => invoiceToUbl({ ...input, documentDiscounts: [
      { ...outside, amountCentimes: 11, vatExemptionNote: ' ' }, { ...exempt, amountCentimes: 12 },
    ] })).toThrow('requires its factual basis');
    expect(() => invoiceToUbl({ ...input, vatTotals: [
      { ...outside, vatExemptionCode: 'CGI-92', htCentimes: 1786, vatCentimes: 0 }, input.vatTotals.at(-1)!,
    ] })).toThrow('cannot claim an exemption code');
  });

  it('only the Fastify UBL route registration imports the invoice module', () => {
    const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
    const offenders: string[] = [];

    function walk(dir: string): void {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
          if (full === join(srcRoot, 'einvoice')) continue;
          walk(full);
        } else if (entry.endsWith('.ts')) {
          const text = readFileSync(full, 'utf8');
          if (/from\s+['"][^'"]*einvoice/.test(text) || /import\s+['"][^'"]*einvoice/.test(text)) {
            offenders.push(full);
          }
        }
      }
    }

    walk(srcRoot);
    expect(offenders).toEqual([join(srcRoot, 'server.ts')]);
  });
});
