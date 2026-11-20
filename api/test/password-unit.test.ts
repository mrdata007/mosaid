// 0193 units: the argon2id hasher (format, strict parsing, queue, start-up self-test failing closed),
// the temporary password, and the password rules. No database. Invented passwords only.
import { argon2 } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { alnum, passwordProblem } from '../src/auth/common-passwords.js';
import { ApiError } from '../src/errors.js';
import {
  assertPasswordHashingWorks,
  makePasswordHasher,
  MAX_CONCURRENT_HASHES,
  MAX_WAITING_HASHES,
  newTemporaryPassword,
  normaliseTemporary,
  parseStored,
} from '../src/auth/password.js';

const PEPPER = 'unit-pepper-' + 'q'.repeat(40);

describe('PasswordHasher (argon2id)', () => {
  it('stores argon2id$19456$2$1$<salt>$<hash>; verifies right, refuses wrong; another pepper refuses', async () => {
    const h = makePasswordHasher(PEPPER);
    const s = await h.hash('Trois mots faciles soleil');
    expect(s).toMatch(/^argon2id\$19456\$2\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(await h.verify('Trois mots faciles soleil', s)).toBe(true);
    expect(await h.verify('Trois mots faciles soleiL', s)).toBe(false);
    expect(await makePasswordHasher(`${PEPPER}x`).verify('Trois mots faciles soleil', s)).toBe(false);
    // Same password twice: different salts.
    expect(await h.hash('Trois mots faciles soleil')).not.toBe(s);
  });

  it('parses strictly: weaker or bigger parameters, other algorithms, odd lengths -> false (after the same work)', async () => {
    const h = makePasswordHasher(PEPPER);
    const s = await h.hash('Trois mots faciles soleil');
    const [, , , , salt, tag] = s.split('$');
    const bad = [
      `argon2id$1024$2$1$${salt}$${tag}`, // weaker memory
      `argon2id$19456$1$1$${salt}$${tag}`, // fewer passes
      `argon2id$19456$2$2$${salt}$${tag}`, // parallelism
      `argon2id$999999$2$1$${salt}$${tag}`, // too much memory (bounded work)
      `argon2id$19456$99$1$${salt}$${tag}`,
      `argon2i$19456$2$1$${salt}$${tag}`,
      `argon2id$19456$2$1$${salt}$${tag}00`,
      `argon2id$19456$2$1$${salt!.toUpperCase()}$${tag}`,
      `scrypt$32768$8$1$${tag}`,
      '',
    ];
    for (const b of bad) {
      expect(parseStored(b), b).toBeNull();
      expect(await h.verify('Trois mots faciles soleil', b)).toBe(false);
    }
    expect(parseStored(s)).not.toBeNull();
  });

  it(`at most ${MAX_CONCURRENT_HASHES} derivations run at once`, async () => {
    let running = 0;
    let peak = 0;
    const fake = ((_a: unknown, _p: unknown, cb: (e: Error | null, k: Buffer) => void) => {
      running++;
      peak = Math.max(peak, running);
      setTimeout(() => {
        running--;
        cb(null, Buffer.alloc(32));
      }, 5);
    }) as unknown as typeof argon2;
    const h = makePasswordHasher(PEPPER, { argon2: fake });
    await Promise.all(Array.from({ length: 20 }, (_, i) => h.hash(`mot de passe ${i}`)));
    expect(peak).toBe(MAX_CONCURRENT_HASHES);
  });

  it(`the waiting line is capped at ${MAX_WAITING_HASHES}: one more -> 503 busy at once; the line drains`, async () => {
    const release: (() => void)[] = [];
    const held = ((_a: unknown, _p: unknown, cb: (e: Error | null, k: Buffer) => void) => {
      release.push(() => cb(null, Buffer.alloc(32)));
    }) as unknown as typeof argon2;
    const h = makePasswordHasher(PEPPER, { argon2: held });
    const pending = Array.from({ length: MAX_CONCURRENT_HASHES + MAX_WAITING_HASHES }, (_, i) => h.hash(`mot de passe ${i}`));
    await new Promise((r) => setTimeout(r, 5));
    expect(release.length).toBe(MAX_CONCURRENT_HASHES);
    const over = await h.dummy().catch((e: unknown) => e);
    expect(over).toBeInstanceOf(ApiError);
    expect([(over as ApiError).status, (over as ApiError).code]).toEqual([503, 'busy']);
    await expect(h.verify('x', `argon2id$19456$2$1$${'a'.repeat(32)}$${'b'.repeat(64)}`)).rejects.toThrow('busy');
    // Let everything run: all queued calls finish, and the hasher takes work again.
    while (release.length > 0 || (await Promise.race([Promise.all(pending).then(() => true), new Promise((r) => setTimeout(() => r(false), 1))])) === false) {
      release.splice(0).forEach((f) => f());
      await new Promise((r) => setTimeout(r, 1));
    }
    expect((await Promise.all(pending)).length).toBe(MAX_CONCURRENT_HASHES + MAX_WAITING_HASHES);
    const next = h.dummy();
    await new Promise((r) => setTimeout(r, 1));
    release.splice(0).forEach((f) => f());
    await expect(next).resolves.toBeUndefined();
  });

  it('start-up self-test: passes on this Node; fails closed when argon2 is missing or wrong', async () => {
    await expect(assertPasswordHashingWorks()).resolves.toBeUndefined();
    await expect(assertPasswordHashingWorks(undefined as unknown as typeof argon2)).resolves.toBeUndefined(); // default = node's
    await expect(assertPasswordHashingWorks(null as unknown as typeof argon2)).rejects.toThrow('argon2_self_test_failed');
    // A stub that answers the same key for everything: the wrong value would pass -> refused.
    const zeros = ((_a: unknown, _p: unknown, cb: (e: Error | null, k: Buffer) => void) => cb(null, Buffer.alloc(32))) as unknown as typeof argon2;
    await expect(assertPasswordHashingWorks(zeros)).rejects.toThrow('argon2_self_test_failed');
    // argon2d under the argon2id name: a different known answer -> refused.
    const wrongAlgo = ((_a: unknown, p: Parameters<typeof argon2>[1], cb: Parameters<typeof argon2>[2]) => argon2('argon2d', p, cb)) as unknown as typeof argon2;
    await expect(assertPasswordHashingWorks(wrongAlgo)).rejects.toThrow('argon2_self_test_failed');
    const throws = (() => {
      throw new Error('boom');
    }) as unknown as typeof argon2;
    await expect(assertPasswordHashingWorks(throws)).rejects.toThrow('argon2_self_test_failed');
  });

  it('a short pepper is refused', () => {
    expect(() => makePasswordHasher('short')).toThrow('config_invalid: PIN_PEPPER');
  });
});

describe('temporary password', () => {
  it('XXXX-XXXX-XXXX, Crockford (no I, L, O, U), different every time', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const p = newTemporaryPassword();
      expect(p).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
      seen.add(p);
    }
    expect(seen.size).toBe(200);
  });

  it('typed back: case, dashes and spaces ignored, O -> 0, I / L -> 1; anything else -> null', () => {
    expect(normaliseTemporary('ab0c-d1e2-fgh3')).toBe('AB0CD1E2FGH3');
    expect(normaliseTemporary(' abOc dIe2 fgh3 ')).toBe('AB0CD1E2FGH3');
    expect(normaliseTemporary('abOcdLe2fgh3')).toBe('AB0CD1E2FGH3');
    expect(normaliseTemporary('ABCD-EFGH-JKMU')).toBeNull(); // U is not in the alphabet
    expect(normaliseTemporary('ABCD-EFGH-JKM')).toBeNull();
    expect(normaliseTemporary('Trois mots faciles')).toBeNull();
  });
});

describe('password rules', () => {
  const people = { name: 'Samira Benali', phone: '+212612345678', email: 'samira.b@exemple.ma', company: 'Menuiserie Atlas' };
  it('accepts long passphrases in any alphabet, with spaces', () => {
    for (const ok of ['Trois mots faciles soleil', 'le chat mange la pomme verte', 'زيتون وخبز وشاي', 'Cheval batterie agrafe 77', 'ⅯⅯⅩⅩⅥ jardin fleuri du sud']) {
      expect([ok, passwordProblem(ok.normalize('NFKC'), people)]).toEqual([ok, null]);
    }
  });

  it('each rule', () => {
    const cases: [string, string][] = [
      ['court', 'too_short'],
      ['é'.repeat(11), 'too_short'],
      ['x'.repeat(129), 'too_long'],
      ['aaaaaaaaaaaa', 'repeated'],
      ['abcabcabcabc', 'repeated'],
      ['!!!!!!!!!!!!', 'repeated'],
      ['123456789012', 'sequence'],
      ['987654321098', 'sequence'],
      ['abcdefghijklm', 'sequence'],
      ['qwertyuiop12', 'sequence'],
      ['azertyuiopaz', 'sequence'],
      ['motdepasse2024!', 'common'],
      ['MotDePasse!!!!', 'common'],
      ['Casablanca2024', 'common'],
      ['Passw0rd123456', 'common'],
      ['Samira Benali 99', 'personal'],
      ['samira0612345678', 'personal'],
      ['Menuiserie Atlas!', 'personal'],
      ['samira.b 2026 !!', 'personal'],
      ['Mosaid Atlas 2026', 'personal'],
    ];
    for (const [pw, want] of cases) expect([pw, passwordProblem(pw, people)]).toEqual([pw, want]);
  });

  it('alnum: lower case, accents and symbols removed', () => {
    expect(alnum('Été-2026 !')).toBe('ete2026');
  });
});
