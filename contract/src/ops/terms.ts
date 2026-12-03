// In-app acceptance of Mosaid's documents (1130-1131): the CGU, the privacy policy, the AI data text (data sent
// outside Morocco for voice and AI; owner-only, it opens the company's AI / voice wall) and the staff guidelines.
// The texts are published by the server's command (npm run publish-terms), never edited: a new text is a new version.
import { z } from 'zod';
import { defineOp } from '../op.js';

export const TERMS_KINDS = ['cgu', 'privacy', 'guidelines', 'ai_data'] as const;
export const TermsKind = z.enum(TERMS_KINDS);
export type TermsKindValue = z.infer<typeof TermsKind>;
export const TermsLang = z.enum(['fr', 'ar']);
export type TermsLangValue = z.infer<typeof TermsLang>;
export const TermsRequiredFor = z.enum(['owner', 'member']);

/** The only kind a person may decline and still use Mosaid (voice and AI stay off for the company). */
export const TERMS_DECLINABLE: readonly TermsKindValue[] = ['ai_data'];

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Version = z.number().int().min(1).max(9999);

/**
 * What a person is shown for one document in one language: the block heading (title), its 2-3 line summary, the
 * checkbox label, the pop-up text (ai_data only, else null) and the full text. sha256 covers all of them.
 */
const TermsText = z.strictObject({
  title: z.string(),
  summary: z.string(),
  checkbox: z.string(),
  popup: z.string().nullable(),
  body: z.string(),
  sha256: Sha256,
});

/** One document this person still has to accept, in both languages. */
export const TermsPendingDoc = z.strictObject({
  kind: TermsKind,
  version: Version,
  requiredFor: TermsRequiredFor,
  draft: z.boolean(),
  /** true for ai_data only: refusing keeps Mosaid open, voice and AI stay off. */
  declinable: z.boolean(),
  texts: z.strictObject({ fr: TermsText, ar: TermsText }),
});
export type TermsPendingDocValue = z.infer<typeof TermsPendingDoc>;

/**
 * The sign-in gate and the AI pop-up. docs: for each kind, the latest version this person must accept and has not
 * (owner-only kinds for the owner only; none for the shop account). company: the company's name (the staff
 * screen's title). isOwner: the owner's screen, and the AI pop-up's "Activer". aiDataOn: the AI / voice wall is
 * open (false while no ai_data text is published). Not for the shared shop device (a device, not a person: it has
 * nothing to accept): 403 forbidden_role, and the web opens the app.
 */
export const TermsPendingAnswer = z.strictObject({
  company: z.string(),
  isOwner: z.boolean(),
  aiDataOn: z.boolean(),
  docs: z.array(TermsPendingDoc),
});
export type TermsPendingAnswerValue = z.infer<typeof TermsPendingAnswer>;
export const termsPending = defineOp({
  name: 'terms.pending',
  input: z.strictObject({}),
  output: TermsPendingAnswer,
});

/** One published text (any member). Unknown -> 404 not_found. */
export const termsText = defineOp({
  name: 'terms.text',
  input: z.strictObject({ kind: TermsKind, version: Version, lang: TermsLang }),
  output: z.strictObject({
    kind: TermsKind,
    version: Version,
    lang: TermsLang,
    requiredFor: TermsRequiredFor,
    draft: z.boolean(),
    title: z.string(),
    summary: z.string(),
    checkbox: z.string(),
    popup: z.string().nullable(),
    body: z.string(),
    sha256: Sha256,
    publishedAt: z.string(),
  }),
});

/**
 * Paramètres > Documents acceptés. aiDataOn: the company's AI / voice wall is open. documents: every published
 * text (no body). acceptances: the owner sees the whole company's, anyone else only their own. Never an IP hash or
 * a device.
 */
export const termsOverview = defineOp({
  name: 'terms.overview',
  input: z.strictObject({}),
  output: z.strictObject({
    aiDataOn: z.boolean(),
    isOwner: z.boolean(),
    documents: z.array(z.strictObject({
      kind: TermsKind,
      version: Version,
      lang: TermsLang,
      title: z.string(),
      requiredFor: TermsRequiredFor,
      draft: z.boolean(),
      latest: z.boolean(),
      publishedAt: z.string(),
    })),
    acceptances: z.array(z.strictObject({
      userId: z.uuid(),
      name: z.string(),
      kind: TermsKind,
      version: Version,
      lang: TermsLang,
      acceptedAt: z.string(),
    })),
  }),
});

export const TERMS_ACCEPT_PATH = '/v1/terms/accept';

/** POST /v1/terms/accept: the exact text the person read (its sha256) in the language shown. */
export const TermsAcceptBody = z.strictObject({ kind: TermsKind, version: Version, lang: TermsLang, sha256: Sha256 });
export type TermsAcceptBodyValue = z.infer<typeof TermsAcceptBody>;
/** The route's answer: created = false when this person had already accepted this version. */
export const TermsAcceptAnswer = z.strictObject({ created: z.boolean() });

export const TERMS_OPS = [termsPending, termsText, termsOverview] as const;
