// In-app acceptance of Mosaid's documents (1130-1132). terms.pending (the sign-in gate), terms.text (one text),
// terms.overview (Paramètres > Documents acceptés). The acceptance itself is the internal op terms.accept, run by
// POST /v1/terms/accept only (api/src/terms/routes.ts): the route adds the keyed hash of the caller's IP.
import {
  defineOp,
  TERMS_DECLINABLE,
  TermsAcceptAnswer,
  termsOverview,
  termsPending,
  termsText,
  z,
  type TermsKindValue,
  type TermsLangValue,
  type TermsPendingDocValue,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { bool, int, iso, str } from '../rows.js';

type Kind = TermsKindValue;
type Lang = TermsLangValue;
type RequiredFor = 'owner' | 'member';

/** Two rows per document (fr, ar) -> one document with both texts, in the database's order. */
export function groupPending(rows: Record<string, unknown>[]): TermsPendingDocValue[] {
  const out: TermsPendingDocValue[] = [];
  const byKey = new Map<string, TermsPendingDocValue>();
  for (const r of rows) {
    const kind = str(r.kind) as Kind;
    const version = int(r.version);
    const key = kind + ':' + String(version);
    let doc = byKey.get(key);
    if (!doc) {
      doc = {
        kind,
        version,
        requiredFor: str(r.required_for) as RequiredFor,
        draft: bool(r.draft),
        declinable: TERMS_DECLINABLE.includes(kind),
        texts: { fr: { title: '', body: '', sha256: '' }, ar: { title: '', body: '', sha256: '' } },
      };
      byKey.set(key, doc);
      out.push(doc);
    }
    doc.texts[str(r.lang) as Lang] = { title: str(r.title), body: str(r.body), sha256: str(r.body_sha256) };
  }
  // A document is shown only with both languages (the publisher always writes both).
  return out.filter((d) => d.texts.fr.sha256 !== '' && d.texts.ar.sha256 !== '');
}

export const TERMS_ENTRIES = [
  // Any session (the shop account gets an empty list from the database).
  registerOp(termsPending, {
    sql: `SELECT p.kind, p.version, p.lang, p.required_for, p.draft, p.title, p.body, p.body_sha256 FROM app.terms_pending() p`,
    params: () => [],
    guard: 'member',
    map: groupPending,
  }),
  registerOp(termsText, {
    sql: `SELECT d.kind, d.version, d.lang, d.required_for, d.draft, d.title, d.body, d.body_sha256, d.published_at FROM app.terms_text($1, $2, $3) d`,
    params: (i) => [i.kind, i.version, i.lang],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(404, 'not_found');
      return {
        kind: str(r.kind) as Kind,
        version: int(r.version),
        lang: str(r.lang) as Lang,
        requiredFor: str(r.required_for) as RequiredFor,
        draft: bool(r.draft),
        title: str(r.title),
        body: str(r.body),
        sha256: str(r.body_sha256),
        publishedAt: iso(r.published_at),
      };
    },
  }),
  registerOp(termsOverview, {
    sql: `SELECT app.terms_overview() AS o`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => {
      const o = (rows[0]?.o ?? {}) as {
        ai_data_on?: boolean;
        is_owner?: boolean;
        documents?: Record<string, unknown>[];
        acceptances?: Record<string, unknown>[];
      };
      return {
        aiDataOn: o.ai_data_on === true,
        isOwner: o.is_owner === true,
        documents: (o.documents ?? []).map((d) => ({
          kind: str(d.kind) as Kind,
          version: int(d.version),
          lang: str(d.lang) as Lang,
          title: str(d.title),
          requiredFor: str(d.required_for) as RequiredFor,
          draft: bool(d.draft),
          latest: bool(d.latest),
          publishedAt: iso(d.published_at),
        })),
        acceptances: (o.acceptances ?? []).map((a) => ({
          userId: str(a.user_id),
          name: str(a.name),
          kind: str(a.kind) as Kind,
          version: int(a.version),
          lang: str(a.lang) as Lang,
          acceptedAt: iso(a.accepted_at),
        })),
      };
    },
  }),
];

// ---------------------------------------------------------------------------------------------
// Internal: never reachable through /v1/op. POST /v1/terms/accept only.
// ---------------------------------------------------------------------------------------------

/** One acceptance: the exact text (sha256), the latest version; ipHash = the route's keyed hash of the IP. */
export const termsAccept = defineOp({
  name: 'terms.accept',
  input: z.strictObject({
    kind: z.enum(['cgu', 'privacy', 'guidelines', 'ai_data']),
    version: z.number().int().min(1).max(9999),
    lang: z.enum(['fr', 'ar']),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    ipHash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  }),
  output: TermsAcceptAnswer,
  shop: true,
});

export const TERMS_INTERNAL_ENTRIES = [
  registerOp(termsAccept, {
    sql: `SELECT app.terms_accept($1, $2::integer, $3, $4, $5) AS created`,
    params: (i) => [i.kind, i.version, i.lang, i.sha256, i.ipHash],
    guard: 'member',
    map: (rows) => ({ created: rows[0]?.created === true }),
  }),
];
