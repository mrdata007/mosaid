// The import line messages (BUG-8 and the codes the file reader needs): French, naming the field and the
// value, never a raw machine word; invoice / article numbers never masked as if they were a CIN.
import { describe, expect, it } from 'vitest';
import { CUSTOMER_OPEN_ITEMS_IMPORT_META, EMPLOYEES_IMPORT_META, IMPORT_ENGINE_CODES, IMPORT_MESSAGE_CODES, IMPORT_TARGET_METAS, hasImportMessage, importMessage, importReason, maskCells, neverPersonalKeys, parseMoney } from '../../src/index.js';

describe('import messages', () => {
  it('a parser reason is French, never the raw word ("not_a_number")', () => {
    expect(importMessage('invalid_value', { field: 'Prix de vente', value: 'gratuit', reason: 'not_a_number' })).toBe(
      "Prix de vente : valeur illisible (gratuit) — ce n'est pas un nombre",
    );
    expect(importMessage('invalid_value', { field: 'Date', value: '31/02/2026', reason: 'not_a_date' })).toContain('date illisible');
    expect(importReason('ambiguous_amount')).toMatch(/^montant ambigu/);
    // an unknown snake_case word is dropped, a French sentence kept
    expect(importReason('some_new_code')).toBeNull();
    expect(importMessage('invalid_value', { field: 'X', reason: 'some_new_code' })).toBe('X : valeur illisible');
    expect(importReason('oui ou non')).toBe('oui ou non');
  });

  it('"valeur refusée" names the field when the engine knows it; the VAT rate shows its value', () => {
    expect(importMessage('invalid_input', {})).toBe('valeur refusée');
    expect(importMessage('invalid_input', { field: 'Désignation', value: 'Article très long…', reason: '300 caractères, 120 au plus' })).toBe(
      'Désignation : valeur refusée (Article très long…) — 300 caractères, 120 au plus',
    );
    expect(importMessage('invalid_rate', { field: 'TVA %', value: '14', reason: 'taux actifs : 20 %' })).toBe('TVA % : taux de TVA invalide (14) — taux actifs : 20 %');
    expect(importMessage('invalid_rate')).toBe('taux de TVA invalide');
    expect(importMessage('invalid_amount', { field: 'Prix unitaire', value: '-5', reason: 'negative' })).toBe('Prix unitaire : montant invalide (-5) — ne peut pas être négatif');
  });

  it('unknown code: a generic French sentence, never the code', () => {
    expect(importMessage('zz_unknown_code')).toBe('refusé par Mosaid (valeur non acceptée)');
    expect(importMessage('zz_unknown_code')).not.toContain('zz_unknown_code');
  });

  it('not found names the value and what to do; exists names the record found', () => {
    expect(importMessage('not_found_ref', { field: 'Unité', value: 'm3', hint: 'cochez « Créer les unités manquantes »' })).toBe(
      'Unité introuvable : « m3 » — cochez « Créer les unités manquantes »',
    );
    expect(importMessage('not_found_ref', { field: 'Client' })).toBe('Client introuvable');
    expect(importMessage('exists', { name: 'Atlas SARL', by: 'ICE' })).toBe('existe déjà : Atlas SARL (même ICE, laissé tel quel)');
    expect(importMessage('exists')).toBe('existe déjà dans Mosaid : laissé tel quel');
  });

  it('the codes the file reader needs (formula without a saved value, hidden column) and the footer line', () => {
    for (const c of ['footer_skipped', 'formula_no_value', 'hidden_column_ignored'] as const) {
      expect(IMPORT_ENGINE_CODES).toContain(c);
      expect(hasImportMessage(c)).toBe(true);
    }
    expect(importMessage('formula_no_value', { field: 'Nom' })).toBe(
      'Nom : la cellule contient une formule sans valeur enregistrée — ouvrez le fichier dans Excel, enregistrez-le, puis envoyez-le à nouveau',
    );
    expect(importMessage('formula_no_value', { column: 'B' })).toMatch(/^colonne B : la cellule contient une formule sans valeur enregistrée/);
    expect(importMessage('hidden_column_ignored', { column: 'Notes internes' })).toBe("colonne masquée « Notes internes » ignorée (affichez-la dans Excel pour l'importer)");
    expect(importMessage('cell_too_long', { line: 82, column: 'Adresse', max: 2000 })).toBe('cellule trop longue ligne 82, colonne « Adresse » (2000 caractères au plus)');
    expect(importMessage('footer_skipped', { value: 'Total clients exportés' })).toBe('ligne ignorée : ligne de total ou de bas de tableau (« Total clients exportés »), pas une fiche');
  });
});

describe('invoice numbers are not personal data (BUG-8)', () => {
  it('a CIN-shaped invoice number stays readable in its own column; a CIN-shaped value elsewhere is still masked', () => {
    expect([...neverPersonalKeys(CUSTOMER_OPEN_ITEMS_IMPORT_META)]).toEqual(['reference']);
    const mapping = { reference: 0, partner: 1, date: 2, amount: 3 };
    expect(maskCells(CUSTOMER_OPEN_ITEMS_IMPORT_META, mapping, ['FA-26-000123', 'Atlas', '2026-01-02', 'AB123456'])).toEqual([
      'FA-26-000123',
      'Atlas',
      '2026-01-02',
      '••••••56',
    ]);
    // employees: the CIN column and a CIN-shaped matricule stay masked
    expect(neverPersonalKeys(EMPLOYEES_IMPORT_META).size).toBe(0);
    expect(maskCells(EMPLOYEES_IMPORT_META, { displayName: 0, matricule: 1, idNumber: 2 }, ['Ali', 'AB123456', 'CD654321'])).toEqual(['Ali', '••••••56', '••••••21']);
  });
});

it('gives the early due date and product length reasons in French and Arabic', () => {
  expect(importMessage('due_before_invoice')).toBe("L’échéance est antérieure à la date de facturation.");
  expect(importMessage('due_before_invoice', {}, 'ar')).toBe('تاريخ الاستحقاق يسبق تاريخ الفاتورة.');
  expect(importMessage('invalid_input', { field: 'Désignation', max: 120, length: 121 }, 'ar')).toContain('120');
  expect(importMessage('duplicate_in_file', { field: 'Désignation', firstLine: 34 }, 'ar')).toContain('34');
});

it.each(IMPORT_MESSAGE_CODES)('renders the specific reason for %s in Arabic', (code) => {
  const message = importMessage(code, { field: 'Date', column: 'A', line: 3, firstLine: 2, max: 120 }, 'ar');
  expect(message).toMatch(/\p{Script=Arabic}/u);
  expect(message).not.toBe(importMessage('unknown_test_code', {}, 'ar'));
});

it('translates every field of every target into Arabic', () => {
  for (const target of Object.values(IMPORT_TARGET_METAS)) {
    for (const { labelFr, labelAr } of target.fields) {
      expect(labelAr).toMatch(/\p{Script=Arabic}/u);
      const message = importMessage('required_missing', { field: labelFr }, 'ar');
      // Ali's official wording carries the acronym in brackets, e.g. التعريف الضريبي (IF): that one is allowed.
      if (!labelAr?.includes(`(${labelFr})`)) expect(message).not.toContain(labelFr);
      expect(message).toMatch(/^.+ مطلوب\.$/u);
    }
  }
});

it('explains parser refusals in Arabic and gives both readings of an ambiguous sale price', () => {
  const price = (reason: string) => importMessage('invalid_value', { field: 'Prix de vente', value: '1,234', reason }, 'ar');
  const salePriceMessage = (value: number | string) => {
    const parsed = parseMoney(value);
    if (parsed.ok) throw new Error('Expected the parser to refuse this sale price');
    return importMessage('invalid_value', { field: 'Prix de vente', value, reason: parsed.reason }, 'ar');
  };
  const ambiguous = salePriceMessage('1,234');
  expect(ambiguous).toContain('ثمن البيع');
  expect(ambiguous).toContain('الفاصل في 1,234 ملتبس');
  expect(ambiguous).toContain('إذا كنت تقصد ألفاً ومئتين وأربعة وثلاثين فاكتب 1234');
  expect(ambiguous).toContain('إذا كنت تقصد مبلغاً عشرياً فقرّبه إلى منزلتين واكتب مثلاً 1,23');
  expect(salePriceMessage(12.345)).toContain('قرّب المبلغ إلى منزلتين عشريتين على الأكثر، مثلاً 12,35');
  for (const reason of ['not_a_number', 'ambiguous_amount', 'more_than_2_decimals', 'too_large',
    'not_a_date', 'ice_format', 'too_long', 'negative', 'email_format', 'email_several']) {
    expect(price(reason)).not.toBe(price('unknown'));
    expect(price(reason)).not.toContain(reason);
  }
});

it('a refused e-mail says why in both languages, naming the column', () => {
  const p = (reason: string) => ({ field: 'E-mail', value: 'contact@atlas', reason });
  expect(importMessage('invalid_value', p('email_format'))).toBe('E-mail : valeur illisible (contact@atlas) — adresse e-mail incorrecte (exemple : contact@example.com)');
  expect(importMessage('invalid_value', p('email_several'))).toBe('E-mail : valeur illisible (contact@atlas) — une seule adresse e-mail par client');
  for (const reason of ['email_format', 'email_several']) {
    const ar = importMessage('invalid_value', p(reason), 'ar');
    expect(ar).toContain('البريد الإلكتروني');
    expect(ar).not.toContain('E-mail');
    expect(ar).not.toContain(reason);
  }
});
