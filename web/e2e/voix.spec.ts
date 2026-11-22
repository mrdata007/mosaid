// Voice slice 5 in the built app, in real Chrome: the owner's "Voix" card in Paramètres généraux plays the real
// pre-made clip (web/public/voice-pack/v1) and switches voice / language through the ops. Invented data only.
import { expect, test, type Page } from '@playwright/test';
import { companySetVoice, devicesList, meCompany, mePermissions, voiceSetLanguage, voiceStatus, type OpOutput } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { companyServer, demoFixtures } from '../src/apps/fixtures';
import { adminServer } from '../src/apps/parametres/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

type Status = OpOutput<typeof voiceStatus>;
const OWNER = ['users.manage', 'company.edit', 'employees.view', 'sales.view', 'sales.manage', 'partners.view'];
const START: Status = { voice: 'badr', language: 'ary', packVersion: 'v1', names: false, listening: false, consented: false, available: true, spentMicroUsd: 400_000, capMicroUsd: 2_000_000 };

function voiceServer() {
  let state = START;
  return [
    fixture(voiceStatus, () => state),
    fixture(companySetVoice, (i) => { state = { ...state, voice: i.voice }; return { ok: true as const }; }),
    fixture(voiceSetLanguage, (i) => { state = { ...state, language: i.language }; return { ok: true as const }; }),
  ];
}

async function open(page: Page): Promise<{ seen: SeenRequest[]; clips: string[] }> {
  const s = adminServer({});
  const demo = demoFixtures().filter((f) => f.op !== mePermissions && f.op !== devicesList && f.op !== meCompany);
  const seen = await mockApi(page, { ops: [fixture(mePermissions, OWNER), ...voiceServer(), ...companyServer({ isOwner: true }), ...demo, ...s.entries], routes: { ...signedIn, ...s.routes } });
  const clips: string[] = [];
  page.on('response', (r) => { if (r.url().includes('/voice-pack/v1/') && r.url().endsWith('.mp3') && r.ok()) clips.push(new URL(r.url()).pathname); });
  await page.goto('/a/parametres/general');
  return { seen, clips };
}

test.describe('Voix card (voice slice 5)', () => {
  test('owner: one Mosaid IA voice, spend meter, sample playback and no voice choice', async ({ page }) => {
    const { seen, clips } = await open(page);
    const play = page.getByRole('button', { name: 'Écouter Mosaid IA', exact: true });
    await expect(play).toBeVisible();
    await expect(page.getByRole('meter', { name: 'Dépense vocale du mois' })).toHaveAttribute('aria-valuenow', '20');
    expect(clips).toEqual([]); // nothing plays before a tap
    await play.click();
    await expect.poll(() => clips.length).toBeGreaterThan(0);
    expect(clips[0]).toMatch(/^\/voice-pack\/v1\/badr\/ary\/ary\.p\.voice\.sample\.0\.mp3$/);
    await expect(page.getByRole('button', { name: /^Mosaid IA/ })).toHaveCount(0); // no tile to choose
    expect(seen.filter((r) => ['/v1/op/company.set_voice', '/v1/op/voice.set_language'].includes(r.path))).toHaveLength(0);
    await page.waitForLoadState('networkidle');
    await page.locator('.mo-voice').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/voix-card.png', fullPage: true });
  });
});
