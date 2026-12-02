// Publish a new version of one Mosaid document (1130), French and Arabic at once, as the migration login.
// A text is never edited: this always adds the next version, and every person concerned accepts it again at their
// next sign-in (a new 'ai_data' version turns voice and AI off for each company until its owner accepts it).
//
//   npm run publish-terms -- --kind cgu --version 2 --required-for owner \
//     --title-fr "Conditions générales d'utilisation" --summary-fr "2-3 lignes" --checkbox-fr "J'accepte ..." --body-fr ./cgu-fr.md \
//     --title-ar "الشروط العامة للاستخدام" --summary-ar "..." --checkbox-ar "..." --body-ar ./cgu-ar.md [--draft]
//
// Kinds: cgu, privacy, ai_data (always owner), guidelines. --required-for: owner | member (every person).
// ai_data also needs --popup-fr / --popup-ar (the "Activer l'assistant IA ?" text); the other kinds refuse them.
// Title, summary, checkbox label, pop-up and body are all part of the version (and of its sha256).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const VALUE_FLAGS = [
  '--kind', '--version', '--required-for',
  '--title-fr', '--summary-fr', '--checkbox-fr', '--popup-fr', '--body-fr',
  '--title-ar', '--summary-ar', '--checkbox-ar', '--popup-ar', '--body-ar',
] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];

/** The short texts of one language (the body is a file). popup: ai_data only, else null. */
export interface PublishTermsLang {
  title: string;
  summary: string;
  checkbox: string;
  popup: string | null;
  bodyPath: string;
}

export interface PublishTermsArgs {
  kind: 'cgu' | 'privacy' | 'ai_data' | 'guidelines';
  version: number;
  requiredFor: 'owner' | 'member';
  draft: boolean;
  fr: PublishTermsLang;
  ar: PublishTermsLang;
}

/** The command line -> the publication; anything missing, repeated or unknown -> invalid_input. */
export function parsePublishTermsArgs(argv: readonly string[]): PublishTermsArgs {
  const options = new Map<ValueFlag, string>();
  let draft = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    if (flag === '--draft') {
      if (draft) throw new Error('invalid_input');
      draft = true;
      continue;
    }
    const value = argv[i + 1];
    if (!VALUE_FLAGS.includes(flag as ValueFlag) || options.has(flag as ValueFlag) || value === undefined || !value.trim() || value.startsWith('--')) {
      throw new Error('invalid_input');
    }
    options.set(flag as ValueFlag, value);
    i++;
  }
  const kind = options.get('--kind');
  const version = Number(options.get('--version'));
  const requiredFor = options.get('--required-for');
  if (kind !== 'cgu' && kind !== 'privacy' && kind !== 'ai_data' && kind !== 'guidelines') throw new Error('invalid_input');
  if (!Number.isInteger(version) || version < 1 || version > 9999) throw new Error('invalid_input');
  if (requiredFor !== 'owner' && requiredFor !== 'member') throw new Error('invalid_input');
  if (kind === 'ai_data' && requiredFor !== 'owner') throw new Error('invalid_input');
  const lang = (l: 'fr' | 'ar'): PublishTermsLang => {
    const title = options.get(`--title-${l}`)?.trim();
    const summary = options.get(`--summary-${l}`)?.trim();
    const checkbox = options.get(`--checkbox-${l}`)?.trim();
    const popup = options.get(`--popup-${l}`)?.trim() ?? null;
    const bodyPath = options.get(`--body-${l}`);
    if (!title || !summary || !checkbox || !bodyPath) throw new Error('invalid_input');
    if ((kind === 'ai_data') !== (popup !== null)) throw new Error('invalid_input');
    return { title, summary, checkbox, popup, bodyPath };
  };
  return { kind, version, requiredFor, draft, fr: lang('fr'), ar: lang('ar') };
}

export async function publishTerms(db: Db, a: PublishTermsArgs, read: (path: string) => string = (p) => readFileSync(p, 'utf8')): Promise<void> {
  const text = (l: PublishTermsLang) => {
    const body = read(l.bodyPath).replace(/^\uFEFF/, '');
    if (!body.trim()) throw new Error('invalid_input');
    return JSON.stringify({ title: l.title, summary: l.summary, checkbox: l.checkbox, ...(l.popup === null ? {} : { popup: l.popup }), body });
  };
  await db.query('SELECT app.admin_publish_terms($1, $2, $3, $4, $5::jsonb, $6::jsonb)', [
    a.kind, a.version, a.requiredFor, a.draft, text(a.fr), text(a.ar),
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: PublishTermsArgs;
  try {
    args = parsePublishTermsArgs(process.argv.slice(2));
  } catch {
    console.error(
      'usage: publish-terms --kind cgu|privacy|ai_data|guidelines --version <next number> --required-for owner|member '
      + '--title-fr <title> --summary-fr <2-3 lines> --checkbox-fr <label> [--popup-fr <text> (ai_data only)] --body-fr <file.md> '
      + '--title-ar ... --summary-ar ... --checkbox-ar ... [--popup-ar ...] --body-ar <file.md> [--draft]',
    );
    process.exit(1);
  }
  try {
    const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
    try {
      await publishTerms(db, args);
      console.log(`published ${args.kind} version ${args.version}`);
    } finally {
      await db.close();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    // terms_outdated: --version is not the next number of this kind.
    console.error(['terms_outdated', 'invalid_input'].includes(message) ? message : 'publish_terms_failed');
    process.exitCode = 1;
  }
}
