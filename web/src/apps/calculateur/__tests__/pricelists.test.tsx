// Supplier price lists (Calculateur, phase 2c): the line picker (which list this calculation looks at, rows of the line's unit
// only, one tap to use, frozen = locked), the unit rule shared with the server, and the importer's options for the target
// (supplier typed, list date starting today in Western digits, the file's name filled by the screen, the address of the import).
import { calcPriceListRows, calcPriceListSelect, calcPriceListUseLine, calcPriceLists, type CalcEstimate } from '@erp/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../i18n';
import '../../../i18n/ns/calc';
import { IMPORT_OPTIONS, localToday, missingOptions, optionsToSend, startingOptions, withFileName } from '../../../views/import/logic';
import { importTargetOf } from '../../../views/import/route';
import type { CalcLine } from '../logic';
import { PriceListPicker, unitFits, unitNorm } from '../pricelists';

const callOp = vi.fn();
const reads = new Map<string, unknown>();
vi.mock('../../../api/query', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../api/query')>();
  return {
    ...real,
    useApiClient: () => ({ callOp }),
    useOp: (op: { name: string }, input: unknown, opts?: { enabled?: boolean }) => {
      const data = opts?.enabled === false ? undefined : reads.get(`${op.name}:${JSON.stringify(input)}`) ?? reads.get(op.name);
      return { data, isPending: data === undefined && opts?.enabled !== false, isError: false, error: null, refetch: vi.fn() };
    },
  };
});

const list = (o: Partial<{ id: string; name: string; rows: number; selected: boolean }> = {}) => ({
  id: 'l1', name: 'Liste Sotrafer 2026-12-05', supplier: 'Sotrafer', listDate: '2026-12-05', sourceFile: 'sotrafer.csv', rows: 3, selected: false, updatedAt: '2026-12-05T10:00:00Z', ...o,
});
const row = (o: Record<string, unknown> = {}) => ({
  id: 'r1', listId: 'l1', ref: 'IPE200', refKey: 'ipe200', designation: 'Profilé IPE 200', unit: 'kg', unitCostCentimes: 1040, vatRateBp: 2000, supplier: null, priceDate: '2026-12-01', version: 1, ...o,
});
const estimate = (o: Partial<CalcEstimate> = {}) => ({ id: 'e1', revision: 7, frozen: false, ...o }) as unknown as CalcEstimate;
const line = (unit: string | null) => ({ id: 'ln1', unit, label: 'Profilé' }) as unknown as CalcLine;

function show(e: CalcEstimate, l: CalcLine, onDone = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PriceListPicker e={e} l={l} onDone={onDone} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return onDone;
}

beforeEach(() => {
  callOp.mockReset();
  callOp.mockResolvedValue({ ok: true, revision: 8 });
  reads.clear();
});
afterEach(() => cleanup());

describe('the line picker', () => {
  it('no list yet: says so and points to the import page', () => {
    reads.set(calcPriceLists.name, []);
    show(estimate(), line('kg'));
    expect(screen.getByText(/pas encore importé de liste de prix/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Importer une liste' }).getAttribute('href')).toBe('/a/calculateur/listes-prix');
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('lists but none chosen: the choice is offered, no row is shown; choosing sends the calculation and the list', async () => {
    reads.set(calcPriceLists.name, [list(), list({ id: 'l2', name: 'Liste Metalnor 2026-12-01' })]);
    show(estimate(), line('kg'));
    const select = screen.getByRole('combobox', { name: /Liste de prix de ce calcul/ });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Aucune liste', 'Liste Sotrafer 2026-12-05', 'Liste Metalnor 2026-12-01']);
    expect(screen.queryByRole('button', { name: 'Utiliser ce prix' })).toBeNull();
    await userEvent.selectOptions(select, 'l2');
    expect(callOp).toHaveBeenCalledWith(calcPriceListSelect, { id: 'e1', listId: 'l2' });
    await userEvent.selectOptions(select, '');
    expect(callOp).toHaveBeenLastCalledWith(calcPriceListSelect, { id: 'e1', listId: null });
  });

  it('the chosen list shows its rows with price HT per unit; only rows of the line unit (or no unit) can be used; one tap uses one', async () => {
    reads.set(calcPriceLists.name, [list({ selected: true })]);
    reads.set(calcPriceListRows.name, [
      row(),
      row({ id: 'r2', ref: 'TOL10', designation: 'Tôle 10 mm', unit: 'm²', unitCostCentimes: 7850 }),
      row({ id: 'r3', ref: null, designation: 'Heure de pose', unit: null, unitCostCentimes: 15000, vatRateBp: null, priceDate: null }),
    ]);
    const onDone = show(estimate(), line('kg'));
    expect(screen.getByText('Profilé IPE 200')).toBeTruthy();
    expect(screen.getByText('Tôle 10 mm')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Utiliser ce prix' })).toHaveLength(1); // kg only: not m², not the row with no unit
    expect(screen.getByText(/Seuls les articles dans l’unité de la ligne \(kg\)/)).toBeTruthy();
    expect(document.body.textContent).toMatch(/Réf\. IPE200/);
    expect(document.body.textContent).toMatch(/TVA 20 %/);
    await userEvent.click(screen.getAllByRole('button', { name: 'Utiliser ce prix' })[0]!);
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(callOp).toHaveBeenCalledWith(calcPriceListUseLine, { id: 'e1', revision: 7, lineId: 'ln1', rowId: 'r1' });
  });

  it('a decided calculation cannot switch or use a price', () => {
    reads.set(calcPriceLists.name, [list({ selected: true })]);
    reads.set(calcPriceListRows.name, [row()]);
    show(estimate({ frozen: true }), line('kg'));
    expect((screen.getByRole('combobox', { name: /Liste de prix de ce calcul/ }) as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Utiliser ce prix' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the unit rule (the same as the server: no silent conversion)', () => {
  it('a unit written another way is the same unit; a row with no unit fits only a line with no unit; another unit does not', () => {
    expect(unitNorm('Unité')).toBe('u');
    expect(unitNorm('M2')).toBe('m²');
    expect(unitFits('m2', 'm²')).toBe(true);
    expect(unitFits(null, 'kg')).toBe(false);
    expect(unitFits('kg', null)).toBe(false);
    expect(unitFits(null, null)).toBe(true);
    expect(unitFits('', null)).toBe(true);
    expect(unitFits('kg', 't')).toBe(false);
  });
});

describe('the importer options of the target', () => {
  it('supplier typed and list date required; the file name is never shown or typed', () => {
    expect(IMPORT_OPTIONS.calc_price_list!.map((o) => [o.key, o.kind, Boolean(o.required)])).toEqual([['supplier', 'text', true], ['listDate', 'date', true], ['sourceFile', 'fileName', false]]);
    expect(missingOptions('calc_price_list', {}).map((o) => o.key)).toEqual(['supplier', 'listDate']);
    expect(missingOptions('calc_price_list', { supplier: 'Sotrafer', listDate: '2026-12-05' })).toEqual([]);
  });

  it("the list date starts on today's day in Western digits; the file's name is added when the mapping is sent", () => {
    expect(localToday(new Date(2026, 11, 5, 23, 59))).toBe('2026-12-05');
    expect(localToday(new Date(2026, 0, 9))).toBe('2026-01-09');
    expect(startingOptions('calc_price_list', new Date(2026, 11, 5))).toEqual({ listDate: '2026-12-05' });
    expect(startingOptions('customers')).toEqual({});
    const sent = optionsToSend('calc_price_list', withFileName('calc_price_list', { supplier: 'Sotrafer', listDate: '2026-12-05', extra: 'x' }, 'sotrafer déc.xlsx'));
    expect(sent).toEqual({ supplier: 'Sotrafer', listDate: '2026-12-05', sourceFile: 'sotrafer déc.xlsx' });
    expect(withFileName('calc_price_list', {}, 'a'.repeat(300))).toEqual({ sourceFile: 'a'.repeat(200) });
    expect(withFileName('customers', { a: 1 }, 'f.csv')).toEqual({ a: 1 });
  });

  it('the import opens on the price-list action itself (no record), and nowhere else', () => {
    expect(importTargetOf(new URLSearchParams('import=new'), undefined, undefined, 'calculateur/listes-prix')).toBe('calc_price_list');
    expect(importTargetOf(new URLSearchParams('import=recent'), undefined, undefined, 'calculateur/listes-prix')).toBe('calc_price_list');
    expect(importTargetOf(new URLSearchParams('view=list'), undefined, undefined, 'calculateur/listes-prix')).toBeNull();
    expect(importTargetOf(new URLSearchParams('import=new'), undefined, undefined, 'calculateur/tarifs')).toBeNull();
    expect(importTargetOf(new URLSearchParams('import=new&target=calc_price_list'), 'r1', undefined, 'calculateur/listes-prix')).toBeNull();
  });
});
