// Boîte de réception (WhatsApp inbox, slice S1 = the upload path; Mosaid only, no Odoo tile; plan
// docs/superpowers/plans/2026-11-18-whatsapp-inbox.md "Web screens"). One page: the list with the class counters on
// the left (inbox.counts / inbox.list), "Téléverser" (POST /v1/files?kind=inbox then inbox.upload) and the item form
// at ?item=<id> (inbox.get: the pages left, the read fields right, the actions by right and state).
// The tile shows with inbox.submit (a sender: "Mes envois", no amounts) or inbox.view (the office).
// 1310: « Propositions de Mosaid IA » (proposals.tsx): the transfers, client / supplier records and filings the
// assistant prepared, decided here; shown to whoever may see one kind (the server filters each row).
import type { AppDef } from '../registry';
import { grants } from '../permissions';

export const canImportBill = (granted: ReadonlySet<string>) =>
  grants(granted, ['purchases.view', 'purchases.draft', 'inbox.submit', 'inbox.view', 'inbox.process']);

export const INBOX: AppDef = {
  id: 'inbox',
  nameKey: 'inbox:app',
  icon: 'documents',
  hue: 'teal',
  needs: [],
  menu: [
    { id: 'boite', labelKey: 'inbox:menu.boite', action: 'boite' },
    { id: 'propositions-ia', labelKey: 'inbox:menu.propositions', action: 'propositions-ia' },
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    boite: { titleKey: 'inbox:title', needs: [], anyOf: ['inbox.submit', 'inbox.view'], views: [] },
    'propositions-ia': { titleKey: 'inbox:proposals.title', needs: [], anyOf: ['stock.view_movements', 'partners.view', 'drive.view'], views: [] },
  },
};
