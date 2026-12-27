// Round 12, M2: a history never prints what the database stores (true/false, status codes, ISO dates, centimes,
// "12.000"), whatever the record type, in French and in Arabic.
import { render } from '@testing-library/react';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { i18n, setLanguage } from '../../../i18n';
import { demoThread } from '../../../apps/chatter-fixtures';
import { Thread, type ThreadItem } from '../Thread';

beforeAll(async () => {
  await i18n.loadNamespaces(['views']);
});
afterAll(async () => {
  await setLanguage('fr');
});

// every status column that is tracked, with every code its type can hold (db/migrations)
const STATUSES: Record<string, string[]> = {
  quote: ['draft', 'sent', 'accepted', 'refused', 'expired', 'cancelled'],
  sales_order: ['open', 'closed', 'cancelled'],
  delivery_note: ['draft', 'posted', 'cancelled'],
  invoice: ['draft', 'posted', 'cancelled'],
  purchase_order: ['draft', 'sent', 'closed', 'cancelled'],
  receipt: ['draft', 'posted', 'cancelled'],
  supplier_invoice: ['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled'],
  payment: ['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed'],
  expense: ['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled'],
  production_run: ['open', 'closed', 'cancelled'],
  project: ['draft', 'accepted', 'closed', 'cancelled'],
  project_task: ['in_progress', 'changes_requested', 'approved', 'done', 'cancelled'],
  tender: ['repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu', 'annule'],
  guarantee: ['a_constituer', 'active', 'a_liberer', 'mainlevee_demandee', 'liberee', 'saisie'],
  public_contract: ['notifie', 'en_cours', 'ajourne', 'recu_provisoire', 'recu_definitif', 'solde', 'resilie'],
  decompte: ['brouillon', 'propose', 'approuve', 'facture'],
  opportunity: ['open', 'won', 'lost'],
};

const line = (kind: ThreadItem['valueKind'], field: string, oldValue: string | null, newValue: string | null): ThreadItem =>
  ({ ...demoThread()[0]!, id: `${kind}-${field}-${oldValue}-${newValue}`, kind: 'tracking', valueKind: kind, labelKey: field, oldValue, newValue });

function shown(recordType: string, item: ThreadItem): [string, string] {
  const { container, unmount } = render(<Thread items={[item]} now={new Date('2026-12-27T12:00:00Z')} recordType={recordType} />);
  const [a, b] = [...container.querySelectorAll('.o-chatter__tracking-row bdi')].map((e) => e.textContent!);
  unmount();
  return [a!, b!];
}

it.each(['fr', 'ar'])('%s: no raw value in any history', async (lng) => {
  await setLanguage(lng as 'fr' | 'ar');
  for (const [type, codes] of Object.entries(STATUSES)) {
    for (const code of codes) expect(shown(type, line('status', 'status', code, code))[0], `${type} ${code}`).not.toMatch(/^[a-z_]+$/);
  }
  const words = lng === 'fr' ? ['Actif', 'Archivé', 'Oui', 'Non'] : ['نشط', 'مؤرشف', 'نعم', 'لا'];
  expect(shown('employee', line('text', 'active', 'true', 'false'))).toEqual([words[0], words[1]]);
  expect(shown('employee', line('text', 'other_flag', 'true', 'false'))).toEqual([words[2], words[3]]);
  expect(shown('production_run', line('text', 'quantity', '12.000', '1250.500'))).toEqual(['12', '1\u00a0250,5']);
  expect(shown('quote', line('date', 'date', '2026-03-05', null))).toEqual(['05/03/2026', '—']);
  expect(shown('quote', line('money', 'total_ttc', '-150', '0'))[0]).toContain('-1,50');
  expect(shown('quote', line('money', 'total_ttc', '', '0'))[0]).toBe('—');
  // what a person typed stays as typed
  expect(shown('customer', line('text', 'name', 'true', '12.000'))).toEqual(['true', '12.000']);
});
