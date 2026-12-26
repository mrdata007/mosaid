// Regression tests for #121 (Arabic localization gaps) and #122 (375px overflow & RTL logical CSS).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  bankMatches,
  bankStatementLines,
  bankStatementProposals,
  bankStatementsList,
  mePermissions,
  moroccoFormat,
  statementAccounts,
} from '@erp/contract';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { analyseSearch as achatsAnalyseSearch } from '../../apps/achats/analyse';
import { chatterServer } from '../../apps/chatter-fixtures';
import { monthLabel as crmMonthLabel } from '../../apps/crm/logic';
import { companyServer } from '../../apps/fixtures';
import { projId, projetsServer, ROLE_CODES } from '../../apps/projets/fixtures';
import { APPS } from '../../apps/registry';
import { analyseSearch as ventesAnalyseSearch } from '../../apps/ventes/analyse';
import { appRoutes } from '../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../shell/context';
import { monthLabel as analysisMonthLabel } from '../../views/analysis/labels';
import { FormView } from '../../views/form/FormView';
import { ListView } from '../../views/list/ListView';
import { formatMoney } from '../format';
import { i18n, setLanguage } from '../index';

const WEB_ROOT = process.cwd();
const readWeb = (rel: string) => readFileSync(join(WEB_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

afterEach(async () => {
  cleanup();
  await setLanguage('fr', document, '');
});

describe('#121: Arabic localization gaps', () => {
  it('CRM Prévision monthLabel formats in ar-MA when Arabic is active and fr-MA in French', async () => {
    const expectedFr = new Intl.DateTimeFormat('fr-MA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, 10, 15)),
    );
    const expectedAr = new Intl.DateTimeFormat('ar-MA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, 10, 15)),
    );
    expect(crmMonthLabel('2026-11')).toBe(expectedFr.replace(/^n/, 'N'));
    await setLanguage('ar', document, '');
    expect(crmMonthLabel('2026-11')).toBe(expectedAr);
    expect(crmMonthLabel(null)).toBeNull();
  });

  it('Achats Analyse, Ventes Analyse date options and analysis month labels follow active Arabic locale even after switching', async () => {
    const fixedToday = new Date(2026, 10, 29, 12, 0);
    // Construct SearchDefs in French first (simulating module-load creation), then switch to Arabic.
    const achatsDef = achatsAnalyseSearch(fixedToday);
    const ventesDef = ventesAnalyseSearch(fixedToday, { orders: true });
    const achatsDate = achatsDef.filters.find((f) => f.id === 'date')!;
    const ventesDate = ventesDef.filters.find((f) => f.id === 'date')!;

    const novFr = new Intl.DateTimeFormat('fr-MA', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 10, 15)));
    const novAr = new Intl.DateTimeFormat('ar-MA', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 10, 15)));
    const novYearAr = new Intl.DateTimeFormat('ar-MA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, 10, 1)),
    );

    expect(achatsDate.options?.find((o) => o.id === '2026-11')?.label).toBe(novFr);
    expect(ventesDate.options?.find((o) => o.id === '2026-11')?.label).toBe(novFr);

    await setLanguage('ar', document, '');
    // Ensure views & ventes Arabic bundles are loaded (simulating screen entry).
    await import('../ns/views');
    await import('../ns/ventes');
    await setLanguage('ar', document, '');

    expect(achatsDate.options?.find((o) => o.id === '2026-11')?.label).toBe(novAr);
    expect(achatsDate.options?.find((o) => o.id === '2026-q4')?.label).toBe(i18n.t('search.quarter', { ns: 'views', n: 4 }));
    expect(ventesDate.options?.find((o) => o.id === '2026-11')?.label).toBe(novAr);
    expect(ventesDate.options?.find((o) => o.id === '365d')?.label).toBe(i18n.t('analyse.filters.last365', { ns: 'ventes' }));
    expect(analysisMonthLabel('2026-11')).toBe(novYearAr);
  });

  it('Projets Journal formats timestamps with ar-MA when Arabic is active', async () => {
    const codes = ROLE_CODES.owner;
    const pj = projetsServer({ codes });
    const transport = fixtureTransport(
      [fixture(mePermissions, [...codes]), ...companyServer(), ...pj.entries, ...chatterServer().entries],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
    );
    await setLanguage('ar', document, '');
    await import('../../apps/projets/screens');
    const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/projet/projets/${projId(1)}`] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider apps={APPS} views={VIEWS}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await user.click(screen.getByRole('tab', { name: i18n.t('tabs.journal', { ns: 'projet' }) }));
    const list = await screen.findByRole('list', { name: i18n.t('tabs.journal', { ns: 'projet' }) });
    const items = await within(list).findAllByRole('listitem');
    const whenEl = items[0]!.querySelector('.o-pj-journal__when');
    expect(whenEl).not.toBeNull();
    const latest = [...pj.journal].sort((a, b) => b.at.localeCompare(a.at))[0]!;
    const expectedAr = moroccoFormat('ar-MA', { dateStyle: 'short', timeStyle: 'short' })(new Date(latest.at));
    // without the direction marks and comma ar-MA adds: inside the left-to-right box they scrambled the date
    expect(whenEl!.textContent).toBe(expectedAr.replace(/\u200f/g, '').replace('،', ''));
  });

  it('Comptabilité Relevés bancaires uses shared money formatting with LTR isolation and no hardcoded fr-FR / DH', async () => {
    const source = readWeb('src/apps/comptabilite/bank-statements.tsx');
    expect(source).not.toContain("'fr-FR'");
    expect(source).not.toContain('"fr-FR"');
    expect(source).not.toMatch(/['"]\s*DH['"]/);

    const id = '11111111-1111-4111-8111-111111111111';
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['bank.view']),
        ...companyServer(),
        fixture(statementAccounts, [{ id, label: 'Compte principal' }]),
        fixture(bankStatementsList, [
          { id, accountId: id, start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '123456', status: 'balanced', checks: [] },
        ]),
        fixture(bankStatementLines, [
          { id, line: 1, date: '2026-11-02', label: 'Virement test', amount: '-123456', balance: null, accountantReview: false, keywordFlag: false },
        ]),
        fixture(bankStatementProposals, []),
        fixture(bankMatches, []),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } },
    );
    await setLanguage('ar', document, '');
    await import('../../apps/comptabilite/screens');
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Compte principal/ }, { timeout: 10_000 }));
    const amountCell = (await screen.findByRole('button', { name: 'Virement test' })).closest('tr')!.querySelectorAll('td')[2]!;
    const moneySpan = amountCell.querySelector('.mo-money');
    expect(moneySpan).not.toBeNull();
    expect(moneySpan).toHaveAttribute('dir', 'ltr');
    expect(moneySpan!.textContent).toBe(formatMoney(-123456));
  });

  it('Arabic JSON hints contain no untranslated French tokens (Entrée, jj/mm/aaaa)', () => {
    const viewsAr = JSON.parse(readWeb('src/i18n/ar/views.json')) as { form: { scanHint: string } };
    const invAr = JSON.parse(readWeb('src/i18n/ar/inventaire.json')) as { picking: { lines: { expiry: string } } };
    expect(viewsAr.form.scanHint).not.toContain('Entrée');
    expect(viewsAr.form.scanHint).toMatch(/[\u0600-\u06FF]/);
    expect(invAr.picking.lines.expiry).not.toContain('jj/mm/aaaa');
    expect(invAr.picking.lines.expiry).toContain('يي/شش/سسسس');
  });
});

describe('#122: 375px Marchés profile grid and RTL logical padding/margin', () => {
  const fourValAsymmetric = /(?:padding|margin)\s*:\s*[^\s;]+\s+([^\s;]+)\s+[^\s;]+\s+([^\s;]+)\s*;/g;

  function findAsymmetricPhysical(css: string): string[] {
    const hits: string[] = [];
    for (const m of css.matchAll(fourValAsymmetric)) {
      if (m[1] !== m[2]) hits.push(m[0]);
    }
    return hits;
  }

  it('reco.css prevents 375px overflow on .o-mp-profile__grid and uses logical padding on profile chips and weights', () => {
    const css = readWeb('src/apps/marches/reco.css');
    expect(css).toContain('minmax(min(360px, 100%), 1fr)');
    expect(css).not.toContain('minmax(360px, 1fr)');
    expect(findAsymmetricPhysical(css)).toEqual([]);
  });

  it('documents.css uses logical padding-inline/margin-inline on panel, workspace rows, and badges', () => {
    const css = readWeb('src/apps/documents/documents.css');
    expect(findAsymmetricPhysical(css)).toEqual([]);
    expect(css).toMatch(/\.o-docs__panel\s*\{[^}]*padding-inline:\s*var\(--mo-s-3\);/);
    expect(css).toMatch(/\.o-docs__ws\s*\{[^}]*padding-inline:\s*var\(--mo-s-3\);/);
    expect(css).toMatch(/\.o-docs__ws\s*\{[^}]*padding-block:\s*var\(--mo-s-2\);/);
    expect(css).toMatch(/\.o-docs__badge\s*\{[^}]*margin-inline:\s*0\s+8px;/);
  });

  it('inbox.css uses logical padding-inline on panel and filter rows', () => {
    const css = readWeb('src/apps/inbox/inbox.css');
    expect(findAsymmetricPhysical(css)).toEqual([]);
    expect(css).toMatch(/\.o-inbox__panel\s*\{[^}]*padding-inline:\s*16px\s+4px;/);
    expect(css).toMatch(/\.o-inbox__filter\s*\{[^}]*padding-inline:\s*var\(--mo-s-5\)\s+var\(--mo-s-3\);/);
    const tokens = readWeb('src/styles/tokens.css');
    expect(tokens).toMatch(/--mo-s-5:\s*16px;/);
    expect(tokens).toMatch(/--mo-s-3:\s*8px;/);
  });
});
