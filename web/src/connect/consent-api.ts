// The consent page's three routes (MCP plan §3.1 steps 3-5; api/src/oauth/consent.ts). They are routes, not
// ops: the session cookie goes with them (same-origin, X-Mosaid-Web header) and they answer the body itself.
// The handle (?req=) is a bearer of the request: it is only ever sent in a POST body, never logged or stored.
import { ConsentAnswer, ConsentApproveBody, ConsentDenyBody, ConsentHandle, ConsentRequestAnswer, ConsentRequestBody, z } from '@erp/contract';
import { request } from '../api/client';
import { ApiFailure } from '../api/errors';
import type { Transport } from '../api/transport';

export type ConsentRequest = z.output<typeof ConsentRequestAnswer>;

function body<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new ApiFailure(0, 'invalid_input');
  return r.data;
}

export interface ConsentApi {
  load(req: string): Promise<ConsentRequest>;
  approve(req: string, drafts: boolean): Promise<string>;
  deny(req: string): Promise<string>;
}

export function consentApi(t: Transport): ConsentApi {
  return {
    load: (req) => {
      const b = body(ConsentRequestBody, { req });
      return request(() => t.post('/v1/connectors/request', b), ConsentRequestAnswer, false);
    },
    approve: async (req, drafts) => {
      const b = body(ConsentApproveBody, { req, drafts });
      return (await request(() => t.post('/v1/connectors/approve', b), ConsentAnswer, false)).redirectTo;
    },
    deny: async (req) => {
      const b = body(ConsentDenyBody, { req });
      return (await request(() => t.post('/v1/connectors/deny', b), ConsentAnswer, false)).redirectTo;
    },
  };
}

/** The handle from `?req=`, or null when missing or not the 43-character shape (nothing is sent then). */
export function readHandle(search: string): string | null {
  const v = new URLSearchParams(search).get('req');
  return v !== null && ConsentHandle.safeParse(v).success ? v : null;
}

/**
 * Defence in depth: the API only ever answers the client's registered redirect URI, but the browser leaves
 * only for an absolute https: address (never javascript:, data:, http: or a relative path).
 */
export function safeRedirect(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.username === '' && u.password === '' ? u.href : null;
  } catch {
    return null;
  }
}

export type ConsentErrorKey =
  | 'expired'
  | 'forbidden'
  | 'connectors_off'
  | 'drafts_off'
  | 'pin'
  | 'pin_cancelled'
  | 'rate_limited'
  | 'network'
  | 'bad_redirect'
  | 'other';

/** Failure -> the sentence key under auth:connect.error. */
export function consentErrorKey(e: unknown): ConsentErrorKey {
  if (!(e instanceof ApiFailure)) return 'other';
  switch (e.code) {
    case 'not_found':
    case 'invalid_input':
    case 'invalid_event':
      return 'expired';
    case 'forbidden_role':
    case 'not_member':
      return 'forbidden';
    case 'connectors_off':
    case 'drafts_off':
    case 'rate_limited':
    case 'network':
      return e.code;
    case 'pin_required':
      return 'pin';
    default:
      return 'other';
  }
}

/** A failure that ends the request for good (no buttons left): expired, no right, connectors off. */
export function isFinal(key: ConsentErrorKey): boolean {
  return key === 'expired' || key === 'forbidden' || key === 'connectors_off';
}
