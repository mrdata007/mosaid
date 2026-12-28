// CNSS e-BDS (1120) Déclaration CNSS over an invented server (invented people, invented figures, the contract tests'
// fictitious préétabli). The helpers; a ready month (counts, totals, the download from the server); a month with no
// préétabli (upload: read byte for byte, checked, sent with the contract body; another month's file refused before
// anything is sent); what blocks, named with the person; view only; Arabic right to left. Only payroll.cnss_* ops.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CNSS_PREETABLI_MAX_BYTES, mePermissions, payrollCnssMonth, type OpOutput } from '@erp/contract';
import arPaie from '../../../i18n/ar/paie.json';
import frPaie from '../../../i18n/fr/paie.json';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { preetabliLines, preetabliText } from '../../../../../contract/test/cnss-fixture';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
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
  it('a ready month: the préétabli, everyone matched, totals; the AF handed back named with its amount and ticked before the download', async () => {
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
    // MUST 1 (Fable #259): never a silent default.
    expect(screen.getByText(/Allocations familiales reversées à la CNSS :/)).toHaveTextContent(/Allocations familiales reversées à la CNSS : 300,00\sDH/);
    const download = screen.getByRole('button', { name: 'Télécharger le fichier BDS' });
    expect(download).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /Je confirme ce montant/ }));
    expect(download).toBeEnabled();
    await user.click(download);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled(), T);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/payroll\/cnss\/bds$/);
    expect(JSON.parse(String(init.body))).toEqual({ year: 2026, month: 11, afConfirmed: true });
    expect(created).toHaveBeenCalled();
    expect(opNames().every((n) => n.startsWith('payroll.cnss_'))).toBe(true);
  });

  it('no AF handed back: no box to tick, the download is on', async () => {
    const lines = preetabliLines({ people: [{ number: '123456785', name: 'ALAMI ZAKARIA', children: 0, afToPay: 0, afToDeduct: 0 },
      { number: '150077249', name: 'BENNANI FATIMA', children: 0, afToPay: 0, afToDeduct: 0 }] });
    renderAt('/a/paie/cnss?m=2026-11', { month: ready({ preetabli: { ...ready().preetabli!, lines } }) });
    expect(await screen.findByRole('button', { name: 'Télécharger le fichier BDS' }, T)).toBeEnabled();
    expect(screen.queryByRole('checkbox')).toBeNull();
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

  it('no préétabli: the file\'s own bytes go to the upload route; another month, a broken file, a too big file are refused on the phone', async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify({ data: { id: PRE } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const { user, opNames } = renderAt('/a/paie/cnss?m=2026-11', { month: ready({ preetabli: null }) });
    expect(await screen.findByText('Aucun préétabli pour ce mois', {}, T)).toBeInTheDocument();
    const input = screen.getByLabelText('Charger le préétabli');
    await user.upload(input, fileOf(preetabliText({ period: '202610' })));
    expect(await screen.findByText(/Ce préétabli est celui d’un autre mois/, {}, T)).toBeInTheDocument();
    await user.upload(input, fileOf(preetabliText({ badRecap: true })));
    expect(await screen.findByText(/Ligne 5 : le récapitulatif \(A03\)/, {}, T)).toBeInTheDocument();
    await user.upload(input, new File([new Uint8Array(CNSS_PREETABLI_MAX_BYTES + 1)], 'gros.txt'));
    expect(await screen.findByText('Le fichier est trop volumineux pour un préétabli (1 Mo au plus).', {}, T)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    const file = fileOf(preetabliText({ eol: '\r\n' }));
    await user.upload(input, file);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1), T);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const q = new URL(url, 'http://x').searchParams;
    expect(new URL(url, 'http://x').pathname).toMatch(/\/v1\/payroll\/cnss\/preetabli$/);
    expect([q.get('year'), q.get('month'), q.get('name')]).toEqual(['2026', '11', 'AFFEBDS_2468107_202611.txt']);
    expect(q.get('event')).toMatch(/^[0-9a-f-]{36}$/);
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/octet-stream');
    expect(init.body).toBe(file);
    expect(opNames().some((n) => n === 'payroll.cnss_preetabli_import')).toBe(false);
  });

  it('a server refusal of the upload is said in words', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'cnss_preetabli_other_affiliate' }), { status: 409, headers: { 'Content-Type': 'application/json' } })));
    const { user } = renderAt('/a/paie/cnss?m=2026-11', { month: ready({ preetabli: null }) });
    await user.upload(await screen.findByLabelText('Charger le préétabli', {}, T), fileOf(preetabliText()));
    expect(await screen.findByText('Ce préétabli est celui d’un autre numéro d’affiliation que celui de la société. Choisissez le fichier de la société.', {}, T)).toBeInTheDocument();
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

  it('UX-07(c): month prev/next buttons render directional SVG chevrons mirrored in RTL via CSS (no double-mirrored Unicode signs)', async () => {
    await setLanguage('ar');
    const { user, router } = renderAt('/a/paie/cnss?m=2026-11');
    const prevBtn = await screen.findByRole('button', { name: 'الشهر السابق' }, T);
    const nextBtn = screen.getByRole('button', { name: 'الشهر التالي' });
    expect(document.documentElement.dir).toBe('rtl');

    const prevIcon = prevBtn.querySelector('svg.o-pa-cnss-chevron');
    const nextIcon = nextBtn.querySelector('svg.o-pa-cnss-chevron');
    expect(prevIcon).not.toBeNull();
    expect(nextIcon).not.toBeNull();
    expect(prevIcon?.getAttribute('data-dir')).toBe('prev');
    expect(nextIcon?.getAttribute('data-dir')).toBe('next');
    expect(prevIcon?.getAttribute('aria-hidden')).toBe('true');
    expect(nextIcon?.getAttribute('aria-hidden')).toBe('true');
    // Must not render raw bidi-mirrored quotation glyphs inside the CNSS buttons
    expect(prevBtn.textContent?.trim()).toBe('');
    expect(nextBtn.textContent?.trim()).toBe('');

    // Verify CSS rule mirrors .o-pa-cnss-chevron in RTL (prev points right = past, next points left = future)
    const css = readFileSync(resolve(import.meta.dirname, '../paie.css'), 'utf8');
    expect(css).toMatch(/\[dir=['"]rtl['"]\]\s+\.o-pa-cnss-chevron\s*\{[^}]*transform:\s*scaleX\(-1\)/);

    // Sibling paie catalogues must not double-mirror Unicode bidi characters ‹ / ›
    expect(arPaie.occ.prevSign).toBe(frPaie.occ.prevSign);
    expect(arPaie.occ.nextSign).toBe(frPaie.occ.nextSign);

    // Prev shifts back to 2026-10; Next shifts forward to 2026-11
    await user.click(prevBtn);
    await waitFor(() => expect(router.state.location.search).toBe('?m=2026-10'), T);
    await user.click(nextBtn);
    await waitFor(() => expect(router.state.location.search).toBe('?m=2026-11'), T);
  });
});
