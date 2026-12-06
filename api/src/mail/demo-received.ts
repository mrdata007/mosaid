// The « demande reçue » e-mail to the prospect (template demo-received, FR + AR; 1455): sent when a NEW demo request is stored
// (never for a duplicate, a bot or a refusal). Fire-and-forget like the phone alert: the form's answer never waits for it and
// never fails because of it. Only two values leave: the first name and the company name as the person typed them (escaped by
// template-send.ts); nothing else, no ICE, no phone, no other answer. No Brevo template id for the language = nothing is sent.
import type { MailLang, TemplateMailer } from './template-send.js';

export interface DemoReceived {
  to: string;
  firstName: string;
  company: string;
  lang: MailLang | null;
}

export type DemoReceivedSender = (m: DemoReceived) => void;

export const DEMO_RECEIVED_TEMPLATE = 'demo-received';

export function makeDemoReceivedSender(
  mailer: TemplateMailer | null,
  log: { warn: (o: object, msg: string) => void },
): DemoReceivedSender {
  if (!mailer || !mailer.live) return () => {};
  return (m) => {
    const lang: MailLang = m.lang === 'ar' ? 'ar' : 'fr';
    void (async () => {
      try {
        await mailer.send({ to: m.to, name: m.firstName, template: DEMO_RECEIVED_TEMPLATE, lang, params: { NOM: m.firstName, ENTREPRISE: m.company } });
      } catch (err) {
        // a short code only: never the address, a name or the provider's text
        const code = err instanceof Error && /^mail_[a-z_]+(:\d{3})?$/.test(err.message) ? err.message : 'send_failed';
        log.warn({ code }, 'demo_received_mail_failed');
      }
    })();
  };
}
