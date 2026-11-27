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

it('purchase order: draft -> sent reads "Demande de prix → Bon de commande", never "Devis envoyé"', () => {
  render(<Thread items={tracking('draft', 'sent')} now={new Date('2026-11-26T12:00:00Z')} recordType="purchase_order" />);
  expect(screen.getByText(/Demande de prix/)).toBeInTheDocument();
  expect(screen.getByText(/Bon de commande/)).toBeInTheDocument();
  expect(screen.queryByText(/Devis envoyé/)).toBeNull();
});

it('another record keeps the shared words (a quote: Devis envoyé)', () => {
  render(<Thread items={tracking('draft', 'sent')} now={new Date('2026-11-26T12:00:00Z')} recordType="quote" />);
  expect(screen.getByText(/Devis envoyé|Envoyé/)).toBeInTheDocument();
});
