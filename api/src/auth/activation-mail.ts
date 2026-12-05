// The sender of the three activation e-mails (1380, plan-auto-onboarding §5): the link, the reminder, the "expired"
// note. It runs in the CUSTOMER API (activation-sender.ts: the admin program has no outbound network and only writes the
// outbox). A SMALL module on purpose: it does not touch api/src/mail/*. It uses the API's Brevo settings (RECOVERY_EMAIL_URL / _KEY / _AUTH / _FROM: the same names and values) and Brevo's
// transactional API:
//   - a Brevo template id in MAIL_TEMPLATE_IDS (keys account-activation-fr / -ar, activation-reminder-fr / -ar,
//     activation-expired-fr / -ar, looked up as the API's own mails: the language, else French): { templateId, params }
//     with the four params the templates read (NOM, ENTREPRISE, ACTIVATION_URL, EXPIRES_AT); the HTML lives in Brevo,
//     so every string param is HTML-escaped HERE (a company name comes from the public form);
//   - no template id: a PLAIN-TEXT message in the request's language, with one line in the other (plan §5).
// Nothing but those four params and the recipient leaves: no password, no PIN, no phone number, no ICE. A name with
// a line break cannot inject anything (JSON body, names stripped to one line). The answer is never read (it may echo
// the message). Errors carry no address and no text:
//   mail_send_status:<n>  the provider answered and refused (4xx / 5xx)
//   mail_send_unknown     no answer in 10 s (network error): it may have left
//   mail_no_sender        no sender address configured for a plain-text message
import { authHeaderValue, type Fetcher, type ProviderConfig } from './recovery-http.js';
import { escapeHtml, noTags, templateIdFor } from '../mail/brevo.js';

/** The e-mail provider of the activation mails (the API's own RECOVERY_EMAIL_* and MAIL_TEMPLATE_IDS) and the reply-to. */
export interface ActivationMailConfig {
  provider: ProviderConfig;
  replyTo?: string;
}

export type ActivationMailKind = 'link' | 'reminder' | 'expired';

export interface ActivationMail {
  kind: ActivationMailKind;
  to: string;
  /** The person's name as stored (shown after "Bonjour"). */
  name: string;
  company: string;
  lang: 'fr' | 'ar';
  /** The link, kind 'link' and 'reminder' only. */
  url?: string;
  /** The link's end, kind 'link' and 'reminder' only. */
  expiresAt?: Date;
}

export interface ActivationMailer {
  /** false = nothing can leave (no provider configured, or a recording mailer in preview). */
  readonly live: boolean;
  send(m: ActivationMail): Promise<void>;
}

/** One line, no control character, no direction override (a name goes into a header-like field of the provider). */
const LINE_BREAKS_AND_CONTROLS = new RegExp('[\u0000-\u001f\u007f\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]', 'g');
export const oneLine = (s: string, max = 120): string =>
  s
    .replace(LINE_BREAKS_AND_CONTROLS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const dayFmt = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Africa/Casablanca' });
/** dd/mm/yyyy in Casablanca time, Western digits in French and Arabic mails alike. */
export const expiryDay = (d: Date): string => dayFmt.format(d);

const SUBJECTS: Record<ActivationMailKind, Record<'fr' | 'ar', string>> = {
  link: { fr: 'Activez votre accès Mosaid', ar: 'فعّلوا حسابكم على Mosaid' },
  reminder: { fr: 'Votre accès Mosaid vous attend', ar: 'حسابكم على Mosaid في انتظاركم' },
  expired: { fr: "Votre lien d'activation a expiré", ar: 'انتهت صلاحية رابط التفعيل' },
};

/** The plain-text fallback: the request's language first, one line in the other. Never a secret, a phone or an ICE. */
export function plainText(m: ActivationMail): { subject: string; text: string } {
  const day = m.expiresAt ? expiryDay(m.expiresAt) : '';
  const name = oneLine(m.name, 80);
  const company = oneLine(m.company, 160);
  const fr = {
    link: [
      `Bonjour ${name},`,
      '',
      `Bienvenue sur Mosaid. Le compte de ${company} est prêt. Pour l'activer, ouvrez ce lien :`,
      m.url ?? '',
      '',
      `Ce lien est valable 7 jours (jusqu'au ${day}) et ne peut servir qu'une seule fois.`,
      'Sur la page, votre numéro de téléphone vous sera demandé, puis vous choisirez votre mot de passe et un code PIN à 6 chiffres.',
      'Mosaid ne vous demandera jamais votre mot de passe ni votre code PIN, ni par message, ni par téléphone.',
      "Vous n'êtes pas à l'origine de cette demande ? Ignorez simplement cet e-mail.",
    ],
    reminder: [
      `Bonjour ${name},`,
      '',
      `Le compte Mosaid de ${company} vous attend. Pour l'activer, ouvrez ce nouveau lien (l'ancien ne fonctionne plus) :`,
      m.url ?? '',
      '',
      `Il est valable jusqu'au ${day} et ne peut servir qu'une seule fois. Votre numéro de téléphone vous sera demandé sur la page.`,
      'Mosaid ne vous demandera jamais votre mot de passe ni votre code PIN, ni par message, ni par téléphone.',
      'Déjà activé ? Ignorez simplement cet e-mail.',
    ],
    expired: [
      `Bonjour ${name},`,
      '',
      `Le lien d'activation du compte de ${company} était valable 7 jours et il a expiré sans avoir été utilisé. Votre compte n'est pas perdu.`,
      'Pour recevoir un nouveau lien, répondez simplement à cet e-mail ou écrivez-nous sur WhatsApp : +212 6 60 90 41 66.',
      'Mosaid ne vous demandera jamais votre mot de passe ni votre code PIN, ni par message, ni par téléphone.',
    ],
  };
  const ar = {
    link: [
      `مرحباً ${name}،`,
      `حساب ${company} على Mosaid جاهز. لتفعيله افتحوا هذا الرابط:`,
      m.url ?? '',
      `الرابط صالح لمدة 7 أيام (إلى غاية ${day}) ولا يُستعمل إلا مرة واحدة. سيُطلب منكم رقم هاتفكم في الصفحة.`,
      'لن تطلب منكم Mosaid أبداً كلمة المرور أو رمز PIN.',
    ],
    reminder: [
      `مرحباً ${name}،`,
      `حساب ${company} على Mosaid في انتظاركم. لتفعيله افتحوا هذا الرابط الجديد (الرابط السابق لم يعد صالحاً):`,
      m.url ?? '',
      `صالح إلى غاية ${day} ولا يُستعمل إلا مرة واحدة. سيُطلب منكم رقم هاتفكم في الصفحة.`,
      'لن تطلب منكم Mosaid أبداً كلمة المرور أو رمز PIN.',
    ],
    expired: [
      `مرحباً ${name}،`,
      `انتهت صلاحية رابط تفعيل حساب ${company} دون استعماله. حسابكم غير ضائع.`,
      'للحصول على رابط جديد، أجيبوا على هذه الرسالة أو راسلونا على واتساب: +212 6 60 90 41 66',
      'لن تطلب منكم Mosaid أبداً كلمة المرور أو رمز PIN.',
    ],
  };
  const first = m.lang === 'ar' ? ar[m.kind] : fr[m.kind];
  const second = m.lang === 'ar' ? fr[m.kind] : ar[m.kind];
  const subject = `${SUBJECTS[m.kind][m.lang]} / ${SUBJECTS[m.kind][m.lang === 'ar' ? 'fr' : 'ar']}`;
  // the second language is a short note (its lines, no link repeated), after a separator
  const note = second.filter((l) => l !== (m.url ?? '') || l === '').slice(0, 5);
  return { subject, text: [...first, '', '—', ...note].join('\n') };
}

/** The file name (without .html) of each mail's Brevo template; the key in MAIL_TEMPLATE_IDS is "<name>-<lang>". */
export const TEMPLATE_OF: Record<ActivationMailKind, string> = {
  link: 'account-activation',
  reminder: 'activation-reminder',
  expired: 'activation-expired',
};

/** A text param as the template shows it: HTML-escaped, and no template-engine tag from a name. */
const param = (s: string): string => noTags(escapeHtml(s));

/** The body Brevo's transactional endpoint takes. Exported for the tests (nothing else is sent). */
export function brevoBody(cfg: ActivationMailConfig, m: ActivationMail): Record<string, unknown> {
  const from = cfg.provider.from.trim();
  const sender = from ? { sender: { name: 'Mosaid', email: from } } : {};
  const replyTo = cfg.replyTo ? { replyTo: { email: cfg.replyTo } } : {};
  const to = [{ email: m.to, name: oneLine(m.name, 80) || m.to }];
  const templateId = templateIdFor(cfg.provider.templates, TEMPLATE_OF[m.kind], m.lang);
  if (templateId !== undefined) {
    return {
      ...sender,
      ...replyTo,
      to,
      templateId,
      params: {
        NOM: param(oneLine(m.name, 80)),
        ENTREPRISE: param(oneLine(m.company, 160)),
        ...(m.url !== undefined ? { ACTIVATION_URL: m.url } : {}),
        ...(m.expiresAt ? { EXPIRES_AT: expiryDay(m.expiresAt) } : {}),
      },
    };
  }
  if (!from) throw new Error('mail_no_sender');
  const t = plainText(m);
  return { ...sender, ...replyTo, to, subject: t.subject, textContent: t.text };
}

export function httpActivationMailer(
  cfg: ActivationMailConfig | null,
  fetcher: Fetcher = (u, i) => fetch(u, { ...i, redirect: 'error' }),
): ActivationMailer {
  return {
    live: cfg !== null,
    async send(m) {
      if (!cfg) throw new Error('mail_off');
      const body = JSON.stringify(brevoBody(cfg, m));
      let res: Awaited<ReturnType<Fetcher>>;
      try {
        res = await fetcher(cfg.provider.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [cfg.provider.authHeader]: authHeaderValue(cfg.provider.authValue, cfg.provider.key) },
          body,
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        throw new Error('mail_send_unknown');
      }
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok) throw new Error(`mail_send_status:${res.status}`);
    },
  };
}

/** Tests and previews: keeps every message, never touches the network. `failWith` makes the next sends fail. */
export function recordingActivationMailer(live = true): ActivationMailer & { sent: ActivationMail[]; failWith: string | null } {
  const r = {
    live,
    sent: [] as ActivationMail[],
    failWith: null as string | null,
    send(m: ActivationMail) {
      if (r.failWith) return Promise.reject(new Error(r.failWith));
      r.sent.push(m);
      return Promise.resolve();
    },
  };
  return r;
}
