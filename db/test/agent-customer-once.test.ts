// app.create_customer_once (1540, 1603): the create of Mosaid IA. The whole name decides, as for suppliers (agent-supplier-once),
// and an approval never makes two customers: replay of its event id, and one lock per company for two approvals at the same moment.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let db: TestDb;
let a: SeededCompany;
let b: SeededCompany;

beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db, 'Clients A');
  b = await seedCompany(db, 'Clients B');
}, 600_000);
afterAll(async () => { await db?.db.close(); });

const as = (company: SeededCompany, role: Role = 'office'): UserCtx => ({ companyId: company.companyId, userId: company.userIds[role] });

const CREATE = 'SELECT app.create_customer_once($1::uuid, $2, $3, $4::jsonb)::text AS id';
async function create(actor: UserCtx, event: string | null, name: string, legal: object = {}, photo = 'placeholder:web') {
  const [row] = await db.asUser(actor, (q) => q<{ id: string }>(CREATE, [event, name, photo, JSON.stringify(legal)]));
  return row!.id;
}
const names = (company: SeededCompany, like: string) =>
  db.asAdmin((q) => q<{ name: string }>('SELECT name FROM customers WHERE company_id = $1 AND name ILIKE $2 ORDER BY name', [company.companyId, like]));

describe('the whole name decides (1603)', () => {
  it('a name that is only a part of another one is created: "Omar" beside "Omar Tazi"', async () => {
    const actor = as(a);
    await create(actor, randomUUID(), 'Omar Tazi');
    const omar = await create(actor, randomUUID(), 'Omar');
    expect(await create(actor, randomUUID(), 'Tazi')).not.toBe(omar);
    expect(await create(actor, randomUUID(), 'Omar Tazi et fils')).not.toBe(omar);
    expect((await names(a, '%omar%')).map((r) => r.name)).toEqual(['Omar', 'Omar Tazi', 'Omar Tazi et fils']);
  });

  it.each([
    ['another case', 'omar tazi'],
    ['an accent', 'Omár Tazi'],
    ['outer spaces', '  Omar Tazi '],
  ])('the same name is still refused: %s', async (_what, name) => {
    await expect(create(as(a), randomUUID(), name)).rejects.toThrow('duplicate_partner');
    expect((await names(a, '%tazi')).map((r) => r.name)).toEqual(['Omar Tazi', 'Tazi']);
  });

  it('Arabic: a part is created, the same name is refused', async () => {
    const actor = as(a);
    await create(actor, randomUUID(), 'مقاولة الأمل للبناء');
    expect(await create(actor, randomUUID(), 'الأمل')).toBeTruthy();
    await expect(create(actor, randomUUID(), 'الأمل')).rejects.toThrow('duplicate_partner');
  });

  it('an archived customer still counts, whatever the Unicode form of its name', async () => {
    const key = randomUUID();
    const decomposed = 'Étoffe du Sud'.normalize('NFD');
    const id = await create(as(a), key, decomposed);
    await db.asAdmin((q) => q('UPDATE customers SET active = false WHERE company_id = $1 AND id = $2', [a.companyId, id]));
    await expect(create(as(a), randomUUID(), 'Étoffe du Sud')).rejects.toThrow('duplicate_partner');
    expect(await create(as(a), key, decomposed)).toBe(id);
  });
});

describe('never two customers from one approval (kept from 1540)', () => {
  it('the same event id answers the same customer, with one waiting check', async () => {
    const actor = as(a);
    const key = randomUUID();
    const id = await create(actor, key, 'Riad Ouest');
    expect(await create(actor, key, 'Riad Ouest')).toBe(id);
    await db.asAdmin(async (q) => {
      expect(await q('SELECT id, created_by, legal_rev FROM customers WHERE company_id = $1 AND name = $2', [a.companyId, 'Riad Ouest']))
        .toEqual([{ id, created_by: actor.userId, legal_rev: 1 }]);
      expect(await q("SELECT subject_rev, status FROM text_checks WHERE company_id = $1 AND subject_type = 'customer' AND subject_id = $2", [a.companyId, id]))
        .toEqual([{ subject_rev: 1, status: 'waiting' }]);
    });
  });

  it('an event id is bound to its person, name, legal fields and photo', async () => {
    const actor = as(a);
    const key = randomUUID();
    const id = await create(actor, key, 'Matériaux Atlas');
    await expect(create(as(a, 'admin'), key, 'Matériaux Atlas')).rejects.toThrow('invalid_event');
    await expect(create(actor, key, 'Matériaux')).rejects.toThrow('invalid_event');
    await expect(create(actor, key, 'Matériaux Atlas', { city: 'Safi' })).rejects.toThrow('invalid_event');
    await expect(create(actor, key, 'Matériaux Atlas', {}, 'test/other.jpg')).rejects.toThrow('invalid_event');
    expect(await create(actor, key, 'Matériaux Atlas')).toBe(id);
  });

  it('a new name with an ICE already used is refused too', async () => {
    const ice = '001000000000098';
    await create(as(a), randomUUID(), 'Menuiserie Najd', { ice });
    await expect(create(as(a), randomUUID(), 'Najd', { ice })).rejects.toThrow('duplicate_partner');
  });

  it('replay and names stay inside one company', async () => {
    const key = randomUUID();
    const first = await create(as(a), key, 'Comptoir du Nord');
    const second = await create(as(b), key, 'Comptoir du Nord');
    expect(second).not.toBe(first);
    expect(await create(as(a), key, 'Comptoir du Nord')).toBe(first);
  });

  it('the web form and the imports (no event id) may still create a namesake; Mosaid IA may not', async () => {
    const first = await create(as(a), null, 'Café Vert');
    expect(await create(as(a), null, 'Café Vert')).not.toBe(first);
    await expect(create(as(a), randomUUID(), 'Café Vert')).rejects.toThrow('duplicate_partner');
  });

  it('partners.edit is asked before anything else, replay included', async () => {
    const key = randomUUID();
    await create(as(a), key, 'Papeterie Rif');
    const worker = as(a, 'worker');
    await expect(create(worker, key, 'Papeterie Rif')).rejects.toThrow('forbidden_role');
    await expect(create(worker, randomUUID(), 'Nouveau')).rejects.toThrow('forbidden_role');
    await expect(create(worker, null, 'Ancien')).rejects.toThrow('forbidden_role');
  });

  // PGlite has one connection: only a real Postgres can run two approvals at the same moment (as the *.concurrent tests).
  it.skipIf(!process.env.TEST_DATABASE_URL)('six approvals of the same name at the same moment: one customer, five refusals', async () => {
    const conns = await Promise.all(Array.from({ length: 6 }, () => openPg(db.url as string)));
    try {
      const answers = await Promise.all(conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_user');
        await c.query("SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)", [a.userIds.office, a.companyId]);
        try {
          await c.query(CREATE, [randomUUID(), 'Omar Alami', 'placeholder:web', '{}']);
          await c.exec('COMMIT');
          return 'created';
        } catch (e) {
          await c.exec('ROLLBACK');
          return (e as Error).message;
        }
      }));
      expect(answers.sort()).toEqual(['created', ...Array.from({ length: 5 }, () => 'duplicate_partner')]);
      expect(await names(a, 'Omar Alami')).toHaveLength(1);
    } finally {
      await Promise.all(conns.map((c) => c.close()));
    }
  });
});
