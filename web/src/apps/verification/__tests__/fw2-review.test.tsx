// FW2 (UX audit 2026-12-01) on the Vérificateur's card of a supplier bill:
// - MOS-UX-012: every money column says HT or TTC (a bill's unit price is its TTC over the quantity); the bill's
//   document is shown next to its figures for who may read it (purchases.view), and a Checker without that right is
//   told so in words;
// - MOS-UX-016: a bill whose number is already posted for its supplier is flagged on the card (an approval is wasted).
// Only existing modules and the fixtures are imported, so this file also runs against main (it fails there).
import { billsGet, billsList, mePermissions } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { demoBills } from '../../comptabilite/fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { VERIFICATION } from '../app';
import { CK, VERIF_NOW, verificationServer } from '../fixtures';
import { checksGetAny } from '../logic';

const CHECKER = ['text.check', 'partners.view', 'sales.view', 'employees.view'];
const apps = [...APPS.filter((a) => a.id !== VERIFICATION.id), VERIFICATION];
const VIEWS: ViewRenderers = {};
const FILE = '00000000-0000-4000-8000-0000000fd001';
const POSTED = '00000000-0000-4000-8000-0000000fd002';

function renderCheck(opts: { permissions?: string[]; fileAttached?: boolean; first?: FixtureEntry[] } = {}) {
  const v = verificationServer();
  const { detail } = v.checks.get(CK.bill)!;
  const shown = { ...detail, bill: { ...detail.bill!, fileAttached: opts.fileAttached ?? false } };
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(checksGetAny, shown), fixture(checksGetAny, shown), fixture(mePermissions, opts.permissions ?? CHECKER), ...companyServer({ isOwner: false }), ...v.entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/verification/attente?c=${CK.bill}`] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { detail: shown, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

/** The bill as bills.get gives it to someone with purchases.view (the check's subject). */
function billOf(subjectId: string, p: object = {}) {
  const base = demoBills()[1]!;
  return { ...base, id: subjectId, supplierRef: 'QA-1182', photoPath: `file:${FILE}`, ...p };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(VERIF_NOW));
});
afterEach(() => vi.useRealTimers());

describe('FW2 MOS-UX-012: HT and TTC said on every money column', () => {
  it.each([
    { language: 'fr', unit: 'Prix unitaire TTC', ht: 'Montant HT', ttc: 'Montant TTC' },
    { language: 'ar', unit: 'سعر الوحدة شامل الضريبة', ht: 'المبلغ دون احتساب الضريبة', ttc: 'المبلغ شامل الضريبة' },
  ] as const)('the bill lines ($language)', async ({ language, unit, ht, ttc }) => {
    try {
      if (language === 'ar') await setLanguage('ar');
      renderCheck();
      const table = (await screen.findAllByRole('table')).find((t) => within(t).queryByText(unit))!;
      expect(table).toBeDefined();
      const heads = within(table).getAllByRole('columnheader').map((h) => h.textContent);
      expect(heads).toEqual(expect.arrayContaining([unit, ht, ttc]));
      // Vis inox: 4 x 85,00 HT + 20 % = 408,00 TTC, so 102,00 TTC a unit and 340,00 HT
      const row = within(table).getByText('Vis inox 6 x 40 (boîte de 200)').closest('tr')!;
      expect(row).toHaveTextContent(/102,00/);
      expect(row).toHaveTextContent(/340,00/);
      expect(row).toHaveTextContent(/408,00/);
    } finally {
      if (language === 'ar') {
        cleanup();
        await setLanguage('fr');
      }
    }
  });
});

describe('FW2 MOS-UX-012: the document next to the figures', () => {
  it('with purchases.view, the attached file is drawn and opens in a new tab', async () => {
    const v = verificationServer();
    const subject = v.checks.get(CK.bill)!.detail.subjectId;
    const bill = billOf(subject);
    const { calls } = renderCheck({ permissions: [...CHECKER, 'purchases.view'], fileAttached: true, first: [fixture(billsGet, bill as never), fixture(billsGet, bill as never), fixture(billsGet, bill as never)] });
    const panel = await screen.findByTestId('bill-document-panel');
    expect(await within(panel).findByTestId('bill-document')).toHaveAttribute('src', expect.stringContaining(`/v1/files/${FILE}`));
    const open = within(panel).getByRole('link', { name: 'Ouvrir la pièce' });
    expect(open).toHaveAttribute('target', '_blank');
    expect(calls(billsGet.name)[0]!.input).toEqual({ billId: subject });
    expect(screen.queryByText(/l'aperçu n'est pas encore disponible/)).toBeNull();
  });

  it('a Checker without purchases.view is told why the file is not shown (never an empty frame); nothing is read', async () => {
    const { calls } = renderCheck({ fileAttached: true });
    const panel = await screen.findByTestId('bill-document-panel');
    expect(panel).toHaveTextContent("La pièce n'est visible qu'avec l'accès aux achats");
    expect(calls(billsGet.name)).toHaveLength(0);
  });
});

describe('FW2 MOS-UX-016: the duplicate is said on the card', () => {
  it('a number already posted for this supplier: the posted bill is named, an approval would be wasted', async () => {
    const v = verificationServer();
    const subject = v.checks.get(CK.bill)!.detail.subjectId;
    const bill = billOf(subject, { status: 'needs_check', checkReason: 'duplicate_document' });
    const posted = { id: POSTED, kind: 'invoice', status: 'confirmed', number: 2, year: 2026, supplierId: bill.supplierId, supplierName: bill.supplierName, supplierRef: 'QA-1182', invoiceDate: '2026-11-02', dueDate: null, totalCentimes: 120_000, vatCentimes: 20_000, withoutFile: false, openCentimes: null, paymentState: null, overdueDays: null };
    const list = { rows: [posted], total: 1, groups: [], totals: null };
    renderCheck({ permissions: [...CHECKER, 'purchases.view'], first: [fixture(billsGet, bill as never), fixture(billsGet, bill as never), fixture(billsList, list as never), fixture(billsList, list as never)] });
    // said at once from the bill's own reason, then with the bill that carries the number once it is read
    expect(await screen.findByTestId('verif-duplicate')).toHaveTextContent('Doublon');
    await waitFor(() => expect(screen.getByTestId('verif-duplicate')).toHaveTextContent('2026/0002 du 02/11/2026'), { timeout: 3000 });
    expect(screen.getByTestId('verif-duplicate')).toHaveTextContent('refusez la vérification');
  });
});
