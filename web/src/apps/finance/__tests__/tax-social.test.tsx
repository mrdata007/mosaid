import { moneyTaxSocial, type TaxSocialReport } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import { TaxSocial } from '../TaxSocial';

const id = '6f043ca8-b25c-4533-a3fd-97283d20ff88';
const data: TaxSocialReport = {
  state: 'ready', today: '2026-02-05',
  vat: {
    start: '2026-01-01', end: '2026-01-31', baseDate: '2026-02-28', period: 'monthly', regime: 'debit',
    estimate: '9007199254740993', rows: [{ side: 'collected', rateBp: 2000, centimes: '9007199254740993' }],
    declaration: { id, due: '1099', credit: '0' },
  },
  cnss: [{ month: '2026-01-01', id, contribution: '10001', remaining: '7800', checkCheques: false,
    transfers: [{ id, date: '2026-02-04', centimes: '2201' }] }],
};
function show(report: TaxSocialReport) {
  const transport = fixtureTransport([fixture(moneyTaxSocial, report)]);
  const client = createQueryClient();
  render(<QueryClientProvider client={client}><ApiProvider client={createClient(transport)}><TaxSocial /></ApiProvider></QueryClientProvider>);
  return userEvent.setup();
}
afterEach(async () => {
  cleanup();
  await setLanguage('fr');
});

it('opens exact source lines separately from the declaration and the CNSS transfer', async () => {
  const user = show(data);
  const net = await screen.findByText(/Écart de TVA/);
  expect(net).toHaveTextContent('90 071 992 547 409,93 DH');
  await user.click(net);
  expect(screen.getByText(/TVA collectée/, { selector: 'li' })).toBeVisible();
  await user.click(screen.getByText('Déclaration enregistrée'));
  expect(screen.getByText(/Montant déclaré/)).toHaveTextContent('10,99 DH');
  expect(screen.getByText(/Reste à payer inconnu/)).toBeVisible();
  await user.click(screen.getByText(/Reste estimé/));
  expect(screen.getByText(/Virement enregistré/)).toHaveTextContent('22,01 DH');
  expect(screen.getByText(/Aucune date officielle/)).toBeVisible();
  // 2026-12-18: the legal basis and the CNSS rule open from the "i"; the caution stays written
  expect(screen.getByText(/^À vérifier : jours fériés/)).toBeVisible();
  const basis = screen.getByText(/CGI 2026, articles 110, 111 et 163/);
  expect(basis).not.toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Information : Télédéclaration · date de base' }));
  expect(basis).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Information : Cotisations CNSS' }));
  expect(screen.getByText('Seuls les virements enregistrés sur chaque paie validée sont déduits.')).toBeVisible();
});

it('renders the Arabic calendar caveat and never substitutes zero or shows hidden payroll', async () => {
  await setLanguage('ar');
  show({ ...data, cnss: null, vat: { ...data.vat!, estimate: null, rows: [], declaration: null } });
  expect(await screen.findByText(/التقدير غير متاح/)).toBeVisible();
  expect(screen.getByText(/التمديدات/)).toBeVisible();
  expect(screen.queryByText(/اشتراكات الضمان الاجتماعي/)).toBeNull();
  expect(screen.queryByText(/0,00/)).toBeNull();
});
