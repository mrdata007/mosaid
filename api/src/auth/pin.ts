// PIN hashing with node:crypto scrypt (built into Node; docs: nodejs.org/docs/latest-v24.x/api/crypto.html).
// Input = PIN || PIN_PEPPER; a random 16-byte salt per hash; stored as 'scrypt$N$r$p$<hex>' so the
// cost can be raised later. Compared with timingSafeEqual on equal-length buffers.
// A 6-digit PIN is weak by itself: the protection is the device secret + lockout + the pepper,
// which never reaches the database.
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

export interface PinHasher {
  hash(pin: string): Promise<{ hash: string; salt: string }>;
  verify(pin: string, stored: string, salt: string): Promise<boolean>;
  /** Same work as a comparison, for unknown / locked accounts (equal timing, nothing compared). */
  dummy(): Promise<void>;
}

const KEYLEN = 32;
// N = 2^15, r = 8: 128 * N * r = 32 MiB, so maxmem must be above the 32 MiB default.
const DEFAULT_COST = 32768;
const BLOCK = 8;
const PAR = 1;
const MAXMEM = 64 * 1024 * 1024;

function derive(pin: string, pepper: string, salt: Buffer, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(Buffer.concat([Buffer.from(pin, 'utf8'), Buffer.from(pepper, 'utf8')]), salt, KEYLEN, opts, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

export function makePinHasher(pepper: string, o: { cost?: number } = {}): PinHasher {
  if (pepper.length < 32) throw new Error('config_invalid: PIN_PEPPER');
  const cost = o.cost ?? DEFAULT_COST;
  const opts: ScryptOptions = { cost, blockSize: BLOCK, parallelization: PAR, maxmem: MAXMEM };
  const dummySalt = randomBytes(16);
  const dummy = async (): Promise<void> => {
    await derive('000000', pepper, dummySalt, opts);
  };
  return {
    async hash(pin) {
      const salt = randomBytes(16);
      const key = await derive(pin, pepper, salt, opts);
      return { hash: `scrypt$${cost}$${BLOCK}$${PAR}$${key.toString('hex')}`, salt: salt.toString('hex') };
    },
    async verify(pin, stored, salt) {
      const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([0-9a-f]{64})$/.exec(stored);
      // Only parameters we could have written (also bounds the work a bad row could cause).
      if (!m || !/^[0-9a-f]{32}$/.test(salt) || Number(m[1]) > 1 << 20 || Number(m[2]) !== BLOCK || Number(m[3]) !== PAR) {
        await dummy();
        return false;
      }
      const want = Buffer.from(m[4] as string, 'hex');
      const got = await derive(pin, pepper, Buffer.from(salt, 'hex'), {
        cost: Number(m[1]),
        blockSize: Number(m[2]),
        parallelization: Number(m[3]),
        maxmem: MAXMEM,
      });
      return got.length === want.length && timingSafeEqual(got, want);
    },
    dummy,
  };
}

/**
 * Refused PINs: not 6 digits; one digit six times; six digits in a row up or down (012345, 123456,
 * 654321, ...); the last 6 digits of the person's phone number.
 */
export function isWeakPin(pin: string, phoneE164?: string | null): boolean {
  if (!/^[0-9]{6}$/.test(pin)) return true;
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return true;
  const steps = d.slice(1).map((x, i) => x - (d[i] as number));
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return true;
  if (phoneE164) {
    const digits = phoneE164.replace(/[^0-9]/g, '');
    if (digits.length >= 6 && digits.slice(-6) === pin) return true;
  }
  return false;
}
