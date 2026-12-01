// CNSS e-BDS (1120) Déclaration CNSS over an invented server (invented people, invented figures, the contract tests'
// fictitious préétabli). The helpers; a ready month (counts, totals, the download from the server); a month with no
// préétabli (upload: read byte for byte, checked, sent with the contract body; another month's file refused before
// anything is sent); what blocks, named with the person; view only; Arabic right to left. Only payroll.cnss_* ops.
import { mePermissions, payrollCnssMonth, payrollCnssPreetabliImport, type OpOutput } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { preetabliLines, preetabliText } from '../../../../../contract/test/cnss-fixture';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { bdsFileNameOf, cnssMonthOf, cnssRefusalOf, isoOfCnssDate, readPreetabli, shiftMonth } from '../cnss-logic';

type Month = OpOutput<typeof payrollCnssMonth>;

const PRE = '00000000-0000-4000-8000-00000000c001';
const ALAMI = '00000000-0000-4000-8000-00000000c101';
const BENNANI = '00000000-0000-4000-8000-00000000c102';
const VIEW = ['employees.view', 'wages.view', 'payroll.view'];
const RH = [...VIEW, 'employees.edit', 'wages.edit', 'payroll.prepare'];
const T = { timeout: 10_000 };
const drift: string[] = [];

const ready = (o: Partial<Month> = {}): Month => ({
  year: 2026, month: 11, companyAffiliate: '2468107',
  preetabli: { id: PRE, fileName: 'AFFEBDS_2468107_202611.txt', uploadedAt: '2026-12-01T09:00:00.000Z', transferId: '20261115000001', dueDate: '20261210', lines: preetabliLines() },
  people: [
    { employeeId: ALAMI, name: 'Zakaria Démo', cnssNumber: '123456785', leftOn: null, payslips: 1, subject: true, days: 26, realCentimes: 450_000, cappedCentimes: 450_000 },
    { employeeId: BENNANI, name: 'Fatima Démo', cnssNumber: '150077249', leftOn: null, payslips: 1, subject: true, days: 22, realCentimes: 800_000, cappedCentimes: 600_000 },
  ],
  postedRuns: 1, openRuns: 0,
  posted: { payslips: 2, days: 48, realCentimes: 1_250_000, cappedCentimes: 1_050_000 },
  ceilingCentimes: 600_000,
  ...o,
});

function strict(e: FixtureEntry): FixtureEntry {
  return {
    op: e.op,
    answer: (input) => {
      const parsed = e.op.input.safeParse(input);
      if (!parsed.success) {
        drift.push(`${e.op.name}: ${parsed.error.message}`);
        return { status: 400, body: { code: 'invalid_input' } };
      }
      return e.answer(input);
    },
  };
}

function renderAt(path: string, o: { permissions?: string[]; month?: Month; first?: FixtureEntry[] } = {}) {
  const transport = fixtureTransport([
    ...(o.first ?? []).map(strict),
    fixture(mePermissions, o.permissions ?? RH),
    ...[
      fixture(payrollCnssMonth, () => o.month ?? ready()),
      fixture(payrollCnssPreetabliImport, { id: PRE }),
    ].map(strict),
    ...companyServer({ isOwner: false, payrollEnabled: true }),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name);
  const opNames = () => transport.calls.map((c) => c.name).filter((n) => n.startsWith('payroll.'));
  return { router, user: userEvent.setup(), calls, opNames };
}

/** The préétabli as the phone would read it from disk: one byte per character. */
const fileOf = (text: string, name = 'AFFEBDS_2468107_202611.txt') =>
  new File([Uint8Array.from(text, (ch) => ch.charCodeAt(0))], name, { type: 'text/plain' });

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await setLanguage('fr');
  expect(drift.splice(0), 'the screen sent a body the contract refuses').toEqual([]);
});

describe('helpers', () => {
  it('the month: ?m=, else the month before today in Casablanca; one month back and forth', () => {
    expect(cnssMonthOf('2026-11')).toEqual({ year: 2026, month: 11 });
    expect(cnssMonthOf('2026-13', new Date('2026-12-02T10:00:00Z'))).toEqual({ year: 2026, month: 11 });
    expect(cnssMonthOf(null, new Date('2027-01-05T10:00:00Z'))).toEqual({ year: 2026, month: 12 });
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
  });

  it('refusals, the file name, the due date', () => {
    expect(cnssRefusalOf(new ApiFailure(409, 'cnss_bds_refused'))).toBe('cnss_bds_refused');
    expect(cnssRefusalOf(new ApiFailure(409, 'run_exists'))).toBe('other');
    expect(cnssRefusalOf(new ApiFailure(502, 'internal'))).toBe('network');
    expect(bdsFileNameOf('attachment; filename="DS_2468107_202611.txt"')).toBe('DS_2468107_202611.txt');
    expect(bdsFileNameOf('attachment; filename="../evil.txt"')).toBeNull();
    expect(isoOfCnssDate('20261210')).toBe('2026-12-10');
  });

  it('reads a file byte for byte (CRLF too) like the server will', async () => {
    const r = await readPreetabli(fileOf(preetabliText({ eol: '\r\n', companyName: 'ATELIER ÉCOLE' })));
    expect(r.ok && r.value.lines[1]!.slice(16, 29)).toBe('ATELIER ÉCOLE');
  });
});

describe('Déclaration CNSS', { timeout: 60_000 }, () => {
  it('a ready month: the préétabli, everyone matched, the counts and totals, the verify-first label; download from the server', async () => {
    const fetchMock = vi.fn(async () => new Response(new Blob(['B00']), {
      status: 200, headers: { 'Content-Disposition': 'attachment; filename="DS_2468107_202611.txt"' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const created = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }));
    const { user, opNames } = renderAt('/a/paie/cnss?m=2026-11');
    expect(await screen.findByText('AFFEBDS_2468107_202611.txt', {}, T)).toBeInTheDocument();
    expect(screen.getByText(/À vérifier sur Damancom avant le premier dépôt/)).toBeInTheDocument();
    expect(screen.getByText(/Date limite de dépôt et de paiement : 10 décembre 2026/)).toBeInTheDocument();
    expect(screen.getByText('Assurés du préétabli reconnus : 2')).toBeInTheDocument();
    expect(screen.getByText('Assurés du préétabli : 2 · Nouveaux entrants : 0 · Jours déclarés : 48')).toBeInTheDocument();
    expect(screen.getByText(/12\s?500,00/)).toBeInTheDocument();
    expect(screen.getByText(/10\s?500,00/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Télécharger le fichier BDS' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled(), T);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/payroll\/cnss\/bds$/);
    expect(JSON.parse(String(init.body))).toEqual({ year: 2026, month: 11 });
    expect(created).toHaveBeenCalled();
    expect(opNames().every((n) => n.startsWith('payroll.cnss_'))).toBe(true);
  });

  it('what blocks is named, with the person; the download is off; unmatched listed both ways', async () => {
    const m = ready();
    renderAt('/a/paie/cnss?m=2026-11', { month: { ...m, people: [m.people[0]!, { ...m.people[0]!, employeeId: BENNANI, name: 'Nouveau Démo', cnssNumber: null }],
      posted: { ...m.posted, payslips: 2 } } });
    const list = await screen.findByRole('list', { name: 'Points à régler' }, T);
    expect(within(list).getByText(/Sur le préétabli mais aucun salarié Mosaid n’a ce numéro CNSS/).closest('li')).toHaveTextContent('BENNANI FATIMA 150077249');
    expect(within(list).getByText(/Salarié payé sans numéro CNSS/).closest('li')).toHaveTextContent('Nouveau Démo');
    expect(screen.getByRole('button', { name: 'Télécharger le fichier BDS' })).toBeDisabled();
    expect(within(screen.getByRole('list', { name: 'Sur le préétabli, sans salarié Mosaid avec ce numéro CNSS' })).getByText(/BENNANI FATIMA/)).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Payés ce mois, absents du préétabli (nouveaux entrants)' })).getByText('Sans numéro CNSS')).toBeInTheDocument();
  });

  it('no préétabli: the upload reads the file and sends the 260-character lines; another month is refused on the phone', async () => {
    const { user, calls } = renderAt('/a/paie/cnss?m=2026-11', { month: ready({ preetabli: null }) });
    expect(await screen.findByText('Aucun préétabli pour ce mois', {}, T)).toBeInTheDocument();
    const input = screen.getByLabelText('Charger le préétabli');
    await user.upload(input, fileOf(preetabliText({ period: '202610' })));
    expect(await screen.findByText(/Ce préétabli est celui d’un autre mois/, {}, T)).toBeInTheDocument();
    expect(calls('payroll.cnss_preetabli_import')).toHaveLength(0);
    await user.upload(input, fileOf(preetabliText({ badRecap: true })));
    expect(await screen.findByText(/Ligne 5 : le récapitulatif \(A03\)/, {}, T)).toBeInTheDocument();
    await user.upload(input, fileOf(preetabliText({ eol: '\r\n' })));
    await waitFor(() => expect(calls('payroll.cnss_preetabli_import')).toHaveLength(1), T);
    expect(calls('payroll.cnss_preetabli_import')[0]!.input).toMatchObject({ year: 2026, month: 11, fileName: 'AFFEBDS_2468107_202611.txt', lines: preetabliLines() });
  });

  it('a server refusal of the upload is said in words', async () => {
    const { user } = renderAt('/a/paie/cnss?m=2026-11', { month: ready({ preetabli: null }), first: [failure(payrollCnssPreetabliImport, 409, 'cnss_preetabli_other_affiliate')] });
    await user.upload(await screen.findByLabelText('Charger le préétabli', {}, T), fileOf(preetabliText()));
    expect(await screen.findByText('Ce préétabli est celui d’un autre numéro d’affiliation que celui de la société.', {}, T)).toBeInTheDocument();
  });

  it('view only: no upload', async () => {
    renderAt('/a/paie/cnss?m=2026-11', { permissions: VIEW, month: ready({ preetabli: null }) });
    expect(await screen.findByText('La personne qui prépare la paie doit charger le préétabli du mois.', {}, T)).toBeInTheDocument();
    expect(screen.queryByLabelText('Charger le préétabli')).toBeNull();
  });

  it('Arabic: right to left, Arabic words, the same figures', async () => {
    await setLanguage('ar');
    renderAt('/a/paie/cnss?m=2026-11');
    expect(await screen.findByRole('button', { name: 'تنزيل ملف BDS' }, T)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText(/يجب التحقق منه في ضمانكم قبل أول إيداع/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bcnss\.[a-z]/);
  });
});
