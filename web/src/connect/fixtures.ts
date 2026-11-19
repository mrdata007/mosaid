// Invented consent requests for the unit tests and the e2e (each answer parsed by the contract's schema).
import { ConsentRequestAnswer } from '@erp/contract';
import type { Answer, RouteFixtures } from '../api/transport';
import type { ConsentRequest } from './consent-api';

/** A 43-character handle, the shape the API puts in ?req= (invented). */
export const DEMO_REQ = 'Rq' + 'x'.repeat(20) + 'Y'.repeat(18) + '_-7';
export const DEMO_REDIRECT = 'https://claude.ai/api/mcp/auth_callback?code=demo-code&state=demo-state&iss=https%3A%2F%2Fmcp.mosaid.ma';
export const DEMO_DENIED = 'https://claude.ai/api/mcp/auth_callback?error=access_denied&state=demo-state&iss=https%3A%2F%2Fmcp.mosaid.ma';

export function demoRequest(over: Partial<ConsentRequest> = {}): ConsentRequest {
  return ConsentRequestAnswer.parse({
    assistant: 'Claude',
    vendor: 'claude',
    clientNameUnverified: 'Claude Desktop',
    companyName: 'Atlas Menuiserie SARL',
    displayName: 'Samir Démo',
    roleName: 'Directeur',
    scopes: ['mosaid.read'],
    draftsAllowed: true,
    expiresAt: '2026-11-19T10:10:00.000Z',
    ...over,
  });
}

const ok = (body: unknown): Answer => ({ status: 200, body });
export const failAnswer = (status: number, code: string): Answer => ({ status, body: { code } });

export interface ConsentRouteOptions {
  request?: Answer | ((body: unknown) => Answer);
  approve?: Answer | Answer[] | ((body: unknown) => Answer);
  deny?: Answer | ((body: unknown) => Answer);
  stepUp?: Answer | Answer[];
}

/** The consent page's routes, answered like the API does (step-up = the normal PIN route). */
export function consentRoutes(o: ConsentRouteOptions = {}): RouteFixtures {
  return {
    'POST /v1/connectors/request': o.request ?? ok(demoRequest()),
    'POST /v1/connectors/approve': o.approve ?? ok({ redirectTo: DEMO_REDIRECT }),
    'POST /v1/connectors/deny': o.deny ?? ok({ redirectTo: DEMO_DENIED }),
    'POST /v1/auth/step-up': o.stepUp ?? ok({ ok: true }),
  };
}
