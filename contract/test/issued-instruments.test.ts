import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ALL_OPS } from '../src/index.js';

const definition = (name: string) => {
  const op = ALL_OPS.find((candidate) => candidate.name === name);
  expect(op, name).toBeDefined();
  return op!;
};
const book = { clientEventId: randomUUID(), bankAccountId: randomUUID(), kind: 'cheque', firstNumber: '0000123', lastNumber: '0000125' };
const draft = { clientEventId: randomUUID(), bookId: randomUUID(), payeeName: 'Bénéficiaire', place: 'Oujda', issueDate: '2026-01-02', amountCentimes: 100000 };

it('leaves book numbers as digit strings, preserving leading zeros and the LCN’s own width', () => {
  const op = definition('instrument_books.create');
  expect(op.input.parse(book)).toEqual(book);
  expect(op.input.safeParse({ ...book, firstNumber: '123', lastNumber: '125' }).success).toBe(false);
  expect(op.input.safeParse({ ...book, kind: 'lcn', firstNumber: '001', lastNumber: '003' }).success).toBe(true);
  expect(op.input.safeParse({ ...book, kind: 'lcn', lastNumber: '500' }).success).toBe(false);
  expect(op.input.safeParse({ ...book, firstNumber: 'AB00123' }).success).toBe(false);
});

it('uses the existing supplier-payment evidence and admits only integer net centimes', () => {
  const op = definition('issued.save');
  const allocation = { documentId: randomUUID(), amountCentimes: 100000, fiscal: { grossCentimes: 120000, certificateRef: 'RAS-200' } };
  const supplier = { ...draft, supplierId: randomUUID(), allocations: [allocation] };
  expect(op.input.parse(supplier)).toMatchObject({ allocations: [allocation], wordsLang: 'fr', reserveLeaf: true });
  const { payeeName, ...unnamed } = draft;
  expect(op.input.safeParse(unnamed).success).toBe(false);
  expect(op.input.safeParse({ ...unnamed, supplierId: supplier.supplierId }).success).toBe(true);
  for (const amountCentimes of [0, -1, 10.5, 1_000_000_000_001]) {
    expect(op.input.safeParse({ ...draft, amountCentimes }).success).toBe(false);
  }
  expect(op.input.safeParse({ ...draft, allocations: [allocation] }).success).toBe(false);
  expect(op.input.safeParse({ ...supplier, expenseId: randomUUID() }).success).toBe(false);
  expect(op.input.safeParse({ ...supplier, wordsText: 'somme saisie' }).success).toBe(false);
  expect(op.input.safeParse({ ...supplier, allocations: [{ ...allocation, grossCentimes: 200000 }] }).success).toBe(false);
});

it('keeps all B2 operations personal and requires a fresh PIN only for voiding a leaf', () => {
  for (const name of ['instrument_books.accounts', 'instrument_books.create', 'instrument_books.list', 'instrument_books.get',
    'issued.save', 'issued.list', 'issued.get', 'issued.cancel', 'issued.document_reserved']) {
    expect(definition(name)).toMatchObject({ stepUp: false, shop: false });
  }
  expect(definition('leaves.void')).toMatchObject({ stepUp: true, shop: false });
  // PIN reduction 2026-12-04: the PIN above 10 000 DH, decided in the database
  expect(definition('supplier_payments.record')).toMatchObject({ stepUp: false, pinGate: 'amount' });
});
