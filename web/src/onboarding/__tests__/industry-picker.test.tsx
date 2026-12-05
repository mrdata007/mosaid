// The industry tiles keep working while a save is on its way (slow server): every tap shows at once, saves go out in
// order, taps made meanwhile are sent as one save with the latest full choice, and a failed save restores the server's choice.
import { companyIndustryGet, companySetIndustry, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { IndustryPicker } from '../IndustryPicker';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function renderSlow({ delay = 900, initial = [] as OpOutput<typeof companyIndustryGet>['industries'], failAt = [] as number[] } = {}) {
  let chosen: OpOutput<typeof companyIndustryGet> = { industries: initial, primary: initial[0] ?? null, detail: null, suggested: null };
  let sent = 0;
  const received: unknown[] = [];
  const entries: FixtureEntry[] = [fixture(companyIndustryGet, () => chosen)];
  const base = fixtureTransport(
    [
      ...entries,
      fixture(companySetIndustry, ({ industries, primary, detail }) => {
        chosen = { industries, primary: industries.length ? (primary ?? industries[0]!) : null, detail: detail ?? null, suggested: null };
        return { ok: true as const };
      }),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } },
  );
  const transport = {
    ...base,
    async post(path: string, body: unknown, headers?: Record<string, string>) {
      if (!path.endsWith(companySetIndustry.name)) return base.post(path, body, headers);
      const n = ++sent;
      received.push(body);
      await wait(delay);
      // the fixture queue answers the success first, then the failure forever: route a failing call by its number
      return failAt.includes(n)
        ? { status: 500, body: { code: 'internal' } }
        : base.post(path, body, headers);
    },
  };
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <IndustryPicker />
    </SessionGate>,
  );
  const saves = () => received;
  return { user: userEvent.setup(), saves, server: () => chosen };
}

const tile = (name: string) => within(screen.getByRole('group', { name: 'Activités' })).getByRole('button', { name });
const pressed = () => within(screen.getByRole('group', { name: 'Activités' })).getAllByRole('button', { pressed: true }).map((b) => b.textContent);

describe('industry tiles with a slow server', () => {
  it('two quick taps: both pressed at once, nothing dropped, the last save holds both', async () => {
    await setLanguage('fr');
    const { user, saves, server } = renderSlow();
    await screen.findByRole('group', { name: 'Activités' });
    await user.click(tile('Menuiserie'));
    await user.click(tile('Peinture'));
    // only the first save is on its way, and the server has not answered it yet
    expect(saves()).toHaveLength(1);
    expect(server().industries).toEqual([]);
    expect(pressed()).toEqual(['Menuiserie', 'Peinture']);
    expect(tile('Menuiserie')).toBeEnabled();
    await waitFor(() => expect(saves()).toHaveLength(2), { timeout: 8000 });
    expect(saves()[0]).toEqual({ industries: ['menuiserie'], primary: 'menuiserie' });
    expect(saves().at(-1)).toEqual({ industries: ['menuiserie', 'peinture'], primary: 'menuiserie' });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Enregistré'), { timeout: 8000 });
    expect(server().industries).toEqual(['menuiserie', 'peinture']);
    expect(pressed()).toEqual(['Menuiserie', 'Peinture']);
  });

  it('several taps while one save runs are sent as ONE save with the latest full choice (and an untick counts)', async () => {
    await setLanguage('fr');
    const { user, saves, server } = renderSlow();
    await screen.findByRole('group', { name: 'Activités' });
    await user.click(tile('Menuiserie'));
    await user.click(tile('Peinture'));
    await user.click(tile('Services'));
    await user.click(tile('Peinture'));
    expect(pressed()).toEqual(['Menuiserie', 'Services']);
    await waitFor(() => expect(screen.queryByRole('status')).toHaveTextContent('Enregistré'), { timeout: 8000 });
    expect(saves()).toEqual([
      { industries: ['menuiserie'], primary: 'menuiserie' },
      { industries: ['menuiserie', 'services'], primary: 'menuiserie' },
    ]);
    expect(server().industries).toEqual(['menuiserie', 'services']);
    expect(pressed()).toEqual(['Menuiserie', 'Services']);
  });

  it('a failed save puts back the last confirmed choice and shows the error', async () => {
    await setLanguage('fr');
    const { user, saves, server } = renderSlow({ initial: ['services'], failAt: [1] });
    await screen.findByRole('group', { name: 'Activités' });
    await user.click(tile('Menuiserie'));
    expect(pressed()).toEqual(['Menuiserie', 'Services']);
    const alert = await screen.findByRole('alert', undefined, { timeout: 8000 });
    expect(alert).toHaveTextContent('pas été enregistré');
    expect(pressed()).toEqual(['Services']);
    expect(server().industries).toEqual(['services']);
    expect(saves()).toHaveLength(1);
  });

  it('a save that fails behind a good one restores what the server kept from the good one', async () => {
    await setLanguage('fr');
    const { user, server } = renderSlow({ failAt: [2] });
    await screen.findByRole('group', { name: 'Activités' });
    await user.click(tile('Menuiserie'));
    await user.click(tile('Peinture'));
    await screen.findByRole('alert', undefined, { timeout: 8000 });
    expect(server().industries).toEqual(['menuiserie']);
    expect(pressed()).toEqual(['Menuiserie']);
  });
});
