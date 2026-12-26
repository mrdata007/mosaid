import { API_ERROR_CODES, CUSTOMER_OPEN_ITEMS_IMPORT_META, CUSTOMERS_IMPORT_META, FORMULA_NO_VALUE, IMPORT_FILE_ERRORS, SUPPLIER_OPEN_ITEMS_IMPORT_META, SUPPLIERS_IMPORT_META } from '@erp/contract';
import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { CUSTOMERS_META } from '../fixtures';
import {
  chooseField,
  choicesFromMapping,
  chunkLoop,
  columnSample,
  FileRefusal,
  importableCount,
  IMPORT_OPTIONS,
  invalidOptions,
  optionsToSend,
  mappingFromChoices,
  mappingWarning,
  missingOptions,
  missingRequired,
  progressPercent,
  problemKey,
  progressText,
  refusalSentence,
  runSkippedCount,
  shownCells,
  shownCounts,
  stepOfStatus,
  suggestMapping,
  tallyLines,
  unimportedReason,
  type ChunkAnswer,
} from '../logic';
import { importHref, importTargetOf } from '../route';

const answer = (nextRow: number, rowCount: number, status: ChunkAnswer['status'], done = false, replay = false): ChunkAnswer => ({ replay, status, nextRow, rowCount, counts: {}, done });

describe('column suggestions (the API header matching)', () => {
  it('matches labels and aliases without accents or case, one column per field', () => {
    // "I.C.E" reads as ICE (BUG-6: dotted abbreviations)
    expect(suggestMapping(CUSTOMERS_META, ['RAISON SOCIALE', 'I.C.E', 'Localité', 'Tél', 'Notes'])).toEqual({ name: 0, ice: 1, city: 2, phone: 3 });
    expect(suggestMapping(CUSTOMERS_META, ['Nom', 'ICE', 'Ville', 'Téléphone'])).toEqual({ name: 0, ice: 1, city: 2, phone: 3 });
    // a header serves one field only: the second "Nom" stays free
    expect(suggestMapping(CUSTOMERS_META, ['Nom', 'nom'])).toEqual({ name: 0 });
  });

  it('API mapping <-> one choice per column; unknown fields and columns out of range dropped', () => {
    const choices = choicesFromMapping(CUSTOMERS_META, 4, { name: 0, ice: 1, wage: 2, city: 9, phone: null });
    expect(choices).toEqual(['name', 'ice', '', '']);
    expect(mappingFromChoices(CUSTOMERS_META, ['', 'ice', 'name', 'city'])).toEqual({ name: 2, ice: 1, city: 3 });
  });

  it('choosing a field on a column takes it off the column that had it', () => {
    expect(chooseField(['name', 'ice', ''], 2, 'name')).toEqual(['', 'ice', 'name']);
    expect(chooseField(['name', 'ice', ''], 1, '')).toEqual(['name', '', '']);
  });

  it('required field without a column blocks the test', () => {
    expect(missingRequired(CUSTOMERS_META, ['', 'ice']).map((f) => f.key)).toEqual(['name']);
    expect(missingRequired(CUSTOMERS_META, ['name', ''])).toEqual([]);
  });

  it('required options: the typed total and the cutover date of opening invoices', () => {
    expect(missingOptions('customer_open_items', {}).map((o) => o.key)).toEqual(['cutoverDate', 'expectedTotalCentimes']);
    expect(missingOptions('customer_open_items', { cutoverDate: '2026-01-01', expectedTotalCentimes: 0 })).toEqual([]);
    expect(missingOptions('customers', {})).toEqual([]);
  });

  it('first values of a column (blanks left out, booleans in the screen words)', () => {
    expect(columnSample([['A', 1], [null, true], ['', false]], 1, { yes: 'oui', no: 'non' })).toEqual(['1', 'oui', 'non']);
    expect(columnSample([[true]], 0, { yes: 'Y', no: 'N' })).toEqual(['Y']);
  });

  it('a typed control total of 0 is refused here (the server starts at 1 centime); empty is "missing", not "invalid"', () => {
    expect(invalidOptions('customer_open_items', { expectedTotalCentimes: 0 }).map((o) => o.key)).toEqual(['expectedTotalCentimes']);
    expect(invalidOptions('supplier_open_items', { expectedTotalCentimes: 1 })).toEqual([]);
    expect(invalidOptions('customer_open_items', {})).toEqual([]);
  });

  it('the tender import offers its lots; options sent are the target own ones, empty ones left out', () => {
    expect((IMPORT_OPTIONS.tender_lines ?? []).map((o) => o.key)).toEqual(['tenderId', 'lotId']);
    expect(optionsToSend('tender_lines', { tenderId: 't1', lotId: null, other: 1 })).toEqual({ tenderId: 't1' });
    expect(optionsToSend('customer_open_items', { cutoverDate: '', expectedTotalCentimes: 500 })).toEqual({ expectedTotalCentimes: 500 });
  });

  it('every file refusal code is an API error code (the client keeps its code)', () => {
    for (const c of IMPORT_FILE_ERRORS) expect(API_ERROR_CODES).toContain(c);
  });
});

describe('progress and steps', () => {
  it('"1 300 / 4 812" with no-break spaces, and a whole percent', () => {
    expect(progressText(1300, 4812)).toBe('1\u00a0300 / 4\u00a0812');
    expect(progressPercent(1300, 4812)).toBe(27);
    expect(progressPercent(0, 0)).toBe(0);
  });

  it('a job reopens on the step of its status', () => {
    expect(stepOfStatus(null)).toBe('file');
    expect(stepOfStatus('mapped')).toBe('columns');
    expect(stepOfStatus('checking')).toBe('test');
    expect(stepOfStatus('importing')).toBe('import');
    expect(stepOfStatus('expired')).toBe('closed');
  });

  it('lines to import: partial = all but refused; all or nothing = none while one is refused', () => {
    expect(importableCount({ ok: 290, error: 10 }, 300, true)).toBe(290);
    expect(importableCount({ ok: 290, error: 10 }, 300, false)).toBe(0);
    expect(importableCount({ ok: 300 }, 300, false)).toBe(300);
  });

  it('the address: list target; a record target only on its own action; filters kept', () => {
    expect(importTargetOf(new URLSearchParams('import=new'), undefined, 'customers', 'contacts/contacts')).toBe('customers');
    expect(importTargetOf(new URLSearchParams('view=list'), undefined, 'customers', 'contacts/contacts')).toBeNull();
    expect(importTargetOf(new URLSearchParams('import=new&target=price_rules'), 'r1', undefined, 'ventes/listes-prix')).toBe('price_rules');
    expect(importTargetOf(new URLSearchParams('import=new&target=tender_lines'), 'r1', undefined, 'marches/appels-offres')).toBe('tender_lines');
    expect(importTargetOf(new URLSearchParams('import=new&target=site_opening_stock'), 'r1', undefined, 'chantiers/chantiers')).toBe('site_opening_stock');
    // a price list's import is refused on a tender, a bordereau on a price list, a list target on a record
    expect(importTargetOf(new URLSearchParams('import=new&target=price_rules'), 'r1', undefined, 'marches/appels-offres')).toBeNull();
    expect(importTargetOf(new URLSearchParams('import=new&target=tender_lines'), 'r1', undefined, 'ventes/listes-prix')).toBeNull();
    expect(importTargetOf(new URLSearchParams('import=new&target=customers'), 'r1', 'customers', 'contacts/contacts')).toBeNull();
    expect(importHref('?view=list&f=mine', 'new')).toBe('?view=list&f=mine&import=new');
  });
});

describe('chunk loop', () => {
  const noSleep = () => Promise.resolve();

  it('sends chunk after chunk from the server cursor until done', async () => {
    const send = vi.fn(async (from: number) => (from + 100 >= 300 ? answer(300, 300, 'checked', true) : answer(from + 100, 300, 'checking')));
    const seen: number[] = [];
    const end = await chunkLoop({ phase: 'check', fromRow: 0, send, onChunk: (a) => seen.push(a.nextRow), askPin: async () => true, sleep: noSleep });
    expect(end.kind).toBe('done');
    expect(send.mock.calls.map((c) => c[0])).toEqual([0, 100, 200]);
    expect(seen).toEqual([100, 200, 300]);
  });

  it('PIN asked mid-import: the same chunk is sent again once the PIN is accepted', async () => {
    let asked = false;
    const send = vi.fn(async (from: number) => {
      if (from === 100 && !asked) {
        asked = true;
        throw new ApiFailure(401, 'pin_required');
      }
      return from + 100 >= 300 ? answer(300, 300, 'done', true) : answer(from + 100, 300, 'importing');
    });
    const askPin = vi.fn(async () => true);
    const end = await chunkLoop({ phase: 'run', fromRow: 0, send, onChunk: () => undefined, askPin, sleep: noSleep });
    expect(end.kind).toBe('done');
    expect(askPin).toHaveBeenCalledTimes(1);
    expect(send.mock.calls.map((c) => c[0])).toEqual([0, 100, 100, 200]);
  });

  it('PIN dialog closed: paused where it stopped, nothing more sent', async () => {
    const send = vi.fn(async (from: number) => {
      if (from === 100) throw new ApiFailure(401, 'pin_required');
      return answer(from + 100, 300, 'importing');
    });
    const end = await chunkLoop({ phase: 'run', fromRow: 0, send, onChunk: () => undefined, askPin: async () => false, sleep: noSleep });
    expect(end).toMatchObject({ kind: 'paused', nextRow: 100, reason: 'pin_cancelled' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('a lost answer: the same fromRow again (the server answers a replay); gives up after the retries', async () => {
    let fails = 1;
    const send = vi.fn(async (from: number) => {
      if (from === 100 && fails-- > 0) throw new ApiFailure(0, 'network');
      return from + 100 >= 200 ? answer(200, 200, 'checked', true) : answer(from + 100, 200, 'checking');
    });
    expect((await chunkLoop({ phase: 'check', fromRow: 0, send, onChunk: () => undefined, askPin: async () => true, sleep: noSleep })).kind).toBe('done');
    expect(send.mock.calls.map((c) => c[0])).toEqual([0, 100, 100]);

    const down = vi.fn(async () => {
      throw new ApiFailure(503, 'internal');
    });
    const end = await chunkLoop({ phase: 'run', fromRow: 200, send: down, onChunk: () => undefined, askPin: async () => true, sleep: noSleep, retries: 2 });
    expect(end).toMatchObject({ kind: 'failed', nextRow: 200 });
    expect(down).toHaveBeenCalledTimes(3);
  });

  it('a refusal is not retried; an all-or-nothing file refused stops as "refused"', async () => {
    const forbidden = vi.fn(async () => {
      throw new ApiFailure(403, 'forbidden_role');
    });
    expect((await chunkLoop({ phase: 'check', fromRow: 0, send: forbidden, onChunk: () => undefined, askPin: async () => true, sleep: noSleep })).kind).toBe('failed');
    expect(forbidden).toHaveBeenCalledTimes(1);
    const refused = await chunkLoop({ phase: 'run', fromRow: 0, send: async () => answer(300, 300, 'checked'), onChunk: () => undefined, askPin: async () => true, sleep: noSleep });
    expect(refused.kind).toBe('refused');
  });

  it('"Arrêter": stops between chunks', async () => {
    let stop = false;
    const send = vi.fn(async (from: number) => {
      stop = true;
      return answer(from + 100, 300, 'checking');
    });
    const end = await chunkLoop({ phase: 'check', fromRow: 0, send, onChunk: () => undefined, askPin: async () => true, stopped: () => stop, sleep: noSleep });
    expect(end).toMatchObject({ kind: 'paused', nextRow: 100, reason: 'stopped' });
  });
});

describe('fix round A (QA 2026-11-20)', () => {
  it('BUG-10: the import count leaves out empty, footer, existing and already imported lines', () => {
    const tally = tallyLines([
      { status: 'ok', code: 'blank_line' },
      { status: 'warning', code: 'footer_skipped' },
      { status: 'warning', code: 'exists' },
      { status: 'warning', code: 'already_imported' },
      { status: 'warning', code: 'ice_padded' },
      { status: 'error', code: 'invalid_ice' },
      { status: 'ok', code: null },
    ]);
    expect(tally).toEqual({ blank_line: 1, footer_skipped: 1, exists: 1, already_imported: 1 });
    expect(importableCount({ ok: 2, warning: 4, error: 1 }, 7, true, tally)).toBe(2);
    expect(importableCount({ ok: 2, warning: 4, error: 1 }, 7, false, tally)).toBe(0);
    expect(importableCount({ ok: 3, warning: 4 }, 7, false, tally)).toBe(3);
    expect(shownCounts({ ok: 2, warning: 4, error: 1 }, 'check', tally)).toEqual({ ok: 1, warning: 4, error: 1 });
    expect(runSkippedCount([{ status: 'error', code: 'blank_line' }, { status: 'error', code: 'footer_skipped' }, { status: 'error', code: 'invalid_ice' }])).toBe(2);
    expect(shownCounts({ created: 3, error: 3 }, 'run', null, 2)).toEqual({ created: 3, error: 1 });
  });

  it('BUG-6: a column Mosaid keeps nowhere, or a personal one, says "non importée"; a column the person left does not', () => {
    expect(unimportedReason(CUSTOMERS_META, 'Adresse e-mail', '')).toBe('notKept');
    expect(unimportedReason(CUSTOMERS_META, 'CIN gérant', '')).toBe('personal');
    expect(unimportedReason(CUSTOMERS_META, 'Ville', '')).toBeNull();
    expect(unimportedReason(CUSTOMERS_META, 'Adresse e-mail', 'city')).toBeNull();
    expect(unimportedReason(CUSTOMERS_META, 'Remarque', '')).toBeNull();
  });

  it("2026-12-22: the real customers import takes the e-mail column, so its note is gone; suppliers still say it", () => {
    for (const header of ['E-mail', 'Adresse e-mail', 'Courriel', 'البريد الإلكتروني']) {
      expect(suggestMapping(CUSTOMERS_IMPORT_META, ['Nom', header]), header).toEqual({ name: 0, email: 1 });
      // left to "Ne pas importer" by the person: no false reason beside it
      expect(unimportedReason(CUSTOMERS_IMPORT_META, header, ''), header).toBeNull();
      expect(suggestMapping(SUPPLIERS_IMPORT_META, ['Nom', header]), header).toEqual({ name: 0 });
      expect(unimportedReason(SUPPLIERS_IMPORT_META, header, ''), header).toBe('notKept');
    }
    expect(unimportedReason(CUSTOMERS_IMPORT_META, 'Fax', '')).toBe('notKept');
  });

  it('BUG-7: a formula with no saved value is never shown as our marker', () => {
    expect(columnSample([[FORMULA_NO_VALUE], ['Atlas']], 0, { yes: 'oui', no: 'non', formula: 'formule sans valeur' })).toEqual(['formule sans valeur', 'Atlas']);
    expect(shownCells([FORMULA_NO_VALUE, 'Fès', null, ''])).toEqual(['Fès']);
  });

  it('BUG-8: a too-long cell refusal says where', () => {
    expect(refusalSentence(new FileRefusal('cell_too_long', { line: 3, column: 'Nom', max: 2000 }))).toBe('Cellule trop longue ligne 3, colonne « Nom » (2000 caractères au plus).');
    expect(refusalSentence(new FileRefusal('cell_too_long'))).toBeNull();
    expect(refusalSentence(new Error('x'))).toBeNull();
    expect(problemKey(new ApiFailure(409, 'import_column_pruned'))).toBe('import_column_pruned');
  });
});

describe('S2-2: "Montant TTC" as the open amount', () => {
  const meta = CUSTOMER_OPEN_ITEMS_IMPORT_META;
  const headers = ['N° facture', 'Client', 'Date', 'Montant TTC', 'Réglé'];
  it('not suggested; chosen by hand beside an unchosen "Réglé": a warning, gone once "Réglé" is chosen elsewhere or the column is not TTC', () => {
    expect(suggestMapping(meta, headers).amount).toBeUndefined();
    const choices = ['reference', 'partner', 'date', 'amount', ''];
    expect(mappingWarning(meta, headers, choices)).toMatch(/^attention : « Reste à payer » est lu dans la colonne « Montant TTC » alors que le fichier a une colonne « Réglé »/);
    expect(mappingWarning(meta, headers, ['reference', 'partner', 'date', '', ''])).toBeNull();
    expect(mappingWarning(meta, ['N° facture', 'Client', 'Date', 'Reste dû', 'Réglé'], choices)).toBeNull();
    expect(mappingWarning(CUSTOMERS_META, headers, ['', '', '', '', ''])).toBeNull();
  });
});

describe('#505: open-items amountSigned satisfies required amount', () => {
  it('missingRequired accepts amountSigned alone, amount alone, or both, and still blocks when neither is mapped', () => {
    for (const meta of [CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META]) {
      expect(missingRequired(meta, ['reference', 'partner', 'date', 'amountSigned'])).toEqual([]);
      expect(missingRequired(meta, ['reference', 'partner', 'date', 'amount'])).toEqual([]);
      expect(missingRequired(meta, ['reference', 'partner', 'date', 'amount', 'amountSigned'])).toEqual([]);
      expect(missingRequired(meta, ['reference', 'partner', 'date', '']).map((f) => f.key)).toEqual(['amount']);

      const headers = ['name', 'partner_id', 'invoice_date', 'amount_residual_signed', 'move_type'];
      const suggested = suggestMapping(meta, headers);
      expect(suggested.amount).toBeUndefined();
      expect(suggested.amountSigned).toBe(3);
      expect(missingRequired(meta, choicesFromMapping(meta, headers.length, suggested))).toEqual([]);
    }
  });
});
