// The closed list of notice tags of the shared notice reader (tender agent V1, spec §3a): trade codes,
// requirement codes, their French / Arabic key words and the negation words. Source: commun/notice-tags.yaml
// (versioned; a version bump re-reads the open notices inside the daily cap).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

const CODE = z.string().regex(/^[a-z][a-z_]{1,39}$/);
const WORD = z.string().trim().min(2).max(60);

export const noticeTagsSchema = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  trades: z
    .array(
      z.strictObject({
        code: CODE,
        fr: z.string().min(2).max(60),
        ar: z.string().min(2).max(60),
        words_fr: z.array(WORD).min(1).max(30),
        words_ar: z.array(WORD).min(1).max(30),
        /** 1.2.0: what the trade covers, and what it does NOT cover (negative examples), shown to the model. */
        definition: z.string().min(5).max(200).optional(),
        not: z.array(z.string().min(5).max(200)).max(10).optional(),
      }),
    )
    .min(1)
    .max(60),
  requirements: z
    .array(
      z.strictObject({
        code: CODE,
        words_fr: z.array(WORD).min(1).max(20),
        words_ar: z.array(WORD).min(1).max(20),
        /** This requirement's own negation words (marque_imposee: "équivalent"), on top of `negations`. */
        negations: z.array(z.string().trim().min(1).max(30)).max(20).optional(),
      }),
    )
    .min(1)
    .max(20),
  negations: z.array(z.string().trim().min(1).max(30)).min(1).max(40),
});
export type NoticeTags = z.infer<typeof noticeTagsSchema>;

/** Loads and checks commun/notice-tags.yaml under the knowledge root. Throws on a bad file or a duplicate code. */
export function loadNoticeTags(knowledgeRoot: string): NoticeTags {
  const file = join(knowledgeRoot, 'commun', 'notice-tags.yaml');
  const tags = noticeTagsSchema.parse(parse(readFileSync(file, 'utf8')));
  const codes = [...tags.trades.map((t) => t.code), ...tags.requirements.map((r) => r.code)];
  if (new Set(codes).size !== codes.length) throw new Error(`${file}: duplicate code`);
  return tags;
}

/** The version string written in ai_platform_switch.pack_version / tender_notice_ai.pack_version. */
export const noticeTagsVersion = (t: NoticeTags): string => `tags@${t.version}`;
