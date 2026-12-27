// Odoo 18 exports read as Odoo meant them (fix/odoo18-import). Pure: header -> field mapping (suggestMapping,
// the same one the screen uses) and parseRow of the real targets over small Odoo-18-like rows, French and
// English headers. No database. Invented partners and amounts only.
//   - items: type 'consu' + is_storable, weight in kg, l10n_ma VAT labels, lot tracking enum
//   - partners: ICE in company_registry / vat / « Registre de commerce », "MA" prefix, RC kept apart
//   - opening invoices (MONEY): currency, posted, credit notes, signed residual, in_payment
//   - every new code has a French and an Arabic sentence, Western digits only
import {
  CUSTOMER_OPEN_ITEMS_IMPORT_META,
  CUSTOMERS_IMPORT_META,
  fold,
  importMessage,
  ITEMS_IMPORT_META,
  stripMaPrefix,
  SUPPLIER_OPEN_ITEMS_IMPORT_META,
  type ImportCell,
  type ImportTargetMeta,
} from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { fileNotes } from '../src/imports/engine.js';
import { checkMapping, suggestMapping } from '../src/imports/jobs.js';
import { customersTarget } from '../src/imports/targets/customers.js';
import { itemsTarget, parseVatBp, type ItemsLookups } from '../src/imports/targets/items.js';
import { customerOpenItemsTarget, supplierOpenItemsTarget, type OpenItemLookups } from '../src/imports/targets/open-items.js';
import type { FieldCells, ParsedLine } from '../src/imports/targets/types.js';

/** The rows of an export as the engine hands them to parseRow: columns mapped by the screen's own header matching. */
function cellsOf(meta: ImportTargetMeta, headers: string[], rows: ImportCell[][]): FieldCells[] {
  const { suggested } = suggestMapping(meta, headers);
  return rows.map((r) => Object.fromEntries(Object.entries(suggested).map(([key, col]) => [key, r[col] ?? null])));
}
const mapped = (meta: ImportTargetMeta, headers: string[]) => suggestMapping(meta, headers).suggested;

function issues(r: ParsedLine<unknown>): { code: string; params?: Record<string, unknown> }[] {
  return r.ok ? [] : (r.issues as { code: string; params?: Record<string, unknown> }[]);
}
const codes = (r: ParsedLine<unknown>): string[] => issues(r).map((i) => i.code);
const warnCodes = (r: ParsedLine<unknown>): string[] => (r.ok ? (r.warnings ?? []).map((w) => w.code) : []);

// ---------------------------------------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------------------------------------
const PIECE = '00000000-0000-4000-8000-000000000001';
const itemLookups = (): ItemsLookups => ({
  units: new Map([['unite(s)', [{ id: PIECE, code: 'Unité(s)' }]], ['kg', [{ id: PIECE, code: 'kg' }]]]),
  byCode: new Map(),
  byFoldCode: new Map(),
  byName: new Map(),
  rates: new Map([[2000, true], [1400, true], [1000, true], [700, true]]),
});
const parseItems = (cells: FieldCells, options: { goodsType?: 'stockable' | 'consumable'; createMissingUnits?: boolean } = {}) =>
  itemsTarget.parseRow(cells, itemLookups(), options);
const itemRecord = (r: ParsedLine<unknown>) => (r.ok ? (r.record as { itemType: string | null; weightGrams: number | null; tracksBatches: boolean | null; vatRateBp: number | null }) : null);

// Odoo 18 French export (labels) and technical export (field names)
const FR_ITEM_HEAD = ['Nom', 'Référence interne', 'Unité de mesure', 'Type de produit', "Suivi de l'inventaire", 'Poids', 'Prix de vente', 'Taxes à la vente', 'Suivi'];
const TECH_ITEM_HEAD = ['name', 'default_code', 'uom_id', 'type', 'is_storable', 'weight', 'list_price', 'taxes_id', 'tracking'];
const EN_ITEM_HEAD = ['Name', 'Internal Reference', 'Unit of Measure', 'Product Type', 'Track Inventory', 'Weight', 'Sales Price', 'Customer Taxes', 'Tracking'];

describe('items: Odoo 18 type consu + is_storable', () => {
  it('maps the French, technical and English headers to the same fields', () => {
    for (const head of [FR_ITEM_HEAD, TECH_ITEM_HEAD, EN_ITEM_HEAD]) {
      expect(Object.keys(mapped(ITEMS_IMPORT_META, head)).sort()).toEqual(['code', 'isStorable', 'itemType', 'name', 'salePrice', 'tracksBatches', 'unit', 'vatRate', 'weightKg']);
    }
  });

  it('Biens + Suivi de l\'inventaire = stockable; Biens + not tracked = consumable (FR labels)', () => {
    const [yes, no, asBool] = cellsOf(ITEMS_IMPORT_META, FR_ITEM_HEAD, [
      ['Ciment CPJ 35', 'CIM-35', 'Unité(s)', 'Biens', 'Vrai', 2, '78,50', '20% 80', 'Aucun suivi'],
      ['Sac vide', 'SAC-1', 'Unité(s)', 'Biens', 'Faux', 0.5, '2,00', '20% 80', 'Aucun suivi'],
      ['Brique', 'BRI-1', 'Unité(s)', 'Biens', true, 1, '3,00', '20% 80', 'Aucun suivi'],
    ]) as [FieldCells, FieldCells, FieldCells];
    expect(itemRecord(parseItems(yes!))?.itemType).toBe('stockable');
    expect(itemRecord(parseItems(no!))?.itemType).toBe('consumable');
    expect(itemRecord(parseItems(asBool!))?.itemType).toBe('stockable');
  });

  it('technical export: type consu + is_storable True / False; English labels Goods + Yes / No', () => {
    const tech = cellsOf(ITEMS_IMPORT_META, TECH_ITEM_HEAD, [
      ['Colle', 'COL-1', 'Unité(s)', 'consu', 'True', 1, '12,00', '20% 80', 'none'],
      ['Ruban', 'RUB-1', 'Unité(s)', 'consu', 'False', 1, '5,00', '20% 80', 'none'],
    ]);
    expect(tech.map((c) => itemRecord(parseItems(c))?.itemType)).toEqual(['stockable', 'consumable']);
    const en = cellsOf(ITEMS_IMPORT_META, EN_ITEM_HEAD, [
      ['Glue', 'GLU-1', 'Unité(s)', 'Goods', 'Yes', 1, '12,00', '20% 80', 'By Lots'],
      ['Tape', 'TAP-1', 'Unité(s)', 'Goods', 'No', 1, '5,00', '20% 80', 'By Lots'],
    ]);
    expect(en.map((c) => itemRecord(parseItems(c))?.itemType)).toEqual(['stockable', 'consumable']);
  });

  it('Biens with NO is_storable column is never guessed: refused with goods_type_unknown', () => {
    const [row] = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Type de produit'], [['Ciment', 'Unité(s)', 'Biens']]);
    const r = parseItems(row!);
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(['goods_type_unknown']);
    expect(importMessage('goods_type_unknown', issues(r)[0]!.params as never)).toContain("Suivi de l'inventaire");
  });

  it('Biens with the column present but a blank cell is not guessed either', () => {
    const [row] = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Type de produit', "Suivi de l'inventaire"], [['Ciment', 'Unité(s)', 'consu', null]]);
    expect(codes(parseItems(row!))).toEqual(['goods_type_unknown']);
  });

  it('the screen option « Type des biens » decides when the column is missing; the column still wins over it', () => {
    const [bare] = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Type de produit'], [['Ciment', 'Unité(s)', 'Biens']]);
    expect(itemRecord(parseItems(bare!, { goodsType: 'stockable' }))?.itemType).toBe('stockable');
    expect(itemRecord(parseItems(bare!, { goodsType: 'consumable' }))?.itemType).toBe('consumable');
    const [withCol] = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Type de produit', 'is_storable'], [['Ciment', 'Unité(s)', 'consu', 'False']]);
    expect(itemRecord(parseItems(withCol!, { goodsType: 'stockable' }))?.itemType).toBe('consumable');
  });

  it('other types do not need the column: Service, Consommable, Produit stockable; an unreadable flag is refused', () => {
    const rows = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Type de produit'], [
      ['Pose', 'Unité(s)', 'Service'],
      ['Gants', 'Unité(s)', 'Consommable'],
      ['Sable', 'Unité(s)', 'Produit stockable'],
      ['Combo X', 'Unité(s)', 'Combo'],
    ]);
    expect(rows.map((c) => itemRecord(parseItems(c))?.itemType ?? codes(parseItems(c))[0])).toEqual(['service', 'consumable', 'stockable', 'unknown_product_type']);
    const [bad] = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Type de produit', 'is_storable'], [['X', 'Unité(s)', 'Biens', 'peut-être']]);
    expect(codes(parseItems(bad!))).toEqual(['invalid_value']);
  });
});

describe('items: weight is kg unless the header says grams', () => {
  const head = (weightHeader: string) => ['Nom', 'Unité de mesure', weightHeader];
  const weight = (weightHeader: string, v: ImportCell) => {
    const [row] = cellsOf(ITEMS_IMPORT_META, head(weightHeader), [['Pièce', 'Unité(s)', v]]);
    const r = parseItems(row!);
    return r.ok ? itemRecord(r)!.weightGrams : codes(r)[0];
  };

  it('Poids / Weight / weight: kilograms (decimal) -> integer grams', () => {
    expect(weight('Poids', 0.5)).toBe(500);
    expect(weight('Poids', 2)).toBe(2000);
    expect(weight('Poids', '1,25')).toBe(1250);
    expect(weight('Poids', '0.5')).toBe(500);
    expect(weight('Weight', 2)).toBe(2000);
    expect(weight('weight', 0.30000000000000004)).toBe(300);
    expect(weight('Poids', '1 250,5')).toBe(1_250_500);
  });

  it('Poids (g) / Poids en grammes: stays grams, integer only', () => {
    expect(weight('Poids (g)', 500)).toBe(500);
    expect(weight('Poids en grammes', '2 000')).toBe(2000);
    expect(weight('Poids (g)', '1,5')).toBe('invalid_value');
  });

  it('a negative or over-precise kg weight is refused, never rounded into something else', () => {
    expect(weight('Poids', '-1')).toBe('invalid_value');
    expect(weight('Poids', '0,0005')).toBe('invalid_value');
    expect(weight('Poids', 'lourd')).toBe('invalid_value');
  });

  it('both columns in one file: the grams column wins, the kg column is the fallback', () => {
    const [row] = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Poids', 'Poids (g)'], [['A', 'Unité(s)', 3, 450]]);
    expect(itemRecord(parseItems(row!))?.weightGrams).toBe(450);
    const [row2] = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Poids', 'Poids (g)'], [['A', 'Unité(s)', 3, null]]);
    expect(itemRecord(parseItems(row2!))?.weightGrams).toBe(3000);
  });
});

describe('items: l10n_ma VAT labels', () => {
  it('takes the rate before the % ("20% 80", "14% 88", "10% 89", "7% …")', () => {
    expect([parseVatBp('20% 80'), parseVatBp('20% 81'), parseVatBp('14% 88'), parseVatBp('10% 89'), parseVatBp('7% 83'), parseVatBp('0% 90')]).toEqual([2000, 2000, 1400, 1000, 700, 0]);
    expect([parseVatBp('TVA 20%'), parseVatBp('٢٠% ٨٠'), parseVatBp('5,5% 12')]).toEqual([2000, 2000, 550]);
  });

  it('keeps the old readings and still refuses what is not one rate', () => {
    expect([parseVatBp('20'), parseVatBp('20 %'), parseVatBp('20,0'), parseVatBp(0.2), parseVatBp('vingt'), parseVatBp('% 80')]).toEqual([2000, 2000, 2000, 2000, null, null]);
    // two taxes in one cell are no single rate
    expect(parseVatBp('20% 80, 10% 89')).toBeNull();
    expect(parseVatBp('150% 1')).toBeNull();
  });

  it('taxes_id / Taxes à la vente / Taxes clients are the VAT column; a product row with "20% 80" imports at 20 %', () => {
    for (const header of ['taxes_id', 'Taxes à la vente', 'Taxes clients']) {
      expect(mapped(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', header]).vatRate).toBe(2);
    }
    const [row] = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Prix de vente', 'Taxes à la vente'], [['Ciment', 'Unité(s)', '78,50', '20% 80']]);
    const r = parseItems(row!);
    expect(r.ok).toBe(true);
    expect(itemRecord(r)?.vatRateBp).toBe(2000);
  });
});

describe('items: lot tracking enum', () => {
  const track = (v: ImportCell) => {
    const [row] = cellsOf(ITEMS_IMPORT_META, ['Nom', 'Unité de mesure', 'Suivi'], [['Peinture', 'Unité(s)', v]]);
    const r = parseItems(row!);
    return r.ok ? { batches: itemRecord(r)!.tracksBatches, warnings: warnCodes(r) } : codes(r);
  };

  it('none / lot / serial and the French and English labels', () => {
    for (const v of ['none', 'Aucun suivi', 'By Quantity', 'non']) expect(track(v), String(v)).toEqual({ batches: false, warnings: [] });
    for (const v of ['lot', 'Par lots', 'By Lots', 'oui']) expect(track(v), String(v)).toEqual({ batches: true, warnings: [] });
  });

  it('serial = the closest Mosaid behaviour (lot tracking), and the line says so in a warning', () => {
    for (const v of ['serial', 'Par numéro de série', 'By Unique Serial Number']) {
      expect(track(v), String(v)).toEqual({ batches: true, warnings: ['serial_tracking_as_lot'] });
    }
  });

  it('anything else is refused, not read as no', () => {
    expect(track('parfois')).toEqual(['invalid_value']);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Partners: the ICE in company_registry / vat
// ---------------------------------------------------------------------------------------------------------
const noPartners = { byIce: new Map(), byName: new Map(), names: new Map() };
const partner = (head: string[], row: ImportCell[]) => {
  const [cells] = cellsOf(CUSTOMERS_IMPORT_META, head, [row]);
  return customersTarget.parseRow(cells!, noPartners, {} as never);
};
const rec = (r: ParsedLine<unknown>) => (r.ok ? (r.record as { ice: string | null; taxId: string | null; tradeRegister: string | null }) : null);
const ICE = '001234567000089';

describe('partners: Odoo 18 l10n_ma ids', () => {
  it('maps company_registry / Company ID to the RC column and vat to the IF column', () => {
    expect(mapped(CUSTOMERS_IMPORT_META, ['name', 'company_registry', 'vat'])).toMatchObject({ tradeRegister: 1, taxId: 2 });
    expect(mapped(CUSTOMERS_IMPORT_META, ['Nom', 'Company ID', 'Numéro de TVA'])).toMatchObject({ tradeRegister: 1, taxId: 2 });
  });

  it('company_registry with 15 digits is the ICE (warning), with 1 to 10 digits an RC, never both', () => {
    const a = partner(['name', 'company_registry', 'vat'], ['Atlas Négoce', ICE, '12345678']);
    expect(rec(a)).toMatchObject({ ice: ICE, taxId: '12345678', tradeRegister: null });
    expect(warnCodes(a)).toContain('ice_from_other_column');
    const b = partner(['name', 'company_registry', 'vat'], ['Sud Matériaux', '123456', '12345678']);
    expect(rec(b)).toMatchObject({ ice: null, taxId: '12345678', tradeRegister: '123456' });
    expect(warnCodes(b)).not.toContain('ice_from_other_column');
  });

  it('« Registre de commerce » holding an ICE is the ICE; a real RC stays the RC', () => {
    expect(rec(partner(['Nom', 'Registre de commerce'], ['Atlas', ICE]))).toMatchObject({ ice: ICE, tradeRegister: null });
    expect(rec(partner(['Nom', 'Registre de commerce'], ['Atlas', '4567']))).toMatchObject({ ice: null, tradeRegister: '4567' });
  });

  it('the ICE column itself, with an MA prefix, a number cell, or spaces', () => {
    expect(rec(partner(['Nom', 'ICE'], ['Atlas', ICE]))?.ice).toBe(ICE);
    expect(rec(partner(['Nom', 'ICE'], ['Atlas', 'MA001234567000089']))?.ice).toBe(ICE);
    expect(rec(partner(['Nom', 'ICE'], ['Atlas', 'ma 001 234 567 000 089']))?.ice).toBe(ICE);
    expect(rec(partner(['Nom', 'ICE'], ['Atlas', 1234567000089]))?.ice).toBe(ICE);
  });

  it('vat -> IF: an MA prefix is stripped; a 15-digit vat is an ICE', () => {
    expect(rec(partner(['Nom', 'vat'], ['Atlas', 'MA12345678']))).toMatchObject({ taxId: '12345678', ice: null });
    expect(rec(partner(['Nom', 'vat'], ['Atlas', 'MA001234567000089']))).toMatchObject({ taxId: null, ice: ICE });
  });

  it('what is neither an ICE nor an RC is flagged (refused with the reason), not cut or padded', () => {
    const r = partner(['Nom', 'company_registry'], ['Atlas', '123456789012']);
    expect(codes(r)).toEqual(['invalid_value']);
    expect(String(issues(r)[0]!.params!.reason)).toContain('ni un RC');
    expect(codes(partner(['Nom', 'company_registry'], ['Atlas', 'ABC123']))).toEqual(['invalid_value']);
  });

  it('two different 15-digit numbers are ambiguous: refused; the same one twice is fine', () => {
    const other = '009999999000012';
    expect(codes(partner(['Nom', 'ICE', 'company_registry'], ['Atlas', ICE, other]))).toEqual(['invalid_value']);
    expect(codes(partner(['Nom', 'company_registry', 'vat'], ['Atlas', ICE, other]))).toEqual(['invalid_value']);
    const same = partner(['Nom', 'ICE', 'company_registry'], ['Atlas', ICE, ICE]);
    expect(rec(same)).toMatchObject({ ice: ICE, tradeRegister: null });
    expect(warnCodes(same)).not.toContain('ice_from_other_column');
  });

  it('stripMaPrefix only drops a country code before digits', () => {
    expect([stripMaPrefix('MA001234567000089'), stripMaPrefix('ma 0012'), stripMaPrefix('MAROC SARL'), stripMaPrefix('12345678'), stripMaPrefix('MA')]).toEqual(['001234567000089', '0012', 'MAROC SARL', '12345678', 'MA']);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Opening invoices (MONEY)
// ---------------------------------------------------------------------------------------------------------
const CLIENT = { id: '00000000-0000-4000-8000-0000000000c1', name: 'Atlas Négoce' };
const SUPPLIER = { id: '00000000-0000-4000-8000-0000000000d1', name: 'Sud Matériaux' };
const lookupsFor = (p: { id: string; name: string }): OpenItemLookups => ({
  companyId: '00000000-0000-4000-8000-0000000000aa',
  byIce: new Map(),
  byName: new Map([[fold(p.name), [p]]]),
});
const OPTIONS = { cutoverDate: '2026-12-31', expectedTotalCentimes: 1 };

// Odoo 18 account.move exports: French labels, technical names, English labels
const FR_MOVE_HEAD = ['Numéro', 'Partenaire', 'Date de facturation', "Date d'échéance", 'Montant dû signé', 'Statut', 'Statut de paiement', 'Devise', 'Type'];
const TECH_MOVE_HEAD = ['name', 'partner_id', 'invoice_date', 'invoice_date_due', 'amount_residual_signed', 'state', 'payment_state', 'currency_id', 'move_type'];
const EN_MOVE_HEAD = ['Number', 'Partner', 'Invoice Date', 'Due Date', 'Amount Due Signed', 'Status', 'Payment Status', 'Currency', 'Type'];
const UNSIGNED_HEAD = ['Numéro', 'Partenaire', 'Date de facturation', 'Montant résiduel', 'Statut', 'Statut de paiement', 'Devise', 'Type'];

function customerRow(head: string[], row: ImportCell[]) {
  const [cells] = cellsOf(CUSTOMER_OPEN_ITEMS_IMPORT_META, head, [row]);
  return customerOpenItemsTarget.parseRow(cells!, lookupsFor(CLIENT), OPTIONS);
}
function supplierRow(head: string[], row: ImportCell[]) {
  const [cells] = cellsOf(SUPPLIER_OPEN_ITEMS_IMPORT_META, head, [row]);
  return supplierOpenItemsTarget.parseRow(cells!, lookupsFor(SUPPLIER), OPTIONS);
}
const cents = (r: ParsedLine<unknown>) => (r.ok ? (r.record as { amountCentimes: number }).amountCentimes : codes(r));

describe('opening invoices: the Odoo columns are enforced (money)', () => {
  it('maps every Odoo header spelling to the same fields', () => {
    for (const head of [FR_MOVE_HEAD, TECH_MOVE_HEAD, EN_MOVE_HEAD]) {
      for (const meta of [CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META]) {
        expect(Object.keys(mapped(meta, head)).sort(), head.join('|')).toEqual(['amountSigned', 'currency', 'date', 'docType', 'dueDate', 'partner', 'paymentState', 'reference', 'state'].sort());
      }
    }
  });

  it('a posted, unpaid, MAD customer invoice is imported at its residual (FR, technical and EN rows)', () => {
    expect(cents(customerRow(FR_MOVE_HEAD, ['FAC/2026/0001', 'Atlas Négoce', '2026-10-01', '2026-11-01', '1 250,50', 'Comptabilisé', 'Non payé', 'MAD', 'Facture client']))).toBe(125050);
    expect(cents(customerRow(TECH_MOVE_HEAD, ['INV/2026/0002', 'Atlas Négoce', '2026-10-01', '2026-11-01', 800, 'posted', 'partial', 'MAD', 'out_invoice']))).toBe(80000);
    expect(cents(customerRow(EN_MOVE_HEAD, ['INV/2026/0003', 'Atlas Négoce', '2026-10-01', '2026-11-01', '99.99', 'Posted', 'Not Paid', 'MAD', 'Customer Invoice']))).toBe(9999);
  });

  it('a foreign currency is refused, whatever the amount: EUR and USD are not MAD', () => {
    for (const cur of ['EUR', 'USD', 'eur']) {
      const r = customerRow(FR_MOVE_HEAD, ['FAC/1', 'Atlas Négoce', '2026-10-01', null, 500, 'posted', 'not_paid', cur, 'out_invoice']);
      expect(codes(r), cur).toEqual(['currency_not_mad']);
    }
    expect(codes(supplierRow(FR_MOVE_HEAD, ['BILL/1', 'Sud Matériaux', '2026-10-01', null, -500, 'posted', 'not_paid', 'EUR', 'in_invoice']))).toEqual(['currency_not_mad']);
    expect(cents(customerRow(FR_MOVE_HEAD, ['FAC/2', 'Atlas Négoce', '2026-10-01', null, 500, 'posted', 'not_paid', 'Dirham marocain', 'out_invoice']))).toBe(50000);
  });

  it('only posted: draft and cancelled (FR and EN) are refused, an unknown status is not assumed posted', () => {
    for (const state of ['draft', 'Brouillon', 'cancel', 'Annulé', 'Cancelled', 'en attente']) {
      const r = customerRow(FR_MOVE_HEAD, ['FAC/3', 'Atlas Négoce', '2026-10-01', null, 500, state, 'not_paid', 'MAD', 'out_invoice']);
      expect(codes(r), state).toEqual(['open_item_not_posted']);
    }
    expect(codes(supplierRow(FR_MOVE_HEAD, ['BILL/3', 'Sud Matériaux', '2026-10-01', null, -500, 'draft', 'not_paid', 'MAD', 'in_invoice']))).toEqual(['open_item_not_posted']);
  });

  it('posted in Arabic: the word of an old file (مرحل) and the word the screens use (مقيّدة), with or without shadda', () => {
    for (const state of ['مرحل', 'مقيّدة', 'مقيدة', 'مقيد']) {
      expect(cents(customerRow(FR_MOVE_HEAD, ['FAC/4', 'Atlas Négoce', '2026-10-01', null, 500, state, 'not_paid', 'MAD', 'out_invoice'])), state).toBe(50000);
    }
  });

  it('credit notes are refused, never imported as a positive invoice', () => {
    // by type
    expect(codes(customerRow(FR_MOVE_HEAD, ['AV/1', 'Atlas Négoce', '2026-10-01', null, 500, 'posted', 'not_paid', 'MAD', 'out_refund']))).toEqual(['credit_note_refused']);
    expect(codes(customerRow(FR_MOVE_HEAD, ['AV/2', 'Atlas Négoce', '2026-10-01', null, 500, 'posted', 'not_paid', 'MAD', 'Avoir client']))).toEqual(['credit_note_refused']);
    expect(codes(customerRow(EN_MOVE_HEAD, ['AV/3', 'Atlas Négoce', '2026-10-01', null, 500, 'Posted', 'Not Paid', 'MAD', 'Customer Credit Note']))).toEqual(['credit_note_refused']);
    expect(codes(supplierRow(FR_MOVE_HEAD, ['AV/4', 'Sud Matériaux', '2026-10-01', null, 500, 'posted', 'not_paid', 'MAD', 'in_refund']))).toEqual(['credit_note_refused']);
    expect(codes(supplierRow(FR_MOVE_HEAD, ['AV/5', 'Sud Matériaux', '2026-10-01', null, 500, 'posted', 'not_paid', 'MAD', 'Avoir fournisseur']))).toEqual(['credit_note_refused']);
  });

  it('credit notes without a type column: the sign of the residual tells them apart', () => {
    const head = ['Numéro', 'Partenaire', 'Date de facturation', 'amount_residual_signed'];
    // customer: + invoice, - credit note
    expect(cents(customerRow(head, ['F/1', 'Atlas Négoce', '2026-10-01', 300]))).toBe(30000);
    expect(codes(customerRow(head, ['F/2', 'Atlas Négoce', '2026-10-01', -300]))).toEqual(['credit_note_refused']);
    // supplier: - bill (Odoo signs payables negative), + credit note
    expect(cents(supplierRow(head, ['B/1', 'Sud Matériaux', '2026-10-01', -1250.5]))).toBe(125050);
    expect(codes(supplierRow(head, ['B/2', 'Sud Matériaux', '2026-10-01', 1250.5]))).toEqual(['credit_note_refused']);
  });

  it('a negative unsigned residual is a credit note too (never a positive invoice, never silently dropped)', () => {
    expect(codes(customerRow(UNSIGNED_HEAD, ['F/3', 'Atlas Négoce', '2026-10-01', '-300,00', 'posted', 'not_paid', 'MAD', 'out_invoice']))).toEqual(['credit_note_refused']);
    expect(codes(supplierRow(UNSIGNED_HEAD, ['B/3', 'Sud Matériaux', '2026-10-01', '-300,00', 'posted', 'not_paid', 'MAD', 'in_invoice']))).toEqual(['credit_note_refused']);
    // the unsigned residual of a supplier bill is positive in Odoo: imported as is
    expect(cents(supplierRow(UNSIGNED_HEAD, ['B/4', 'Sud Matériaux', '2026-10-01', '300,00', 'posted', 'not_paid', 'MAD', 'in_invoice']))).toBe(30000);
  });

  it('a signed supplier bill (negative in Odoo) is imported as a positive amount owed', () => {
    expect(cents(supplierRow(FR_MOVE_HEAD, ['BILL/9', 'Sud Matériaux', '2026-10-01', '2026-11-01', '-12 500,00', 'Comptabilisé', 'Non payé', 'MAD', 'Facture fournisseur']))).toBe(1_250_000);
    expect(cents(supplierRow(TECH_MOVE_HEAD, ['BILL/10', 'Sud Matériaux', '2026-10-01', '2026-11-01', -80, 'posted', 'partial', 'MAD', 'in_invoice']))).toBe(8000);
    // #505: amount_residual_signed without amount_residual passes suggestMapping + checkMapping and converts -45678.90 to exact centimes
    const s = suggestMapping(SUPPLIER_OPEN_ITEMS_IMPORT_META, TECH_MOVE_HEAD);
    expect(s.missing).toEqual([]);
    expect(s.suggested.amount).toBeUndefined();
    expect(s.suggested.amountSigned).toBe(4);
    expect(() => checkMapping(SUPPLIER_OPEN_ITEMS_IMPORT_META, s.suggested, TECH_MOVE_HEAD.length, new Set(['purchases.post']))).not.toThrow();
    expect(cents(supplierRow(TECH_MOVE_HEAD, ['BILL/2026/0505', 'Sud Matériaux', '2026-10-01', '2026-11-01', '-45678.90', 'posted', 'not_paid', 'MAD', 'in_invoice']))).toBe(4_567_890);
  });

  it('an invoice of the other side is refused (a vendor bill in the customer file, and the reverse)', () => {
    expect(codes(customerRow(FR_MOVE_HEAD, ['X/1', 'Atlas Négoce', '2026-10-01', null, 500, 'posted', 'not_paid', 'MAD', 'in_invoice']))).toEqual(['open_item_wrong_type']);
    expect(codes(supplierRow(FR_MOVE_HEAD, ['X/2', 'Sud Matériaux', '2026-10-01', null, -500, 'posted', 'not_paid', 'MAD', 'out_invoice']))).toEqual(['open_item_wrong_type']);
    expect(codes(customerRow(FR_MOVE_HEAD, ['X/3', 'Atlas Négoce', '2026-10-01', null, 500, 'posted', 'not_paid', 'MAD', 'entry']))).toEqual(['open_item_wrong_type']);
  });

  it('in_payment still counts as open: kept when something is still owed (FR, technical, EN)', () => {
    expect(cents(customerRow(FR_MOVE_HEAD, ['FAC/20', 'Atlas Négoce', '2026-10-01', null, 400, 'posted', 'En cours de paiement', 'MAD', 'out_invoice']))).toBe(40000);
    expect(cents(customerRow(TECH_MOVE_HEAD, ['FAC/21', 'Atlas Négoce', '2026-10-01', null, 400, 'posted', 'in_payment', 'MAD', 'out_invoice']))).toBe(40000);
    expect(cents(customerRow(EN_MOVE_HEAD, ['FAC/22', 'Atlas Négoce', '2026-10-01', null, 400, 'Posted', 'In Payment', 'MAD', 'Customer Invoice']))).toBe(40000);
    expect(cents(supplierRow(TECH_MOVE_HEAD, ['BILL/20', 'Sud Matériaux', '2026-10-01', null, -400, 'posted', 'in_payment', 'MAD', 'in_invoice']))).toBe(40000);
  });

  it('in_payment with 0 residual (Odoo\'s usual case) is NOT read as paid or as a 0 invoice: refused with its own message', () => {
    for (const amount of [0, '0,00']) {
      const r = customerRow(TECH_MOVE_HEAD, ['FAC/23', 'Atlas Négoce', '2026-10-01', null, amount, 'posted', 'in_payment', 'MAD', 'out_invoice']);
      expect(codes(r)).toEqual(['open_item_in_payment']);
    }
    expect(codes(supplierRow(TECH_MOVE_HEAD, ['BILL/21', 'Sud Matériaux', '2026-10-01', null, 0, 'posted', 'in_payment', 'MAD', 'in_invoice']))).toEqual(['open_item_in_payment']);
    // a plain zero residual keeps the old answer
    expect(codes(customerRow(TECH_MOVE_HEAD, ['FAC/24', 'Atlas Négoce', '2026-10-01', null, 0, 'posted', 'not_paid', 'MAD', 'out_invoice']))).toEqual(['invalid_amount']);
  });

  it('paid and reversed invoices are not open: refused', () => {
    for (const pay of ['paid', 'Payé', 'Paid', 'reversed', 'Inversé']) {
      expect(codes(customerRow(FR_MOVE_HEAD, ['FAC/30', 'Atlas Négoce', '2026-10-01', null, 400, 'posted', pay, 'MAD', 'out_invoice'])), pay).toEqual(['open_item_not_open']);
    }
    expect(codes(customerRow(FR_MOVE_HEAD, ['FAC/31', 'Atlas Négoce', '2026-10-01', null, 400, 'posted', 'invoicing_legacy', 'MAD', 'out_invoice']))).toEqual(['open_item_not_open']);
  });

  it('status_in_payment under the header « Status »: its payment words count, a paid one refuses', () => {
    const head = ['Numéro', 'Partenaire', 'Date de facturation', 'Montant résiduel', 'Status', 'Type'];
    expect(cents(customerRow(head, ['F/40', 'Atlas Négoce', '2026-10-01', 400, 'In Payment', 'out_invoice']))).toBe(40000);
    expect(cents(customerRow(head, ['F/41', 'Atlas Négoce', '2026-10-01', 400, 'Not Paid', 'out_invoice']))).toBe(40000);
    expect(codes(customerRow(head, ['F/42', 'Atlas Négoce', '2026-10-01', 400, 'Paid', 'out_invoice']))).toEqual(['open_item_not_open']);
    expect(codes(customerRow(head, ['F/43', 'Atlas Négoce', '2026-10-01', 400, 'Draft', 'out_invoice']))).toEqual(['open_item_not_posted']);
  });

  it('without the Odoo columns nothing changes (the plain template still imports)', () => {
    const head = ['N° de facture', 'Client', 'ICE', 'Date', 'Échéance', 'Reste à payer'];
    expect(cents(customerRow(head, ['FA-1', 'Atlas Négoce', null, '2026-10-01', null, '1 000,00']))).toBe(100000);
    expect(codes(customerRow(head, ['FA-2', 'Atlas Négoce', null, '2026-10-01', null, '0']))).toEqual(['invalid_amount']);
    expect(codes(customerRow(head, ['FA-3', 'Atlas Négoce', null, '2026-10-01', null, '-5,00']))).toEqual(['credit_note_refused']);
  });

  it('the key and the stored reference do not depend on the new columns (a re-sent line stays already_imported)', () => {
    const plain = customerRow(['N° de facture', 'Client', 'Date', 'Reste à payer'], ['FA-9', 'Atlas Négoce', '2026-10-01', '100,00']);
    const odoo = customerRow(['Numéro', 'Partenaire', 'Date de facturation', 'Montant résiduel', 'Statut', 'Devise', 'Type'], ['FA-9', 'Atlas Négoce', '2026-10-01', '100,00', 'posted', 'MAD', 'out_invoice']);
    expect(plain.ok && odoo.ok && plain.key === odoo.key).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Messages: French and Arabic, Western digits only
// ---------------------------------------------------------------------------------------------------------
describe('new import messages', () => {
  const NEW: [string, Record<string, string | number | null>][] = [
    ['goods_type_unknown', { value: 'Biens', field: "Suivi de l'inventaire" }],
    ['serial_tracking_as_lot', { field: 'Suivi par lot', value: 'Par numéro de série' }],
    ['ice_from_other_column', { field: 'N° RC', value: ICE }],
    ['currency_not_mad', { field: 'Devise', value: 'EUR' }],
    ['open_item_not_posted', { field: 'Statut', value: 'draft' }],
    ['open_item_not_open', { field: 'Statut de paiement', value: 'paid' }],
    ['open_item_in_payment', {}],
    ['open_item_wrong_type', { field: 'Type de pièce', value: 'in_invoice', expected: 'factures clients' }],
    ['credit_note_refused', { field: 'Type de pièce', value: 'out_refund' }],
  ];

  it.each(NEW)('%s has its own French and Arabic sentence, with Western digits only', (code, params) => {
    const fr = importMessage(code, params);
    const ar = importMessage(code, params, 'ar');
    expect(fr).not.toBe('refusé par Mosaid (valeur non acceptée)');
    expect(ar).not.toBe('رفض موساعد القيمة المدخلة.');
    expect(ar).toMatch(/[؀-ۿ]/);
    expect(`${fr} ${ar}`).not.toMatch(/[٠-٩۰-۹]/);
  });
});

describe('opening invoices: file-level warning when the file says nothing about currency, state or type', () => {
  const unchecked = (meta: ImportTargetMeta, headers: string[]) => fileNotes({ target: meta.key, headers, mapping: mapped(meta, headers) }).map((n) => n.code);

  it('a plain file (no devise, statut or type column) gets the warning, FR and AR', () => {
    expect(unchecked(CUSTOMER_OPEN_ITEMS_IMPORT_META, ['N° de facture', 'Client', 'Date', 'Reste à payer'])).toEqual(['open_file_unchecked']);
    expect(unchecked(SUPPLIER_OPEN_ITEMS_IMPORT_META, ['N° de facture', 'Fournisseur', 'Date', 'Reste à payer'])).toEqual(['open_file_unchecked']);
    expect(importMessage('open_file_unchecked')).toBe("Ce fichier ne dit pas la devise ni l'état des factures : vérifiez qu'elles sont toutes en DH, validées et non payées.");
    const ar = importMessage('open_file_unchecked', {}, 'ar');
    expect(ar).toMatch(/[\u0600-\u06ff]/);
    expect(ar).not.toBe('رفض موساعد القيمة المدخلة.');
  });

  it('any one of the three columns silences it; other targets never get it', () => {
    for (const extra of ['Devise', 'Statut', 'Type']) {
      expect(unchecked(CUSTOMER_OPEN_ITEMS_IMPORT_META, ['N° de facture', 'Client', 'Date', 'Reste à payer', extra]), extra).toEqual([]);
    }
    expect(unchecked(ITEMS_IMPORT_META, ['Nom', 'Unité'])).toEqual([]);
  });

  it('it is only a warning: the line itself still imports', () => {
    expect(cents(customerRow(['N° de facture', 'Client', 'Date', 'Reste à payer'], ['FA-7', 'Atlas Négoce', '2026-10-01', '100,00']))).toBe(10000);
  });
});

describe('opening invoices: money-review fixes', () => {
  const NEEDS = ['open_file_needs_type'];

  it('an Odoo file with a status column but neither the type nor the signed residual is refused (a credit note must not pass as an invoice)', () => {
    for (const extra of ['Devise', 'Statut', 'Statut de paiement']) {
      const head = ['Numéro', 'Partenaire', 'Date de facturation', 'Montant résiduel', extra];
      const value = extra === 'Devise' ? 'MAD' : extra === 'Statut' ? 'posted' : 'not_paid';
      expect(codes(customerRow(head, ['AV/9', 'Atlas Négoce', '2026-10-01', 500, value])), extra).toEqual(NEEDS);
      expect(codes(supplierRow(head, ['AV/9', 'Sud Matériaux', '2026-10-01', 500, value])), extra).toEqual(NEEDS);
    }
    // the type, or the signed residual, lifts it
    expect(cents(customerRow(['Numéro', 'Partenaire', 'Date de facturation', 'Montant résiduel', 'Devise', 'Type'], ['F/1', 'Atlas Négoce', '2026-10-01', 500, 'MAD', 'out_invoice']))).toBe(50000);
    expect(cents(customerRow(['Numéro', 'Partenaire', 'Date de facturation', 'amount_residual_signed', 'Devise'], ['F/2', 'Atlas Négoce', '2026-10-01', 500, 'MAD']))).toBe(50000);
    // a plain non-Odoo file keeps working (only the file warning)
    expect(cents(customerRow(['N° de facture', 'Client', 'Date', 'Reste à payer'], ['F/3', 'Atlas Négoce', '2026-10-01', 500]))).toBe(50000);
    expect(importMessage('open_file_needs_type')).toContain('avoir');
    expect(importMessage('open_file_needs_type', {}, 'ar')).toMatch(/[\u0600-\u06ff]/);
  });

  it('both residual columns must agree: a foreign-currency residual is caught', () => {
    const head = ['Numéro', 'Partenaire', 'Date de facturation', 'Montant résiduel', 'Reste dû signé', 'Type'];
    expect(cents(customerRow(head, ['F/4', 'Atlas Négoce', '2026-10-01', 500, 500, 'out_invoice']))).toBe(50000);
    expect(cents(supplierRow(head, ['B/4', 'Sud Matériaux', '2026-10-01', 500, -500, 'in_invoice']))).toBe(50000);
    expect(codes(customerRow(head, ['F/5', 'Atlas Négoce', '2026-10-01', 50, 500, 'out_invoice']))).toEqual(['amount_mismatch']);
    expect(codes(supplierRow(head, ['B/5', 'Sud Matériaux', '2026-10-01', 50, -500, 'in_invoice']))).toEqual(['amount_mismatch']);
    expect(importMessage('amount_mismatch', { field: 'Reste dû signé', value: '500', expected: '50,00' }, 'ar')).toMatch(/[\u0600-\u06ff]/);
  });

  it('a blank cell in a mapped currency, state or type column is refused, not passed', () => {
    const base = ['F/6', 'Atlas Négoce', '2026-10-01', 500];
    expect(codes(customerRow(FR_MOVE_HEAD, ['F/6', 'Atlas Négoce', '2026-10-01', null, 500, 'posted', 'not_paid', null, 'out_invoice']))).toEqual(['required_missing']);
    expect(codes(customerRow(FR_MOVE_HEAD, ['F/6', 'Atlas Négoce', '2026-10-01', null, 500, null, 'not_paid', 'MAD', 'out_invoice']))).toEqual(['required_missing']);
    expect(codes(customerRow(FR_MOVE_HEAD, ['F/6', 'Atlas Négoce', '2026-10-01', null, 500, 'posted', 'not_paid', 'MAD', null]))).toEqual(['required_missing']);
    expect(base.length).toBe(4);
  });

  it('the ICE lookup of an opening invoice strips an MA prefix', () => {
    const l: OpenItemLookups = { ...lookupsFor(CLIENT), byIce: new Map([[ICE, [CLIENT]]]) };
    const [cells] = cellsOf(CUSTOMER_OPEN_ITEMS_IMPORT_META, ['N° de facture', 'Client', 'ICE', 'Date', 'Reste à payer'], [['FA-1', 'Inconnu', 'MA001234567000089', '2026-10-01', '100,00']]);
    expect(customerOpenItemsTarget.parseRow(cells!, l, OPTIONS).ok).toBe(true);
  });
});

describe('partners: money-review fixes', () => {
  it('a 15-digit vat is an ICE only when the country is Morocco or blank', () => {
    const head = ['Nom', 'vat', 'country_id'];
    expect(rec(partner(head, ['Atlas', 'MA001234567000089', 'Maroc']))).toMatchObject({ ice: ICE, taxId: null });
    expect(rec(partner(head, ['Atlas', ICE, null]))).toMatchObject({ ice: ICE });
    expect(rec(partner(head, ['Atlas', ICE, 'Morocco']))).toMatchObject({ ice: ICE });
    const abroad = partner(head, ['Atlas', ICE, 'France']);
    expect(abroad.ok).toBe(false);
    expect(codes(abroad)).toEqual(['invalid_value']);
    // an explicit ICE column is never gated
    expect(rec(partner(['Nom', 'ICE', 'country_id'], ['Atlas', ICE, 'France']))?.ice).toBe(ICE);
  });

  it('an ICE that lost its leading zeros is padded back before it is compared with company_registry', () => {
    const r = partner(['Nom', 'ICE', 'company_registry'], ['Atlas', 1234567000089, ICE]);
    expect(rec(r)).toMatchObject({ ice: ICE, tradeRegister: null });
    expect(codes(partner(['Nom', 'ICE', 'company_registry'], ['Atlas', 1234567000089, '009999999000012']))).toEqual(['invalid_value']);
  });
});
