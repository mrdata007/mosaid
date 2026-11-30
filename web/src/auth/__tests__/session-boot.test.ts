import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import bootScript from '../../../public/boot-session.js?raw';
import { cookieTransport } from '../../api/transport';
import { primeBootSession, takeBootSession } from '../session-boot';

afterEach(() => {
  delete window.__mosaidBootFetch;
  delete window.__mosaidBootClaimed;
  vi.unstubAllGlobals();
});

it.each(['script first', 'app first'])('requests the welcome reservation once when the %s loads', async (order) => {
  const body = { state: 'signed_in', welcomePending: true, welcomeRole: 'owner' };
  const read = vi.fn(async () => Response.json(body));
  vi.stubGlobal('fetch', read);
  const script = () => runInNewContext(bootScript, { window, location: window.location, fetch: read });
  const transport = cookieTransport();

  if (order === 'script first') script();
  primeBootSession(transport);
  if (order === 'app first') script();

  expect(await takeBootSession(transport)).toMatchObject({ status: 200, body });
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith('/v1/web/session?welcome=1&app=1', expect.anything());
});
