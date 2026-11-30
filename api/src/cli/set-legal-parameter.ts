// Append a dated legal figure, or record its accountant sign-off, as the migration login.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const FLAGS = [
  '--code', '--valid-from', '--valid-to', '--value', '--source-url', '--source-date',
  '--verified-by', '--verified-at', '--verified-doc',
] as const;
type Flag = (typeof FLAGS)[number];

interface SetLegalParameterArgs {
  code: string;
  validFrom: string;
  validTo: string | null;
  valueJson: string;
  sourceUrl: string;
  sourceDate: string;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verifiedDoc: string | null;
}

interface VerifyLegalParameterArgs {
  code: string;
  validFrom: string;
  verifiedBy: string;
  verifiedAt: string;
  verifiedDoc: string;
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && isDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}

function readFlags(argv: readonly string[], allowed: readonly Flag[]): Map<Flag, string> {
  const options = new Map<Flag, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index] as Flag;
    const value = argv[index + 1];
    if (!allowed.includes(flag) || options.has(flag) || !value?.trim() || FLAGS.includes(value as Flag)) {
      throw new Error('invalid_input');
    }
    options.set(flag, value);
  }
  return options;
}

export function parseSetLegalParameterArgs(argv: readonly string[]): SetLegalParameterArgs {
  const options = readFlags(argv, FLAGS);
  const code = options.get('--code');
  const validFrom = options.get('--valid-from');
  const validTo = options.get('--valid-to') ?? null;
  const valueJson = options.get('--value');
  const sourceUrl = options.get('--source-url');
  const sourceDate = options.get('--source-date');
  const verifiedBy = options.get('--verified-by') ?? null;
  const verifiedAt = options.get('--verified-at') ?? null;
  const verifiedDoc = options.get('--verified-doc') ?? null;

  if (!code || code !== code.trim() || !validFrom || !isDate(validFrom) || !valueJson || !sourceUrl
      || !sourceDate || !isDate(sourceDate) || (validTo && (!isDate(validTo) || validTo < validFrom))) {
    throw new Error('invalid_input');
  }
  if ((verifiedBy || verifiedAt || verifiedDoc) && !(verifiedBy && verifiedAt && verifiedDoc && isTimestamp(verifiedAt))) {
    throw new Error('invalid_input');
  }
  try {
    const { protocol } = new URL(sourceUrl);
    if (protocol !== 'https:' && protocol !== 'http:') throw new Error('invalid_input');
    JSON.parse(valueJson);
  } catch {
    throw new Error('invalid_input');
  }

  return { code, validFrom, validTo, valueJson, sourceUrl, sourceDate, verifiedBy, verifiedAt, verifiedDoc };
}

export function parseVerifyLegalParameterArgs(argv: readonly string[]): VerifyLegalParameterArgs {
  const options = readFlags(argv, ['--code', '--valid-from', '--verified-by', '--verified-at', '--verified-doc']);
  const code = options.get('--code');
  const validFrom = options.get('--valid-from');
  const verifiedBy = options.get('--verified-by');
  const verifiedAt = options.get('--verified-at');
  const verifiedDoc = options.get('--verified-doc');
  if (!code || code !== code.trim() || !validFrom || !isDate(validFrom) || !verifiedBy || !verifiedDoc
      || !verifiedAt || !isTimestamp(verifiedAt)) throw new Error('invalid_input');
  return { code, validFrom, verifiedBy, verifiedAt, verifiedDoc };
}

export async function setLegalParameter(db: Db, a: SetLegalParameterArgs): Promise<void> {
  try {
    await db.query('SELECT app.admin_set_legal_parameter($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      a.code, a.validFrom, a.validTo, a.valueJson, a.sourceUrl, a.sourceDate, a.verifiedBy, a.verifiedAt, a.verifiedDoc,
    ]);
  } catch (err) {
    const failure = err as { code?: string; constraint?: string };
    if (failure.code === '23P01' || (failure.code === '23505' && failure.constraint === 'legal_parameters_pkey')) {
      throw new Error('overlapping_validity');
    }
    throw err;
  }
}

export async function verifyLegalParameter(db: Db, a: VerifyLegalParameterArgs): Promise<void> {
  await db.query('SELECT app.admin_verify_legal_parameter($1, $2, $3, $4, $5)', [
    a.code, a.validFrom, a.verifiedBy, a.verifiedAt, a.verifiedDoc,
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  let command: { kind: 'verify'; args: VerifyLegalParameterArgs } | { kind: 'insert'; args: SetLegalParameterArgs };
  try {
    command = argv[0] === '--verify'
      ? { kind: 'verify', args: parseVerifyLegalParameterArgs(argv.slice(1)) }
      : { kind: 'insert', args: parseSetLegalParameterArgs(argv) };
  } catch {
    console.error(
      'usage: set-legal-parameter --code <code> --valid-from YYYY-MM-DD [--valid-to YYYY-MM-DD] --value <json> '
      + '--source-url <url> --source-date YYYY-MM-DD '
      + '[--verified-by <signer> --verified-at <ISO timestamp> --verified-doc <Drive document reference>]\n'
      + '   or: set-legal-parameter --verify --code <code> --valid-from YYYY-MM-DD '
      + '--verified-by <signer> --verified-at <ISO timestamp> --verified-doc <Drive document reference>',
    );
    process.exit(1);
  }

  try {
    const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
    try {
      if (command.kind === 'verify') {
        await verifyLegalParameter(db, command.args);
        console.log('legal parameter verified');
      } else {
        await setLegalParameter(db, command.args);
        console.log('legal parameter inserted');
      }
    } finally {
      await db.close();
    }
  } catch (err) {
    const known = ['overlapping_validity', 'parameter_missing', 'parameter_already_verified'];
    console.error(err instanceof Error && known.includes(err.message) ? err.message : 'set_legal_parameter_failed');
    process.exitCode = 1;
  }
}
