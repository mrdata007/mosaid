// UI audit 2026-12-25 (H7, M6): one card, one table and one record layout per kind of record, whatever the app.
import { describe, expect, it } from 'vitest';
import { SCREENS as ACHATS } from '../achats/screens';
import { SCREENS as COMPTA } from '../comptabilite/screens';
import { SCREENS as CONTACTS } from '../contacts/screens';
import { SCREENS as VENTES } from '../ventes/screens';

describe('the same list in every app', () => {
  it('customers share their cards and record layout', () => {
    for (const other of [COMPTA.clients!, CONTACTS.contacts!]) {
      expect(other.kanban).toBe(VENTES.clients!.kanban);
      expect(other.form).toBe(VENTES.clients!.form);
    }
  });

  it('suppliers share their cards and record layout', () => {
    for (const other of [COMPTA.fournisseurs!, CONTACTS.fournisseurs!]) {
      expect(other.kanban).toBe(ACHATS.fournisseurs!.kanban);
      expect(other.form).toBe(ACHATS.fournisseurs!.form);
    }
  });

  it('customer invoices share their table', () => {
    expect(COMPTA.factures!.list).toBe(VENTES.factures!.list);
  });
});
