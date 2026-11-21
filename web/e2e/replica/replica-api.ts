// The API as the replica gates see it: signed in, Ventes rights, 308 invented quotes (the reference list
// shows "1-80 / 308", so the pager text has the same width).
import type { Page } from '@playwright/test';
import { mePermissions } from '@erp/contract';
import { fixture } from '../../src/api/transport';
import { achatsServer } from '../../src/apps/achats/fixtures';
import { chatterServer, demoThread } from '../../src/apps/chatter-fixtures';
import { comptaServer } from '../../src/apps/comptabilite/fixtures';
import { demoFixtures } from '../../src/apps/fixtures';
import { driveServer } from '../../src/apps/documents/fixtures';
import { demoCustomers } from '../../src/apps/ventes/clients.fixtures';
import { demoOrders, ordersServer, ordersState } from '../../src/apps/ventes/commandes.fixtures';
import { invoicingServer } from '../../src/apps/ventes/factures.fixtures';
import { aggregateFixture, calendarFixture, demoQuotes, quotesFixture } from '../../src/apps/ventes/fixtures';
import { formServer, mockApi, signedIn, withoutItems } from '../mock-api';
import { demoProducts, productsServer } from '../../src/apps/ventes/produits.fixtures';
import { withInventaire } from '../../src/apps/inventaire/fixtures';
import { withProjets } from '../../src/apps/projets/fixtures';
import { withFabrication } from '../../src/apps/fabrication/fixtures';
import { workersServer } from '../../src/apps/employes/fixtures';
import { adminServer } from '../../src/apps/parametres/fixtures';
import { devicesList } from '@erp/contract';

export async function replicaApi(page: Page, extra: Record<string, unknown>) {
  const routes = { ...signedIn };
  for (const [path, body] of Object.entries(extra)) routes[`GET ${path}`] = { status: 200, body };
  await mockApi(page, {
    routes,
    // W7a / W7b / W8: Inventaire, Fabrication and Projets fixtures answer only the ops nobody above answers
    ops: withProjets(withFabrication(withInventaire([
      // invoicing live, as the reference account (C-11 draft without the not-live notice)
      // W12: devices.list comes from the invented admin server (Paramètres › Appareils)
      ...demoFixtures({ invoicingLive: true }).filter((f) => f.op !== mePermissions && f.op !== devicesList),
      // costs.view + stock_value.view: the reference's Produits list shows Coût; catalog.edit: the product form is editable;
      // company.edit: the live tick of V-20 Paramètres (the reference account is an administrator)
      // W3: the accountant's codes (the reference account is an administrator: every Comptabilité menu)
      fixture(mePermissions, [
        'sales.view', 'sales.manage', 'sales.post', 'partners.view', 'partners.edit', 'catalog.edit', 'costs.view', 'stock_value.view', 'company.edit',
        'payments.view', 'payments.record', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'supplier_payments.view', 'supplier_payments.record', 'cash.view', 'purchase_prices.view',
        // the ledger menus (Comptabilité): the reference account sees every entry
        'ledger.view', 'ledger.post_manual', 'ledger.setup', 'periods.close',
        // W5: the reference account manages Documents (every Configuration entry)
        'drive.view', 'drive.upload', 'drive.manage', 'employees.view', 'audit.view',
        // W7a: the Inventaire tile needs stock.view_movements
        'stock.view_movements', 'stock.post',
        // W8: the reference account manages projects and tasks
        'projects.manage', 'projects.close', 'projects.assign_run', 'tasks.manage', 'timesheets.log', 'timesheets.approve',
        // W7b: the Fabrication tile needs production.manage or production.confirm
        'production.manage', 'production.confirm',
        // W12: the reference account manages employees (wages too) and users
        'employees.edit', 'wages.view', 'wages.edit', 'users.manage',
      ]),
      // W12 Employés (invented workers, drawn faces) and Paramètres (people, roles, devices)
      ...workersServer().entries,
      ...adminServer({ fresh: true }).entries,
      // W5 Documents: the invented Drive (folders, papers, tags, quota)
      ...driveServer().entries,
      // W4: the reference RFQ list shows "1-80 / N" pages; 80 invented orders + the seven of the form states
      ...achatsServer({ extra: 90 }).entries,
      quotesFixture(demoQuotes(308)),
      aggregateFixture(demoQuotes(308)),
      calendarFixture(demoQuotes(308)),
      // the reference Clients kanban shows "1-80 / 211" (224 invented customers, 13 archived)
      ...withoutItems(formServer(demoCustomers(224)).entries),
      // the reference Produits kanban / list shows "1-80 / 10000+"
      ...productsServer(demoProducts(10000)).entries,
      // the reference Commandes list shows "1-80 / 610"
      ...((orders) => {
        const inv = invoicingServer(orders, { live: true });
        return [...ordersServer(undefined, orders), ...inv.entries, ...comptaServer({ invoices: inv.invoices }).entries];
      })(ordersState(demoOrders(610))),
      // the reference thread, plus one older invented note so the page can scroll the chatter to where the
      // reference shows it (the thread under the top bar is data, masked in gate 2)
      ...chatterServer({ items: [...demoThread(), { ...demoThread()[1]!, id: 'note-older', kind: 'note', at: '2026-11-15T10:00:00Z', cursorAt: '2026-11-15T10:00:00Z', body: 'Premier contact avec le client.' }] }).entries,
    ]))),
  });
}
