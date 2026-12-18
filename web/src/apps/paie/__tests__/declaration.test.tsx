// Payroll C11 Déclaration annuelle (état 9421) over an invented server (invented company, people and figures). The helpers
// (refusals, issue keys, file name, identity gaps, commune search, the IR payment form); the year: what is missing named
// and the file refused, the "à vérifier sur SIMPL-IR" label, the totals; the declarant's commune; a person's identity
// (body read by the contract); an IR payment; the download once ready; Arabic right to left. The only pay ops called are
// this screen's (and the file route).
import {
  mePermissions,
  payrollDtsCommunes,
  payrollDtsDeclarant,
  payrollDtsDeclarantSet,
  payrollDtsIdentities,
  payrollDtsIdentitySet,
  payrollDtsYear,
  payrollIrRemittanceAdd,
  payrollIrRemittanceCancel,
  payrollIrRemittances,
  type OpOutput,
} from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { dtsFileNameOf, dtsRefusalOf, filterCommunes, identityGaps, issueKey, remittanceBody } from '../dts-logic';

type Year = OpOutput<typeof payrollDtsYear>;
type Identity = OpOutput<typeof payrollDtsIdentities>[number];

const E1 = '00000000-0000-4000-8000-00000000f001';
const E2 = '00000000-0000-4000-8000-00000000f002';
const R1 = '00000000-0000-4000-8000-00000000f101';
const RH = ['employees.view', 'wages.view', 'payroll.view', 'employees.edit', 'wages.edit', 'payroll.prepare', 'payroll.pay', 'payroll.declare'];
const T = { timeout: 10_000 };
const drift: string[] = [];

const identity = (o: Partial<Identity> = {}): Identity => ({
  employeeId: E1, displayName: 'Salma Démo', active: true, idNumber: 'ZT504048', cnssNumber: 'TDTS00001', lastName: 'DEMO', firstName: 'SALMA',
  idDocType: 'cin', taxId: null, pprNumber: null, employeeNumber: null, ...o,
});

function year(o: Partial<Year> = {}): Year {
  return {
    year: 2026, dtsVersion: '5.1',
    declarant: { taxId: '40404040', legalName: 'Atelier Démo SARL', naturalPerson: false, lastName: null, firstName: null, idDocType: null, idNumber: null,
      communeCode: null, address: '12 rue des Essais, Casablanca', cnssNumber: '7654321', tradeRegister: null, professionalTax: null, phone: null, fax: null, email: null },
    headcount: { permanent: 2, occasional: 0, trainees: 0, total: 2 },
    people: [],
    occasional: [],
    payments: [],
    totals: { permanent: { grossCentimes: 10_500_000, grossTaxableCentimes: 10_380_000, totalDeductionsCentimes: 3_282_468, netTaxableCentimes: 7_097_532,
      irCentimes: 1_012_345 }, occasional: { grossCentimes: 0, irCentimes: 0 }, paidCentimes: 10_500_000 },
    check: { payslips: 14, grossCentimes: 10_500_000, grossTaxableCentimes: 10_380_000, netTaxableCentimes: 7_097_532, irCentimes: 1_012_345 },
    missing: [
      { code: 'company_commune', subject: 'company' },
      { code: 'employee_name', subject: 'employee', id: E2, name: 'Karim Démo' },
    ],
    warnings: [{ code: 'ir_payment_missing', subject: 'payroll', months: [1, 2] }],
    ...o,
  };
}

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

function renderAt(path: string, o: { permissions?: string[]; y?: Year } = {}) {
  const transport = fixtureTransport([
    fixture(mePermissions, o.permissions ?? RH),
    ...[
      fixture(payrollDtsYear, () => o.y ?? year()),
      fixture(payrollDtsDeclarant, {
        legal: { legalName: 'Atelier Démo SARL', legalForm: 'SARL', taxId: '40404040', address: '12 rue des Essais', city: 'Casablanca', cnssNumber: '7654321',
          tradeRegister: null, professionalTax: null, phone: null, email: null },
        naturalPerson: false, communeCode: null, communeLabel: null, fax: null, ownerLastName: null, ownerFirstName: null, ownerIdDocType: null,
        ownerIdNumber: null, updatedAt: null,
      }),
      fixture(payrollDtsCommunes, [{ code: '000.00.00', label: 'AUTRES VILLES' }, { code: '231.01.03', label: 'FES-MEDINA (AR)' },
        { code: '141.01.01', label: 'CASABLANCA-ANFA (AR)' }]),
      fixture(payrollDtsDeclarantSet, { id: E1 }),
      fixture(payrollDtsIdentities, [identity(), identity({ employeeId: E2, displayName: 'Karim Démo', lastName: null, firstName: null, idDocType: null, idNumber: null })]),
      fixture(payrollDtsIdentitySet, { id: E2 }),
      fixture(payrollIrRemittances, {
        rows: [{ id: R1, year: 2026, month: 1, paidOn: '2026-02-10', principalCentimes: 50_000, penaltyCentimes: 0, majorationCentimes: 0, totalCentimes: 50_000,
          means: 'SIR', reference: 'REF-DEMO-1', receiptNumber: null, status: 'valide', cancelledAt: null }],
        months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, withheldCentimes: i < 2 ? 50_000 : 0, paidPrincipalCentimes: i === 0 ? 50_000 : 0 })),
      }),
      fixture(payrollIrRemittanceAdd, { id: R1 }),
      fixture(payrollIrRemittanceCancel, { id: R1 }),
    ].map(strict),
    ...companyServer({ isOwner: true, payrollEnabled: true }),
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
  const opNames = () => transport.calls.map((c) => c.name).filter((n) => !n.startsWith('me.') && !n.startsWith('company.') && !n.startsWith('plan.'));
  return { router, user: userEvent.setup(), calls, opNames };
}

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await setLanguage('fr');
  expect(drift.splice(0), 'the screen sent a body the contract refuses').toEqual([]);
});

describe('helpers', () => {
  it('refusals, issue keys and the file name', () => {
    expect(dtsRefusalOf(new ApiFailure(409, 'dts_incomplete'))).toBe('dts_incomplete');
    expect(dtsRefusalOf(new ApiFailure(409, 'code_taken'))).toBe('code_taken');
    expect(dtsRefusalOf(new ApiFailure(400, 'matricule_digits_only'))).toBe('matricule_digits_only');
    expect(dtsRefusalOf(new ApiFailure(409, 'phone_taken'))).toBe('other');
    expect(dtsRefusalOf(new ApiFailure(502, 'internal'))).toBe('network');
    expect(issueKey('missing', 'company_commune')).toBe('dts.missing.company_commune');
    expect(issueKey('missing', 'from_a_newer_server')).toBe('dts.missing.other');
    expect(issueKey('warning', 'runs_not_posted')).toBe('dts.warning.runs_not_posted');
    expect(dtsFileNameOf('attachment; filename="TraitementEtSalaire_40404040_2026.xml"')).toBe('TraitementEtSalaire_40404040_2026.xml');
    expect(dtsFileNameOf('attachment; filename="TraitementEtSalaire_40404040_2026.zip"')).toBe('TraitementEtSalaire_40404040_2026.zip');
    expect(dtsFileNameOf('attachment; filename="DTS_40404040_2026.zip"')).toBeNull();
    expect(dtsFileNameOf('attachment; filename="../evil.zip"')).toBeNull();
  });

  it('identity gaps and the commune search (accents and case folded, code too)', () => {
    expect(identityGaps(identity())).toEqual([]);
    expect(identityGaps(identity({ lastName: null, idDocType: null, idNumber: null }))).toEqual(['name', 'doc_type', 'id_number']);
    const list = [{ code: '231.01.03', label: 'FES-MEDINA (AR)' }, { code: '000.00.00', label: 'AUTRES VILLES' }, { code: '561.01.01', label: 'AKNOUL (M)' }];
    expect(filterCommunes(list, 'fès').map((c) => c.code)).toEqual(['231.01.03']);
    expect(filterCommunes(list, 'medina').map((c) => c.code)).toEqual(['231.01.03']);
    expect(filterCommunes(list, '000').map((c) => c.code)).toEqual(['000.00.00']);
    expect(filterCommunes(list, '  ')).toEqual([]);
  });

  it('the IR payment form: integer centimes, the first wrong field named', () => {
    const d = { month: '3', paidOn: '2026-04-10', principal: '1 234,56', penalty: '', majoration: '5', means: 'SIR' as const, reference: ' R ', receipt: '' };
    expect(remittanceBody(2026, d)).toEqual({ year: 2026, month: 3, paidOn: '2026-04-10', principalCentimes: 123_456, penaltyCentimes: 0,
      majorationCentimes: 500, means: 'SIR', reference: 'R', receiptNumber: null });
    expect(remittanceBody(2026, { ...d, month: '' })).toBe('month');
    expect(remittanceBody(2026, { ...d, paidOn: '2026-02-28' })).toBe('date');
    expect(remittanceBody(2026, { ...d, principal: 'abc' })).toBe('principal');
    expect(remittanceBody(2026, { ...d, principal: '0', majoration: '' })).toBe('total');
  });
});

describe('Déclaration annuelle', { timeout: 60_000 }, () => {
  it('names what is missing, keeps the file locked, says "à vérifier sur SIMPL-IR", shows the posted totals', async () => {
    const { opNames, user } = renderAt('/a/paie/declaration?y=2026');
    expect(await screen.findByText('Il manque 2 information(s) pour faire le fichier :', {}, T)).toBeInTheDocument();
    expect(screen.getByText('Commune du siège (liste officielle DGI) : à choisir ci-dessous.')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'État de la déclaration' })).getByText('Karim Démo')).toBeInTheDocument();
    expect(screen.getByText('Aucun versement IR saisi pour ces mois (voir « Versements IR » ci-dessous).')).toBeInTheDocument();
    expect(screen.getByText(/^À vérifier sur SIMPL-IR avant le premier dépôt/)).toBeVisible();
    // 2026-12-18: the intro and the file's origin are behind the "i"; the deadline stays written
    expect(screen.getByText(/vous le déposez vous-même sur Simpl-IR avant le 1er mars/)).toBeVisible();
    expect(screen.getByText('Le format reprend un fichier déjà accepté par Simpl-IR.')).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Format du fichier' }));
    expect(screen.getByText('Le format reprend un fichier déjà accepté par Simpl-IR.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Télécharger le fichier (.xml)' })).toBeDisabled();
    expect(screen.getByText('14 bulletin(s) validé(s). Le fichier reprend ces montants.')).toBeInTheDocument();
    expect(screen.getAllByText(/10\s?123,45/).length).toBeGreaterThan(0);
    // The people: one complete, one to complete.
    const people = await screen.findByRole('list', { name: 'Salariés' }, T);
    expect(within(people).getByText('Complet')).toBeInTheDocument();
    expect(within(people).getByText('N° de pièce')).toBeInTheDocument();
    // The payroll ops of this screen only (the shell reads its own, none of them a pay op).
    expect(opNames().filter((n) => n.startsWith('payroll.')).every((n) => /^payroll\.(dts_|ir_remittance)/.test(n))).toBe(true);
    expect(opNames()).toContain('payroll.dts_year');
  });

  it('a person’s identity: nom, prénom, document kind, matricule, sent with the contract body', async () => {
    const { user, calls } = renderAt('/a/paie/declaration?y=2026');
    const people = await screen.findByRole('list', { name: 'Salariés' }, T);
    await user.click(within(people).getByRole('button', { name: 'Compléter' }));
    const dialog = await screen.findByRole('dialog', {}, T);
    expect(within(dialog).getByText('Aucun numéro de pièce sur la fiche de l’employé : à saisir là-bas.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(calls('payroll.dts_identity_set')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Nom'), 'DEMO');
    await user.type(within(dialog).getByLabelText('Prénom'), 'KARIM');
    await user.selectOptions(within(dialog).getByLabelText('Pièce d’identité'), 'carte_sejour');
    // A matricule with letters is refused on the screen (digits only until a real file proves otherwise).
    const matricule = within(dialog).getByLabelText('Matricule interne (facultatif)');
    await user.type(matricule, 'M-002');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(matricule).toHaveAttribute('aria-invalid', 'true');
    expect(calls('payroll.dts_identity_set')).toHaveLength(0);
    await user.clear(matricule);
    await user.type(matricule, '002');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.dts_identity_set')).toHaveLength(1), T);
    expect(calls('payroll.dts_identity_set')[0]!.input).toMatchObject({ employeeId: E2, lastName: 'DEMO', firstName: 'KARIM', idDocType: 'carte_sejour',
      taxId: null, pprNumber: null, employeeNumber: '002' });
  });

  it('the commune: searched by name, picked, saved', async () => {
    const { user, calls } = renderAt('/a/paie/declaration?y=2026');
    const search = await screen.findByPlaceholderText('Chercher une commune (nom ou code)', {}, T);
    await user.type(search, 'fes');
    const results = await screen.findByRole('list', { name: 'Communes trouvées' }, T);
    await user.click(within(results).getByRole('button', { name: /FES-MEDINA/ }));
    expect(screen.getByText('FES-MEDINA (AR)')).toBeInTheDocument();
    await user.click(within(screen.getByRole('region', { name: 'Déclarant' })).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.dts_declarant_set')).toHaveLength(1), T);
    expect(calls('payroll.dts_declarant_set')[0]!.input).toMatchObject({ communeCode: '231.01.03', fax: null, ownerLastName: null });
  });

  it('a company (not a sole proprietorship) is asked for its legal representative, sent with the declarant', async () => {
    const { user, calls } = renderAt('/a/paie/declaration?y=2026');
    const card = await screen.findByRole('region', { name: 'Déclarant' }, T);
    const group = await within(card).findByRole('group', { name: 'Représentant légal' }, T);
    await user.type(within(group).getByLabelText('Nom'), 'GERANT');
    await user.type(within(group).getByLabelText('Prénom'), 'DEMO');
    await user.selectOptions(within(group).getByLabelText('Pièce d’identité'), 'cin');
    await user.type(within(group).getByLabelText('Numéro de la pièce'), 'ZT999000');
    await user.click(within(card).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.dts_declarant_set')).toHaveLength(1), T);
    expect(calls('payroll.dts_declarant_set')[0]!.input).toMatchObject({ ownerLastName: 'GERANT', ownerFirstName: 'DEMO', ownerIdDocType: 'cin',
      ownerIdNumber: 'ZT999000' });
  });

  it('IR payments: month by month against the IR withheld; a new one from the receipt; cancel', async () => {
    const { user, calls } = renderAt('/a/paie/declaration?y=2026');
    const card = await screen.findByRole('region', { name: 'Versements IR à la DGI' }, T);
    expect(await within(card).findByText('Versé', {}, T)).toBeInTheDocument();
    expect(within(card).getByText('Non saisi')).toBeInTheDocument();
    expect(within(card).getByText('REF-DEMO-1')).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(calls('payroll.ir_remittance_cancel')).toHaveLength(1), T);
    expect(calls('payroll.ir_remittance_cancel')[0]!.input).toMatchObject({ remittanceId: R1 });
    await user.click(within(card).getByRole('button', { name: 'Ajouter un versement' }));
    const dialog = await screen.findByRole('dialog', {}, T);
    await user.selectOptions(within(dialog).getByLabelText('Mois de paie concerné'), '2');
    const date = within(dialog).getByLabelText('Date du versement');
    await user.clear(date);
    await user.type(date, '09/03/2026');
    await user.tab();
    await user.type(within(dialog).getByLabelText('Principal (DH)'), '500');
    await user.type(within(dialog).getByLabelText('Référence de paiement'), 'REF-DEMO-2');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.ir_remittance_add')).toHaveLength(1), T);
    expect(calls('payroll.ir_remittance_add')[0]!.input).toMatchObject({ year: 2026, month: 2, paidOn: '2026-03-09', principalCentimes: 50_000,
      penaltyCentimes: 0, majorationCentimes: 0, means: 'SIR', reference: 'REF-DEMO-2', receiptNumber: null });
  });

  it('ready: the plain XML is downloaded from the file route (POST, the year), nothing else', async () => {
    const fetchMock = vi.fn(async () => new Response(new Blob(['<?xml']), {
      status: 200, headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': 'attachment; filename="TraitementEtSalaire_40404040_2026.xml"' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const created = vi.fn(() => 'blob:dts');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }));
    const { user } = renderAt('/a/paie/declaration?y=2026', { y: year({ missing: [], warnings: [] }) });
    expect(await screen.findByText('Tout est rempli : le fichier peut être fait.', {}, T)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Télécharger le fichier (.xml)' });
    expect(button).toBeEnabled();
    await user.click(button);
    await waitFor(() => expect(created).toHaveBeenCalled(), T);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url.endsWith('/v1/payroll/dts/file')).toBe(true);
    expect(JSON.parse(String(init.body))).toEqual({ year: 2026, format: 'xml' });
  });

  it('Arabic: right to left, the same warning label in Arabic', async () => {
    await setLanguage('ar');
    renderAt('/a/paie/declaration?y=2026');
    expect(await screen.findByText(/^يجب التحقق منه على SIMPL-IR قبل أول إيداع/, {}, T)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('button', { name: 'تنزيل الملف (.xml)' })).toBeDisabled();
  });
});
