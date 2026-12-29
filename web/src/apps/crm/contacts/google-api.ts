// The three Google routes (api/src/contacts/routes.ts): routes, not ops, because a key is involved. The session cookie goes
// with them. What Google gives back (code, state) only travels in a POST body and is never stored or logged.
import { GOOGLE_RETURN_PATH, GoogleFinishBody, GoogleStartAnswer, z } from '@erp/contract';
import { request } from '../../../api/client';
import { ApiFailure } from '../../../api/errors';
import type { Transport } from '../../../api/transport';

export const CONTACTS_PATH = '/a/crm/contacts-a-trier';
const Done = z.object({ ok: z.literal(true) });

/** The one way out of the app (an object so the tests can watch it; jsdom cannot navigate). */
export const browser = {
  assign(url: string): void {
    window.location.assign(url);
  },
};

/** The browser leaves only for Google's own sign-in page; the test server answers with our own return page. */
export function googleAddress(url: string, own = window.location.origin): string | null {
  try {
    const u = new URL(url);
    if (u.username || u.password) return null;
    return (u.protocol === 'https:' && u.host === 'accounts.google.com') || (u.origin === own && u.pathname === GOOGLE_RETURN_PATH) ? u.href : null;
  } catch {
    return null;
  }
}

export async function googleStart(t: Transport): Promise<void> {
  const { redirectTo } = await request(() => t.post('/v1/contact-sources/google/start', {}), GoogleStartAnswer, false);
  const to = googleAddress(redirectTo);
  if (!to) throw new ApiFailure(0, 'google_failed');
  browser.assign(to);
}

export async function googleFinish(t: Transport, body: z.output<typeof GoogleFinishBody>): Promise<void> {
  await request(() => t.post('/v1/contact-sources/google/finish', body), Done, false);
}

export async function googleDisconnect(t: Transport): Promise<void> {
  await request(() => t.post('/v1/contact-sources/google/disconnect', {}), Done, false);
}

/** What Google put in the address: the answer to send on, a refusal by the person, or nothing usable. */
export function readReturn(search: string): { kind: 'answer'; code: string; state: string } | { kind: 'cancelled' | 'stale' } {
  const q = new URLSearchParams(search);
  if (q.get('error')) return { kind: q.get('error') === 'access_denied' ? 'cancelled' : 'stale' };
  const b = GoogleFinishBody.safeParse({ code: q.get('code'), state: q.get('state') });
  return b.success ? { kind: 'answer', ...b.data } : { kind: 'stale' };
}
