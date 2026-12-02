// Publish a new version of one Mosaid document (1130), French and Arabic at once, as the migration login.
// A text is never edited: this always adds the next version, and every person concerned accepts it again at their
// next sign-in (a new 'ai_data' version turns voice and AI off for each company until its owner accepts it).
//
//   npm run publish-terms -- --kind cgu --version 2 --required-for owner \
//     --title-fr "Conditions générales d'utilisation" --body-fr ./cgu-fr.md \
//     --title-ar "الشروط العامة للاستخدام" --body-ar ./cgu-ar.md [--draft]
//
// Kinds: cgu, privacy, ai_data (always owner), guidelines. --required-for: owner | member (every person).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const VALUE_FLAGS = ['--kind', '--version', '--required-for', '--title-fr', '--body-fr', '--title-ar', '--body-ar'] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];

export interface PublishTermsArgs {
  kind: 'cgu' | 'privacy' | 'ai_data' | 'guidelines';
  version: number;
  requiredFor: 'owner' | 'member';
  draft: boolean;
  titleFr: string;
  bodyFrPath: string;
  titleAr: string;
  bodyArPath: string;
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
  const titleFr = options.get('--title-fr')?.trim();
  const titleAr = options.get('--title-ar')?.trim();
  const bodyFrPath = options.get('--body-fr');
  const bodyArPath = options.get('--body-ar');
  if (kind !== 'cgu' && kind !== 'privacy' && kind !== 'ai_data' && kind !== 'guidelines') throw new Error('invalid_input');
  if (!Number.isInteger(version) || version < 1 || version > 9999) throw new Error('invalid_input');
  if (requiredFor !== 'owner' && requiredFor !== 'member') throw new Error('invalid_input');
  if (kind === 'ai_data' && requiredFor !== 'owner') throw new Error('invalid_input');
  if (!titleFr || !titleAr || !bodyFrPath || !bodyArPath) throw new Error('invalid_input');
  return { kind, version, requiredFor, draft, titleFr, bodyFrPath, titleAr, bodyArPath };
}

export async function publishTerms(db: Db, a: PublishTermsArgs, read: (path: string) => string = (p) => readFileSync(p, 'utf8')): Promise<void> {
  const bodyFr = read(a.bodyFrPath).replace(/^﻿/, '');
  const bodyAr = read(a.bodyArPath).replace(/^﻿/, '');
  if (!bodyFr.trim() || !bodyAr.trim()) throw new Error('invalid_input');
  await db.query('SELECT app.admin_publish_terms($1, $2, $3, $4, $5, $6, $7, $8)', [
    a.kind, a.version, a.requiredFor, a.draft, a.titleFr, bodyFr, a.titleAr, bodyAr,
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: PublishTermsArgs;
  try {
    args = parsePublishTermsArgs(process.argv.slice(2));
  } catch {
    console.error(
      'usage: publish-terms --kind cgu|privacy|ai_data|guidelines --version <next number> --required-for owner|member '
      + '--title-fr <title> --body-fr <file.md> --title-ar <title> --body-ar <file.md> [--draft]',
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
