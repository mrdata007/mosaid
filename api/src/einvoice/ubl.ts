/**
 * Pure TypeScript UBL 2.1 XML generator (Invoice & CreditNote).
 *
 * - Copies stored integer centimes and verifies allowance arithmetic without recomputing VAT.
 * - No XML library at runtime; all text/attribute values pass through `escapeXml`.
 * - Never writes `cac:PaymentMeans` from allocations (only `cbc:DueDate` and stated `cac:PaymentTerms`).
 * - Refuses drafts/cancelled (`einvoice_not_posted`), opening balances (`einvoice_unsupported_kind`),
 *   and décompte holdbacks without a reconciled Art. 117 certificate (`einvoice_holdback_unsupported`).
 */

import { DGI_PROFILE } from './profile.js';
import {
  EinvoiceError,
  type EinvoiceDocumentDiscount,
  type EinvoiceInput,
  type EinvoiceLine,
  type EinvoicePartyLegal,
  type EinvoiceVatTotal,
  type VatRoundingWarning,
} from './types.js';

const NS_INVOICE = 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
const NS_CREDIT_NOTE = 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2';
const NS_CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
const NS_CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const DECIMAL_QTY_RE = /^\d+(?:\.\d+)?$/;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Escape XML 1.0 text and attribute characters.
 * Strips illegal XML 1.0 control characters (keeping TAB 0x09, LF 0x0A, CR 0x0D)
 * and lone UTF-16 surrogates (preserving valid surrogate pairs such as emojis/astral chars).
 */
export function escapeXml(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (m) => (m.length === 2 ? m : ''))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Format integer centimes as an exact 2-decimal string without floating-point arithmetic.
 * Example: `175000` -> `"1750.00"`, `5` -> `"0.05"`.
 */
export function centimesToDecimal(centimes: number): string {
  if (!Number.isSafeInteger(centimes)) {
    throw new EinvoiceError('einvoice_invalid_input', `Expected integer centimes, got ${centimes}`);
  }
  const negative = centimes < 0;
  const abs = Math.abs(centimes);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const fracStr = frac < 10 ? `0${frac}` : String(frac);
  return `${negative ? '-' : ''}${whole}.${fracStr}`;
}

/**
 * Format VAT rate in basis points (integer 0..10000) as a UBL percent string without floats.
 * Example: `2000` -> `"20"`, `550` -> `"5.5"`, `2025` -> `"20.25"`, `0` -> `"0"`.
 */
export function bpToPercent(rateBp: number): string {
  if (!Number.isSafeInteger(rateBp) || rateBp < 0 || rateBp > 10000) {
    throw new EinvoiceError('einvoice_invalid_input', `Invalid VAT rate basis points: ${rateBp}`);
  }
  const whole = Math.floor(rateBp / 100);
  const frac = rateBp % 100;
  if (frac === 0) return String(whole);
  const fracStr = frac < 10 ? `0${frac}` : String(frac);
  return `${whole}.${fracStr.replace(/0+$/, '')}`;
}

function nonEmpty(s: string | null | undefined): string | null {
  if (s === null || s === undefined) return null;
  const trimmed = s.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function tag(indent: string, name: string, value: string, attrs?: Record<string, string>): string {
  const attrStr = attrs
    ? Object.entries(attrs)
        .map(([k, v]) => ` ${k}="${escapeXml(v)}"`)
        .join('')
    : '';
  return `${indent}<${name}${attrStr}>${escapeXml(value)}</${name}>`;
}

type VatCategory = Pick<EinvoiceLine, 'vatRateBp' | 'vatOutOfScope' | 'vatExemptionCode' | 'vatExemptionNote'>;

function taxCategoryId({ vatRateBp, vatOutOfScope, vatExemptionCode, vatExemptionNote }: VatCategory): string {
  if (vatOutOfScope === true) {
    if (vatRateBp !== 0) {
      throw new EinvoiceError('einvoice_invalid_input', 'Out-of-scope VAT must have a zero rate');
    }
    if (nonEmpty(vatExemptionCode)) {
      throw new EinvoiceError('einvoice_invalid_input', 'Out-of-scope VAT cannot claim an exemption code');
    }
    return DGI_PROFILE.taxCategories.outOfScope;
  }
  if (vatRateBp > 0) return DGI_PROFILE.taxCategories.standard;
  return nonEmpty(vatExemptionNote) ? DGI_PROFILE.taxCategories.exempt : DGI_PROFILE.taxCategories.zeroRated;
}

function renderAllowance(
  amountCentimes: number,
  currency: string,
  indent: string,
  tax?: EinvoiceDocumentDiscount,
): string[] {
  const i1 = `${indent}  `;
  const i2 = `${indent}    `;
  const out = [
    `${indent}<cac:AllowanceCharge>`,
    tag(i1, 'cbc:ChargeIndicator', 'false'),
    tag(i1, 'cbc:Amount', centimesToDecimal(amountCentimes), { currencyID: currency }),
  ];
  if (tax) {
    const reason = tax.vatRateBp === 0 ? nonEmpty(tax.vatExemptionNote) : null;
    out.push(
      `${i1}<cac:TaxCategory>`,
      tag(i2, 'cbc:ID', taxCategoryId(tax)),
      tag(i2, 'cbc:Percent', bpToPercent(tax.vatRateBp)),
    );
    if (reason && tax.vatExemptionCode) out.push(tag(i2, 'cbc:TaxExemptionReasonCode', tax.vatExemptionCode));
    if (reason) out.push(tag(i2, 'cbc:TaxExemptionReason', reason));
    out.push(
      `${i2}<cac:TaxScheme>`,
      tag(`${i2}  `, 'cbc:ID', DGI_PROFILE.taxSchemeId),
      `${i2}</cac:TaxScheme>`,
      `${i1}</cac:TaxCategory>`,
    );
  }
  out.push(`${indent}</cac:AllowanceCharge>`);
  return out;
}

const PRICE_4_RE = /^\d+(?:\.\d{1,4})?$/;

/** qty "4.000" -> 4000n (thousandths; numeric(14,3) has at most 3 decimals). */
function qtyMilli(qty: string): bigint {
  const [whole, fraction = ''] = qty.split('.');
  if (fraction.length > 3) throw new EinvoiceError('einvoice_invalid_input', `Invalid line quantity: ${qty}`);
  return BigInt(whole! + fraction.padEnd(3, '0'));
}

/**
 * 0718: a TTC-mode line prints its HT unit price with up to 4 decimals. It must be exactly round(line HT / qty, 4)
 * (half up, as PostgreSQL rounds a positive numeric), so qty x price = the line HT within the price's own rounding;
 * a line allowance is never combined with it.
 */
function validateNetUnitPrice(line: EinvoiceLine, qty: string): void {
  const price = line.netUnitPriceHt;
  if (price === null || price === undefined) return;
  if (line.lineDiscount) throw new EinvoiceError('einvoice_invalid_input', `Line ${line.position} has both a net HT price and a discount`);
  if (!PRICE_4_RE.test(price)) throw new EinvoiceError('einvoice_invalid_input', `Line ${line.position} has an invalid net HT price`);
  const milli = qtyMilli(qty);
  if (milli <= 0n) throw new EinvoiceError('einvoice_invalid_input', `Invalid line quantity: ${qty}`);
  // price in 1/10000 of the currency unit: HT centimes x 100 / qty = HT x 100 x 1000 / qtyMilli
  const n = BigInt(line.htCentimes) * 100_000n;
  const expected = (n * 2n + milli) / (2n * milli);
  const [whole, fraction = ''] = price.split('.');
  if (BigInt(whole! + fraction.padEnd(4, '0')) !== expected) {
    throw new EinvoiceError('einvoice_invalid_input', `Line ${line.position} net HT price does not reconcile to line HT`);
  }
}

function validateLineDiscount(line: EinvoiceLine, qty: string): void {
  const discount = line.lineDiscount;
  if (!discount) return;

  const { amountCentimes, grossUnitPriceCentimes } = discount;
  if (
    !Number.isSafeInteger(amountCentimes) ||
    amountCentimes <= 0 ||
    !Number.isSafeInteger(grossUnitPriceCentimes) ||
    grossUnitPriceCentimes <= 0
  ) {
    throw new EinvoiceError('einvoice_invalid_input', `Line ${line.position} has invalid discount amounts`);
  }

  // Match PostgreSQL rounding for non-negative qty × HT unit price, without a floating-point product.
  const [whole, fraction = ''] = qty.split('.');
  const scale = 10n ** BigInt(fraction.length);
  const gross = (BigInt(whole + fraction) * BigInt(grossUnitPriceCentimes) * 2n + scale) / (2n * scale);
  if (gross - BigInt(amountCentimes) !== BigInt(line.htCentimes)) {
    throw new EinvoiceError('einvoice_invalid_input', `Line ${line.position} discount does not reconcile to line HT`);
  }
}

function taxableBaseKey(tax: VatCategory): string {
  const { vatRateBp, vatExemptionCode, vatExemptionNote } = tax;
  return JSON.stringify([
    vatRateBp,
    taxCategoryId(tax),
    vatRateBp === 0 ? nonEmpty(vatExemptionCode) : null,
    vatRateBp === 0 ? nonEmpty(vatExemptionNote) : null,
  ]);
}

function renderParty(party: EinvoicePartyLegal, indent: string): string[] {
  const i1 = `${indent}  `;
  const i2 = `${indent}    `;
  const i3 = `${indent}      `;
  const out: string[] = [];

  out.push(`${indent}<cac:Party>`);

  // cac:PartyIdentification (ICE, TP, CNSS — [Verify: DGI])
  const ice = nonEmpty(party.ice);
  if (ice) {
    out.push(`${i1}<cac:PartyIdentification>`);
    out.push(tag(i2, 'cbc:ID', ice, { schemeID: DGI_PROFILE.partyIdSchemes.ice }));
    out.push(`${i1}</cac:PartyIdentification>`);
  }
  const tp = nonEmpty(party.professional_tax);
  if (tp) {
    out.push(`${i1}<cac:PartyIdentification>`);
    out.push(tag(i2, 'cbc:ID', tp, { schemeID: DGI_PROFILE.partyIdSchemes.professionalTax }));
    out.push(`${i1}</cac:PartyIdentification>`);
  }
  const cnss = nonEmpty(party.cnss_number);
  if (cnss) {
    out.push(`${i1}<cac:PartyIdentification>`);
    out.push(tag(i2, 'cbc:ID', cnss, { schemeID: DGI_PROFILE.partyIdSchemes.cnss }));
    out.push(`${i1}</cac:PartyIdentification>`);
  }

  // cac:PartyName
  const displayName = nonEmpty(party.name) ?? nonEmpty(party.legal_name);
  if (displayName) {
    out.push(`${i1}<cac:PartyName>`);
    out.push(tag(i2, 'cbc:Name', displayName));
    out.push(`${i1}</cac:PartyName>`);
  }

  // cac:PostalAddress
  const street = nonEmpty(party.address);
  const city = nonEmpty(party.city);
  out.push(`${i1}<cac:PostalAddress>`);
  if (street) out.push(tag(i2, 'cbc:StreetName', street));
  if (city) out.push(tag(i2, 'cbc:CityName', city));
  out.push(`${i2}<cac:Country>`);
  out.push(tag(i3, 'cbc:IdentificationCode', DGI_PROFILE.defaultCountryCode));
  out.push(`${i2}</cac:Country>`);
  out.push(`${i1}</cac:PostalAddress>`);

  // cac:PartyTaxScheme (IF -> CompanyID, [Verify: DGI])
  const taxId = nonEmpty(party.tax_id);
  if (taxId) {
    out.push(`${i1}<cac:PartyTaxScheme>`);
    out.push(tag(i2, 'cbc:CompanyID', taxId));
    out.push(`${i2}<cac:TaxScheme>`);
    out.push(tag(i3, 'cbc:ID', DGI_PROFILE.taxSchemeId));
    out.push(`${i2}</cac:TaxScheme>`);
    out.push(`${i1}</cac:PartyTaxScheme>`);
  }

  // cac:PartyLegalEntity (legal_name, RC, legal_form, [Verify: DGI])
  const regName = nonEmpty(party.legal_name) ?? nonEmpty(party.name);
  const rc = nonEmpty(party.trade_register);
  const legalForm = nonEmpty(party.legal_form);
  if (regName || rc || legalForm) {
    out.push(`${i1}<cac:PartyLegalEntity>`);
    if (regName) out.push(tag(i2, 'cbc:RegistrationName', regName));
    if (rc) {
      out.push(tag(i2, 'cbc:CompanyID', rc, { schemeID: DGI_PROFILE.partyIdSchemes.tradeRegister }));
    }
    if (legalForm) {
      const cap = nonEmpty(party.capital_text);
      out.push(tag(i2, 'cbc:CompanyLegalForm', cap ? `${legalForm} — ${cap}` : legalForm));
    }
    out.push(`${i1}</cac:PartyLegalEntity>`);
  }

  // cac:Contact
  const phone = nonEmpty(party.phone);
  const email = nonEmpty(party.email);
  if (phone || email) {
    out.push(`${i1}<cac:Contact>`);
    if (phone) out.push(tag(i2, 'cbc:Telephone', phone));
    if (email) out.push(tag(i2, 'cbc:ElectronicMail', email));
    out.push(`${i1}</cac:Contact>`);
  }

  out.push(`${indent}</cac:Party>`);
  return out;
}

function renderTaxSubtotals(
  vatTotals: readonly EinvoiceVatTotal[],
  lines: readonly EinvoiceLine[],
  taxableBases: ReadonlyMap<string, number>,
  currency: string,
  indent: string,
): string[] {
  const i1 = `${indent}  `;
  const i2 = `${indent}    `;
  const i3 = `${indent}      `;
  const out: string[] = [];

  const pushSubtotal = (
    htCentimes: number,
    vatCentimes: number,
    vatRateBp: number,
    catId: string,
    exemptionReason: string | null,
    exemptionCode?: string | null,
  ): void => {
    out.push(`${indent}<cac:TaxSubtotal>`);
    out.push(tag(i1, 'cbc:TaxableAmount', centimesToDecimal(htCentimes), { currencyID: currency }));
    out.push(tag(i1, 'cbc:TaxAmount', centimesToDecimal(vatCentimes), { currencyID: currency }));
    out.push(`${i1}<cac:TaxCategory>`);
    out.push(tag(i2, 'cbc:ID', catId));
    out.push(tag(i2, 'cbc:Percent', bpToPercent(vatRateBp)));
    if (vatRateBp === 0 && exemptionReason) {
      if (exemptionCode) out.push(tag(i2, 'cbc:TaxExemptionReasonCode', exemptionCode));
      out.push(tag(i2, 'cbc:TaxExemptionReason', exemptionReason));
    }
    out.push(`${i2}<cac:TaxScheme>`);
    out.push(tag(i3, 'cbc:ID', DGI_PROFILE.taxSchemeId));
    out.push(`${i2}</cac:TaxScheme>`);
    out.push(`${i1}</cac:TaxCategory>`);
    out.push(`${indent}</cac:TaxSubtotal>`);
  };

  const zeroVatTotals = vatTotals.filter((vt) => vt.vatRateBp === 0);
  const zeroLines = lines.filter((line) => line.vatRateBp === 0);

  if (zeroVatTotals.some((vt) => vt.vatCentimes !== 0)) {
    throw new EinvoiceError('einvoice_invalid_input', '0% VAT subtotals must have zero VAT');
  }

  // A single 0% row may come from the per-rate view. Multiple rows declare their categories.
  if (zeroVatTotals.length > 1) {
    const reportedBases = new Map<string, number>();
    for (const vt of zeroVatTotals) {
      const key = taxableBaseKey(vt);
      reportedBases.set(key, (reportedBases.get(key) ?? 0) + vt.htCentimes);
    }
    const expectedKeys = new Set(zeroLines.map((line) => taxableBaseKey(line)));
    if (
      reportedBases.size !== expectedKeys.size ||
      [...expectedKeys].some((key) => reportedBases.get(key) !== taxableBases.get(key))
    ) {
      throw new EinvoiceError('einvoice_invalid_input', '0% taxable amounts do not match the net line bases per VAT category');
    }
  }

  for (const vt of vatTotals) {
    const catId = taxCategoryId(vt);
    if (vt.vatRateBp > 0) {
      pushSubtotal(vt.htCentimes, vt.vatCentimes, vt.vatRateBp, catId, null);
      continue;
    }

    if (zeroVatTotals.length === 1) {
      const groups = new Map(zeroLines.map(line => [
        taxableBaseKey(line), line,
      ]));
      const note = nonEmpty(vt.vatExemptionNote);
      const code = nonEmpty(vt.vatExemptionCode);
      if (vt.vatOutOfScope === true && !zeroLines.some(
        (line) => line.vatOutOfScope === true && (!note || nonEmpty(line.vatExemptionNote) === note),
      )) {
        throw new EinvoiceError('einvoice_invalid_input', 'An out-of-scope VAT subtotal requires matching invoice lines');
      }
      if (vt.vatOutOfScope !== true && (note || code) && !zeroLines.some(
        (line) => line.vatOutOfScope !== true && (!note || nonEmpty(line.vatExemptionNote) === note)
          && (!code || nonEmpty(line.vatExemptionCode) === code),
      )) {
        throw new EinvoiceError('einvoice_invalid_input', 'An exempt VAT subtotal requires exempt invoice lines');
      }
      for (const [key, line] of groups) {
        const reason = nonEmpty(line.vatExemptionNote);
        pushSubtotal(taxableBases.get(key) ?? 0, 0, 0, taxCategoryId(line), reason, line.vatExemptionCode);
      }
      continue;
    }

    const reason = nonEmpty(vt.vatExemptionNote);
    pushSubtotal(vt.htCentimes, vt.vatCentimes, 0, catId, reason, vt.vatExemptionCode);
  }

  return out;
}

function renderLine(
  line: EinvoiceLine,
  isCreditNote: boolean,
  currency: string,
  indent: string,
): string[] {
  const i1 = `${indent}  `;
  const i2 = `${indent}    `;
  const i3 = `${indent}      `;
  const out: string[] = [];

  const lineTag = isCreditNote ? 'cac:CreditNoteLine' : 'cac:InvoiceLine';
  const qtyTag = isCreditNote ? 'cbc:CreditedQuantity' : 'cbc:InvoicedQuantity';
  const unitCode = nonEmpty(line.unitUblCode) ?? DGI_PROFILE.defaultUnitCode;
  const qty = line.qty.trim();
  if (!DECIMAL_QTY_RE.test(qty)) {
    throw new EinvoiceError('einvoice_invalid_input', `Invalid line quantity: ${line.qty}`);
  }
  validateLineDiscount(line, qty);
  validateNetUnitPrice(line, qty);
  const desc = nonEmpty(line.description);
  if (!desc) {
    throw new EinvoiceError('einvoice_invalid_input', `Line ${line.position} has empty description`);
  }

  const catId = taxCategoryId(line);

  out.push(`${indent}<${lineTag}>`);
  out.push(tag(i1, 'cbc:ID', String(line.position)));
  out.push(tag(i1, qtyTag, qty, { unitCode }));
  out.push(tag(i1, 'cbc:LineExtensionAmount', centimesToDecimal(line.htCentimes), { currencyID: currency }));
  if (line.lineDiscount) {
    out.push(...renderAllowance(line.lineDiscount.amountCentimes, currency, i1));
  }
  out.push(`${i1}<cac:Item>`);
  out.push(tag(i2, 'cbc:Description', desc));
  out.push(tag(i2, 'cbc:Name', desc));
  out.push(`${i2}<cac:ClassifiedTaxCategory>`);
  out.push(tag(i3, 'cbc:ID', catId));
  out.push(tag(i3, 'cbc:Percent', bpToPercent(line.vatRateBp)));
  if (line.vatRateBp === 0 && line.vatExemptionCode) out.push(tag(i3, 'cbc:TaxExemptionReasonCode', line.vatExemptionCode));
  if (line.vatRateBp === 0 && line.vatExemptionNote) out.push(tag(i3, 'cbc:TaxExemptionReason', line.vatExemptionNote));
  out.push(`${i3}<cac:TaxScheme>`);
  out.push(tag(`${i3}  `, 'cbc:ID', DGI_PROFILE.taxSchemeId));
  out.push(`${i3}</cac:TaxScheme>`);
  out.push(`${i2}</cac:ClassifiedTaxCategory>`);
  out.push(`${i1}</cac:Item>`);
  out.push(`${i1}<cac:Price>`);
  const unitPrice = line.lineDiscount?.grossUnitPriceCentimes ?? line.unitPriceCentimes;
  // 0718: a TTC-mode line prints its checked HT unit price (4 decimals at most)
  const priceAmount = line.netUnitPriceHt ?? centimesToDecimal(unitPrice);
  out.push(tag(i2, 'cbc:PriceAmount', priceAmount, { currencyID: currency }));
  out.push(`${i1}</cac:Price>`);
  out.push(`${indent}</${lineTag}>`);

  return out;
}

/** Exact half-away-from-zero round(htCentimes * vatRateBp / 10000) without floating-point drift. */
export function roundRateVat(htCentimes: number, vatRateBp: number): number {
  if (!Number.isSafeInteger(htCentimes) || htCentimes < 0) {
    throw new EinvoiceError('einvoice_invalid_input', `Expected non-negative integer centimes, got ${htCentimes}`);
  }
  if (!Number.isSafeInteger(vatRateBp) || vatRateBp < 0 || vatRateBp > 10000) {
    throw new EinvoiceError('einvoice_invalid_input', `Invalid VAT rate basis points: ${vatRateBp}`);
  }
  const n = BigInt(htCentimes) * BigInt(vatRateBp);
  const q = n / 10000n;
  const r = n % 10000n;
  return Number(r * 2n >= 10000n ? q + 1n : q);
}

/**
 * 0735 (EN 16931 BR-CO-17): checks each VAT rate's stored subtotal against round(TaxableAmount x rate).
 * Returns rates whose |TaxAmount - expected| exceeds `maxDiffCentimes`:
 *   - 0 centimes (exact) for HT-mode 'rate' invoices;
 *   - 1 centime for TTC-mode 'rate' documents, 'rate' credit notes, and legacy 'line' warnings.
 */
export function checkVatRounding(input: Pick<EinvoiceInput, 'vatTotals'>, maxDiffCentimes = 1): VatRoundingWarning[] {
  const byRate = new Map<number, { ht: number; vat: number }>();
  for (const vt of input.vatTotals) {
    const cur = byRate.get(vt.vatRateBp) ?? { ht: 0, vat: 0 };
    cur.ht += vt.htCentimes;
    cur.vat += vt.vatCentimes;
    byRate.set(vt.vatRateBp, cur);
  }
  const warnings: VatRoundingWarning[] = [];
  for (const [vatRateBp, { ht, vat }] of [...byRate.entries()].sort((a, b) => a[0] - b[0])) {
    const expected = roundRateVat(ht, vatRateBp);
    const diff = vat - expected;
    if (Math.abs(diff) > maxDiffCentimes) {
      warnings.push({
        vatRateBp,
        taxableCentimes: ht,
        vatCentimes: vat,
        expectedVatCentimes: expected,
        diffCentimes: diff,
      });
    }
  }
  return warnings;
}

/**
 * Convert a posted Mosaid invoice or credit note into a UBL 2.1 XML document string.
 */
export function invoiceToUbl(input: EinvoiceInput): string {
  // 1. Refuse non-posted documents (draft / cancelled).
  if (input.status !== 'posted') {
    throw new EinvoiceError('einvoice_not_posted', `Cannot generate UBL for status "${input.status}"`);
  }

  // 2. Refuse unsupported kinds (e.g. opening balance).
  if (input.kind !== 'invoice' && input.kind !== 'credit_note') {
    throw new EinvoiceError('einvoice_unsupported_kind', `Unsupported invoice kind "${input.kind}"`);
  }

  // 3. 1568: deposit invoices and deduction lines have no verified UBL mapping yet (lead decision 2026-12-17).
  if (input.isDeposit || input.lines.some((l) => l.deductsInvoiceId)) {
    throw new EinvoiceError('einvoice_deposit_unsupported', 'Deposit invoices and deposit deductions cannot be sent as e-invoices yet');
  }

  const certificates = input.rasWithholdings ?? (input.rasWithholding ? [input.rasWithholding] : []);
  if (input.rasWithholding && input.rasWithholdings) {
    throw new EinvoiceError('einvoice_invalid_input', 'Conflicting Art. 117 certificate inputs');
  }
  const holdbacks = input.holdbacks ?? [];
  if (input.hasUnmappedHoldback || holdbacks.some((h) => h.kind !== 'retenue_source')
    || ((holdbacks.length || input.vatWithheldCentimes) && !certificates.length)) {
    throw new EinvoiceError('einvoice_holdback_unsupported', 'The deduction requires reconciled withholding evidence');
  }
  let withheld = 0;
  for (const certificate of certificates) {
    if (input.kind !== 'invoice' || !nonEmpty(certificate.certificateReference) || !isValidIsoDate(certificate.withheldOn)
      || !Number.isSafeInteger(certificate.amountCentimes) || certificate.amountCentimes <= 0) {
      throw new EinvoiceError('einvoice_invalid_input', 'Invalid Art. 117 VAT withholding certificate');
    }
    withheld += certificate.amountCentimes;
  }
  if (holdbacks.length && (holdbacks.some((h) => !Number.isSafeInteger(h.amountCentimes) || h.amountCentimes <= 0)
    || holdbacks.reduce((sum, h) => sum + h.amountCentimes, 0) !== withheld)) {
    throw new EinvoiceError('einvoice_invalid_input', 'Contractual retained VAT differs from the certified installments');
  }
  if (!Number.isSafeInteger(withheld) || withheld > input.vatCentimes ||
      (input.vatWithheldCentimes != null && input.vatWithheldCentimes !== withheld)) {
    throw new EinvoiceError('einvoice_invalid_input', 'Art. 117 certificate total does not reconcile');
  }

  // 4. Validate required stored fields.
  const docId =
    nonEmpty(input.displayNumber) ??
    (input.year !== null && input.number !== null ? `${input.year}-${input.number}` : null);
  if (!docId) {
    throw new EinvoiceError('einvoice_invalid_input', 'Posted document must have a displayNumber or year/number');
  }
  if (!input.invoiceDate || !isValidIsoDate(input.invoiceDate)) {
    throw new EinvoiceError('einvoice_invalid_input', 'Posted document must have a valid YYYY-MM-DD invoiceDate');
  }
  if (input.dueDate && !isValidIsoDate(input.dueDate)) {
    throw new EinvoiceError('einvoice_invalid_input', `Invalid dueDate: ${input.dueDate}`);
  }
  if (input.deliveryDate && !isValidIsoDate(input.deliveryDate)) {
    throw new EinvoiceError('einvoice_invalid_input', `Invalid deliveryDate: ${input.deliveryDate}`);
  }
  if (
    input.correctedInvoiceDate !== null &&
    input.correctedInvoiceDate !== undefined &&
    input.correctedInvoiceDate !== ''
  ) {
    if (!isValidIsoDate(input.correctedInvoiceDate)) {
      throw new EinvoiceError('einvoice_invalid_input', `Invalid correctedInvoiceDate: ${input.correctedInvoiceDate}`);
    }
  }
  if (!input.sellerLegal || !input.buyerLegal) {
    throw new EinvoiceError('einvoice_invalid_input', 'Posted document must have frozen sellerLegal and buyerLegal');
  }
  if (!nonEmpty(input.sellerLegal.legal_name) && !nonEmpty(input.sellerLegal.name)) {
    throw new EinvoiceError('einvoice_invalid_input', 'Posted document sellerLegal must include legal_name or name');
  }
  if (input.lines.length === 0) {
    throw new EinvoiceError('einvoice_invalid_input', 'Posted document must have at least one line');
  }
  if (input.vatTotals.length === 0) {
    throw new EinvoiceError('einvoice_invalid_input', 'Posted document must have at least one VAT subtotal');
  }

  if ([...input.lines, ...(input.documentDiscounts ?? [])].some(tax => tax.vatOutOfScope && !nonEmpty(tax.vatExemptionNote))) {
    throw new EinvoiceError('einvoice_invalid_input', 'Out-of-scope VAT requires its factual basis');
  }

  const isCreditNote = input.kind === 'credit_note';
  if (isCreditNote && !nonEmpty(input.correctedInvoiceDisplayNumber)) {
    throw new EinvoiceError(
      'einvoice_invalid_input',
      'Credit note must carry correctedInvoiceDisplayNumber referencing the original invoice',
    );
  }

  // 5. Verify stored integer totals are non-negative and match (never recompute; refuse inconsistent stored figures).
  if (
    !Number.isSafeInteger(input.htCentimes) ||
    !Number.isSafeInteger(input.vatCentimes) ||
    !Number.isSafeInteger(input.ttcCentimes) ||
    input.htCentimes < 0 ||
    input.vatCentimes < 0 ||
    input.ttcCentimes < 0
  ) {
    throw new EinvoiceError('einvoice_invalid_input', 'Invoice totals must be non-negative integer centimes');
  }
  if (input.htCentimes + input.vatCentimes !== input.ttcCentimes) {
    throw new EinvoiceError(
      'einvoice_invalid_input',
      `Totals mismatch: ht (${input.htCentimes}) + vat (${input.vatCentimes}) !== ttc (${input.ttcCentimes})`,
    );
  }
  let lineHtSum = 0;
  const taxableBases = new Map<string, number>();
  const taxableByRate = new Map<number, number>();
  for (const line of input.lines) {
    if (!Number.isSafeInteger(line.htCentimes) || line.htCentimes < 0) {
      throw new EinvoiceError(
        'einvoice_invalid_input',
        `Line ${line.position} htCentimes must be a non-negative integer`,
      );
    }
    if (!Number.isSafeInteger(line.unitPriceCentimes) || line.unitPriceCentimes < 0) {
      throw new EinvoiceError(
        'einvoice_invalid_input',
        `Line ${line.position} unitPriceCentimes must be a non-negative integer`,
      );
    }
    lineHtSum += line.htCentimes;
    const rate = line.vatRateBp;
    const key = taxableBaseKey(line);
    taxableBases.set(key, (taxableBases.get(key) ?? 0) + line.htCentimes);
    taxableByRate.set(rate, (taxableByRate.get(rate) ?? 0) + line.htCentimes);
  }
  const documentDiscounts = input.documentDiscounts ?? [];
  let documentDiscountTotal = 0;
  for (const discount of documentDiscounts) {
    const { amountCentimes, vatRateBp } = discount;
    const key = taxableBaseKey(discount);
    const base = taxableBases.get(key) ?? 0;
    if (!Number.isSafeInteger(amountCentimes) || amountCentimes <= 0 || amountCentimes > base) {
      throw new EinvoiceError('einvoice_invalid_input', 'Document discount must be positive and within its VAT base');
    }
    taxableBases.set(key, base - amountCentimes);
    taxableByRate.set(vatRateBp, taxableByRate.get(vatRateBp)! - amountCentimes);
    documentDiscountTotal += amountCentimes;
  }
  if (!Number.isSafeInteger(lineHtSum) || lineHtSum - documentDiscountTotal !== input.htCentimes) {
    throw new EinvoiceError(
      'einvoice_invalid_input',
      'Line HT sum less document discounts does not equal invoice HT',
    );
  }
  let vatSubHtSum = 0;
  let vatSubVatSum = 0;
  const reportedBases = new Map<number, number>();
  for (const vt of input.vatTotals) {
    if (
      !Number.isSafeInteger(vt.htCentimes) ||
      !Number.isSafeInteger(vt.vatCentimes) ||
      vt.htCentimes < 0 ||
      vt.vatCentimes < 0
    ) {
      throw new EinvoiceError('einvoice_invalid_input', 'vatTotals amounts must be non-negative integer centimes');
    }
    reportedBases.set(vt.vatRateBp, (reportedBases.get(vt.vatRateBp) ?? 0) + vt.htCentimes);
    vatSubHtSum += vt.htCentimes;
    vatSubVatSum += vt.vatCentimes;
  }
  if (vatSubVatSum !== input.vatCentimes) {
    throw new EinvoiceError(
      'einvoice_invalid_input',
      `vatTotals VAT sum (${vatSubVatSum}) does not equal invoice VAT (${input.vatCentimes})`,
    );
  }
  if (vatSubHtSum !== input.htCentimes) {
    throw new EinvoiceError(
      'einvoice_invalid_input',
      `vatTotals HT sum (${vatSubHtSum}) does not equal invoice HT (${input.htCentimes})`,
    );
  }

  if (
    reportedBases.size !== taxableByRate.size ||
    [...taxableByRate].some(([rate, amount]) => reportedBases.get(rate) !== amount)
  ) {
    throw new EinvoiceError('einvoice_invalid_input', 'VAT taxable amounts do not match the net line bases per rate');
  }

  // 0735 (BR-CO-17): HT-mode 'rate' invoices must match round(TaxableAmount x rate) exactly (0 centime);
  // TTC-mode 'rate' documents and 'rate' credit notes allow at most 1 centime.
  if (input.vatRounding === 'rate') {
    const maxDiff = input.kind === 'invoice' && !input.pricesIncludeVat ? 0 : 1;
    if (checkVatRounding(input, maxDiff).length > 0) {
      throw new EinvoiceError(
        'einvoice_invalid_input',
        maxDiff === 0
          ? 'VAT subtotal does not match exact per-rate rounding (BR-CO-17)'
          : 'VAT subtotal differs by more than 1 centime from per-rate rounding (BR-CO-17)',
      );
    }
  }

  const currency =
    input.currency === undefined || input.currency === null || input.currency.trim() === ''
      ? DGI_PROFILE.defaultCurrencyCode
      : input.currency.trim();
  if (!CURRENCY_RE.test(currency)) {
    throw new EinvoiceError('einvoice_invalid_input', `Invalid ISO 4217 currency code: ${input.currency}`);
  }
  const rootTag = isCreditNote ? 'CreditNote' : 'Invoice';
  const rootNs = isCreditNote ? NS_CREDIT_NOTE : NS_INVOICE;

  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push(`<${rootTag} xmlns="${rootNs}" xmlns:cac="${NS_CAC}" xmlns:cbc="${NS_CBC}">`);

  // Header metadata (exact UBL 2.1 XSD sequence)
  out.push(tag('  ', 'cbc:UBLVersionID', DGI_PROFILE.ublVersionId));
  out.push(tag('  ', 'cbc:CustomizationID', DGI_PROFILE.customizationId));
  out.push(tag('  ', 'cbc:ProfileID', DGI_PROFILE.profileId));
  out.push(tag('  ', 'cbc:ID', docId));
  out.push(tag('  ', 'cbc:IssueDate', input.invoiceDate));

  if (isCreditNote) {
    out.push(tag('  ', 'cbc:CreditNoteTypeCode', DGI_PROFILE.documentTypeCodes.creditNote));
  } else {
    if (input.dueDate) {
      out.push(tag('  ', 'cbc:DueDate', input.dueDate));
    }
    out.push(tag('  ', 'cbc:InvoiceTypeCode', DGI_PROFILE.documentTypeCodes.invoice));
  }

  for (const ras of certificates) out.push(tag('  ', 'cbc:Note', `Art. 117 CGI – RAS TVA – ${ras.certificateReference} (${ras.withheldOn})`));
  out.push(tag('  ', 'cbc:DocumentCurrencyCode', currency));
  out.push(tag('  ', 'cbc:LineCountNumeric', String(input.lines.length)));

  // Credit note reference to original invoice
  if (isCreditNote) {
    const origNumber = nonEmpty(input.correctedInvoiceDisplayNumber)!;
    out.push('  <cac:BillingReference>');
    out.push('    <cac:InvoiceDocumentReference>');
    out.push(tag('      ', 'cbc:ID', origNumber));
    if (input.correctedInvoiceDate) {
      out.push(tag('      ', 'cbc:IssueDate', input.correctedInvoiceDate));
    }
    out.push('    </cac:InvoiceDocumentReference>');
    out.push('  </cac:BillingReference>');
  }

  // Seller & Buyer parties
  out.push('  <cac:AccountingSupplierParty>');
  out.push(...renderParty(input.sellerLegal, '    '));
  out.push('  </cac:AccountingSupplierParty>');

  out.push('  <cac:AccountingCustomerParty>');
  out.push(...renderParty(input.buyerLegal, '    '));
  out.push('  </cac:AccountingCustomerParty>');

  // Optional delivery date
  if (input.deliveryDate) {
    out.push('  <cac:Delivery>');
    out.push(tag('    ', 'cbc:ActualDeliveryDate', input.deliveryDate));
    out.push('  </cac:Delivery>');
  }

  // Stated payment terms only (never PaymentMeans from allocations)
  const paymentTerms = nonEmpty(input.paymentTermsText);
  if (paymentTerms) {
    out.push('  <cac:PaymentTerms>');
    out.push(tag('    ', 'cbc:Note', paymentTerms));
    out.push('  </cac:PaymentTerms>');
  }

  for (const discount of documentDiscounts) {
    out.push(...renderAllowance(discount.amountCentimes, currency, '  ', discount));
  }

  // TaxTotal with per-rate TaxSubtotal (copied from stored vatCentimes and vatTotals)
  out.push('  <cac:TaxTotal>');
  out.push(tag('    ', 'cbc:TaxAmount', centimesToDecimal(input.vatCentimes), { currencyID: currency }));
  out.push(...renderTaxSubtotals(input.vatTotals, input.lines, taxableBases, currency, '    '));
  out.push('  </cac:TaxTotal>');

  if (withheld > 0) {
    out.push('  <cac:WithholdingTaxTotal>');
    out.push(tag('    ', 'cbc:TaxAmount', centimesToDecimal(withheld), { currencyID: currency }));
    out.push('  </cac:WithholdingTaxTotal>');
  }

  // LegalMonetaryTotal (copied from stored htCentimes and ttcCentimes)
  const htDec = centimesToDecimal(input.htCentimes);
  const ttcDec = centimesToDecimal(input.ttcCentimes);
  out.push('  <cac:LegalMonetaryTotal>');
  out.push(tag('    ', 'cbc:LineExtensionAmount', centimesToDecimal(lineHtSum), { currencyID: currency }));
  out.push(tag('    ', 'cbc:TaxExclusiveAmount', htDec, { currencyID: currency }));
  out.push(tag('    ', 'cbc:TaxInclusiveAmount', ttcDec, { currencyID: currency }));
  if (documentDiscountTotal > 0) {
    out.push(tag('    ', 'cbc:AllowanceTotalAmount', centimesToDecimal(documentDiscountTotal), { currencyID: currency }));
  }
  out.push(tag('    ', 'cbc:PayableAmount', centimesToDecimal(input.ttcCentimes - withheld), { currencyID: currency }));
  out.push('  </cac:LegalMonetaryTotal>');

  // Lines
  for (const line of input.lines) {
    out.push(...renderLine(line, isCreditNote, currency, '  '));
  }

  out.push(`</${rootTag}>`);
  return out.join('\n') + '\n';
}
