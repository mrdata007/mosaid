// The params of each wired HTML template, built from exactly the data the plain-text renderers receive
// (mapping: erp-data/ops/email-templates/engagement-TRIGGERS.md and security-TRIGGERS.md). Raw values:
// the escaping happens once, in brevo.ts, when the message is sent. Pure functions.
import { COLLECTION_MAX_LINES, formatCollectionDay, formatCollectionDh } from '@erp/contract';
import type { AuthCodePurpose } from '../auth/recovery.js';
import type { MailTemplate, TemplateName, TemplateParam } from './brevo.js';
import { formatDay, formatMad, MAX_LINES, oneLine, type C1Input, type M1Input, type MailLang } from './templates.js';

const AUTH_TEMPLATE: Record<AuthCodePurpose, TemplateName> = {
  recovery: 'recovery-code',
  email_verify: 'email-confirm',
  password_reset: 'password-reset',
  owner_transfer_requested: 'owner-transfer-requested',
  owner_transferred: 'owner-transferred',
};

/** Security set: the code mails carry CODE; the two owner-transfer mails carry nothing (no code, link or name). */
export function authTemplate(code: string, purpose: AuthCodePurpose, lang: MailLang): MailTemplate {
  const name = AUTH_TEMPLATE[purpose];
  const withCode = purpose === 'recovery' || purpose === 'email_verify' || purpose === 'password_reset';
  return { name, lang, params: withCode ? { CODE: code } : {} };
}

/** Only a web link may reach an href: `javascript:` / `data:` (the URL is scraped from the tender portal) is dropped. */
const WEB_URL = /^https?:\/\//i;

/** m1, new-tenders-digest: one member's recommended notices and saved searches. */
export function m1Template(i: M1Input): MailTemplate {
  const lang = i.lang ?? 'fr';
  const alerts = i.alerts.filter((a) => a.newCount > 0);
  const notices = i.notices.slice(0, MAX_LINES).map((n) => ({
    reference: oneLine(n.reference),
    object: oneLine(n.object),
    buyer: oneLine(n.buyer),
    score: n.score,
    // Absent (not null) when unknown: the template hides the deadline / the link.
    ...(n.deadline ? { deadline: formatDay(n.deadline) } : {}),
    ...(n.url && WEB_URL.test(n.url.trim()) ? { url: n.url.trim() } : {}),
  }));
  return {
    name: 'new-tenders-digest',
    lang,
    params: {
      PERSON_NAME: oneLine(i.person),
      COMPANY_NAME: oneLine(i.company),
      NOTICES_COUNT: i.notices.length,
      NOTICES: notices,
      MORE_COUNT: Math.max(0, i.notices.length - MAX_LINES),
      ALERTS_COUNT: alerts.length,
      ALERTS: alerts.map((a) => ({ label: oneLine(a.label), new_count: a.newCount })),
      UNSUB_URL: i.unsubUrl,
    },
  };
}

/** c1, client-payment-reminder, weekly reminder in the customer's name (level 1 to 3). */
export function c1Template(i: C1Input): MailTemplate {
  const lang = i.lang ?? 'fr';
  const total = i.invoices.reduce((s, x) => s + BigInt(x.openCentimes), 0n);
  return {
    name: 'client-payment-reminder',
    lang,
    params: {
      COMPANY_NAME: oneLine(i.company),
      CUSTOMER_NAME: oneLine(i.customer),
      LEVEL: String(i.level),
      INVOICES: i.invoices.slice(0, MAX_LINES).map((x) => ({
        number: oneLine(x.number),
        due: formatDay(x.due),
        days_late: x.overdueDays,
        open: formatMad(x.openCentimes, lang),
      })),
      TOTAL_DUE: formatMad(total.toString(), lang),
      MORE_COUNT: Math.max(0, i.invoices.length - MAX_LINES),
      UNSUB_URL: i.unsubUrl,
    },
  };
}

export interface CollectionTemplateParams {
  companyName: string;
  customerName: string;
  invoices: readonly { number: string; dueDate: string; openCentimes: number | string; daysLate: number }[];
  lang: MailLang;
  /** PDF attachments go with the message. */
  attached: boolean;
}

/**
 * client-payment-reminder, automatic collection reminder and the manual "send" of the Relances screen: same
 * template, no LEVEL (level-1 wording), no UNSUB_URL (only the List-Unsubscribe header, as today), amounts in DH.
 */
export function collectionTemplate(i: CollectionTemplateParams): MailTemplate {
  const total = i.invoices.reduce((s, x) => s + BigInt(x.openCentimes), 0n);
  const params: Record<string, TemplateParam> = {
    COMPANY_NAME: oneLine(i.companyName),
    CUSTOMER_NAME: oneLine(i.customerName),
    INVOICES: i.invoices.slice(0, COLLECTION_MAX_LINES).map((x) => ({
      number: oneLine(x.number),
      due: formatCollectionDay(x.dueDate),
      days_late: x.daysLate,
      open: formatCollectionDh(x.openCentimes, i.lang),
    })),
    TOTAL_DUE: formatCollectionDh(total.toString(), i.lang),
    MORE_COUNT: Math.max(0, i.invoices.length - COLLECTION_MAX_LINES),
  };
  if (i.attached) params.ATTACHED = true;
  return { name: 'client-payment-reminder', lang: i.lang, params };
}
