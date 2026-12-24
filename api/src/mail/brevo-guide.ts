// 1610: the free guide 2027 leads -> Brevo list with double opt-in (ad funnel, 2026-12-21).
// One call per lead: POST https://api.brevo.com/v3/contacts/doubleOptinConfirmation
//   { email, includeListIds: [BREVO_GUIDE_LIST_ID], templateId: BREVO_GUIDE_DOI_TEMPLATE_ID, redirectionUrl, attributes }
// Brevo creates / updates the contact, sends ONE confirmation e-mail (the DOI template; counted on the free plan's
// ~300 e-mails a day) and adds the contact to the list only after the person clicks; the click lands on
// https://mosaid.ma/guide-2027/merci/ (the PDF link). We send nothing else.
//
// Settings (all optional; the feature is OFF without the first two):
//   BREVO_GUIDE_LIST_ID           the Brevo list id (a positive integer)
//   BREVO_GUIDE_DOI_TEMPLATE_ID   the Brevo double opt-in template id (a positive integer; the template holds the
//                                 {{ doubleoptin }} link)
//   The Brevo API key is the one already set for the e-mails: RECOVERY_EMAIL_KEY (+ RECOVERY_EMAIL_AUTH, default
//   `api-key: {{key}}` in the example file), used only when RECOVERY_EMAIL_URL is on api.brevo.com. No new secret.
// Brevo contact attributes (Ali creates them once in Brevo): PRENOM (text), SECTEUR (text), SOURCE (text).
// Errors are codes only (brevo_<status>, network): never an address, a name or the key.
import { createHash } from 'node:crypto';
import { authHeaderValue, type ProviderConfig } from '../auth/recovery-http.js';

export const GUIDE_SECTORS = ['btp', 'atelier', 'negoce', 'marches', 'autre'] as const;
export type GuideSector = (typeof GUIDE_SECTORS)[number];

/** 1618: supported lead-magnet offers sharing the guide_leads pipeline and Brevo daily cap. */
export const GUIDE_OFFERS = ['guide-2027', 'pack-btp'] as const;
export type GuideOffer = (typeof GUIDE_OFFERS)[number];

/** Where the confirmation click lands, by offer and form language. */
export const GUIDE_OFFER_REDIRECT: Record<GuideOffer, { fr: string; ar: string }> = {
  'guide-2027': {
    fr: 'https://mosaid.ma/guide-2027/merci/',
    ar: 'https://mosaid.ma/guide-2027/merci/ar.html',
  },
  'pack-btp': {
    fr: 'https://mosaid.ma/pack-btp/merci/',
    ar: 'https://mosaid.ma/pack-btp/merci/ar.html',
  },
};

/** Back-compat alias for the Guide 2027 redirect map. */
export const GUIDE_REDIRECT = GUIDE_OFFER_REDIRECT['guide-2027'];

/** Sector as shown in Brevo (SECTEUR attribute): readable French words, the same for both page languages. */
export const GUIDE_SECTOR_LABEL: Record<GuideSector, string> = {
  btp: 'BTP',
  atelier: 'Atelier / fabrication',
  negoce: 'Négoce',
  marches: 'Marchés publics',
  autre: 'Autre',
};

export interface GuideBrevoSettings {
  listId: number;
  templateId: number;
}

export interface GuideBrevoConfig extends GuideBrevoSettings {
  /** POST: the double opt-in call. */
  url: string;
  /** GET <contactsUrl>/<email>: does the contact already exist in Brevo? */
  contactsUrl: string;
  key: string;
  authHeader: string;
  authValue: string;
}

export interface GuideLead {
  offer?: GuideOffer;
  email: string;
  firstName: string;
  sector: GuideSector;
  language: 'fr' | 'ar';
  source: string | null;
}

export type GuideBrevoResult = { ok: true } | { ok: false; retry: boolean; error: string };

const posInt = (raw: string | undefined): number | null | 'bad' => {
  const s = (raw ?? '').trim();
  if (s === '') return null;
  if (!/^[1-9][0-9]{0,9}$/.test(s)) return 'bad';
  return Number(s);
};

/**
 * BREVO_GUIDE_LIST_ID + BREVO_GUIDE_DOI_TEMPLATE_ID -> the settings, or null when either is empty (feature off).
 * Throws the NAME of a bad variable, never its value.
 */
export function guideSettingsFromEnv(env: Record<string, string | undefined>): GuideBrevoSettings | null {
  const listId = posInt(env.BREVO_GUIDE_LIST_ID);
  const templateId = posInt(env.BREVO_GUIDE_DOI_TEMPLATE_ID);
  if (listId === 'bad') throw new Error('BREVO_GUIDE_LIST_ID');
  if (templateId === 'bad') throw new Error('BREVO_GUIDE_DOI_TEMPLATE_ID');
  if (listId === null || templateId === null) return null;
  return { listId, templateId };
}

/**
 * 1618: BREVO_PACK_BTP_LIST_ID + BREVO_PACK_BTP_DOI_TEMPLATE_ID -> settings for the BTP/Marchés publics pack,
 * or null when either is empty (offer off). Throws the NAME of a bad variable, never its value.
 */
export function packBtpSettingsFromEnv(env: Record<string, string | undefined>): GuideBrevoSettings | null {
  const listId = posInt(env.BREVO_PACK_BTP_LIST_ID);
  const templateId = posInt(env.BREVO_PACK_BTP_DOI_TEMPLATE_ID);
  if (listId === 'bad') throw new Error('BREVO_PACK_BTP_LIST_ID');
  if (templateId === 'bad') throw new Error('BREVO_PACK_BTP_DOI_TEMPLATE_ID');
  if (listId === null || templateId === null) return null;
  return { listId, templateId };
}

/**
 * The Brevo contacts call, or null when the e-mail provider is not Brevo's JSON API (no key to use): the leads are
 * then stored with brevo_error 'not_configured' and the retry job sends them once the key is set.
 */
export function guideBrevoConfig(settings: GuideBrevoSettings | null, email: ProviderConfig | null | undefined): GuideBrevoConfig | null {
  if (!settings || !email || email.format !== 'json') return null;
  let u: URL;
  try {
    u = new URL(email.url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== 'api.brevo.com') return null;
  return { ...settings, url: `${u.origin}/v3/contacts/doubleOptinConfirmation`, contactsUrl: `${u.origin}/v3/contacts`, key: email.key, authHeader: email.authHeader, authValue: email.authValue };
}

/** A short, non-reversible tag of an e-mail for the logs (never the address itself). */
export function emailTag(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex').slice(0, 12);
}

/**
 * The first name typed on the form is printed in the confirmation e-mail Brevo sends from our address: only letters
 * (Latin with accents, Arabic), spaces, apostrophes and hyphens, 1 to 40 characters, at least one letter. No digit,
 * no dot, colon or slash, so no link or phone number can ride in it (phishing / sender reputation).
 */
const NAME_RE = /^[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u0621-\u063A\u0641-\u065F\u0670-\u06D3\u0640 '\u2019-]{1,40}$/u;
const HAS_LETTER = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u0621-\u063A\u0641-\u064A\u0671-\u06D3]/u;
export function validFirstName(s: string): boolean {
  return NAME_RE.test(s) && HAS_LETTER.test(s) && s === s.trim() && !/\s{2}/.test(s);
}

/** SOURCE (a tag from our own links): letters, digits, dot, underscore, hyphen; anything else = offer name. */
const sourceTag = (s: string | null, offer: GuideOffer): string => (s && /^[A-Za-z0-9._-]{1,60}$/.test(s) ? s : offer);

/**
 * The double opt-in body. `withAttributes` false (the contact already exists in Brevo, created by someone else or
 * another form): only the list, the template and the redirect, so a stranger typing that address cannot rewrite the
 * contact's PRENOM / SECTEUR / SOURCE. A first name that fails validFirstName is sent empty.
 */
export function guideDoiBody(cfg: GuideBrevoSettings, lead: GuideLead, withAttributes = true): Record<string, unknown> {
  const offer: GuideOffer = lead.offer ?? 'guide-2027';
  return {
    email: lead.email,
    includeListIds: [cfg.listId],
    templateId: cfg.templateId,
    redirectionUrl: GUIDE_OFFER_REDIRECT[offer][lead.language],
    ...(withAttributes
      ? {
          attributes: {
            PRENOM: validFirstName(lead.firstName) ? lead.firstName : '',
            SECTEUR: GUIDE_SECTOR_LABEL[lead.sector],
            SOURCE: sourceTag(lead.source, offer),
          },
        }
      : {}),
  };
}

export type GuideFetch = (
  url: string,
  init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; body?: { cancel(): Promise<void> } | null }>;

const retryable = (status: number) => status === 408 || status === 429 || status >= 500;

/**
 * Two calls to Brevo, never throws:
 *   1. GET /v3/contacts/{email}: 200 = the contact exists (the DOI call then carries NO attributes), 404 = new.
 *      Anything else: retried later (brevo_lookup_<status>), nothing sent.
 *   2. POST /v3/contacts/doubleOptinConfirmation: 2xx = done (Brevo sends one confirmation e-mail).
 * 429 / 5xx / no answer = retried later by the job with growing delays; other 4xx = permanent (brevo_<status>).
 */
export async function sendGuideDoi(
  cfg: GuideBrevoConfig,
  lead: GuideLead,
  fetcher: GuideFetch = (u, i) => fetch(u, { ...i, redirect: 'error' }),
): Promise<GuideBrevoResult> {
  const auth = { accept: 'application/json', [cfg.authHeader]: authHeaderValue(cfg.authValue, cfg.key) };
  let exists: boolean;
  try {
    const res = await fetcher(`${cfg.contactsUrl}/${encodeURIComponent(lead.email)}`, { method: 'GET', headers: auth, signal: AbortSignal.timeout(10_000) });
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) exists = true;
    else if (res.status === 404) exists = false;
    else return { ok: false, retry: retryable(res.status), error: `brevo_lookup_${res.status}` };
  } catch {
    return { ok: false, retry: true, error: 'network' };
  }
  try {
    const res = await fetcher(cfg.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth },
      body: JSON.stringify(guideDoiBody(cfg, lead, !exists)),
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return { ok: true };
    return { ok: false, retry: retryable(res.status), error: `brevo_${res.status}` };
  } catch {
    return { ok: false, retry: true, error: 'network' };
  }
}
