import { dashboardsList, dashboardsSaveLayout } from '@erp/contract';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import '../../../i18n/ns/accueil';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { createClient } from '../../../api/client';
import { fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { QueryClientProvider } from '@tanstack/react-query';
import { PersonalBoards } from '../Boards';
import { dashboardFixtures } from '../dashboard-fixtures';
import { editLayout, eligibleTiles, moveTo, type Slot } from '../layout';
import { TILE_ORDER, TARGETS, targetUrl } from '../logic';
import { APPS } from '../../registry';
import { OWNER, VENTES_ONLY } from '../fixtures';

afterEach(() => { vi.useRealTimers(); });

it.each([
  ['ventes',VENTES_ONLY,['owed','activities','sites']],
  ['finance',['payments.view','cash.view','purchases.view','supplier_payments.view'],['owe','cash','activities','purchases','sites']],
  ['owner',OWNER,['owed','owe','cash','check','activities','requests','tenders','reco','purchases','stock','sites']],
] as const)('projects the picker through current %s grants, independently of cached figures', (_role,codes,ids) => {
  const granted = new Set<string>(codes);
  expect(eligibleTiles(granted,id => targetUrl(APPS,granted,TARGETS[id]))).toEqual(ids);
});
it('preserves opaque and temporarily hidden entries while moving, resizing, adding and removing visible slots', () => {
  const original: Slot[] = ['cash','future-release','photos','owed'].map(tile => ({tile,size:'s'}));
  const edited = editLayout(original,{op:'move',tile:'cash',after:'owed'});
  expect(edited.map(s=>s.tile)).toEqual(['future-release','photos','owed','cash']);
  const resized = editLayout(edited,{op:'resize',tile:'owed',size:'w'});
  expect(editLayout(resized,{op:'remove',tile:'cash'})).toEqual([original[1],original[2],{tile:'owed',size:'w'}]);
  expect(editLayout(resized,{op:'add',tile:'stock',size:'m',after:null})[0]).toEqual({tile:'stock',size:'m'});
  expect(moveTo(['a','b','c'],'a','c')).toEqual(['b','c','a']);
});

function open(entries = dashboardFixtures()) {
  const transport = fixtureTransport(entries);
  const api=createClient(transport);
  const cache=createQueryClient();
  const router=createMemoryRouter([{path:'/',element:
    <PersonalBoards eligible={[...TILE_ORDER]} preview={id=><span>{id}</span>} salesPanel={null}>
      {board=><output data-testid="layout">{JSON.stringify(board.layout)}</output>}
    </PersonalBoards>},{path:'/next',element:<p>Arrivée</p>}]);
  render(<QueryClientProvider client={cache}><ApiProvider client={api}><RouterProvider router={router}/></ApiProvider></QueryClientProvider>);
  return {user:userEvent.setup(),transport,router,cache};
}
const button = (name:string) => screen.getByRole('button',{name});
const start = async (u:ReturnType<typeof userEvent.setup>) => {
  await u.click(await screen.findByRole('button',{name:'Modifier'}));
  await screen.findByRole('button',{name:'Terminer'});
};
const size = (tile:string) => document.querySelector<HTMLSelectElement>(`[data-sort-id="${tile}"] select`)!;
const remove = (tile:string) => document.querySelector<HTMLButtonElement>(`[data-sort-id="${tile}"] button[aria-label^="Retirer"]`)!;

it('hides a cached personal layout on explicit list refusal and reloads it on regain',async () => {
  let refused = false;
  const entries = dashboardFixtures().map(entry => entry.op === dashboardsList
    ? {op:entry.op,answer(input:unknown) { return refused ? {status:403,body:{code:'forbidden'}} : entry.answer(input); }} : entry);
  const {cache,user} = open(entries);
  expect(await screen.findByRole('tab',{name:'Accueil'})).toBeVisible();
  refused = true;
  await act(async () => { await cache.refetchQueries({queryKey:[dashboardsList.name]}); });
  await waitFor(() => expect(screen.queryByRole('tab')).toBeNull());
  expect(screen.queryByTestId('layout')).toBeNull();
  refused = false;
  await user.click(button('Réessayer'));
  expect(await screen.findByRole('tab',{name:'Accueil'})).toBeVisible();
});

it('undo keeps later edits and the original slot, and committing expiry uses the edited draft',async () => {
  const {user,transport}=open();
  await start(user);
  await user.click(remove('cash'));
  await user.selectOptions(size('owed'),'w');
  await user.click(button('Annuler'));
  expect(size('cash')).toBeTruthy();
  expect(size('owed')).toHaveValue('w');
  vi.useFakeTimers();
  fireEvent.click(remove('cash'));
  fireEvent.click(button('Terminer'));
  await act(async()=>{await vi.advanceTimersByTimeAsync(7900);});
  expect(button('Annuler')).toBeInTheDocument();
  await act(async()=>{await vi.advanceTimersByTimeAsync(100);});
  vi.useRealTimers();
  await screen.findByRole('button',{name:'Modifier'});
  expect(transport.calls.filter(c=>c.name===dashboardsSaveLayout.name)).toHaveLength(1);
  expect(screen.getByTestId('layout')).not.toHaveTextContent('"cash"');
  expect(screen.getByTestId('layout')).toHaveTextContent('"tile":"owed","size":"w"');
});
it('retries a lost acknowledgement with the same event ID and saves before leaving the route',async () => {
  const fixtures=dashboardFixtures();
  const write=fixtures.find(entry=>entry.op===dashboardsSaveLayout)!;
  let lose=true;
  const flaky:FixtureEntry={op:write.op,answer(input) {
    const answer=write.answer(input);
    if (lose) { lose=false; throw new Error('network'); }
    return answer;
  }};
  const {user,transport,router}=open(fixtures.map(e=>e===write ? flaky : e));
  await start(user);
  await user.selectOptions(size('owed'),'m');
  await act(async()=>{await router.navigate('/next');});
  await user.click(await screen.findByRole('button',{name:'Réessayer'}));
  await screen.findByText('Arrivée');
  const sends=transport.calls.filter(c=>c.name===dashboardsSaveLayout.name);
  expect(sends).toHaveLength(2);
  expect(sends[0]!.input).toEqual(sends[1]!.input);
});
it('reloads after a stale version and returns focus to Modifier',async () => {
  const entries=dashboardFixtures().map(entry=>entry.op===dashboardsSaveLayout
    ? {op:entry.op,answer:()=>({status:409,body:{code:'conflict',layout:[],version:2}})} : entry);
  const {user,transport}=open(entries);
  await start(user);
  await user.selectOptions(size('cash'),'m');
  await user.click(button('Terminer'));
  expect(await screen.findByText('Le tableau a changé sur un autre appareil.')).toBeVisible();
  await waitFor(()=>expect(button('Modifier')).toHaveFocus());
  expect(transport.calls.filter(c=>c.name===dashboardsList.name).length).toBeGreaterThan(1);
});

it('switching the membership remounts the personal editor and isolates drafts from the next caller',async () => {
  const cache = createQueryClient();
  const first = createClient(fixtureTransport(dashboardFixtures()));
  const second = createClient(fixtureTransport(dashboardFixtures()));
  function member(scope: string) {
    return <QueryClientProvider client={cache}><ApiProvider client={scope==='A' ? first : second}>
      <PersonalBoards key={scope} eligible={['cash','owed']} preview={id=>id} salesPanel={null}>
        {board=><output data-testid="member-version">{board.version}</output>}
      </PersonalBoards></ApiProvider></QueryClientProvider>;
  }
  const router=createMemoryRouter([{path:'/A',element:member('A')},{path:'/B',element:member('B')}],{initialEntries:['/A']});
  render(<RouterProvider router={router}/>);
  const user=userEvent.setup();
  await start(user);
  await user.selectOptions(size('cash'),'w');
  await user.click(button('Terminer'));
  await waitFor(()=>expect(screen.getByTestId('member-version')).toHaveTextContent('2'));
  await act(async()=>{await router.navigate('/B');});
  await waitFor(()=>expect(screen.getByTestId('member-version')).toHaveTextContent('1'));
  await start(user);
  expect(size('cash')).toHaveValue('s');
});

it('protects the last board and keeps a staged deletion reversible before committing it',async () => {
  const {user,transport}=open();
  await start(user);
  expect(button('Supprimer le tableau')).toBeDisabled();
  await user.click(button('Nouveau tableau'));
  await user.type(screen.getByLabelText('Nom du nouveau tableau'),'Argent');
  await user.selectOptions(screen.getByLabelText('Icône'),'cash');
  await user.click(button('Enregistrer'));
  await waitFor(()=>expect(button('Supprimer le tableau')).toBeEnabled());
  await user.click(button('Supprimer le tableau'));
  expect(transport.calls.filter(c=>c.name==='dashboards.delete')).toHaveLength(0);
  await user.click(button('Annuler'));
  await user.click(button('Renommer'));
  expect(screen.getByLabelText('Nom du tableau')).toHaveValue('Argent');
  expect(screen.getByLabelText('Icône')).toHaveValue('cash');
  await user.click(button('Fermer'));
  vi.useFakeTimers();
  fireEvent.click(button('Supprimer le tableau'));
  await act(async()=>{await vi.advanceTimersByTimeAsync(8000);});
  vi.useRealTimers();
  await waitFor(()=>expect(transport.calls.filter(c=>c.name==='dashboards.delete')).toHaveLength(1));
});
