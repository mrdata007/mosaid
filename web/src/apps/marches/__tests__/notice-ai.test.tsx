// Tender agent V1 (spec agent-tenders-2026-11-27.md §5 / §11 "web"): the notice sheet block "Ce que l'IA a lu" (the
// notice's own words in <bdi>, catalogue sentences FR / AR of 12 words at most, "Signaler une erreur" with reason
// codes), nothing at all while the switch is off, "relu le …" / "vérifiez la date sur le portail", the "IA" chip and
// the "Lu par l'IA" filter on Recommandés (switch on only), "Vos métiers" on the profile.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { marchesServer, ROLE_CODES } from '../fixtures';
import { itemSentence } from '../notice-ai';
import { noticeId, noticesServer, type NoticesOptions } from '../notice-fixtures';
import { recoServer, type RecoOptions } from '../reco-fixtures';
import { suggestTrades } from '../reco-logic';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderAt(path: string, opts: { notices?: NoticesOptions; reco?: RecoOptions } = {}) {
  const codes = ROLE_CODES.owner;
  const mp = marchesServer({ codes });
  const ns = noticesServer({ codes, mp, ...opts.notices });
  const rs = recoServer({ codes: [...codes], ns, ...opts.reco });
  const transport = fixtureTransport([fixture(mePermissions, [...codes]), ...companyServer(), ...rs.entries, ...ns.entries, ...mp.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

afterEach(async () => {
  await i18n.changeLanguage('fr');
});

describe('notice sheet: "Ce que l\'IA a lu"', () => {
  it('switch off (reading null): no block at all; the portal line says to check the date', async () => {
    renderAt(`/a/marches/avis/${noticeId(2)}`);
    expect(await screen.findByText('Lu sur le portail le 18/11/2026 03:14')).toBeInTheDocument();
    expect(screen.getByText('Vérifiez la date sur le portail avant de déposer.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('.o-mp-ai')).toBeNull());
    expect(screen.queryByText("Ce que l'IA a lu")).toBeNull();
  });

  it('switch on: sentences + the notice’s own words in <bdi>, the lot named, "lu le … à vérifier"; a report with a reason code', async () => {
    const { user, calls } = renderAt(`/a/marches/avis/${noticeId(2)}`, { notices: { ai: 'read' } });
    const block = await screen.findByRole('region', { name: "Ce que l'IA a lu" });
    expect(within(block).getByText('Lu par l’IA le 18/11/2026 05:10. À vérifier sur le dossier.'.replace('’', "'"))).toBeInTheDocument();
    expect(within(block).getByText('Métier : Routes et voirie')).toBeInTheDocument();
    expect(within(block).getByText('Lot 2 : Métier : Électricité et éclairage')).toBeInTheDocument();
    expect(within(block).getByText('Visite des lieux obligatoire')).toBeInTheDocument();
    const spans = [...block.querySelectorAll('bdi')].map((b) => b.textContent);
    expect(spans).toEqual(['Travaux de voirie et de chaussée', 'électricité et éclairage public', 'زيارة إجبارية للموقع']);
    const first = block.querySelector('[data-key="trade:voirie:-"]') as HTMLElement;
    await user.click(within(first).getByRole('button', { name: 'Signaler une erreur' }));
    const reasons = within(first).getByRole('group', { name: 'Pourquoi est-ce faux ?' });
    expect(within(reasons).getAllByRole('button').map((b) => b.textContent)).toEqual(['Mauvais métier', 'Exigence fausse', 'Mauvais lot', 'Autre motif', 'Annuler']);
    await user.click(within(reasons).getByRole('button', { name: 'Mauvais métier' }));
    await waitFor(() => expect(calls('notice_ai.report')).toHaveLength(1));
    expect(calls('notice_ai.report')[0]!.input).toEqual({ noticeId: noticeId(2), itemKey: 'trade:voirie:-', reason: 'mauvais_metier' });
    expect(await within(block).findByText('Mauvais métier')).toBeInTheDocument();
  });

  it('pas encore lu / écartée / relu le …', async () => {
    renderAt(`/a/marches/avis/${noticeId(2)}`, { notices: { ai: { status: 'pas_lu', readAtLocal: null, rereadAtLocal: null, items: [], myReports: [] } } });
    expect(await screen.findByText("Pas encore lu par l'IA.")).toBeInTheDocument();
  });

  it('écartée', async () => {
    renderAt(`/a/marches/avis/${noticeId(2)}`, { notices: { ai: { status: 'ecarte', readAtLocal: '2026-11-18T05:10', rereadAtLocal: null, items: [], myReports: [] } } });
    expect(await screen.findByText("Lecture IA écartée : le texte semblait contenir des consignes adressées à l'IA.")).toBeInTheDocument();
  });

  it('Arabic (RTL): the same block in Arabic, the source still isolated in <bdi>', async () => {
    i18n.addResourceBundle('ar', 'marches', (await import('../../../i18n/ar/marches.json')).default, true, true);
    await i18n.changeLanguage('ar');
    renderAt(`/a/marches/avis/${noticeId(2)}`, { notices: { ai: 'read' } });
    const block = await screen.findByRole('region', { name: 'ما قرأه الذكاء الاصطناعي' });
    expect(within(block).getByText('الحرفة: الطرق')).toBeInTheDocument();
    expect(within(block).getByText('زيارة الموقع إجبارية')).toBeInTheDocument();
    expect(block.querySelectorAll('bdi')).toHaveLength(3);
    expect(block.textContent ?? '').not.toMatch(/marches:|noticeAi\./);
  });

  it('every catalogue sentence (FR and AR) has 12 words at most and no raw key', async () => {
    i18n.addResourceBundle('ar', 'marches', (await import('../../../i18n/ar/marches.json')).default, true, true);
    for (const lang of ['fr', 'ar']) {
      await i18n.changeLanguage(lang);
      const cat = JSON.parse(readFileSync(resolve(process.cwd(), `src/i18n/${lang}/marches.json`), 'utf8')) as { noticeAi: Record<string, unknown> };
      const sentences: string[] = [];
      for (const code of Object.keys(cat.noticeAi.trade as object)) sentences.push(itemSentence({ kind: 'trade', code, lotNo: 2 }));
      for (const code of Object.keys(cat.noticeAi.req as object)) sentences.push(itemSentence({ kind: 'req', code, lotNo: null }));
      for (const k of ['pasLu', 'ecarte', 'readAt', 'tronque', 'report']) sentences.push(String(cat.noticeAi[k]));
      for (const s of sentences) {
        expect(s.split(/\s+/).filter(Boolean).length, s).toBeLessThanOrEqual(12);
        expect(s).not.toMatch(/noticeAi\.|marches:/);
      }
    }
  });
});

describe('Recommandés: the IA chip and the "Lu par l\'IA" filter', () => {
  it('switch off: no chip, no filter', async () => {
    renderAt('/a/marches/recommandes');
    await screen.findAllByRole('article');
    expect(screen.queryByText('IA')).toBeNull();
    expect(screen.queryByRole('button', { name: "Lu par l'IA" })).toBeNull();
  });

  it('switch on: one chip on the AI-lifted card; the filter sends aiOnly and keeps that card', async () => {
    const { user, calls } = renderAt('/a/marches/recommandes', { reco: { ai: true } });
    const cards = await screen.findAllByRole('article');
    expect(cards.filter((c) => within(c).queryByText('IA') !== null)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: "Lu par l'IA" }));
    await waitFor(() => expect(calls('marches_reco.list').at(-1)!.input).toMatchObject({ aiOnly: true }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  });
});

describe('Vos métiers', () => {
  it('pre-filled from the company’s own trade words; whole words only', () => {
    expect(suggestTrades(['Voirie et réseaux', 'chaussée', 'assainissement', 'éclairage public'])).toEqual(['voirie', 'eau_assainissement', 'electricite']);
    expect(suggestTrades(['Travaux divers'])).toEqual([]);
  });

  it('big tiles on the profile; a tap toggles; the save sends the trades', async () => {
    const { user, calls } = renderAt('/a/marches/configuration');
    const group = await screen.findByRole('group', { name: 'Vos métiers' });
    const tile = within(group).getAllByRole('button').find((b) => b.getAttribute('aria-pressed') === 'false')!;
    const code = tile.getAttribute('data-trade')!;
    await user.click(tile);
    expect(tile).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /Enregistrer le profil|Enregistrer/ }));
    await waitFor(() => expect(calls('marches_reco.profile_save')).toHaveLength(1));
    expect((calls('marches_reco.profile_save')[0]!.input as { trades: string[] }).trades).toContain(code);
  });
});
