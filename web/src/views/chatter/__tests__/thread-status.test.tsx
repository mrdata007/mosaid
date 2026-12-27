// STK-08.3 (Atelier Bois swarm 2026-11-26): confirming a purchase order logged "Brouillon → Devis envoyé" (the
// quote's word for 'sent'); a purchase order's states read as on its own badge.
import { render, screen } from '@testing-library/react';
import { beforeAll, expect, it } from 'vitest';
import { i18n } from '../../../i18n';
import { demoThread } from '../../../apps/chatter-fixtures';
import { Thread } from '../Thread';

beforeAll(async () => {
  await i18n.loadNamespaces(['achats', 'ventes', 'views']);
});

const tracking = (oldValue: string, newValue: string) => [{ ...demoThread()[0]!, oldValue, newValue }];

it('purchase order: draft -> sent reads "Demande de prix → Commande", never "Devis envoyé"', () => {
  render(<Thread items={tracking('draft', 'sent')} now={new Date('2026-11-26T12:00:00Z')} recordType="purchase_order" />);
  expect(screen.getByText(/Demande de prix/)).toBeInTheDocument();
  expect(screen.getByText(/Commande/)).toBeInTheDocument();
  expect(screen.queryByText(/Devis envoyé/)).toBeNull();
});

it('another record keeps the shared words (a quote: Devis envoyé)', () => {
  render(<Thread items={tracking('draft', 'sent')} now={new Date('2026-11-26T12:00:00Z')} recordType="quote" />);
  expect(screen.getByText(/Devis envoyé|Envoyé/)).toBeInTheDocument();
});

// The thread may not read an app's namespace (lazy-ns), so `views` carries a copy of each badge's words: it must not drift.
const BADGE_WORDS: Record<string, string> = {
  quote: 'ventes:devis.status', sales_order: 'ventes:commandes.status', invoice: 'ventes:factures.status',
  delivery_note: 'ventes:aFacturer.deliveries.status', purchase_order: 'achats:status', receipt: 'achats:receipts.status',
  expense: 'accueil:expenses.status', payment: 'compta:paiements.status', production_run: 'fabrication:runs.status',
  opportunity: 'crm:state', project: 'projet:status', project_task: 'projet:taskState', tender: 'marches:stage',
  public_contract: 'marches:contractStatus', decompte: 'marches:decompteStatus', guarantee: 'marches:guaranteeStatus',
};

it.each(['fr', 'ar'])('%s: the thread says each status with the words of the record\'s own badge', async (lng) => {
  await i18n.changeLanguage(lng);
  await i18n.loadNamespaces(['views', ...new Set(Object.values(BADGE_WORDS).map((key) => key.split(':')[0]!))]);
  for (const [type, key] of Object.entries(BADGE_WORDS)) {
    const [ns, path] = key.split(':') as [string, string];
    const badge = i18n.getResource(lng, ns, path) as Record<string, string>;
    const copy = i18n.getResource(lng, 'views', `chatter.recordStatus.${type}`) as Record<string, string>;
    expect(copy, type).toEqual(badge);
  }
  await i18n.changeLanguage('fr');
});

