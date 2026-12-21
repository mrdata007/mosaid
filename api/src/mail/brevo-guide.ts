// 1591: the free guide 2027 leads -> Brevo list with double opt-in (ad funnel, 2026-12-21).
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
import { authHeaderValue, type Fetcher, type ProviderConfig } from '../auth/recovery-http.js';

export const GUIDE_SECTORS = ['btp', 'atelier', 'negoce', 'marches', 'autre'] as const;
export type GuideSector = (typeof GUIDE_SECTORS)[number];

/** Where the confirmation click lands (the thanks page with the PDF), by the form's language. */
export const GUIDE_REDIRECT = {
  fr: 'https://mosaid.ma/guide-2027/merci/',
  ar: 'https://mosaid.ma/guide-2027/merci/ar.html',
} as const;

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
  url: string;
  key: string;
  authHeader: string;
  authValue: string;
}

export interface GuideLead {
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
  return { ...settings, url: `${u.origin}/v3/contacts/doubleOptinConfirmation`, key: email.key, authHeader: email.authHeader, authValue: email.authValue };
}

/** A short, non-reversible tag of an e-mail for the logs (never the address itself). */
export function emailTag(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex').slice(0, 12);
}

/** Brevo puts attributes into e-mails as they are: no template tags, no markup characters, one line. */
const attr = (s: string, max: number): string =>
  s
    .replace(/\{\{|\}\}|\{%|%\}/g, '')
    .replace(/[<>"`]/g, '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max);

export function guideDoiBody(cfg: GuideBrevoSettings, lead: GuideLead): Record<string, unknown> {
  return {
    email: lead.email,
    includeListIds: [cfg.listId],
    templateId: cfg.templateId,
    redirectionUrl: GUIDE_REDIRECT[lead.language],
    attributes: {
      PRENOM: attr(lead.firstName, 60),
      SECTEUR: GUIDE_SECTOR_LABEL[lead.sector],
      SOURCE: attr(lead.source ?? 'guide-2027', 60) || 'guide-2027',
    },
  };
}

/**
 * One POST to Brevo. Never throws. 2xx = done. 429 / 5xx / no answer = retried later by the job (at most 5 calls);
 * other 4xx = permanent (brevo_<status>).
 */
export async function sendGuideDoi(
  cfg: GuideBrevoConfig,
  lead: GuideLead,
  fetcher: Fetcher = (u, i) => fetch(u, { ...i, redirect: 'error' }),
): Promise<GuideBrevoResult> {
  try {
    const res = await fetcher(cfg.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', [cfg.authHeader]: authHeaderValue(cfg.authValue, cfg.key) },
      body: JSON.stringify(guideDoiBody(cfg, lead)),
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return { ok: true };
    return { ok: false, retry: res.status === 408 || res.status === 429 || res.status >= 500, error: `brevo_${res.status}` };
  } catch {
    return { ok: false, retry: true, error: 'network' };
  }
}
