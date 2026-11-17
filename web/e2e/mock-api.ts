// Answers /v1/* inside Playwright from the same fixtures the unit tests use (each parsed by the op's
// output schema, so they cannot drift from the contract). No API, no database, invented data only.
import type { Page } from '@playwright/test';
import { fixtureTransport, type FixtureEntry, type RouteFixtures } from '../src/api/transport';
import { demoFixtures } from '../src/apps/fixtures';
import { quotesFixture } from '../src/apps/ventes/fixtures';

export interface SeenRequest {
  method: string;
  path: string;
  body: unknown;
  webHeader: string | undefined;
}

export const signedIn: RouteFixtures = {
  'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  'POST /v1/web/logout': { status: 200, body: { ok: true } },
};

export async function mockApi(page: Page, opts: { routes?: RouteFixtures; ops?: FixtureEntry[] } = {}): Promise<SeenRequest[]> {
  const transport = fixtureTransport(opts.ops ?? [...demoFixtures(), quotesFixture()], opts.routes ?? signedIn);
  const seen: SeenRequest[] = [];
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.method() === 'POST' ? (req.postDataJSON() as unknown) : undefined;
    seen.push({ method: req.method(), path, body, webHeader: req.headers()['x-mosaid-web'] });
    try {
      const answer = req.method() === 'GET' ? await transport.get(path) : await transport.post(path, body);
      await route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
    } catch {
      await route.abort('internetdisconnected');
    }
  });
  return seen;
}
