// Password hashing (0193) with node:crypto argon2 (built into Node, no package). Node docs v24.x:
// crypto.argon2 "Added in: v24.7.0", not marked experimental; local Node 24.13.1 runs it with no
// warning. Parameters: argon2id, memory 19456 KiB, 2 passes, parallelism 1, 32-byte tag, 16-byte random
// salt (an OWASP minimum set), secret = PIN_PEPPER (never in the database), associatedData
// 'mosaid-password-v1' (a PIN hash and a password hash can never be swapped).
// Stored as 'argon2id$<memory>$<passes>$<parallelism>$<salt hex>$<hash hex>' so the cost can be raised
// later; read back strictly (only parameters we could have written, which also bounds the work a bad
// row can cause). At most 4 hashes run at once (each holds ~19 MiB), at most 32 wait; beyond: 503 busy.
// argon2 runs on libuv's thread pool, shared with scrypt (PINs) and file I/O: the image sets
// UV_THREADPOOL_SIZE=16 (api/Dockerfile) so 4 argon2 jobs never take every thread.
// No scrypt fallback: the start-up self-test (assertPasswordHashingWorks, main.ts) refuses to start a server whose
// Node has no working argon2 (an image older than 24.7), so there is one code path to review.
// The password is NFKC-normalised before hashing (normalisePassword); an access sheet's temporary
// password is read in its canonical form (normaliseTemporary: case, dashes, spaces, O/I/L ignored).
import { argon2, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../errors.js';

export interface PasswordHasher {
  /** argon2id of the (already normalised) password -> the stored text. */
  hash(password: string): Promise<string>;
  /** Compares with a stored text; a text not in our format is false (after the same work). */
  verify(password: string, stored: string): Promise<boolean>;
  /** The same work as a comparison, nothing compared (unknown login, locked, used sheet). */
  dummy(): Promise<void>;
}

export const ARGON2_MEMORY_KIB = 19456;
export const ARGON2_PASSES = 2;
export const ARGON2_PARALLELISM = 1;
const TAG_BYTES = 32;
const SALT_BYTES = 16;
const AD = Buffer.from('mosaid-password-v1', 'utf8');
/** At most this many hashes at once. */
export const MAX_CONCURRENT_HASHES = 4;
/**
 * At most this many waiting behind them; one more -> 503 busy at once (a burst never builds an
 * unbounded queue of requests, each holding its body and socket).
 */
export const MAX_WAITING_HASHES = 32;

// The same rule as the database (auth._pw_hash_ok and the pw_hash CHECK of 0193).
const FORMAT = /^argon2id\$(\d{5})\$(\d{1,2})\$(1)\$([0-9a-f]{32})\$([0-9a-f]{64})$/;

interface Params {
  memory: number;
  passes: number;
  parallelism: number;
}

/** Parameters of a stored text, or null when it is not one we could have written. */
export function parseStored(stored: string): { params: Params; salt: Buffer; tag: Buffer } | null {
  const m = FORMAT.exec(stored);
  if (!m) return null;
  const memory = Number(m[1]);
  const passes = Number(m[2]);
  const parallelism = Number(m[3]);
  if (memory < ARGON2_MEMORY_KIB || memory > 65536 || passes < ARGON2_PASSES || passes > 10 || parallelism !== ARGON2_PARALLELISM) return null;
  return { params: { memory, passes, parallelism }, salt: Buffer.from(m[4] as string, 'hex'), tag: Buffer.from(m[5] as string, 'hex') };
}

/** A tiny FIFO semaphore with a bounded waiting line (full -> ApiError 503 busy). */
function limiter(max: number, maxWaiting: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (running >= max) {
      if (waiting.length >= maxWaiting) throw new ApiError(503, 'busy');
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    running++;
    try {
      return await fn();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}

type Argon2Fn = typeof argon2;

function derive(fn: Argon2Fn, password: string, pepper: Buffer, salt: Buffer, p: Params): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    fn(
      'argon2id',
      {
        message: Buffer.from(password, 'utf8'),
        nonce: salt,
        parallelism: p.parallelism,
        tagLength: TAG_BYTES,
        memory: p.memory,
        passes: p.passes,
        secret: pepper,
        associatedData: AD,
      },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

export function makePasswordHasher(pepper: string, o: { argon2?: Argon2Fn; maxConcurrent?: number; maxWaiting?: number } = {}): PasswordHasher {
  if (pepper.length < 32) throw new Error('config_invalid: PIN_PEPPER');
  const fn = o.argon2 ?? argon2;
  if (typeof fn !== 'function') throw new Error('argon2_unavailable');
  const secret = Buffer.from(pepper, 'utf8');
  const params: Params = { memory: ARGON2_MEMORY_KIB, passes: ARGON2_PASSES, parallelism: ARGON2_PARALLELISM };
  const run = limiter(o.maxConcurrent ?? MAX_CONCURRENT_HASHES, o.maxWaiting ?? MAX_WAITING_HASHES);
  const dummySalt = randomBytes(SALT_BYTES);
  const dummy = async (): Promise<void> => {
    await run(() => derive(fn, 'mosaid-dummy-password', secret, dummySalt, params));
  };
  return {
    async hash(password) {
      const salt = randomBytes(SALT_BYTES);
      const tag = await run(() => derive(fn, password, secret, salt, params));
      return `argon2id$${params.memory}$${params.passes}$${params.parallelism}$${salt.toString('hex')}$${tag.toString('hex')}`;
    },
    async verify(password, stored) {
      const s = parseStored(stored);
      if (!s) {
        await dummy();
        return false;
      }
      const got = await run(() => derive(fn, password, secret, s.salt, s.params));
      return got.length === s.tag.length && timingSafeEqual(got, s.tag);
    },
    dummy,
  };
}

// A fixed known answer: argon2id with the parameters above, pepper / salt / password below.
const KAT_PEPPER = 'mosaid-self-test-pepper-0123456789abcdef';
const KAT_PASSWORD = 'correct horse battery staple';
// Computed once with Node 24.13.1's crypto.argon2 (2026-11-20); a different answer = a broken or
// different argon2 under the same name.
const KAT_STORED =
  'argon2id$19456$2$1$000102030405060708090a0b0c0d0e0f$bdffebf1313f3841b29755da8c21f163bbaa495055ef2d31198839fd2d45e46b';

/**
 * Start-up self-test (fail closed): argon2 present, the fixed value gives its known answer, a fresh
 * hash verifies, and a wrong value does not. Throws 'argon2_self_test_failed' otherwise.
 */
export async function assertPasswordHashingWorks(fn: Argon2Fn | undefined = argon2): Promise<void> {
  const fail = () => new Error('argon2_self_test_failed');
  if (typeof fn !== 'function') throw fail();
  try {
    const h = makePasswordHasher(KAT_PEPPER, { argon2: fn });
    if (!(await h.verify(KAT_PASSWORD, KAT_STORED))) throw fail();
    if (await h.verify(`${KAT_PASSWORD}!`, KAT_STORED)) throw fail();
    const fresh = await h.hash(KAT_PASSWORD);
    if (!(await h.verify(KAT_PASSWORD, fresh)) || (await h.verify('wrong value', fresh))) throw fail();
  } catch {
    throw fail();
  }
}

// ---- normalising what is typed -------------------------------------------------------------------

/** NFKC, as stored and compared (no trimming: spaces count). */
export const normalisePassword = (raw: string): string => raw.normalize('NFKC');

/** Crockford base 32 (no I, L, O, U). */
export const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 12 characters = 60 random bits, made with crypto.randomInt. Shown as XXXX-XXXX-XXXX. */
export function newTemporaryPassword(): string {
  let c = '';
  for (let i = 0; i < 12; i++) c += CROCKFORD[randomInt(0, 32)];
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}

/** A typed temporary password in its canonical form (case, spaces, dashes ignored; O->0, I/L->1), or null. */
export function normaliseTemporary(raw: string): string | null {
  const s = raw
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(s) ? s : null;
}
