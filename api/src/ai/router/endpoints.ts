// Named OpenAI-compatible endpoints (AI_ENDPOINTS, a JSON array in the server environment). A route never
// carries a URL: it names an endpoint declared here, and a route naming an undeclared one fails at load.
//
//   [{"name":"gpu1","baseUrl":"https://llm.example.ma/v1","apiKeyEnv":"AI_ENDPOINT_GPU1_KEY","kind":"self_hosted","zeroRetention":true}]
//
// Rules, checked when the server starts (a bad entry stops the start, the error names the field, never a value):
//   - https only; plain http only for localhost / 127.0.0.1 / [::1] and only outside production (tests, a dev box);
//   - no credentials, query or fragment in the URL; the key comes from the variable named by apiKeyEnv, read at
//     call time, sent only as the Authorization header, never logged and never in an error;
//   - apiKeyEnv must start with AI_ENDPOINT_ so a typo can never send another secret (the database URL, the
//     Gemini key) to an outside host;
//   - names are unique. Declaring an endpoint approves nothing: routes.ts APPROVED_ENDPOINTS does that per workflow.
import { z } from '@erp/contract';
import { RouteConfigError } from './routes.js';
import { ENDPOINT_KINDS, type Endpoint, type EndpointTable } from './types.js';

/** An endpoint name: lower-case letters, digits, '_' and '-'. */
export const ENDPOINT_NAME_RE = /^[a-z][a-z0-9_-]{0,39}$/;
/** The key's environment variable: AI_ENDPOINT_<SOMETHING>. */
export const ENDPOINT_KEY_ENV_RE = /^AI_ENDPOINT_[A-Z0-9_]{1,48}$/;
/** Hosts a plain-http endpoint may use (never in production). */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const EndpointSchema = z
  .object({
    name: z.string().regex(ENDPOINT_NAME_RE),
    baseUrl: z.string().min(1).max(300),
    apiKeyEnv: z.string().regex(ENDPOINT_KEY_ENV_RE),
    kind: z.enum(ENDPOINT_KINDS),
    zeroRetention: z.boolean(),
    timeoutMs: z.number().int().min(1_000).max(120_000).optional(),
  })
  .strict();

/** The checked base URL (no trailing '/'), or null when it breaks a rule. */
export function checkBaseUrl(raw: string, opts: { production?: boolean } = {}): string | null {
  // Empty query and fragment delimiters disappear from URL.search/hash.
  if (raw.includes('?') || raw.includes('#')) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') return null;
  if (u.protocol === 'http:') {
    if (opts.production === true || !LOOPBACK.has(u.hostname)) return null;
  } else if (u.protocol !== 'https:') {
    return null;
  }
  return u.href.replace(/\/+$/, '');
}

export const NO_ENDPOINTS: EndpointTable = new Map();

/** The endpoint table from AI_ENDPOINTS (absent or empty = none). Throws RouteConfigError naming the bad fields. */
export function loadEndpoints(raw: string | undefined, opts: { production?: boolean } = {}): EndpointTable {
  if (raw === undefined || raw.trim() === '') return NO_ENDPOINTS;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new RouteConfigError(['AI_ENDPOINTS']);
  }
  const parsed = z.array(EndpointSchema).max(20).safeParse(json);
  if (!parsed.success) {
    throw new RouteConfigError([...new Set(parsed.error.issues.map((i) => (typeof i.path[0] === 'number' ? `AI_ENDPOINTS[${i.path[0]}]${i.path[1] !== undefined ? `.${String(i.path[1])}` : ''}` : 'AI_ENDPOINTS')))].sort());
  }
  const bad: string[] = [];
  const table = new Map<string, Endpoint>();
  parsed.data.forEach((e, i) => {
    const baseUrl = checkBaseUrl(e.baseUrl, opts);
    if (baseUrl === null) bad.push(`AI_ENDPOINTS[${i}].baseUrl`);
    if (table.has(e.name)) bad.push(`AI_ENDPOINTS[${i}].name`);
    table.set(e.name, Object.freeze({ ...e, baseUrl: baseUrl ?? '' }));
  });
  if (bad.length > 0) throw new RouteConfigError(bad);
  return table;
}
