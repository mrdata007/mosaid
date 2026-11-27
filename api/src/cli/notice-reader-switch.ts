// `npm run notice-reader-switch -- --on|--off [--model claude-haiku-5-5] [--arabic on|off]`
// The shared notice reader's switch (0696 ai_platform_switch, app.admin_set_notice_reader), run by the lead on the
// server as the migration login (DATABASE_ADMIN_URL), like set-ai-switch. Off by default. The tags version is read
// from knowledge/commun/notice-tags.yaml (the worker refuses a switch naming another version). --arabic on only
// after the labelled set shows Arabic notices at the quality bar (spec §13.2). Each change writes one staff-journal
// row (staff.audit_cli). The CAPS (1 USD / day, 15 USD / month, 400 a run) are not settings: CHECKs in 0696.
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { loadNoticeTags, noticeTagsVersion } from '../../../knowledge/src/notice-tags.js';
import { PRICED_MODELS } from '../ai/client.js';
import { openAdminDb, requireEnv } from './pg-db.js';
import { cliReason } from './set-plan.js';

export interface SwitchArgs {
  enabled: boolean;
  model: string | null;
  arabic: boolean | null;
}

export function parseSwitchArgs(argv: readonly string[]): SwitchArgs {
  const on = argv.includes('--on');
  const off = argv.includes('--off');
  if (on === off) throw new Error('invalid_input');
  let model: string | null = null;
  let arabic: boolean | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--on' || a === '--off') continue;
    if (a === '--model') {
      model = argv[++i] ?? '';
      if (!(PRICED_MODELS as readonly string[]).includes(model)) throw new Error('invalid_input');
    } else if (a === '--arabic') {
      const v = argv[++i];
      if (v !== 'on' && v !== 'off') throw new Error('invalid_input');
      arabic = v === 'on';
    } else throw new Error('invalid_input');
  }
  if (on && model === null) model = 'claude-haiku-5-5';
  return { enabled: on, model, arabic };
}

export async function setNoticeReader(db: Db, a: SwitchArgs, packVersion: string): Promise<Record<string, unknown>> {
  await db.exec('BEGIN');
  try {
    const read = async () => (await db.query<Record<string, unknown>>(`SELECT enabled, model, pack_version, tag_arabic FROM public.ai_platform_switch WHERE task = 'notice_tags'`))[0]!;
    const before = await read();
    await db.query('SELECT app.admin_set_notice_reader($1, $2, $3, $4)', [a.enabled, a.model, packVersion, a.arabic ?? before.tag_arabic]);
    const after = await read();
    await db.query('SELECT staff.audit_cli($1, NULL, $2, $3, $4, $5)', ['platform.set_notice_reader', 'notice_tags', cliReason('notice-reader-switch'), before, after]);
    await db.exec('COMMIT');
    return after;
  } catch (e) {
    await db.exec('ROLLBACK');
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: SwitchArgs;
  try {
    args = parseSwitchArgs(process.argv.slice(2));
  } catch {
    console.error('usage: notice-reader-switch --on|--off [--model claude-haiku-5-5] [--arabic on|off]');
    process.exit(1);
  }
  const version = noticeTagsVersion(loadNoticeTags(fileURLToPath(new URL('../../../knowledge/', import.meta.url))));
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    console.log(JSON.stringify(await setNoticeReader(db, args, version)));
  } finally {
    await db.close();
  }
}
