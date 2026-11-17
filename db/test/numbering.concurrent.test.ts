// Real concurrency check for gap-free numbering. PGlite has one connection, so this runs only
// against a real Postgres 16 (Docker) — it MUST pass once before the pilot.
//
// Needs: `npm i -D pg` inside db/ (ask first) and a fresh, throw-away database. Run this file alone:
//   docker run --rm -d --name erp-pg -e POSTGRES_PASSWORD=dev -p 54329:5432 postgres:16
//   TEST_DATABASE_URL=postgres://postgres:dev@localhost:54329/postgres npx vitest run test/numbering.concurrent.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const CALLERS = 20;

describe.skipIf(!url)('app.next_document_number under 20 parallel callers (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier concurrence');
    for (let i = 0; i < CALLERS; i++) conns.push(await openPg(url as string));
  });

  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('20 transactions get exactly 1..20', async () => {
    // Every caller opens its transaction first, then all call at once and hold the lock until commit.
    await Promise.all(conns.map((c) => c.exec('BEGIN')));
    const results = await Promise.all(
      conns.map(async (c) => {
        const rows = await c.query<{ n: number }>(`SELECT app.next_document_number($1, 'production_run', 2030) AS n`, [
          A.companyId,
        ]);
        await c.exec('COMMIT');
        return Number(rows[0]?.n);
      }),
    );
    expect([...results].sort((a, b) => a - b)).toEqual(Array.from({ length: CALLERS }, (_, i) => i + 1));
  });
});
