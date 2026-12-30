// Google, contacts only (1635, docs/contact-sources.md). Two rights are asked, both read only: the person's contacts, and the
// "other contacts" Gmail kept by itself from the people they write to. Never a right on the e-mails.
//   sign-in   https://developers.google.com/identity/protocols/oauth2/web-server
//   contacts  https://developers.google.com/people/api/rest/v1/people.connections/list  and  otherContacts/list
// Addresses are fixed here, redirects are refused, every call has a time limit. Errors carry a short code, never what Google said.
import { createHash } from 'node:crypto';
import type { ContactRow } from '@erp/contract';

export const SCOPE_CONTACTS = 'https://www.googleapis.com/auth/contacts.readonly';
export const SCOPE_OTHER = 'https://www.googleapis.com/auth/contacts.other.readonly';
export type GoogleSource = 'google' | 'google_other';

/** broken: the key is no longer good. expired: start again from a full read. busy: try later. */
export class GoogleError extends Error {
  constructor(readonly code: 'broken' | 'expired' | 'busy' | 'failed') {
    super(`google_${code}`);
  }
}
export interface GoogleRow extends ContactRow {
  key: string;
}
export interface GooglePage {
  rows: GoogleRow[];
  deleted: string[];
  next: string | null;
  sync: string | null;
}
export interface GoogleGrant {
  refreshToken: string;
  email: string;
  hasContacts: boolean;
  hasOther: boolean;
}
export interface GoogleClient {
  /** Where the person goes to say yes. */
  authUrl(o: { state: string; verifier: string; redirectUri: string }): string;
  exchange(o: { code: string; verifier: string; redirectUri: string }): Promise<GoogleGrant>;
  access(refreshToken: string): Promise<string>;
  page(o: { access: string; source: GoogleSource; page: string | null; sync: string | null }): Promise<GooglePage>;
  revoke(refreshToken: string): Promise<void>;
}

export type GoogleFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: 'error'; signal: AbortSignal }) =>
  Promise<{ status: number; json(): Promise<unknown> }>;

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const PEOPLE = 'https://people.googleapis.com/v1';
const TIMEOUT_MS = 20_000;
const PAGE = 500;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
/** Without control characters or half of an emoji: the database refuses both, and one odd contact must not stop the others. */
const text = (v: unknown, max = 300): string => (typeof v === 'string' ? v.replace(/\p{Cc}+/gu, ' ').slice(0, max).replace(/\p{Cs}/gu, '').trim() : '');
const token = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 4000 ? v : null);

export function realGoogleClient(o: { clientId: string; clientSecret: string; fetch?: GoogleFetch }): GoogleClient {
  const send = o.fetch ?? (fetch as unknown as GoogleFetch);

  async function call(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; body: Obj }> {
    try {
      const r = await send(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      const body = obj(await r.json().catch(() => null));
      return { status: r.status, body };
    } catch {
      throw new GoogleError('busy');
    }
  }
  const form = (url: string, fields: Record<string, string>) =>
    call(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  const client = { client_id: o.clientId, client_secret: o.clientSecret };

  return {
    authUrl({ state, verifier, redirectUri }) {
      const q = new URLSearchParams({
        client_id: o.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: `openid email ${SCOPE_CONTACTS} ${SCOPE_OTHER}`,
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        access_type: 'offline',
        // always a fresh key, and always the choice of the account
        prompt: 'consent select_account',
      });
      return `${AUTH}?${q.toString()}`;
    },

    async exchange({ code, verifier, redirectUri }) {
      const { status, body } = await form(TOKEN, { ...client, code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code' });
      if (status !== 200) throw new GoogleError(status >= 500 || status === 429 ? 'busy' : 'failed');
      const refreshToken = token(body.refresh_token);
      // straight from Google over TLS, to us: the content is trusted without checking its signature
      // (OpenID Connect Core 3.1.3.7, point 6)
      const claims = obj(JSON.parse(Buffer.from(text(body.id_token, 8000).split('.')[1] ?? '', 'base64url').toString('utf8') || '{}'));
      const email = text(claims.email, 254).toLowerCase();
      const scopes = text(body.scope, 4000).split(' ');
      if (!refreshToken || !email.includes('@')) throw new GoogleError('failed');
      return { refreshToken, email, hasContacts: scopes.includes(SCOPE_CONTACTS), hasOther: scopes.includes(SCOPE_OTHER) };
    },

    async access(refreshToken) {
      const { status, body } = await form(TOKEN, { ...client, refresh_token: refreshToken, grant_type: 'refresh_token' });
      if (status === 400 && body.error === 'invalid_grant') throw new GoogleError('broken');
      const access = token(body.access_token);
      if (status !== 200 || !access) throw new GoogleError(status >= 500 || status === 429 ? 'busy' : 'failed');
      return access;
    },

    async page({ access, source, page, sync }) {
      const own = source === 'google';
      const q = new URLSearchParams({
        [own ? 'personFields' : 'readMask']: own ? 'names,emailAddresses,phoneNumbers,organizations,addresses,metadata' : 'names,emailAddresses,phoneNumbers,metadata',
        pageSize: String(PAGE),
        requestSyncToken: 'true',
        ...(page ? { pageToken: page } : {}),
        ...(sync ? { syncToken: sync } : {}),
      });
      const { status, body } = await call(`${PEOPLE}/${own ? 'people/me/connections' : 'otherContacts'}?${q.toString()}`, { method: 'GET', headers: { authorization: `Bearer ${access}` } });
      if (status !== 200) {
        const reasons = list(obj(body.error).details).map((d) => d.reason);
        if (reasons.includes('EXPIRED_SYNC_TOKEN')) throw new GoogleError('expired');
        // the person took one of the rights back, or the key ended between two pages
        if (status === 401 || (status === 403 && reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT'))) throw new GoogleError('broken');
        throw new GoogleError(status >= 500 || status === 429 ? 'busy' : 'failed');
      }
      return pageOf(body, own);
    },

    async revoke(refreshToken) {
      await form(REVOKE, { token: refreshToken });
    },
  };
}

/** One answer of Google -> our rows. Exported for the tests. */
export function pageOf(body: Obj, own: boolean): GooglePage {
  const rows: GoogleRow[] = [];
  const deleted: string[] = [];
  for (const p of list(own ? body.connections : body.otherContacts)) {
    const key = text(p.resourceName, 200);
    if (!key) continue;
    if (obj(p.metadata).deleted === true) {
      deleted.push(key);
      continue;
    }
    const org = list(p.organizations)[0] ?? {};
    const emails = list(p.emailAddresses).map((e) => text(e.value, 320)).filter((e) => e !== '' && !isAutomatic(e)).slice(0, 20);
    const phones = list(p.phoneNumbers).map((n) => text(n.canonicalForm, 80) || text(n.value, 80)).filter((n) => n !== '').slice(0, 20);
    // nothing usable (any more): if it was in the list, it leaves
    if (emails.length === 0 && phones.length === 0) {
      deleted.push(key);
      continue;
    }
    rows.push({ key, name: text(list(p.names)[0]?.displayName), company: text(org.name), phones, emails, city: text(list(p.addresses)[0]?.city, 200) });
  }
  return { rows, deleted, next: token(body.nextPageToken), sync: token(body.nextSyncToken) };
}

/** Addresses of machines: nobody to call back behind them. Whole words only: "bounce" hides, "bouncer.karim" stays. */
const MACHINE = /^(no|do[-_.]?not|ne[-_.]?pas)[-_.]?(reply|repondre)|^(mailer-daemon|postmaster|bounces?|notifications?|newsletters?|unsubscribe|automated?|alerts?)([-_.+@]|$)|([-_.+])(no-?reply|bounces?|unsubscribe)([-_.+@]|$)/i;
export const isAutomatic = (email: string): boolean => MACHINE.test(email) || /@(.+\.)?(reply|bounces?|unsubscribe|docs\.google|calendar\.google|noreply\.github)\./i.test(email);

/** For tests and for trying the screens without Google: no network, invented people. Refused in production (config.ts). */
export function fakeGoogleClient(): GoogleClient {
  const people: Record<GoogleSource, GoogleRow[]> = {
    google: [
      { key: 'people/c1', name: 'Karim Alami', company: 'Atlas Déco', phones: ['+212 6 61 00 00 01'], emails: ['karim@atlas-deco.example'], city: 'Rabat' },
      { key: 'people/c2', name: 'Maman', company: '', phones: ['+212 6 61 00 00 02'], emails: [], city: '' },
      { key: 'people/c3', name: 'سلمى بناني', company: '', phones: ['06 61 00 00 03'], emails: ['salma@example.com'], city: 'الدار البيضاء' },
    ],
    google_other: [
      { key: 'otherContacts/o1', name: '', company: '', phones: [], emails: ['achats@hotel-ocean.example'], city: '' },
      { key: 'otherContacts/o2', name: 'Karim Alami', company: '', phones: [], emails: ['karim@atlas-deco.example'], city: '' },
    ],
  };
  return {
    authUrl: ({ state, redirectUri }) => `${redirectUri}?${new URLSearchParams({ code: 'fake-code', state }).toString()}`,
    exchange: async ({ code }) => {
      if (code !== 'fake-code') throw new GoogleError('failed');
      return { refreshToken: 'fake-refresh-token', email: 'patron@example.com', hasContacts: true, hasOther: true };
    },
    access: async () => 'fake-access',
    page: async ({ source, sync }) => ({ rows: sync ? [] : people[source], deleted: [], next: null, sync: 'fake-sync' }),
    revoke: async () => undefined,
  };
}
