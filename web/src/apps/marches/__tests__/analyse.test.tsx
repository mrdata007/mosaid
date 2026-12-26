// Marchés › Analyse (plan 2026-11-19 marches-recommendations §3.5 M-MP-60, slice R4): sentences built in the web from
// the cut keys and counts, "trop peu pour un taux" when the server sends no rate, the price sentences (au-dessus /
// en dessous / trop peu), the old-result form and the paste import (preview, errors per row, all or nothing), the
// three tabs on screen, writes only with tenders.manage, the event id kept for a retry, and no date maths.
import { marchesRecoHistorySave, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import '../../../i18n/ns/marches';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { analyseServer, type AnalyseOptions } from '../analyse-fixtures';
import { cutName, gapText, historyDraft, historyFields, parseHistoryPaste, pasteRecords, priceSentence, rateSentence, tabOf, topSentences, type Patterns } from '../analyse-logic';
import { ROLE_CODES } from '../fixtures';

type Role = keyof typeof ROLE_CODES;
const flat = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');

function renderAt(path: string, opts: { role?: Role; contracts?: boolean; first?: FixtureEntry[]; analyse?: Omit<AnalyseOptions, 'codes'> } = {}) {
  const codes = [...ROLE_CODES[opts.role ?? 'owner'], ...(opts.contracts ? (['contracts.view'] as const) : [])];
  const as = analyseServer({ codes, ...opts.analyse });
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...as.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { as, router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}
const noRawKeys = () => expect(document.body.textContent ?? '').not.toMatch(/marches:|analyse\.[a-z]/);
const tab = (name: string) => screen.getByRole('tab', { name });

describe('Analyse (pure)', () => {
  it('cut keys in plain words', () => {
    expect(flat(cutName('natureBand', 'travaux|b1'))).toBe('Travaux, 500 000 à 2 M DH');
    expect(cutName('natureBand', 'services|inconnue')).toBe('Services, estimation inconnue');
    expect(cutName('buyerType', 'collectivite')).toBe('Collectivité');
    expect(cutName('buyerType', 'inconnu')).toBe("Maître d'ouvrage non précisé");
    expect(cutName('family', 'Voirie')).toBe('Voirie');
    expect(cutName('zone', 'autre')).toBe('Autre');
    expect(cutName('procedure', 'aoo')).toBe("Appel d'offres ouvert");
    expect(cutName('procedure', 'inconnue')).toBe('Procédure inconnue');
    expect(tabOf('prix')).toBe('prix');
    expect(tabOf('nope')).toBe('ensemble');
  });

  it('rate sentences from key + counts; no rate from the server = "trop peu pour un taux"', () => {
    expect(flat(rateSentence('natureBand', { key: 'travaux|b1', decided: 10, won: 3, lost: 7, ratePct: 30 }))).toBe('Travaux, 500 000 à 2 M DH : 3 gagnés sur 10 (30 %)');
    expect(flat(rateSentence('natureBand', { key: 'travaux|b2', decided: 4, won: 1, lost: 3, ratePct: null }))).toBe('Travaux, 2 M à 5 M DH : 1 gagné sur 4 — trop peu pour un taux');
    expect(rateSentence('buyerType', { key: 'etat', decided: 6, won: 0, lost: 6, ratePct: 0 })).toBe('État : 0 gagné sur 6 (0 %)');
    const p = { natureBand: [
      { key: 'travaux|b2', decided: 2, won: 1, lost: 1, ratePct: null },
      { key: 'travaux|b1', decided: 8, won: 2, lost: 6, ratePct: 25 },
      { key: 'services|b0', decided: 0, won: 0, lost: 0, ratePct: null },
    ] } as unknown as Patterns;
    expect(topSentences(p).map(flat)).toEqual(['Travaux, 500 000 à 2 M DH : 2 gagnés sur 8 (25 %)', 'Travaux, 2 M à 5 M DH : 1 gagné sur 2 — trop peu pour un taux']);
  });

  it('price sentences: au-dessus, en dessous, au niveau, trop peu for a median; signed gaps', () => {
    expect(priceSentence('family', { key: 'Voirie', n: 6, medianGapPct: 8, minGapPct: 2, maxGapPct: 14 })).toBe('Voirie : votre prix est en médiane 8 % au-dessus du moins-disant (6 dossiers)');
    expect(priceSentence('family', { key: 'Voirie', n: 4, medianGapPct: -5.5, minGapPct: -9, maxGapPct: 1 })).toBe('Voirie : votre prix est en médiane 5,5 % en dessous du moins-disant (4 dossiers)');
    expect(priceSentence('family', { key: 'Voirie', n: 3, medianGapPct: 0, minGapPct: -1, maxGapPct: 1 })).toBe('Voirie : votre prix est en médiane au niveau du moins-disant (3 dossiers)');
    expect(priceSentence('buyerType', { key: 'etat', n: 2, medianGapPct: null, minGapPct: null, maxGapPct: null })).toBe('État : 2 dossiers — trop peu pour une médiane, voir la liste');
    expect(gapText(13.5)).toBe('+13,5 %');
    expect(gapText(-4)).toBe('−4 %');
  });

  it('old result form: TTC by default, errors said, a won result has rank 1 or none', () => {
    const d = historyDraft(null);
    expect(d.basis).toBe('ttc');
    expect(historyFields(d)).toEqual({ ok: false, errors: ['decidedOn', 'buyerName', 'object'] });
    const ok = historyFields({ ...d, decidedOn: '02/10/2026', buyerName: ' Commune de Salé ', object: 'Voirie', ours: '1 180 000', winner: '1 040 000,50', rank: '2' });
    expect(ok).toEqual({
      ok: true,
      fields: { decidedOn: '2026-10-02', nature: 'travaux', procedure: null, reference: null, buyerName: 'Commune de Salé', buyerType: null, place: null, object: 'Voirie', estimateCentimes: null, ourAmountCentimes: 118_000_000, winningAmountCentimes: 104_000_050, amountsBasis: 'ttc', result: 'perdu', ourRank: 2, note: null },
    });
    expect(historyFields({ ...d, decidedOn: '31/02/2026x', buyerName: 'A', object: 'B', ours: 'beaucoup', result: 'gagne', rank: '2' })).toEqual({ ok: false, errors: ['decidedOn', 'ours', 'rank'] });
  });

  it('paste import: header skipped, HT / TTC basis, every bad row said, all or nothing', () => {
    const text = [
      'Date\tRésultat\tNature\tAcheteur\tObjet\tEstimation\tVotre montant\tAttributaire\tBase',
      '02/10/2026\tperdu\tTravaux\tCommune de Salé\tVoirie Bettana\t1 200 000\t1 180 000\t1 040 000\t',
      '18/09/2026\tGagné\tfournitures\tOffice Démo\tBordures\t\t300 000\t300 000\tHT',
    ].join('\n');
    const r = parseHistoryPaste(text);
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => [x.decidedOn, x.result, x.nature, x.amountsBasis, x.ourRank, x.estimateCentimes])).toEqual([
      ['2026-10-02', 'perdu', 'travaux', 'ttc', null, 120_000_000],
      ['2026-09-18', 'gagne', 'fournitures', 'ht', 1, null],
    ]);
    const bad = parseHistoryPaste(['32/13/2026;perdu;travaux;A;B', '01/01/2026;nul;travaux;A;B', '01/01/2026;perdu;voitures;A;B', '01/01/2026;perdu;travaux;;B', '01/01/2026;perdu;travaux;A;', '01/01/2026;perdu;travaux;A;B;x', '01/01/2026;perdu;travaux;A;B;;;;HTT', '01/01/2026;perdu;travaux;A;B'].join('\n'));
    expect(bad.errors).toEqual([
      { row: 1, reason: 'date' },
      { row: 2, reason: 'result' },
      { row: 3, reason: 'nature' },
      { row: 4, reason: 'buyer' },
      { row: 5, reason: 'object' },
      { row: 6, reason: 'amount' },
      { row: 7, reason: 'basis' },
    ]);
    expect(bad.rows).toHaveLength(1);
    expect(parseHistoryPaste(Array.from({ length: 501 }, () => '01/01/2026;perdu;travaux;A;B').join('\n')).errors).toEqual([{ row: 501, reason: 'tooMany' }]);
  });

  it('signs read after rounding: never "−0 %", a median rounding to 0 is "au niveau"', () => {
    expect(gapText(-0.04)).toBe('0 %');
    expect(gapText(0.04)).toBe('0 %');
    expect(gapText(-0.06)).toBe('−0,1 %');
    expect(priceSentence('family', { key: 'Voirie', n: 4, medianGapPct: -0.02, minGapPct: -1, maxGapPct: 1 })).toBe('Voirie : votre prix est en médiane au niveau du moins-disant (4 dossiers)');
  });

  it('Excel pastes: quoted cells with the separator, a doubled quote, a line break inside; numbering by record', () => {
    expect(pasteRecords('a\t"b\tc"\t"say ""hi"""\n"two\nlines"\tx')).toEqual([
      ['a', 'b\tc', 'say "hi"'],
      ['two\nlines', 'x'],
    ]);
    expect(pasteRecords('a;"b;c";d\r\ne;f')).toEqual([
      ['a', 'b;c', 'd'],
      ['e', 'f'],
    ]);
    const r = parseHistoryPaste('"02/10/2026"\tperdu\ttravaux\t"Commune ""Démo"""\t"Voirie,\nlot 2"\t\t"1 180 000,00"\t1 040 000\n32/13/2026\tperdu\ttravaux\tA\tB');
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ buyerName: 'Commune "Démo"', object: 'Voirie,\nlot 2', ourAmountCentimes: 118_000_000 });
    expect(r.errors).toEqual([{ row: 2, reason: 'date' }]);
  });

  it('no date maths in the new files', () => {
    for (const f of ['analyse.tsx', 'analyse-full.tsx', 'analyse-logic.ts', 'analyse-fixtures.ts', 'analyse.css']) {
      expect(readFileSync(join(process.cwd(), 'src/apps/marches', f), 'utf8'), f).not.toMatch(/new Date\(|Date\.now\(/);
    }
  });
});

describe('M-MP-60 Analyse', () => {
  it('Gagné / perdu: the total, the sentences, a table per cut with "trop peu pour un taux", why notices are hidden', async () => {
    renderAt('/a/marches/analyse?tab=resultats');
    expect(await screen.findByText('En tout : 4 gagnés sur 12 décidés.')).toBeInTheDocument();
    expect(tab('Gagné / perdu')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByText((_, e) => e?.tagName === 'LI' && flat(e.textContent) === 'Travaux, 500 000 à 2 M DH : 2 gagnés sur 8 (25 %)').length).toBeGreaterThan(0);
    const nb = screen.getByRole('table', { name: 'Nature et taille' });
    expect(within(nb).getAllByText('trop peu pour un taux').length).toBeGreaterThan(0);
    expect(within(nb).getByText('25 %')).toBeInTheDocument();
    for (const t of ["Type de maître d'ouvrage", 'Métier', 'Zone', 'Procédure']) expect(screen.getByRole('table', { name: t })).toBeInTheDocument();
    expect(screen.getByText('Pas mon métier : 4')).toBeInTheDocument();
    noRawKeys();
  });

  it('Prix: the median sentence, a cut too small, the non comparables, the % of the estimate, the rows with HT said', async () => {
    const { user } = renderAt('/a/marches/analyse?tab=resultats');
    await user.click(await screen.findByRole('tab', { name: 'Prix' }));
    expect(await screen.findByText('Voirie : votre prix est en médiane 9,7 % au-dessus du moins-disant (6 dossiers)')).toBeInTheDocument();
    expect(screen.getByText('Autre : 1 dossier — trop peu pour une médiane, voir la liste')).toBeInTheDocument();
    expect(screen.getByText('1 dossier non comparable (base HT ou inconnue)')).toBeInTheDocument();
    expect(screen.getByText('Par rapport à l’estimation (TTC) : votre prix 98 %, l’attributaire 88,9 %')).toBeInTheDocument();
    const rows = within(screen.getByRole('table', { name: 'Dossiers comparés' })).getAllByRole('row');
    expect(rows).toHaveLength(8);
    expect(flat(rows.find((r) => r.textContent?.includes('places publiques'))!.textContent)).toContain('1 320 000,00 DH HT');
    noRawKeys();
  });

  it('Anciens résultats: add one (event kept for the retry), paste two (all or nothing), delete one', async () => {
    const { user, calls } = renderAt('/a/marches/analyse?tab=anciens', { first: [failure(marchesRecoHistorySave, 503, 'internal')] });
    expect(await screen.findByText('Réfection de la voirie du quartier Bettana')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    await user.click(screen.getByRole('menuitem', { name: 'Saisir un de mes anciens résultats' }));
    const d = await screen.findByRole('dialog', { name: 'Nouvel ancien résultat' });
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(within(d).getByRole('alert')).toHaveTextContent('Date du résultat : jj/mm/aaaa.');
    await user.type(within(d).getByLabelText('Date du résultat'), '15/10/2026');
    await user.selectOptions(within(d).getByLabelText('Résultat'), 'gagne');
    await user.type(within(d).getByLabelText("Maître d'ouvrage"), 'Commune Démo');
    await user.type(within(d).getByLabelText('Objet'), 'Trottoirs du centre');
    await user.type(within(d).getByLabelText('Votre montant'), '450 000');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    // the first answer is lost: the retry sends the same event id
    expect(await within(d).findByRole('alert')).toBeInTheDocument();
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [first, second] = calls('marches_reco.history_save').map((c) => c.input as { clientEventId: string; fields: { amountsBasis: string; result: string } });
    expect(second!.clientEventId).toBe(first!.clientEventId);
    expect(second!.fields).toMatchObject({ amountsBasis: 'ttc', result: 'gagne' });
    expect(await screen.findByText('Trottoirs du centre')).toBeInTheDocument();
    // paste
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    await user.click(screen.getByRole('menuitem', { name: 'Coller depuis un tableur' }));
    const p = await screen.findByRole('dialog', { name: 'Coller des anciens résultats' });
    const area = within(p).getByLabelText('Lignes collées');
    await user.click(area);
    await user.paste('01/09/2026\tperdu\ttravaux\tCommune A\tObjet A\t\t100 000\t90 000\n31/31/2026\tperdu\ttravaux\tCommune B\tObjet B');
    expect(within(p).getByRole('alert')).toHaveTextContent('Ligne 2 : la date n’est pas une date');
    expect(within(p).getByRole('button', { name: 'Ajouter' })).toBeDisabled();
    await user.clear(area);
    await user.paste('01/09/2026\tperdu\ttravaux\tCommune A\tObjet A\t\t100 000\t90 000\n02/09/2026\tgagné\tservices\tCommune B\tObjet B\t\t50 000\t50 000\tHT');
    expect(within(within(p).getByRole('table', { name: 'Aperçu' })).getAllByRole('row')).toHaveLength(3);
    await user.click(within(p).getByRole('button', { name: 'Ajouter 2 résultats' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((calls('marches_reco.history_import')[0]!.input as { rows: unknown[] }).rows).toHaveLength(2);
    expect(await screen.findByText('Objet B')).toBeInTheDocument();
    // delete
    await user.click(screen.getByRole('button', { name: 'Options pour Objet A' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer le résultat Objet A' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Supprimer ce résultat ?' })).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(screen.queryByText('Objet A')).toBeNull());
    noRawKeys();
  });

  it('Anciens résultats: one Ajouter button asks how; a public result and a PV extract open from it', async () => {
    const { user } = renderAt('/a/marches/analyse?tab=anciens');
    await screen.findByText('Réfection de la voirie du quartier Bettana');
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    expect(screen.getAllByRole('menuitem')).toHaveLength(4);
    await user.click(screen.getByRole('menuitem', { name: 'Saisir un résultat public du portail' }));
    const d = await screen.findByRole('dialog', { name: 'Ajouter un résultat public' });
    await user.click(within(d).getByRole('button', { name: 'Annuler' }));
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    await user.click(screen.getByRole('menuitem', { name: 'Importer un extrait de PV' }));
    expect(await screen.findByLabelText('Extrait de PV (PDF, Word ou HTML)')).toBeInTheDocument();
  });

  it('without tenders.manage: the analysis is read, no Nouveau / Coller / Modifier / Supprimer', async () => {
    const { user } = renderAt('/a/marches/analyse?tab=resultats', { role: 'checker' });
    expect(await screen.findByText('En tout : 4 gagnés sur 12 décidés.')).toBeInTheDocument();
    await user.click(tab('Anciens résultats'));
    expect(await screen.findByText('Seul un responsable des marchés peut ajouter ou modifier des résultats.')).toBeInTheDocument();
    expect(await screen.findByText('Réfection de la voirie du quartier Bettana')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajouter' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Options pour/ })).toBeNull();
  });

  it('nothing decided yet: the empty states say what to do', async () => {
    const { user } = renderAt('/a/marches/analyse?tab=resultats', { analyse: { empty: true } });
    expect(await screen.findByText('Aucun résultat décidé pour le moment. Ajoutez vos anciens résultats pour commencer.')).toBeInTheDocument();
    await user.click(tab('Prix'));
    expect(await screen.findByText(/Aucun marché perdu avec votre montant/)).toBeInTheDocument();
  });
});

describe('Analyse, the full picture (1626)', () => {
  const tile = (list: string, label: string) => flat(within(screen.getByRole('list', { name: list })).getByText(label).closest('li')!.textContent);

  it('opens on the overview: figures against the period before, today, funnel, months, cautions, last results', async () => {
    const { user } = renderAt('/a/marches/analyse');
    expect(await screen.findByRole('list', { name: 'Résultats de la période' })).toBeInTheDocument();
    expect(tab('Vue d’ensemble')).toHaveAttribute('aria-selected', 'true');
    expect(tile('Résultats de la période', 'Taux de réussite')).toBe('Taux de réussite33 %4 gagnés sur 12 décidés▼ Période d’avant : 50 %');
    expect(tile('Résultats de la période', 'Déposés')).toBe('Déposés14= Période d’avant : 14');
    expect(tile('Aujourd’hui', 'Cautions à récupérer, en retard')).toContain('25 000 DH');
    // a column says its exact figure above the chart; another figure can be chosen
    const chart = screen.getByRole('region', { name: 'Mois par mois' });
    expect(within(chart).getByRole('button', { name: 'décembre 2026 : 2' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(chart).getByRole('button', { name: 'Montant gagné' }));
    await user.click(within(chart).getByRole('button', { name: /^mars 2026/ }));
    expect(flat(chart.querySelector('[aria-live]')!.textContent)).toBe('mars 2026 760 000,00 DH');
    expect(flat(screen.getByRole('list', { name: 'Du repérage à la victoire' }).textContent)).toBe('Repérés24Décision d’y aller17Déposés14Gagnés4');
    const nature = screen.getByRole('table', { name: 'Par nature' });
    expect(within(nature).getByText('30 %')).toBeInTheDocument();
    expect(within(nature).getByText('trop peu pour un taux')).toBeInTheDocument();
    expect(within(screen.getByRole('table', { name: 'Par responsable' })).getByText('Sans responsable')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Réfection de la voirie du quartier Bettana' })).toHaveAttribute('href', expect.stringContaining('/a/marches/appels-offres/'));
    noRawKeys();
  });

  it('the period and the nature go to the server and stay from one tab to the next', async () => {
    const { user, calls } = renderAt('/a/marches/analyse');
    await user.selectOptions(await screen.findByLabelText('Période'), '24');
    await user.selectOptions(screen.getByLabelText('Nature'), 'travaux');
    await waitFor(() => expect(calls('marches_reco.overview').at(-1)!.input).toEqual({ months: 24, nature: 'travaux' }));
    await user.click(tab('Marché public'));
    await waitFor(() => expect(calls('marches_reco.market').at(-1)!.input).toEqual({ months: 24, nature: 'travaux' }));
    expect(flat((await screen.findByRole('list', { name: 'Par région' })).textContent)).toContain('Rabat-Salé-Kénitra60Ouverts : 16 · Suivis : 10');
    expect(screen.getByText('Les 2 premiers sur 48.')).toBeInTheDocument();
    noRawKeys();
  });

  it('buyers and rivals, then the contracts', async () => {
    const { user } = renderAt('/a/marches/analyse?tab=acheteurs', { contracts: true });
    expect(flat((await screen.findByRole('list', { name: 'Qui vous bat le plus souvent' })).textContent)).toBe('Travaux Démo SARL3Routes Exemple SA1');
    expect(screen.getByText('Arrivé deuxième : 3 fois')).toBeInTheDocument();
    expect(within(screen.getByRole('table', { name: 'Concurrents' })).getByText('+9,7 %')).toBeInTheDocument();
    await user.click(tab('Contrats'));
    expect(await screen.findByRole('list', { name: 'Vos marchés' })).toBeInTheDocument();
    expect(tile('Vos marchés', 'Marchés en retard')).toBe('Marchés en retard1Le plus en retard : 26 j');
    expect(tile('Vos marchés', 'Déjà facturé')).toContain('40 %');
    expect(tile('Paiements attendus', 'Temps pour être payé')).toContain('74 j');
    expect(screen.queryByLabelText('Période')).toBeNull();
    noRawKeys();
  });

  it('nothing yet: each tab says so', async () => {
    const { user } = renderAt('/a/marches/analyse', { contracts: true, analyse: { empty: true } });
    expect(await screen.findByText(/Aucun appel d’offres pour le moment/)).toBeInTheDocument();
    await user.click(tab('Marché public'));
    expect(await screen.findByText('Aucun avis publié sur cette période.')).toBeInTheDocument();
    await user.click(tab('Contrats'));
    expect(await screen.findByText('Aucun marché pour le moment.')).toBeInTheDocument();
  });

  it('without contracts.view: no Contrats tab, its address opens the overview, the contracts are never asked', async () => {
    const { calls } = renderAt('/a/marches/analyse?tab=contrats');
    expect(await screen.findByRole('list', { name: 'Résultats de la période' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Contrats' })).toBeNull();
    expect(calls('marches_reco.contracts')).toHaveLength(0);
  });
});
