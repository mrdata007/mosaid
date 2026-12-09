// S2-2: a TTC column is never taken for "Reste à payer" by itself; mapped by hand beside an unmapped
// paid column, the file gets a warning. Invented headers only.
import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_OPEN_ITEMS_IMPORT_META,
  CUSTOMERS_IMPORT_META,
  ImportTargetMetaSchema,
  OPEN_AMOUNT_TTC_HEADERS,
  SUPPLIER_OPEN_ITEMS_IMPORT_META,
  importMessage,
  isFieldSatisfied,
  isPaidHeader,
  openAmountWarning,
  resolveColumns,
} from '../../src/index.js';

const specs = (meta: typeof CUSTOMER_OPEN_ITEMS_IMPORT_META) =>
  meta.fields.map((f) => ({
    key: f.key,
    aliases: [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases],
    required: f.required,
    ...(f.satisfiedBy ? { satisfiedBy: f.satisfiedBy } : {}),
  }));

describe('S2-2: TTC columns and the open amount', () => {
  it('"Montant TTC" / "Total TTC" / "Net à payer" are never suggested as "Reste à payer"; "Reste dû" / "Solde" still are', () => {
    for (const meta of [CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META]) {
      for (const h of ['Montant TTC', 'Total TTC', 'Net à payer']) {
        const r = resolveColumns(['N° facture', 'Client', 'Fournisseur', 'Date', h, 'Réglé'], specs(meta));
        expect(r.index.amount, h).toBeUndefined();
        expect(r.missing).toContain('amount');
      }
      expect(resolveColumns(['N° facture', 'Client', 'Date', 'Montant TTC', 'Réglé', 'Reste dû'], specs(meta)).index.amount).toBe(5);
      expect(resolveColumns(['N° facture', 'Client', 'Date', 'Solde'], specs(meta)).index.amount).toBe(3);
      const amount = meta.fields.find((f) => f.key === 'amount')!;
      for (const h of OPEN_AMOUNT_TTC_HEADERS) expect(amount.aliases).not.toContain(h);
      expect(amount.help).toContain('Montant TTC');
    }
  });

  it('isPaidHeader: Réglé, Payé, Encaissé, Acompte, Règlement, Avance; never "Net à payer" / "Reste à payer"', () => {
    for (const h of ['Réglé', 'Payé', 'Montant payé', 'Encaissé', 'Acompte', 'Règlement', 'Avance', 'Total réglé', 'REGLE']) expect(isPaidHeader(h), h).toBe(true);
    for (const h of ['Net à payer', 'Reste à payer', 'Montant TTC', 'Client', 'Date']) expect(isPaidHeader(h), h).toBe(false);
  });

  it('openAmountWarning: TTC mapped as the open amount with a paid column left out', () => {
    const headers = ['N° facture', 'Client', 'Date', 'Montant TTC', 'Réglé'];
    const mapping = { reference: 0, partner: 1, date: 2, amount: 3 };
    const w = openAmountWarning('customer_open_items', headers, mapping);
    expect(w).toEqual({ column: 'Montant TTC', paid: 'Réglé' });
    expect(importMessage('open_amount_is_ttc', w!)).toContain('« Montant TTC »');
    expect(importMessage('open_amount_is_ttc', w!)).toContain('« Réglé »');
    expect(openAmountWarning('supplier_open_items', ['N° facture', 'Fournisseur', 'Date', 'Net à payer', 'Acompte versé'], mapping)).toEqual({ column: 'Net à payer', paid: 'Acompte versé' });
    // no paid column / the open amount on a real "reste" column / another target: nothing
    expect(openAmountWarning('customer_open_items', ['N° facture', 'Client', 'Date', 'Montant TTC'], mapping)).toBeNull();
    expect(openAmountWarning('customer_open_items', ['N° facture', 'Client', 'Date', 'Reste dû', 'Réglé'], mapping)).toBeNull();
    expect(openAmountWarning(CUSTOMERS_IMPORT_META.key, headers, mapping)).toBeNull();
    // the paid column mapped to another field (not left out): nothing
    expect(openAmountWarning('customer_open_items', headers, { ...mapping, dueDate: 4 })).toBeNull();
    // no open amount mapped yet
    expect(openAmountWarning('customer_open_items', headers, { reference: 0 })).toBeNull();
  });
});

describe('#505: Odoo 18 amount_residual_signed satisfies required amount', () => {
  it('both open-items metas declare amount.satisfiedBy = ["amountSigned"] and pass ImportTargetMetaSchema', () => {
    for (const meta of [CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META]) {
      const amount = meta.fields.find((f) => f.key === 'amount')!;
      expect(amount.required).toBe(true);
      expect(amount.satisfiedBy).toEqual(['amountSigned']);
      expect(ImportTargetMetaSchema.parse(meta).key).toBe(meta.key);
      expect(isFieldSatisfied(amount, new Set(['amount']))).toBe(true);
      expect(isFieldSatisfied(amount, new Set(['amountSigned']))).toBe(true);
      expect(isFieldSatisfied(amount, new Set(['amount', 'amountSigned']))).toBe(true);
      expect(isFieldSatisfied(amount, new Set(['reference', 'partner', 'date']))).toBe(false);
    }
  });

  it('resolveColumns: amountSigned-only satisfies amount (missing=[]); neither amount nor amountSigned still reports amount missing', () => {
    for (const meta of [CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META]) {
      const signedOnly = resolveColumns(['name', 'partner_id', 'invoice_date', 'amount_residual_signed', 'move_type'], specs(meta));
      expect(signedOnly.index.amount).toBeUndefined();
      expect(signedOnly.index.amountSigned).toBe(3);
      expect(signedOnly.missing).toEqual([]);

      const amountOnly = resolveColumns(['name', 'partner_id', 'invoice_date', 'amount_residual'], specs(meta));
      expect(amountOnly.index.amount).toBe(3);
      expect(amountOnly.index.amountSigned).toBeUndefined();
      expect(amountOnly.missing).toEqual([]);

      const both = resolveColumns(['name', 'partner_id', 'invoice_date', 'amount_residual', 'amount_residual_signed'], specs(meta));
      expect(both.index.amount).toBe(3);
      expect(both.index.amountSigned).toBe(4);
      expect(both.missing).toEqual([]);

      const neither = resolveColumns(['name', 'partner_id', 'invoice_date', 'move_type'], specs(meta));
      expect(neither.missing).toEqual(['amount']);
    }
  });
});
