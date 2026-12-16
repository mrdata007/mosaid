import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let db: TestDb;
let a: SeededCompany;
let b: SeededCompany;

beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db, 'Fournisseurs A');
  b = await seedCompany(db, 'Fournisseurs B');
}, 600_000);
afterAll(async () => { await db?.db.close(); });

function as(company: SeededCompany, role: Role = 'office'): UserCtx {
  return { companyId: company.companyId, userId: company.userIds[role] };
}

async function create(actor: UserCtx, event: string | null, name: string, legal: object = {}, photo = 'placeholder:web') {
  const [row] = await db.asUser(actor, q => q<{id: string}>(
    'SELECT app.create_supplier_once($1::uuid, $2, $3, $4::jsonb)::text AS id',
    [event, name, photo, JSON.stringify(legal)],
  ));
  return row!.id;
}

it('replays a keyed create with one supplier and one waiting revision-1 Checker request', async () => {
  const actor = as(a);
  const key = randomUUID();
  const name = 'Bois de Safi';
  const id = await create(actor, key, name);
  await db.db.exec(readFileSync(new URL('../migrations/1549_supplier_create_once.sql', import.meta.url), 'utf8'));
  expect(await create(actor, key, name)).toBe(id);
  await db.asAdmin(async q => {
    expect(await q(`SELECT id, created_by, active, is_company, legal_rev, photo_path
        FROM suppliers WHERE company_id=$1 AND name=$2`, [a.companyId, name])).toEqual([{
      id, created_by: actor.userId, active: true, is_company: true, legal_rev: 1, photo_path: 'placeholder:web',
    }]);
    expect(await q(`SELECT subject_rev, status, requested_by, decided_by FROM text_checks
        WHERE company_id=$1 AND subject_type='supplier' AND subject_id=$2`, [a.companyId, id])).toEqual([{
      subject_rev: 1, status: 'waiting', requested_by: actor.userId, decided_by: null,
    }]);
  });
});

it('binds each event to the actor, name, legal fields and photo before checking for duplicates', async () => {
  const key = randomUUID();
  const name = 'Matériaux Atlas';
  const actor = as(a);
  const id = await create(actor, key, name);
  await expect(create(as(a, 'admin'), key, name)).rejects.toThrow('invalid_event');
  await expect(create(actor, key, 'Autre fournisseur')).rejects.toThrow('invalid_event');
  await expect(create(actor, key, name, { city: 'Safi' })).rejects.toThrow('invalid_event');
  await expect(create(actor, key, name, {}, 'test/other.jpg')).rejects.toThrow('invalid_event');
  await expect(create(actor, randomUUID(), name)).rejects.toThrow('duplicate_partner');
  expect(await create(actor, key, name)).toBe(id);
});

it('rejects a composed match against an archived decomposed name and still replays its original event', async () => {
  const key = randomUUID();
  const decomposed = 'Étoffe du Sud'.normalize('NFD');
  const id = await create(as(a), key, decomposed);
  await db.asAdmin(q => q('UPDATE suppliers SET active=false WHERE company_id=$1 AND id=$2', [a.companyId, id]));
  await expect(create(as(a), randomUUID(), 'Étoffe du Sud')).rejects.toThrow('duplicate_partner');
  expect(await create(as(a), key, decomposed)).toBe(id);
});

it('keeps legacy namesakes with null keys and blocks a keyed namesake', async () => {
  const name = 'ورشة الأمل';
  const first = await create(as(a), null, name);
  const second = await create(as(a), null, name);
  expect(second).not.toBe(first);
  await expect(create(as(a), randomUUID(), name)).rejects.toThrow('duplicate_partner');
});

it('scopes both replay and duplicate checks to the company', async () => {
  const key = randomUUID();
  const name = 'Comptoir du Nord';
  const first = await create(as(a), key, name);
  const second = await create(as(b), key, name);
  expect(second).not.toBe(first);
  expect(await create(as(a), key, name)).toBe(first);
  expect(await create(as(b), key, name)).toBe(second);
  expect(await db.asUser(as(b), q => q('SELECT id FROM suppliers WHERE id=$1', [first]))).toEqual([]);
});

it('requires partner editing rights before fresh writes, event lookup and legacy calls', async () => {
  const key = randomUUID();
  const name = 'Papeterie Rif';
  await create(as(a), key, name);
  const worker = as(a, 'worker');
  await expect(create(worker, key, name)).rejects.toThrow('forbidden_role');
  await expect(create(worker, randomUUID(), 'Nouveau')).rejects.toThrow('forbidden_role');
  await expect(create(worker, null, 'Ancien')).rejects.toThrow('forbidden_role');
});

it('distinguishes full names from substring matches', async () => {
  const actor = as(a);
  await create(actor, randomUUID(), 'Madrasa Equipement');
  const id = await create(actor, randomUUID(), 'Rasa');
  await expect(create(actor, randomUUID(), 'RÁSA')).rejects.toThrow('duplicate_partner');
  expect(id).toBeTruthy();
});
