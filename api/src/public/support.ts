// GET /v1/public/support: public support contact details shown across the web app.
// No session, no cookie, no CSRF header (webGuardPlugin skips /v1/public/*).
import { SupportContactAnswer, type SupportContact } from '@erp/contract';
import type { FastifyInstance } from 'fastify';

export const SUPPORT_ROUTE = '/v1/public/support';

export const DEFAULT_SUPPORT_CONTACT: SupportContact = {
  email: 'contact@mosaid.ma',
  phone: null,
  whatsapp: null,
  hours: null,
};

export interface SupportRouteDeps {
  support?: SupportContact;
  ipMax: number;
}

export function registerSupportRoute(app: FastifyInstance, deps: SupportRouteDeps): void {
  const raw = deps.support ?? DEFAULT_SUPPORT_CONTACT;
  const contact = SupportContactAnswer.parse({
    email: raw.email,
    phone: raw.phone,
    whatsapp: raw.whatsapp,
    hours: raw.hours,
  });

  app.get(SUPPORT_ROUTE, { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return contact;
  });
}
