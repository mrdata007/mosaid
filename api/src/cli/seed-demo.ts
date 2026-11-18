// `npm run seed-demo` — an INVENTED demo company for the web app (Plan 4b S1): "Atelier Démo",
// 30 customers, 60 quotes spread over every state the database can reach (draft, sent, accepted,
// refused: 15 each).
// Run as the migration login (DATABASE_ADMIN_URL), never against a real company's database.
// Idempotent: it tops the demo company up to those counts and never adds a second one.
// Every write goes through the app.* functions AS THE OWNER (role app_user + context). 'expired' is
// not seeded: nothing in the database sets it yet (0028), and a sent quote is immutable (immutable_row),
// so faking it would mean bypassing a guard.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { createCompany, enrolLink } from './create-company.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const DEMO_NAME = 'Atelier Démo';
export const DEMO_CUSTOMERS = 30;
export const DEMO_QUOTES = 60;
const STATES = ['draft', 'sent', 'accepted', 'refused'] as const;
const PRODUCTS = [
  ['Table chêne 180', 450000],
  ['Chaise hêtre', 85000],
  ['Armoire 2 portes', 720000],
  ['Pose et montage', 30000],
  ['Étagère murale', 64000],
] as const;

async function asOwner<T>(db: Db, ctx: { userId: string; companyId: string }, fn: () => Promise<T>): Promise<T> {
  await db.exec('BEGIN');
  try {
    await db.exec('SET LOCAL ROLE app_user');
    await db.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [ctx.userId, ctx.companyId]);
    const out = await fn();
    await db.exec('COMMIT');
    return out;
  } catch (e) {
    await db.exec('ROLLBACK');
    throw e;
  }
}

const one = async (db: Db, sql: string, params: unknown[]): Promise<string> => {
  const r = await db.query<{ v: string }>(sql, params);
  return String(r[0]?.v);
};

/** A stable fake photo reference per index (the file does not exist; the app shows its empty picture). */
const photo = (n: number) => `file:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export interface DemoResult {
  companyId: string;
  ownerId: string;
  /** A fresh enrolment code only when the company was created now. */
  code: string | null;
  customers: number;
  quotes: number;
}

export async function seedDemo(db: Db): Promise<DemoResult> {
  let code: string | null = null;
  const found = await db.query<{ id: string }>('SELECT id::text AS id FROM companies WHERE name = $1 ORDER BY created_at LIMIT 1', [DEMO_NAME]);
  let companyId = found[0]?.id;
  if (!companyId) {
    const c = await createCompany(db, { name: DEMO_NAME, ownerName: 'Propriétaire Démo', ownerPhone: '+212600000001' });
    companyId = c.companyId;
    code = c.code;
  }
  const owner = await db.query<{ id: string }>(
    `SELECT m.user_id::text AS id FROM memberships m JOIN company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      WHERE m.company_id = $1 AND r.is_owner AND m.active ORDER BY m.created_at, m.user_id LIMIT 1`,
    [companyId],
  );
  const ctx = { userId: String(owner[0]?.id), companyId };

  await asOwner(db, ctx, async () => {
    await db.query('SELECT app.set_company_prices_include_vat(false)', []);
    await db.query(`SELECT app.set_vat_rate(2000, 'TVA 20 %')`, []);
  });

  const have = await db.query<{ id: string }>('SELECT id::text AS id FROM customers WHERE company_id = $1 ORDER BY created_at, name', [companyId]);
  const customers = have.map((r) => r.id);
  for (let i = customers.length; i < DEMO_CUSTOMERS; i++) {
    const n = i + 1;
    const id = await asOwner(db, ctx, () =>
      one(db, 'SELECT app.create_customer($1, $2, $3::jsonb)::text AS v', [
        `Client Démo ${String(n).padStart(2, '0')}`,
        photo(n),
        JSON.stringify({ legal_name: `Client Démo ${n} SARL`, ice: String(900000000000000 + n), city: 'Ville Démo', payment_terms_days: 30 }),
      ]),
    );
    customers.push(id);
  }

  const qCount = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM quotes WHERE company_id = $1', [companyId]);
  for (let i = Number(qCount[0]?.n ?? 0); i < DEMO_QUOTES; i++) {
    const state = STATES[i % STATES.length]!;
    const customer = customers[i % customers.length]!;
    const lines = Array.from({ length: 1 + (i % 3) }, (_, k) => {
      const [description, price] = PRODUCTS[(i + k) % PRODUCTS.length]!;
      return { description, qty: 1 + ((i + k) % 4), unit_price_centimes: price, vat_rate_bp: 2000 };
    });
    await asOwner(db, ctx, async () => {
      const q = await one(db, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [customer, JSON.stringify(lines)]);
      if (state === 'draft') return;
      await db.query('SELECT app.send_quote($1)', [q]);
      if (state === 'accepted') await db.query('SELECT app.accept_quote($1)', [q]);
      if (state === 'refused') await db.query('SELECT app.refuse_quote($1)', [q]);
    });
  }

  const counts = await db.query<{ c: number; q: number }>(
    'SELECT (SELECT count(*)::int FROM customers WHERE company_id = $1) AS c, (SELECT count(*)::int FROM quotes WHERE company_id = $1) AS q',
    [companyId],
  );
  return { companyId, ownerId: ctx.userId, code, customers: Number(counts[0]?.c), quotes: Number(counts[0]?.q) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const r = await seedDemo(db);
    console.log(`company ${r.companyId} (${DEMO_NAME}): ${r.customers} customers, ${r.quotes} quotes`);
    if (r.code) {
      console.log('owner enrolment (10 minutes, single use), phone QR:');
      console.log(`erp-enrol:${r.code}`);
      console.log('or, on a computer, open once:');
      console.log(enrolLink(r.code));
    }
  } finally {
    await db.close();
  }
}
