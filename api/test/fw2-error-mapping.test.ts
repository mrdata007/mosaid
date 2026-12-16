// FW2 (UX audit 2026-12-01): the refusals the web now answers with their own message and next step reach it as their own
// code and status, never as 500 internal (no database needed: mapDbError on the error a business function raises).
// MOS-UX-007: bills.confirm's duplicate_document is a 409 the web names ("Réponse inattendue" was the web's mapping, not
// the server's); MOS-UX-006 delivery_required, MOS-UX-011 missing_mentions (400); MOS-UX-015 insufficient_stock (409).
import { describe, expect, it } from 'vitest';
import { mapDbError } from '../src/errors.js';

const raised = (code: string) => Object.assign(new Error(code), { code: 'P0001', message: code });

describe('FW2: the blocking refusals keep their code and status', () => {
  it.each([
    ['duplicate_document', 409],
    ['delivery_required', 400],
    ['missing_mentions', 400],
    ['insufficient_stock', 409],
    ['test_company_ledger_disabled', 409],
    ['test_company_delivery_disabled', 409],
    ['test_company_connectors_disabled', 409],
  ] as const)('%s -> %i', (code, status) => {
    expect(mapDbError(raised(code))).toEqual({ status, code });
  });
});
