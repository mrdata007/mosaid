// S1 imports: the pure helpers (mapping, masking, keys, messages, file errors, pack rule) and the
// executor's runBatch (one entry for runOp and runBatch; savepoint per line; dry run rolls back).
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONSTRUCTION_PACK_IMPORT_TARGETS,
  CUSTOMER_OPEN_ITEMS_IMPORT_META,
  defineOp,
  hasImportMessage,
  IMPORT_ENGINE_CODES,
  isCinShaped,
  isPersonalHeader,
  maskHeader,
  SUPPLIER_OPEN_ITEMS_IMPORT_META,
  z,
  importLineMessage,
  importMessage,
  isConstructionPackCall,
  isMasked,
  maskCells,
  maskValue,
  visibleTargets,
  type ImportTargetMeta,
} from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { runBatch, runOp, UndoLine, type BatchOptions, type ExecDeps, type SessionResolver } from '../src/executor.js';
import { registerOp, type RegistryEntry } from '../src/op-registry.js';
import { checkMapping, chunkSize, cleanFileName, fieldCells, fileLine, maskParams, maskedPersonalFields, personalKey, suggestMapping } from '../src/imports/jobs.js';
import { fileErrorStatus } from '../src/imports/routes.js';
import { REGISTRY } from '../src/registry/index.js';
import { poolFor } from './helpers.js';

const META: ImportTargetMeta = {
  key: 'people_test',
  labelFr: 'Test',
  pack: false,
  maxRows: 5000,
  partial: true,
  needs: ['employees.edit'],
  fields: [
    { key: 'name', labelFr: 'Nom', aliases: ['nom complet', 'الاسم'], required: true, kind: 'text', example: 'X' },
    { key: 'cin', labelFr: 'CIN', aliases: ['carte nationale'], kind: 'text', pii: true, example: 'AB1' },
    { key: 'rate', labelFr: 'Taux journalier', aliases: [], kind: 'money', example: '100', needs: ['wages.edit'] },
  ],
};

describe('mapping', () => {
  it('suggests columns from labels and aliases (accents, case, Arabic)', () => {
    expect(suggestMapping(META, ['NOM COMPLET', 'Carte Nationale', 'Autre'])).toEqual({ suggested: { name: 0, cin: 1 }, missing: [], unused: ['Autre'] });
    expect(suggestMapping(META, ['الاسم'])).toMatchObject({ suggested: { name: 0 } });
    expect(suggestMapping(META, ['Ville'])).toMatchObject({ missing: ['name'] });
  });

  it('checkMapping: unknown field / column twice / out of range / required missing -> invalid_input; a field needing a code the caller lacks -> forbidden_role', () => {
    const p = new Set(['employees.edit']);
    expect(() => checkMapping(META, { name: 0, cin: 1 }, 3, p)).not.toThrow();
    for (const m of [{ name: 0, other: 1 }, { name: 0, cin: 0 }, { name: 5 }, { cin: 1 }, { name: null }] as Record<string, number | null>[]) {
      expect(() => checkMapping(META, m, 3, p), JSON.stringify(m)).toThrow('invalid_input');
    }
    expect(() => checkMapping(META, { name: 0, rate: 1 }, 3, p)).toThrow('forbidden_role');
    expect(() => checkMapping(META, { name: 0, rate: 1 }, 3, new Set(['employees.edit', 'wages.edit']))).not.toThrow();
    // not mapped is not forced
    expect(() => checkMapping(META, { name: 0, rate: null }, 3, p)).not.toThrow();
  });

  it('checkMapping & suggestMapping (#505): open items accept amountSigned without amount, accept amount or both, and still reject neither', () => {
    const perms = new Set(['sales.post', 'purchases.post']);
    for (const meta of [CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META]) {
      const signed = suggestMapping(meta, ['name', 'partner_id', 'invoice_date', 'amount_residual_signed', 'move_type'], perms);
      expect(signed.suggested.amount).toBeUndefined();
      expect(signed.suggested.amountSigned).toBe(3);
      expect(signed.missing).toEqual([]);

      // amountSigned only (with amount omitted or explicitly null) -> accepted
      expect(() => checkMapping(meta, { reference: 0, partner: 1, date: 2, amountSigned: 3 }, 4, perms)).not.toThrow();
      expect(() => checkMapping(meta, { reference: 0, partner: 1, date: 2, amount: null, amountSigned: 3 }, 4, perms)).not.toThrow();
      // amount only -> accepted
      expect(() => checkMapping(meta, { reference: 0, partner: 1, date: 2, amount: 3 }, 4, perms)).not.toThrow();
      // both amount and amountSigned -> accepted
      expect(() => checkMapping(meta, { reference: 0, partner: 1, date: 2, amount: 3, amountSigned: 4 }, 5, perms)).not.toThrow();
      // neither amount nor amountSigned -> 400 invalid_input
      expect(() => checkMapping(meta, { reference: 0, partner: 1, date: 2 }, 4, perms)).toThrow('invalid_input');
      expect(() => checkMapping(meta, { reference: 0, partner: 1, date: 2, amount: null, amountSigned: null }, 4, perms)).toThrow('invalid_input');
    }
  });

  it('fieldCells, lines, file names, chunk sizes', () => {
    expect(fieldCells({ name: 0, cin: 2, rate: null }, ['A', 'b'])).toEqual({ name: 'A', cin: null });
    expect(fileLine(2, 1)).toBe(2);
    expect(fileLine(2, 4)).toBe(5);
    expect(cleanFileName('../../etc/pass"wd.csv', 'csv')).toBe('.._.._etc_pass_wd.csv');
    expect(cleanFileName(undefined, 'xlsx')).toBe('import.xlsx');
    expect(chunkSize(META, 4000, 'run')).toBe(100);
    expect(chunkSize({ ...META, partial: false }, 900, 'run')).toBe(900);
    expect(chunkSize({ ...META, partial: false }, 900, 'check')).toBe(100);
  });
});

describe('personal values', () => {
  it('masked in cells, params and refused when sent back masked; keys hashed with the company', () => {
    expect(maskValue('BK123456')).toBe('••••••56');
    expect(maskValue('AB1')).toBe('•••');
    expect(maskValue(null)).toBeNull();
    expect(isMasked('••••••56')).toBe(true);
    expect(maskCells(META, { name: 0, cin: 1 }, ['Ali', 'BK123456', 'x'])).toEqual(['Ali', '••••••56', 'x']);
    const cells = { name: 'Ali', cin: 'BK123456' };
    expect(maskParams(META, cells, { field: 'CIN', value: 'BK123456', other: 'contient BK123456' })).toEqual({ field: 'CIN', value: '••••••56', other: maskValue('contient BK123456') });
    expect(maskedPersonalFields(META, { name: 'Ali', cin: '••••••56' })).toEqual(['cin']);
    const k1 = personalKey('co-a', 'cin', 'BK123456');
    expect(k1).toMatch(/^cin:[0-9a-f]{64}$/);
    expect(k1).not.toContain('BK123456');
    expect(personalKey('co-b', 'cin', 'BK123456')).not.toBe(k1);
  });

  it('CIN-shaped values masked in EVERY column; an unmapped column with a personal header masked; others shown', () => {
    expect(isCinShaped('BK123456')).toBe(true);
    expect(isCinShaped('bk 123-456')).toBe(true);
    expect(isCinShaped('IT-0001')).toBe(false);
    expect(isCinShaped('ABC12345')).toBe(false);
    expect(isCinShaped(123456)).toBe(false);
    // mapped non-personal column (name) holding a CIN, unmapped column holding a CIN, unmapped "CNSS" column
    expect(maskCells(META, { name: 0 }, ['MX556677', 'Fès', 'PI334455', '123456789'], ['Nom', 'Ville', 'Autre', 'N° CNSS'])).toEqual([
      '••••••77',
      'Fès',
      '••••••55',
      '•••••••89',
    ]);
    // without headers (no personal header rule), and a mapped column is never masked by its header
    expect(maskCells(META, { name: 3 }, ['x', 'y', 'z', 'Ali'], ['CIN', 'b', 'c', 'CIN'])).toEqual(['•', 'y', 'z', 'Ali']);
    expect(maskCells(undefined, {}, ['Ali', 'BK123456'])).toEqual(['Ali', '••••••56']);
  });

  it('personal headers: any pii label / alias of any target, or the hints (CIN, CNSS, Arabic)', () => {
    for (const h of ['CIN', 'CIN conjoint', 'N° CNSS', 'Carte nationale', "Pièce d'identité", 'رقم البطاقة الوطنية', 'carte nationale du père']) {
      expect([h, isPersonalHeader(h, [META])]).toEqual([h, true]);
    }
    for (const h of ['Nom', 'Ville', 'Cinéma', 'Vaccin', 'Code']) expect([h, isPersonalHeader(h, [META])]).toEqual([h, false]);
    expect(maskHeader('HD990011')).toBe('••••••11');
    expect(maskHeader('Nom')).toBe('Nom');
  });

  it('maskParams: the normal form of a personal value (spaces, dashes, case) and any CIN-shaped value / raw', () => {
    const cells = { name: 'Ali', cin: 'bk 123-456' };
    expect(maskParams(META, cells, { other: 'BK123456' })).toEqual({ other: '••••••56' });
    expect(maskParams(META, { name: 'Ali' }, { value: 'MY889900', raw: 'AB 12345', field: 'Date' })).toEqual({ value: '••••••00', raw: '••••••45', field: 'Date' });
    expect(maskParams(META, { name: 'Ali' }, { value: 'IT-0001' })).toEqual({ value: 'IT-0001' });
  });

  it('suggestMapping never suggests a field whose needs the caller lacks', () => {
    const headers = ['Nom', 'Taux journalier'];
    expect(suggestMapping(META, headers, new Set(['employees.edit'])).suggested).toEqual({ name: 0 });
    expect(suggestMapping(META, headers, new Set(['employees.edit', 'wages.edit'])).suggested).toEqual({ name: 0, rate: 1 });
    expect(suggestMapping(META, headers).suggested).toEqual({ name: 0, rate: 1 });
  });
});

describe('message catalogue', () => {
  it('every code a registered target can emit (code literals in its source) and every engine code has its own French sentence', () => {
    const dir = fileURLToPath(new URL('../src/imports/targets/', import.meta.url));
    const codes = new Set<string>([...IMPORT_ENGINE_CODES, 'will_update']);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts') && x !== 'types.ts' && x !== 'index.ts')) {
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/code: '([a-z][a-z0-9_]*)'/g)) codes.add(m[1]!);
    }
    expect(codes.size).toBeGreaterThan(15);
    expect([...codes].filter((c) => !hasImportMessage(c)).sort()).toEqual([]);
  });

  it('the T1 / T5 sentences', () => {
    expect(importMessage('add_matricule', { field: 'Nom', firstLine: 4 })).toBe('deux personnes portent ce nom : ajoutez un matricule (ligne 4)');
    expect(importMessage('legal_id_unusual', { field: 'RC', reason: 'plus de 10 chiffres' })).toBe('RC inhabituel : plus de 10 chiffres (importé quand même, vérifiez)');
    expect(importMessage('opening_qty_differs', { qty: 12.5 })).toContain('quantité 12.5');
  });
});

describe('contract', () => {
  it('visible targets: needs held, pack ones only while on, fields needing a missing code left out', () => {
    const pack = { ...META, key: 'site_opening_stock', pack: true, needs: [] };
    const p = new Set(['employees.edit']);
    expect(visibleTargets([META, pack], p, true).map((m) => m.key)).toEqual(['people_test', 'site_opening_stock']);
    expect(visibleTargets([META, pack], p, false).map((m) => m.key)).toEqual(['people_test']);
    expect(visibleTargets([META], new Set(), true)).toEqual([]);
    expect(visibleTargets([META], p, true)[0]!.fields.map((f) => f.key)).toEqual(['name', 'cin']);
  });

  it('pack rule: an imports.* call naming a pack target', () => {
    expect([...CONSTRUCTION_PACK_IMPORT_TARGETS]).toEqual(['tender_lines', 'site_opening_stock']);
    expect(isConstructionPackCall('imports.precheck', { id: randomUUID(), target: 'tender_lines' })).toBe(true);
    expect(isConstructionPackCall('imports.run', { target: 'site_opening_stock' })).toBe(true);
    expect(isConstructionPackCall('imports.run', { target: 'customers' })).toBe(false);
    expect(isConstructionPackCall('quotes.list', { target: 'tender_lines' })).toBe(false);
  });

  it('messages: French, with params; unknown code -> generic, never a throw', () => {
    expect(importLineMessage(14, 'invalid_ice')).toBe('ligne 14 : ICE invalide (15 chiffres)');
    expect(importMessage('duplicate_in_file', { field: 'ICE', firstLine: 3 })).toBe('ICE déjà présent à la ligne 3 du fichier');
    // never the raw code (BUG-8): the user cannot act on it
    expect(importMessage('no_such_code')).toBe('refusé par Mosaid (valeur non acceptée)');
  });

  it('file refusals: 413 too large, 429 parser busy, else 400', () => {
    expect(fileErrorStatus('too_large')).toBe(413);
    expect(fileErrorStatus('parser_busy')).toBe(429);
    expect(fileErrorStatus('old_xls')).toBe(400);
    expect(fileErrorStatus('unsafe_file')).toBe(400);
  });
});

describe('runBatch (executor)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let pool: DbPool;
  let deps: ExecDeps;
  const ctx = new Map<string, { userId: string; companyId: string; deviceId: string; isShop: boolean; fresh: boolean }>();
  const sessions: SessionResolver = async (_c, token) => {
    const c = ctx.get(token);
    return c ? { userId: c.userId, companyId: c.companyId, deviceId: c.deviceId, isShop: c.isShop, pinVerifiedAt: c.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
  };
  const create = REGISTRY.get('customers.create')!;
  // A KEEP (stepUp) owner switch; company.set_construction_pack lost its PIN in the 2026-12-04 reduction.
  const packSwitch = REGISTRY.get('company.set_customer_portal')!;
  // probes: a data exception (22012) and an unknown function (42883), as a line's step would raise them
  const probeOp = (name: string) => defineOp({ name, input: z.strictObject({}), output: z.unknown() });
  const divByZero = registerOp(probeOp('probe.div_zero'), { sql: `SELECT 1 / (SELECT 0) AS v`, params: () => [], guard: 'member' });
  const noFunction = registerOp(probeOp('probe.no_function'), { sql: `SELECT app.no_such_function_probe() AS v`, params: () => [], guard: 'member' });
  const allowed = new Set<RegistryEntry>([create, packSwitch, divByZero, noFunction]);
  const opts = (commit: boolean): BatchOptions => ({ commit, allowEntry: (e) => allowed.has(e) });
  const count = async () => (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM customers WHERE company_id = $1 AND name LIKE 'Lot %'`, [A.companyId])))[0]!.n;

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Batch A');
    pool = poolFor(t, 2);
    deps = { pool, sessions, now: () => new Date() };
    ctx.set('owner', { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId, isShop: false, fresh: true });
    ctx.set('stale', { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId, isShop: false, fresh: false });
    ctx.set('shop', { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId, isShop: true, fresh: true });
    ctx.set('worker', { userId: A.userIds.worker, companyId: A.companyId, deviceId: A.deviceId, isShop: false, fresh: true });
  });
  afterAll(async () => {
    await pool.end();
    await t.db.close();
  });

  const GATE = { name: 'imports.run', stepUp: true, shop: false };
  const CHECK = { name: 'imports.check', stepUp: false, shop: false };

  it('the same entry as runOp: no session 401, shop 403, stale PIN 401 — before any step', async () => {
    const work = async () => 'ran';
    await expect(runBatch(deps, 'nobody', GATE, { target: 'x' }, work, opts(true))).rejects.toThrow('no_session');
    await expect(runBatch(deps, 'shop', GATE, { target: 'x' }, work, opts(true))).rejects.toThrow('forbidden_role');
    await expect(runBatch(deps, 'stale', GATE, { target: 'x' }, work, opts(true))).rejects.toThrow('pin_required');
    await expect(runBatch(deps, 'owner', GATE, { target: 'tender_lines' }, work, opts(true))).resolves.toBe('ran');
    await expect(runOp(deps, create, 'shop', { name: 'Lot shop', legal: {} })).rejects.toThrow('forbidden_role');
  });

  it('a savepoint per line: a refused line is undone alone, with the mapped code; a dry run keeps nothing', async () => {
    const before = await count();
    const lines = async (commit: boolean) =>
      runBatch(
        deps,
        'owner',
        GATE,
        {},
        async (tx) => [
          await tx.attempt(() => tx.run(create, { name: `Lot ${commit} 1`, legal: {} })),
          await tx.attempt(async () => {
            await tx.run(create, { name: `Lot ${commit} 2`, legal: {} });
            throw new UndoLine('already_imported');
          }),
          await tx.attempt(() => tx.run(create, { name: '', legal: {} })),
          await tx.attempt(() => tx.run(create, { name: `Lot ${commit} 3`, legal: {}, extra: 1 })),
          await tx.attempt(() => tx.run(create, { name: `Lot ${commit} 4`, legal: {} })),
        ],
        opts(commit),
      );
    const dry = await lines(false);
    expect(dry.map((a) => (a.ok ? 'ok' : a.code))).toEqual(['ok', 'already_imported', 'invalid_input', 'invalid_input', 'ok']);
    expect(await count()).toBe(before);
    await lines(true);
    expect(await count()).toBe(before + 2);
  });

  it('every step is refused by its own permission in the database (forbidden_role), the batch goes on', async () => {
    const out = await runBatch(deps, 'worker', CHECK, {}, async (tx) => tx.attempt(() => tx.run(create, { name: 'Lot worker', legal: {} })), opts(true));
    expect(out).toEqual({ ok: false, status: 403, code: 'forbidden_role' });
  });

  it('an unnamed SQLSTATE of class 22 / 23 -> the line is invalid_value (sqlstate kept for the log); the next line still runs', async () => {
    const before = await count();
    const out = await runBatch(
      deps,
      'owner',
      CHECK,
      {},
      async (tx) => [await tx.attempt(() => tx.run(divByZero, {})), await tx.attempt(() => tx.run(create, { name: 'Lot après 22', legal: {} }))],
      opts(true),
    );
    expect(out[0]).toEqual({ ok: false, status: 400, code: 'invalid_value', sqlstate: '22012' });
    expect(out[1]!.ok).toBe(true);
    expect(await count()).toBe(before + 1);
  });

  it('any other unknown error aborts the whole batch (nothing kept)', async () => {
    const before = await count();
    await expect(
      runBatch(
        deps,
        'owner',
        CHECK,
        {},
        async (tx) => {
          await tx.attempt(() => tx.run(create, { name: 'Lot avant 42', legal: {} }));
          return tx.attempt(() => tx.run(noFunction, {}));
        },
        opts(true),
      ),
    ).rejects.toMatchObject({ code: '42883' });
    expect(await count()).toBe(before);
  });

  it('a step flagged stepUp without a fresh PIN aborts the batch with 401 pin_required (never a line error)', async () => {
    expect(packSwitch.op.stepUp).toBe(true);
    await expect(runBatch(deps, 'stale', CHECK, {}, async (tx) => tx.attempt(() => tx.run(packSwitch, { on: true })), opts(false))).rejects.toThrow('pin_required');
  });

  it('tx.run refuses an entry the batch did not allow, before its SQL', async () => {
    const other = REGISTRY.get('customers.update')!;
    await expect(runBatch(deps, 'owner', CHECK, {}, async (tx) => tx.attempt(() => tx.run(other, { customerId: randomUUID(), fields: {} })), opts(false))).rejects.toThrow(
      'batch_entry_refused:customers.update',
    );
  });
});
