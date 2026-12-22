// Web connection audit L1 (a many2one value opens its record), L12 (recordPath complete) and B7 (a supplier
// payment opens the supplier payments, not the customer ones).
import { mePermissions, supplierPaymentsGet } from '@erp/contract';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { PermissionsProvider } from '../../shell/context';
import { FieldRow } from '../../views/form/widgets';
import type { FieldDef, Option } from '../../views/form/types';
import { recordPath as drivePath } from '../documents/logic';
import { APPS } from '../registry';
import { grantedRecordPath, recordPath, RECORD_TARGETS } from '../record-links';
import { useRecordLink } from '../useRecordLink';

const ID = '00000000-0000-4000-8000-000000000123';
const OUT_PAYMENT = {
  id: ID, number: 7, year: 2026, method: 'transfer' as const, status: 'recorded' as const, amountCentimes: 100_00, allocatedCentimes: 100_00, paidOn: '2026-11-10',
  dueDate: null, partnerId: null, partnerName: 'Fournisseur', instrumentNumber: null, direction: 'out' as const, bankName: null, drawerName: null, note: null,
  createdAt: '2026-11-10T10:00:00Z', allocations: [],
};

function renderWith(perms: string[], ui: React.ReactNode, ops: FixtureEntry[] = []) {
  const transport = fixtureTransport([fixture(mePermissions, perms), ...ops], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } });
  const router = createMemoryRouter([{ path: '*', element: <PermissionsProvider>{ui}</PermissionsProvider> }], { initialEntries: ['/x'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  return { router, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('record map (L12 / B7)', () => {
  it.each([
    ['delivery_note', '/a/inventaire/livraisons'],
    ['production_run', '/a/fabrication/ordres'],
    ['project', '/a/projet/projets'],
    ['project_task', '/a/projet/taches'],
    ['employee', '/a/employes/employes'],
    ['tender', '/a/marches/appels-offres'],
    ['guarantee', '/a/marches/cautions'],
    ['public_contract', '/a/marches/contrats'],
    ['supplier_payment', '/a/comptabilite/paiements-fournisseurs'],
    ['payment', '/a/comptabilite/paiements'],
    ['quote', '/a/ventes/devis'],
  ])('%s opens %s (Drive keeps the same map)', (type, base) => {
    expect(recordPath(type, 'r 1')).toBe(`${base}/r%201`);
    expect(drivePath(type, 'r 1')).toBe(`${base}/r%201`);
  });

  it('an expense opens alone in Mosaid Finance › Dépenses (1595), for who sees that page; an unknown type has no screen', () => {
    expect(recordPath('expense', 'e 1')).toBe('/a/finance/depenses?id=e%201');
    const g = (codes: string[]) => new Set(codes);
    expect(grantedRecordPath(APPS, g(['expenses.view', 'finance:enabled']), 'expense', 'e1')).toBe('/a/finance/depenses?id=e1');
    expect(grantedRecordPath(APPS, g(['expenses.view']), 'expense', 'e1')).toBeNull();
    expect(grantedRecordPath(APPS, g(['finance:enabled', 'finance:cash']), 'expense', 'e1')).toBeNull();
    expect(recordPath('nope', 'e1')).toBeNull();
    expect(recordPath('toString', 'e1')).toBeNull();
  });

  it('every target is a real action of the registry', () => {
    for (const targets of Object.values(RECORD_TARGETS)) for (const [app, action] of targets) expect(APPS.find((a) => a.id === app)?.actions[action], `${app}/${action}`).toBeDefined();
  });

  it('a link only when the target app and action are granted; the first granted screen wins', () => {
    const g = (codes: string[]) => new Set(codes);
    // Livraisons sits in Inventaire (stock.view_movements) and needs sales.view
    expect(grantedRecordPath(APPS, g(['sales.view']), 'delivery_note', 'd')).toBeNull();
    expect(grantedRecordPath(APPS, g(['sales.view', 'stock.view_movements']), 'delivery_note', 'd')).toBe('/a/inventaire/livraisons/d');
    expect(grantedRecordPath(APPS, g(['partners.view']), 'customer', 'c')).toBeNull();
    expect(grantedRecordPath(APPS, g(['partners.view', 'sales.view']), 'customer', 'c')).toBe('/a/ventes/clients/c');
    expect(grantedRecordPath(APPS, g(['partners.view']), 'supplier', 's')).toBeNull();
    expect(grantedRecordPath(APPS, g(['partners.view', 'purchases.view']), 'supplier', 's')).toBe('/a/comptabilite/fournisseurs/s');
    expect(grantedRecordPath(APPS, g([]), 'tender', 't')).toBeNull();
    expect(grantedRecordPath(APPS, g(['tenders.view']), 'tender', 't')).toBe('/a/marches/appels-offres/t');
    // Contrats sits in Marchés (tenders.view) and needs contracts.view
    expect(grantedRecordPath(APPS, g(['tenders.view']), 'public_contract', 'k')).toBeNull();
    expect(grantedRecordPath(APPS, g(['contracts.view']), 'public_contract', 'k')).toBeNull();
    expect(grantedRecordPath(APPS, g(['tenders.view', 'contracts.view']), 'public_contract', 'k')).toBe('/a/marches/contrats/k');
    expect(grantedRecordPath(APPS, g(['employees.view']), 'employee', 'e')).toBe('/a/employes/employes/e');
  });
});

function LinkProbe({ type, id }: { type: string; id: string }) {
  const to = useRecordLink(type, id);
  return <p data-testid="to">{to ?? 'none'}</p>;
}

describe('useRecordLink (B7: payments by direction)', () => {
  it('a supplier payment opens Paiements fournisseurs', async () => {
    renderWith(['supplier_payments.view', 'payments.view'], <LinkProbe type="payment" id={ID} />, [fixture(supplierPaymentsGet, OUT_PAYMENT)]);
    expect(await screen.findByText(`/a/comptabilite/paiements-fournisseurs/${ID}`)).toBeInTheDocument();
  });

  it('a customer payment (supplier_payments.get answers null) opens Paiements', async () => {
    renderWith(['supplier_payments.view', 'payments.view'], <LinkProbe type="payment" id={ID} />, [fixture(supplierPaymentsGet, null)]);
    expect(await screen.findByText(`/a/comptabilite/paiements/${ID}`)).toBeInTheDocument();
  });

  it('without supplier_payments.view nothing is asked; without payments.view no link either', async () => {
    const { calls } = renderWith(['sales.view'], <LinkProbe type="payment" id={ID} />);
    expect(await screen.findByText('none')).toBeInTheDocument();
    expect(calls('supplier_payments.get')).toEqual([]);
  });
});

type Draft = { customer: Option | null };
const customerField = (o: Partial<FieldDef<Draft, null>> = {}): FieldDef<Draft, null> => ({
  id: 'customer',
  labelKey: 'ventes:devisForm.customer',
  widget: 'many2one',
  get: (d) => d.customer,
  set: (d, v) => ({ ...d, customer: (v as Option | null) ?? null }),
  source: { useOptions: () => ({ options: [{ value: 'c2', label: 'Autre client' }], loading: false }) },
  opens: 'customer',
  ...o,
});

function Row({ def, editable, onChange = () => undefined }: { def: FieldDef<Draft, null>; editable: boolean; onChange?: (d: Draft) => void }) {
  return <FieldRow def={def} draft={{ customer: { value: 'c1', label: 'Client Démo' } }} rec={null} editable={editable} onChange={onChange} />;
}

describe('many2one opens its record (L1)', () => {
  it('read-only: the value is a link to the record', async () => {
    renderWith(['sales.view', 'partners.view'], <Row def={customerField()} editable={false} />);
    expect(await screen.findByRole('link', { name: 'Client Démo' })).toHaveAttribute('href', '/a/ventes/clients/c1');
  });

  it('editable: the picker still works and an arrow opens the record', async () => {
    const user = userEvent.setup();
    let picked: Draft | null = null;
    renderWith(['sales.view', 'partners.view'], <Row def={customerField()} editable onChange={(d) => (picked = d)} />);
    expect(await screen.findByRole('link', { name: 'Ouvrir la fiche : Client Démo' })).toHaveAttribute('href', '/a/ventes/clients/c1');
    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Autre client' }));
    expect(picked).toEqual({ customer: { value: 'c2', label: 'Autre client' } });
  });

  it('no link when the person may not open the customers', async () => {
    renderWith(['sales.view'], <Row def={customerField()} editable={false} />);
    expect(await screen.findByText('Client Démo')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('a path function is used as given; no `opens` = plain text as before', async () => {
    renderWith(['sales.view'], <>
      <Row def={customerField({ id: 'a', opens: (v) => `/x/${v.value}` })} editable={false} />
      <Row def={customerField({ id: 'b', opens: undefined })} editable={false} />
    </>);
    expect(await screen.findByRole('link', { name: 'Client Démo' })).toHaveAttribute('href', '/x/c1');
    expect(screen.getAllByText('Client Démo')).toHaveLength(2);
  });
});
