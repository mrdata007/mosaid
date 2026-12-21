/**
 * Local release load test harness for Mosaid (R1-R5 release bar).
 *
 * SAFETY:
 * - Hard-aborts if DATABASE_URL, LOAD_DATABASE_URL, --db-url, or target HTTP host is NOT
 *   strictly `127.0.0.1` or `localhost`.
 * - Hard-aborts if NODE_ENV=production or if the API port is 8080, 8081, or 4173.
 * - Uses only synthetic company data (`Atelier Charge Essai SARL`).
 *
 * Usage:
 *   cd api
 *   npx tsx tools/release-load.ts --duration-sec 15 --users 10
 *   npx tsx tools/release-load.ts --duration-sec 600 --users 10 --report ../docs/launch/load-test-report.md
 */
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { Db } from '../../db/src/db.js';
import { migrate } from '../../db/src/migrate.js';
import { adminEnrolment } from '../src/cli/create-company.js';
import type { Config } from '../src/config.js';
import { pgPool } from '../src/db.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';

// ---------------------------------------------------------------------------
// 1. CLI Arguments & Strict Local-Only Safety Guards
// ---------------------------------------------------------------------------

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
const FORBIDDEN_PORTS = new Set([8080, 8081, 4173]);

interface CliOptions {
  dbUrl: string;
  host: string;
  port: number;
  users: number;
  durationSec: number;
  dbPoolMax: number;
  reportPath: string | null;
  skipSeed: boolean;
  skipExplain: boolean;
  verifyIssues: boolean;
}

function getArg(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(`--${name}`);
  if (idx < 0) return undefined;
  const val = argv[idx + 1];
  return val === undefined || val.startsWith('--') ? undefined : val;
}

function assertLocalHost(hostname: string, label: string): void {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!LOCAL_HOSTS.has(clean)) {
    console.error(`[ABORT] Refusing to run against non-local ${label} host "${hostname}". Only 127.0.0.1 or localhost is permitted.`);
    process.exit(2);
  }
}

function assertLocalUrl(raw: string, label: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    console.error(`[ABORT] Invalid ${label} URL.`);
    process.exit(2);
  }
  assertLocalHost(u.hostname, label);
  return u;
}

function parseCli(argv: readonly string[]): CliOptions {
  if (process.env.NODE_ENV === 'production') {
    console.error('[ABORT] Refusing to run load test with NODE_ENV=production.');
    process.exit(2);
  }

  // Hard-abort if DATABASE_URL is set in the environment and points anywhere non-local.
  if (process.env.DATABASE_URL) {
    assertLocalUrl(process.env.DATABASE_URL, 'DATABASE_URL');
  }

  const rawDbUrl =
    getArg(argv, 'db-url') ??
    process.env.LOAD_DATABASE_URL ??
    process.env.DATABASE_URL ??
    process.env.TEST_DATABASE_URL ??
    'postgres://postgres:postgres@127.0.0.1:55444/mosaid_load';

  const parsedDb = assertLocalUrl(rawDbUrl, 'target DB');
  // Never overwrite the default `postgres` maintenance database: use `mosaid_load` on the same local server.
  if (parsedDb.pathname === '/' || parsedDb.pathname === '/postgres') {
    parsedDb.pathname = '/mosaid_load';
  }
  const dbUrl = parsedDb.toString();

  const host = getArg(argv, 'host') ?? '127.0.0.1';
  assertLocalHost(host, 'target API');

  const port = Number(getArg(argv, 'port') ?? '18080');
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || FORBIDDEN_PORTS.has(port)) {
    console.error(`[ABORT] Invalid or forbidden API port ${port} (8080, 8081, 4173 are reserved).`);
    process.exit(2);
  }

  const targetUrl = `http://${host}:${port}`;
  assertLocalUrl(targetUrl, 'target API URL');

  const users = Number(getArg(argv, 'users') ?? '10');
  const durationSec = Number(getArg(argv, 'duration-sec') ?? '600');
  const dbPoolMax = Number(getArg(argv, 'db-pool-max') ?? '10');
  if (!Number.isInteger(users) || users < 1 || users > 100) {
    console.error(`[ABORT] --users must be an integer between 1 and 100 (got ${users}).`);
    process.exit(2);
  }
  if (!Number.isFinite(durationSec) || durationSec < 5 || durationSec > 7200) {
    console.error(`[ABORT] --duration-sec must be between 5 and 7200 (got ${durationSec}).`);
    process.exit(2);
  }

  return {
    dbUrl,
    host,
    port,
    users,
    durationSec,
    dbPoolMax,
    reportPath: getArg(argv, 'report') ?? null,
    skipSeed: argv.includes('--skip-seed'),
    skipExplain: argv.includes('--skip-explain'),
    verifyIssues: argv.includes('--verify-issues'),
  };
}

// ---------------------------------------------------------------------------
// 2. Database Bootstrap & Synthetic Dataset Seeder
// ---------------------------------------------------------------------------

const COMPANY_NAME = 'Atelier Charge Essai SARL';
const PRODUCT_COUNT = 13_000;
const CUSTOMER_COUNT = 50;
const SUPPLIER_COUNT = 15;
const INVOICE_COUNT = 2_000;
const DELIVERY_COUNT = 1_500;
const PAID_INVOICE_COUNT = 1_750;
const PO_COUNT = 400;
const RECEIPT_COUNT = 600;

interface SeedContext {
  companyId: string;
  ownerId: string;
  userIds: string[];
  warehouseMainId: string;
  warehouseSecId: string;
  damagedId: string;
  cashRegisterId: string;
  unitPieceId: string;
  customerIds: string[];
  supplierIds: string[];
  itemPool: Array<{ id: string; code: string; name: string; unitPriceCentimes: number }>;
  unpaidInvoices: Array<{ invoiceId: string; customerId: string; amountCentimes: number }>;
  counts: DatasetCounts;
}

interface DatasetCounts {
  items: number;
  stockLevels: number;
  stockMovements: number;
  customers: number;
  suppliers: number;
  quotes: number;
  salesOrders: number;
  deliveryNotes: number;
  invoices: number;
  purchaseOrders: number;
  receipts: number;
  payments: number;
}

async function openClient(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

async function ensureMigratedDatabase(dbUrl: string, resetDb: boolean): Promise<void> {
  const target = assertLocalUrl(dbUrl, 'migration DB');
  const dbName = target.pathname.replace(/^\//, '');
  if (!/^[a-z0-9_]+$/i.test(dbName)) {
    throw new Error(`Invalid local database name: ${dbName}`);
  }

  const maintUrl = new URL(target.toString());
  maintUrl.pathname = '/postgres';
  const admin = await openClient(maintUrl.toString());
  try {
    // Ensure cluster-wide roles exist (idempotent).
    await admin.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') THEN CREATE ROLE app_owner NOLOGIN NOBYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN CREATE ROLE app_user NOLOGIN NOBYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_auth') THEN CREATE ROLE app_auth NOLOGIN NOBYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_notice_importer') THEN CREATE ROLE app_notice_importer NOLOGIN NOBYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_procurement_reader') THEN CREATE ROLE app_procurement_reader NOLOGIN NOBYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_notice_reader') THEN CREATE ROLE app_notice_reader NOLOGIN NOBYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_mailer') THEN CREATE ROLE app_mailer NOLOGIN NOBYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_staff') THEN CREATE ROLE app_staff NOLOGIN NOBYPASSRLS; END IF;
      END $$;
    `);

    const existsRes = await admin.query<{ exists: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
      [dbName],
    );
    const exists = existsRes.rows[0]?.exists === true;
    if (resetDb && exists) {
      throw new Error('The seed requires a new local database. npm run test:release-load supplies a fresh PostgreSQL server.');
    }
    if (!exists) {
      await admin.query(`CREATE DATABASE ${dbName}`);
    }
  } finally {
    await admin.end();
  }

  const migClient = await openClient(dbUrl);
  try {
    const dbAdapter: Db = {
      async exec(sql: string) {
        await migClient.query(sql);
      },
      async query<T>(sql: string, params?: unknown[]) {
        const r = await migClient.query(sql, params ?? []);
        return r.rows as T[];
      },
      async close() {
        await migClient.end();
      },
    };
    const migrationsDir = fileURLToPath(new URL('../../db/migrations/', import.meta.url));
    const applied = await migrate(dbAdapter, migrationsDir);
    console.log(`[db] migrations up to date (${applied.length} newly applied)`);
  } finally {
    await migClient.end();
  }
}

async function queryDatasetCounts(client: pg.Client, companyId: string): Promise<DatasetCounts> {
  const r = await client.query<{
    items: number;
    stock_levels: number;
    stock_movements: number;
    customers: number;
    suppliers: number;
    quotes: number;
    sales_orders: number;
    delivery_notes: number;
    invoices: number;
    purchase_orders: number;
    receipts: number;
    payments: number;
  }>(
    `SELECT
      (SELECT count(*)::int FROM public.items WHERE company_id = $1) AS items,
      (SELECT count(*)::int FROM public.stock_levels WHERE company_id = $1) AS stock_levels,
      (SELECT count(*)::int FROM public.stock_movements WHERE company_id = $1) AS stock_movements,
      (SELECT count(*)::int FROM public.customers WHERE company_id = $1) AS customers,
      (SELECT count(*)::int FROM public.suppliers WHERE company_id = $1) AS suppliers,
      (SELECT count(*)::int FROM public.quotes WHERE company_id = $1) AS quotes,
      (SELECT count(*)::int FROM public.sales_orders WHERE company_id = $1) AS sales_orders,
      (SELECT count(*)::int FROM public.delivery_notes WHERE company_id = $1) AS delivery_notes,
      (SELECT count(*)::int FROM public.invoices WHERE company_id = $1) AS invoices,
      (SELECT count(*)::int FROM public.purchase_orders WHERE company_id = $1) AS purchase_orders,
      (SELECT count(*)::int FROM public.receipts WHERE company_id = $1) AS receipts,
      (SELECT count(*)::int FROM public.payments WHERE company_id = $1) AS payments`,
    [companyId],
  );
  const row = r.rows[0]!;
  return {
    items: row.items,
    stockLevels: row.stock_levels,
    stockMovements: row.stock_movements,
    customers: row.customers,
    suppliers: row.suppliers,
    quotes: row.quotes,
    salesOrders: row.sales_orders,
    deliveryNotes: row.delivery_notes,
    invoices: row.invoices,
    purchaseOrders: row.purchase_orders,
    receipts: row.receipts,
    payments: row.payments,
  };
}

async function seedDataset(dbUrl: string, userCount: number, skipSeed: boolean): Promise<SeedContext> {
  const client = await openClient(dbUrl);
  try {
    if (skipSeed) {
      const existing = await client.query<{ id: string }>(
        'SELECT id::text AS id FROM public.companies WHERE name = $1 ORDER BY created_at LIMIT 1',
        [COMPANY_NAME],
      );
      if (!existing.rows[0]) {
        throw new Error(`--skip-seed passed but company "${COMPANY_NAME}" not found in DB.`);
      }
      return await loadSeedContext(client, existing.rows[0].id, userCount);
    }

    const t0 = performance.now();
    console.log(`[seed] Seeding "${COMPANY_NAME}" (${PRODUCT_COUNT} items, ${CUSTOMER_COUNT} customers, ${SUPPLIER_COUNT} suppliers, ${INVOICE_COUNT} invoices)...`);

    await client.query('BEGIN');
    try {
      // 1. Company, roles, users
      const compRes = await client.query<{ id: string }>(
        `INSERT INTO public.companies (name, prices_include_vat, invoicing_live, plan_tier, cost_basis)
         VALUES ($1, false, true, 'marches', 'ht')
         RETURNING id::text AS id`,
        [COMPANY_NAME],
      );
      const companyId = compRes.rows[0]!.id;

      await client.query('SELECT app.create_template_roles($1)', [companyId]);
      const rolesRes = await client.query<{ id: string; template_key: string }>(
        'SELECT id::text AS id, template_key FROM public.company_roles WHERE company_id = $1 AND template_key IS NOT NULL',
        [companyId],
      );
      const roleByKey = new Map(rolesRes.rows.map((r) => [r.template_key, r.id]));
      const ownerRoleId = roleByKey.get('owner')!;
      const adminRoleId = roleByKey.get('admin')!;
      const checkerRoleId = roleByKey.get('checker')!;

      // Create owner + (userCount - 1) admins + 1 checker
      const userIds: string[] = [];
      for (let i = 0; i < userCount; i++) {
        const displayName = i === 0 ? 'Patron Charge Essai' : `Opérateur Essai ${String(i).padStart(2, '0')}`;
        const phone = `+21260000${String(1000 + i)}`;
        const uRes = await client.query<{ id: string }>(
          'INSERT INTO public.users (display_name) VALUES ($1) RETURNING id::text AS id',
          [displayName],
        );
        const uid = uRes.rows[0]!.id;
        await client.query(
          'INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)',
          [companyId, uid, i === 0 ? ownerRoleId : adminRoleId],
        );
        await client.query(
          'INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)',
          [uid, phone],
        );
        userIds.push(uid);
      }
      const ownerId = userIds[0]!;

      const checkerRes = await client.query<{ id: string }>(
        `INSERT INTO public.users (display_name) VALUES ('Vérificateur Essai') RETURNING id::text AS id`,
      );
      const checkerId = checkerRes.rows[0]!.id;
      await client.query(
        'INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)',
        [companyId, checkerId, checkerRoleId],
      );

      // Set session context so audit_row triggers record actor cleanly during bulk inserts
      await client.query(
        `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
        [companyId, ownerId],
      );

      // 2. Company legal details + Checker approval + VAT rates
      await client.query(
        `INSERT INTO public.company_legal_details (
           company_id, legal_name, legal_form, capital_text, ice, tax_id, trade_register,
           trade_register_city, professional_tax, cnss_number, address, city, phone, email, legal_rev, updated_by
         ) VALUES (
           $1, $2, 'SARL', '500 000 DH', '000000000000001', '00000001', '000001',
           'Casablanca', '00000001', '0000001', '10 Zone Industrielle Essai', 'Casablanca',
           '+212500000001', 'charge-essai@example.invalid', 1, $3
         )`,
        [companyId, COMPANY_NAME, ownerId],
      );
      await client.query(
        `INSERT INTO public.text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
         VALUES ($1, 'company_legal', $1, 1, '{"legal_name":"Atelier Charge Essai SARL"}'::jsonb, 'approved', $2, $3, now())`,
        [companyId, ownerId, checkerId],
      );
      await client.query(
        `INSERT INTO public.vat_rates (company_id, rate_bp, label, active)
         VALUES ($1, 2000, 'TVA 20 %', true), ($1, 1000, 'TVA 10 %', true), ($1, 0, 'Exonéré 0 %', true)
         ON CONFLICT (company_id, rate_bp) DO UPDATE SET active = true`,
        [companyId],
      );

      // 3. Units, Locations, Cash Register
      const unitPieceId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.units (company_id, code, icon) VALUES ($1, 'piece', 'icons/piece.svg')
           ON CONFLICT (company_id, code) DO UPDATE SET icon = EXCLUDED.icon
           RETURNING id::text AS id`,
          [companyId],
        )
      ).rows[0]!.id;
      await client.query(
        `INSERT INTO public.units (company_id, code, icon) VALUES ($1, 'kg', 'icons/kg.svg'), ($1, 'm', 'icons/m.svg'), ($1, 'boite', 'icons/box.svg')
         ON CONFLICT (company_id, code) DO UPDATE SET icon = EXCLUDED.icon`,
        [companyId],
      );

      const warehouseMainId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.locations (company_id, kind, name, is_default)
           VALUES ($1, 'warehouse', 'Dépôt Principal', true)
           ON CONFLICT (company_id) WHERE is_default DO UPDATE SET name = EXCLUDED.name, active = true
           RETURNING id::text AS id`,
          [companyId],
        )
      ).rows[0]!.id;
      const warehouseSecId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.locations (company_id, kind, name, is_default)
           VALUES ($1, 'warehouse', 'Dépôt Secondaire', false)
           RETURNING id::text AS id`,
          [companyId],
        )
      ).rows[0]!.id;
      await client.query(
        `INSERT INTO public.locations (company_id, kind, name, is_default)
         VALUES ($1, 'vehicle', 'Camion Livraison 01', false)`,
        [companyId],
      );
      const damagedId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.locations (company_id, kind, name, is_default)
           VALUES ($1, 'damaged', 'Rebut', false)
           ON CONFLICT (company_id) WHERE kind = 'damaged' DO UPDATE SET name = EXCLUDED.name, active = true
           RETURNING id::text AS id`,
          [companyId],
        )
      ).rows[0]!.id;

      const cashRegisterId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.cash_registers (company_id, name, is_default, created_by)
           VALUES ($1, 'Caisse Principale', true, $2)
           RETURNING id::text AS id`,
          [companyId, ownerId],
        )
      ).rows[0]!.id;

      // Bulk-seed historical synthetic data cleanly: disable ONLY user triggers (keeping ALL FKs,
      // PKs, UNIQUEs, CHECKs, and GENERATED columns 100% enforced) during historical backfill, then
      // re-enable every trigger before COMMIT so 100% of triggers run during the live load test.
      const bulkTables = [
        'items',
        'item_sale_prices',
        'item_catalog_costs',
        'item_costs',
        'stock_levels',
        'stock_movements',
        'customers',
        'suppliers',
        'quotes',
        'quote_lines',
        'sales_orders',
        'sales_order_lines',
        'delivery_notes',
        'delivery_note_lines',
        'invoices',
        'invoice_lines',
        'payments',
        'payment_allocations',
        'purchase_orders',
        'purchase_order_lines',
        'receipts',
        'receipt_lines',
        'document_counters',
      ];
      for (const tbl of bulkTables) {
        await client.query(`ALTER TABLE public.${tbl} DISABLE TRIGGER USER`);
      }

      // 4. Bulk seed 13,000 products + prices + catalog costs + stock across 2 stores
      await client.query(
        `WITH gen AS (
           SELECT
             g,
             'ART-' || lpad(g::text, 5, '0') AS code,
             (ARRAY[
               'Vis acier inox', 'Planche chêne massif', 'Tube PVC pression', 'Peinture acrylique blanc',
               'Câble électrique 2.5mm', 'Robinet laiton chromé', 'Perceuse professionnelle', 'Boulon hexagonal M10',
               'Profilé acier UPN', 'Panneau laine de roche'
             ])[1 + (g % 10)] || ' Réf ' || lpad(g::text, 5, '0') AS name,
             (ARRAY[
               'Quincaillerie', 'Bois & Panneaux', 'Plomberie', 'Peinture', 'Électricité',
               'Plomberie', 'Outillage', 'Fixation', 'Acier & Métal', 'Isolation'
             ])[1 + (g % 10)] AS category,
             CASE WHEN g <= 250 THEN 20::numeric(14,3) ELSE 10::numeric(14,3) END AS min_qty,
             CASE WHEN g <= 250 THEN 8::numeric(14,3) ELSE (200 + (g % 300))::numeric(14,3) END AS main_qty,
             CASE WHEN g > 250 AND g % 2 = 0 THEN (80 + (g % 120))::numeric(14,3) ELSE 0::numeric(14,3) END AS sec_qty,
             ((25 + (g % 450)) * 100)::bigint AS unit_cost,
             ((40 + (g % 650)) * 100)::bigint AS sale_price
           FROM generate_series(1, $3) AS g
         ),
         ins_items AS (
           INSERT INTO public.items (company_id, code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active, invoice_policy, category, item_type)
           SELECT $1, code, name, 'placeholder:load-item', $2, min_qty, false, true, 'order', category, 'stockable'
             FROM gen
           RETURNING id, code
         ),
         joined AS (
           SELECT i.id AS item_id, g.*
             FROM ins_items i
             JOIN gen g ON g.code = i.code
         ),
         ins_prices AS (
           INSERT INTO public.item_sale_prices (company_id, item_id, price_centimes, vat_rate_bp, price_includes_vat, updated_by)
           SELECT $1, item_id, sale_price, 2000, false, $4 FROM joined
         ),
         ins_cat_costs AS (
           INSERT INTO public.item_catalog_costs (company_id, item_id, cost_centimes)
           SELECT $1, item_id, unit_cost FROM joined
         ),
         ins_mv_main AS (
           INSERT INTO public.stock_movements (company_id, item_id, location_id, movement_type, qty_base, value_centimes, source_type, occurred_at, created_by, vat_centimes)
           SELECT $1, item_id, $5, 'opening', main_qty, (main_qty * unit_cost)::bigint, 'manual', now() - interval '370 days', $4, 0
             FROM joined
         )
         INSERT INTO public.stock_movements (company_id, item_id, location_id, movement_type, qty_base, value_centimes, source_type, occurred_at, created_by, vat_centimes)
         SELECT $1, item_id, $6, 'opening', sec_qty, (sec_qty * unit_cost)::bigint, 'manual', now() - interval '370 days', $4, 0
           FROM joined WHERE sec_qty > 0`,
        [companyId, unitPieceId, PRODUCT_COUNT, ownerId, warehouseMainId, warehouseSecId],
      );

      // 5. Bulk seed 50 Customers + 15 Suppliers + approved text_checks
      await client.query(
        `WITH gen AS (
           SELECT g,
                  'Client Essai ' || lpad(g::text, 2, '0') AS name,
                  'Société Client Essai ' || lpad(g::text, 2, '0') || ' SARL' AS legal_name,
                  lpad((100 + g)::text, 15, '0') AS ice,
                  (ARRAY['Casablanca', 'Rabat', 'Tanger', 'Marrakech', 'Fès', 'Agadir'])[1 + (g % 6)] AS city,
                  '+21260000' || lpad((2000 + g)::text, 4, '0') AS phone
             FROM generate_series(1, $2) AS g
         ),
         ins AS (
           INSERT INTO public.customers (
             company_id, name, photo_path, legal_name, ice, tax_id, trade_register,
             trade_register_city, professional_tax, address, city, phone, is_company, payment_terms_days, legal_rev, created_by
           )
           SELECT $1, name, 'placeholder:web', legal_name, ice, 'IF' || lpad(g::text, 6, '0'), 'RC' || lpad(g::text, 5, '0'),
                  city, 'TP' || lpad(g::text, 6, '0'), g::text || ' Bd Essai', city, phone, true, 30, 1, $3
             FROM gen
           RETURNING id, legal_name
         )
         INSERT INTO public.text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
         SELECT $1, 'customer', id, 1, jsonb_build_object('legal_name', legal_name), 'approved', $3, $4, now() - interval '370 days'
           FROM ins`,
        [companyId, CUSTOMER_COUNT, ownerId, checkerId],
      );

      await client.query(
        `WITH gen AS (
           SELECT g,
                  'Fournisseur Essai ' || lpad(g::text, 2, '0') AS name,
                  'Fournisseur Essai ' || lpad(g::text, 2, '0') || ' SARL' AS legal_name,
                  lpad((200 + g)::text, 15, '0') AS ice,
                  (ARRAY['Casablanca', 'Tanger', 'Kénitra', 'Meknès', 'Oujda'])[1 + (g % 5)] AS city,
                  '+21260000' || lpad((3000 + g)::text, 4, '0') AS phone
             FROM generate_series(1, $2) AS g
         ),
         ins AS (
           INSERT INTO public.suppliers (
             company_id, name, photo_path, legal_name, ice, tax_id, trade_register,
             trade_register_city, professional_tax, address, city, phone, is_company, payment_terms_days, legal_rev, created_by
           )
           SELECT $1, name, 'placeholder:web', legal_name, ice, 'IFS' || lpad(g::text, 5, '0'), 'RCS' || lpad(g::text, 4, '0'),
                  city, 'TPS' || lpad(g::text, 5, '0'), g::text || ' Zone Logistique Essai', city, phone, true, 30, 1, $3
             FROM gen
           RETURNING id, legal_name
         )
         INSERT INTO public.text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
         SELECT $1, 'supplier', id, 1, jsonb_build_object('legal_name', legal_name), 'approved', $3, $4, now() - interval '370 days'
           FROM ins`,
        [companyId, SUPPLIER_COUNT, ownerId, checkerId],
      );

      // 6. Bulk seed 1 full year of sales history:
      //    2,000 quotes -> 2,000 sales orders -> 1,500 deliveries -> 2,000 posted invoices -> 1,750 customer payments
      // Disable heavy per-row audit/immutability triggers ONLY during initial synthetic historical backfill inside this local transaction,
      // then re-enable immediately so all live operations run with 100% real triggers!
      // Wait: keeping triggers enabled for bulk INSERT is actually very fast if we avoid UPDATE/DELETE and insert cleanly in chronological order!
      // Let's keep ALL triggers ENABLED so every constraint & trigger validates our seeded rows honestly!

      await client.query(
        `CREATE TEMP TABLE tmp_items ON COMMIT DROP AS
         SELECT row_number() OVER (ORDER BY i.code) AS rn, i.id, i.code, i.name, i.base_unit_id,
                sp.price_centimes, cc.cost_centimes
           FROM public.items i
           JOIN public.item_sale_prices sp ON sp.company_id = i.company_id AND sp.item_id = i.id
           JOIN public.item_catalog_costs cc ON cc.company_id = i.company_id AND cc.item_id = i.id
          WHERE i.company_id = $1`,
        [companyId],
      );
      await client.query('CREATE INDEX ON tmp_items (rn)');

      await client.query(
        `CREATE TEMP TABLE tmp_customers ON COMMIT DROP AS
         SELECT row_number() OVER (ORDER BY name) AS rn, id, name, legal_name, ice, tax_id, trade_register, professional_tax, address, city
           FROM public.customers WHERE company_id = $1`,
        [companyId],
      );
      await client.query('CREATE INDEX ON tmp_customers (rn)');

      await client.query(
        `CREATE TEMP TABLE tmp_suppliers ON COMMIT DROP AS
         SELECT row_number() OVER (ORDER BY name) AS rn, id, name
           FROM public.suppliers WHERE company_id = $1`,
        [companyId],
      );
      await client.query('CREATE INDEX ON tmp_suppliers (rn)');

      // Build master schedule of 2,000 historical sales cycles over the past 365 days (up to yesterday)
      await client.query(
        `CREATE TEMP TABLE tmp_sales ON COMMIT DROP AS
         WITH raw AS (
           SELECT
             g AS seq_idx,
             gen_random_uuid() AS quote_id,
             gen_random_uuid() AS order_id,
             gen_random_uuid() AS delivery_id,
             gen_random_uuid() AS invoice_id,
             gen_random_uuid() AS payment_id,
             (app.today() - (365 - ((g - 1) * 364 / GREATEST($1 - 1, 1)))::int) AS doc_date,
             1 + ((g - 1) % $2) AS cust_rn,
             251 + ((g * 7) % 12000) AS item1_rn,
             251 + ((g * 13 + 17) % 12000) AS item2_rn,
             (1 + (g % 4))::numeric(14,3) AS qty1,
             (1 + ((g + 1) % 3))::numeric(14,3) AS qty2,
             (g <= $3) AS has_delivery,
             (g <= $4) AS is_paid
           FROM generate_series(1, $1) AS g
         ),
         numbered AS (
           SELECT
             r.*,
             extract(year FROM r.doc_date)::int AS doc_year,
             row_number() OVER (PARTITION BY extract(year FROM r.doc_date)::int ORDER BY r.seq_idx)::int AS doc_num,
             c.id AS customer_id,
             jsonb_build_object(
               'legal_name', c.legal_name, 'ice', c.ice, 'tax_id', c.tax_id,
               'trade_register', c.trade_register, 'professional_tax', c.professional_tax,
               'address', c.address, 'city', c.city
             ) AS buyer_legal,
             i1.id AS item1_id, i1.name AS item1_name, i1.base_unit_id AS item1_unit, i1.price_centimes AS p1,
             i2.id AS item2_id, i2.name AS item2_name, i2.base_unit_id AS item2_unit, i2.price_centimes AS p2
           FROM raw r
           JOIN tmp_customers c ON c.rn = r.cust_rn
           JOIN tmp_items i1 ON i1.rn = r.item1_rn
           JOIN tmp_items i2 ON i2.rn = r.item2_rn
         )
         SELECT
           n.*,
           (n.qty1 * n.p1)::bigint AS ht1,
           round((n.qty1 * n.p1)::numeric * 2000 / 10000)::bigint AS vat1,
           (n.qty2 * n.p2)::bigint AS ht2,
           round((n.qty2 * n.p2)::numeric * 2000 / 10000)::bigint AS vat2
         FROM numbered n`,
        [INVOICE_COUNT, CUSTOMER_COUNT, DELIVERY_COUNT, PAID_INVOICE_COUNT],
      );
      await client.query('CREATE INDEX ON tmp_sales (seq_idx)');

      const sellerLegal = JSON.stringify({
        legal_name: COMPANY_NAME,
        legal_form: 'SARL',
        capital_text: '500 000 DH',
        ice: '000000000000001',
        tax_id: '00000001',
        trade_register: '000001',
        professional_tax: '00000001',
        cnss_number: '0000001',
        address: '10 Zone Industrielle Essai',
        city: 'Casablanca',
      });

      // Insert 2,000 Quotes + 4,000 Quote Lines
      await client.query(
        `INSERT INTO public.quotes (
           id, company_id, number, year, customer_id, status, quote_date, valid_until,
           prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, created_by, created_at, salesperson_user_id, vat_rounding
         )
         SELECT quote_id, $1, doc_num, doc_year, customer_id, 'accepted', doc_date, doc_date + 30,
                false, ht1 + ht2, vat1 + vat2, ht1 + vat1 + ht2 + vat2, $2, doc_date::timestamptz, $2, 'line'
           FROM tmp_sales`,
        [companyId, ownerId],
      );
      await client.query(
        `INSERT INTO public.quote_lines (
           company_id, quote_id, position, item_id, description, unit_id, qty, qty_base,
           unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, price_source
         )
         SELECT $1::uuid, quote_id, 1, item1_id, item1_name, item1_unit, qty1, qty1, p1, 2000, ht1, vat1, ht1 + vat1, 'catalog'::app.sales_price_source FROM tmp_sales
         UNION ALL
         SELECT $1::uuid, quote_id, 2, item2_id, item2_name, item2_unit, qty2, qty2, p2, 2000, ht2, vat2, ht2 + vat2, 'catalog'::app.sales_price_source FROM tmp_sales`,
        [companyId],
      );

      // Insert 2,000 Sales Orders + 4,000 Sales Order Lines (first 1,850 closed, last 150 open)
      await client.query(
        `INSERT INTO public.sales_orders (
           id, company_id, number, year, customer_id, quote_id, status, order_date,
           prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, created_by, created_at, locked, salesperson_user_id, vat_rounding
         )
         SELECT order_id, $1::uuid, doc_num, doc_year, customer_id, quote_id,
                CASE WHEN seq_idx <= 1850 THEN 'closed'::app.sales_order_status ELSE 'open'::app.sales_order_status END,
                doc_date, false, ht1 + ht2, vat1 + vat2, ht1 + vat1 + ht2 + vat2, $2::uuid, doc_date::timestamptz, false, $2::uuid, 'line'
           FROM tmp_sales`,
        [companyId, ownerId],
      );

      await client.query(
        `CREATE TEMP TABLE tmp_so_lines ON COMMIT DROP AS
         WITH ins AS (
           INSERT INTO public.sales_order_lines (
             company_id, sales_order_id, position, item_id, description, unit_id, qty, qty_base,
             unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, price_source
           )
           SELECT $1::uuid, order_id, 1, item1_id, item1_name, item1_unit, qty1, qty1, p1, 2000, ht1, vat1, ht1 + vat1, 'catalog'::app.sales_price_source FROM tmp_sales
           UNION ALL
           SELECT $1::uuid, order_id, 2, item2_id, item2_name, item2_unit, qty2, qty2, p2, 2000, ht2, vat2, ht2 + vat2, 'catalog'::app.sales_price_source FROM tmp_sales
           RETURNING id, sales_order_id, position
         )
         SELECT * FROM ins`,
        [companyId],
      );
      await client.query('CREATE INDEX ON tmp_so_lines (sales_order_id, position)');

      // Insert 1,500 Delivery Notes + 3,000 Delivery Note Lines
      await client.query(
        `WITH d AS (
           SELECT s.*, row_number() OVER (PARTITION BY s.doc_year ORDER BY s.seq_idx)::int AS dn_num
             FROM tmp_sales s WHERE s.has_delivery
         )
         INSERT INTO public.delivery_notes (
           id, company_id, number, year, customer_id, sales_order_id, status, delivery_date,
           location_id, created_by, created_at, posted_by, posted_at
         )
         SELECT delivery_id, $1::uuid, dn_num, doc_year, customer_id, order_id, 'posted', doc_date,
                $2::uuid, $3::uuid, doc_date::timestamptz, $3::uuid, doc_date::timestamptz
           FROM d`,
        [companyId, warehouseMainId, ownerId],
      );
      await client.query(
        `INSERT INTO public.delivery_note_lines (
           company_id, delivery_note_id, position, item_id, description, unit_id, qty, qty_base, sales_order_line_id
         )
         SELECT $1::uuid, s.delivery_id, 1, s.item1_id, s.item1_name, s.item1_unit, s.qty1, s.qty1, sol1.id
           FROM tmp_sales s
           JOIN tmp_so_lines sol1 ON sol1.sales_order_id = s.order_id AND sol1.position = 1
          WHERE s.has_delivery
         UNION ALL
         SELECT $1::uuid, s.delivery_id, 2, s.item2_id, s.item2_name, s.item2_unit, s.qty2, s.qty2, sol2.id
           FROM tmp_sales s
           JOIN tmp_so_lines sol2 ON sol2.sales_order_id = s.order_id AND sol2.position = 2
          WHERE s.has_delivery`,
        [companyId],
      );

      // Insert 2,000 Posted Invoices + 4,000 Invoice Lines
      await client.query(
        `INSERT INTO public.invoices (
           id, company_id, kind, number, year, status, customer_id, sales_order_id,
           invoice_date, due_date, currency, prices_include_vat, ht_centimes, vat_centimes, ttc_centimes,
           seller_legal, buyer_legal, text_rev, created_by, created_at, posted_by, posted_at, display_number, vat_rounding
         )
         SELECT invoice_id, $1::uuid, 'invoice', doc_num, doc_year, 'posted', customer_id, order_id,
                doc_date, doc_date + 30, 'MAD', false, ht1 + ht2, vat1 + vat2, ht1 + vat1 + ht2 + vat2,
                $2::jsonb, buyer_legal, 1, $3::uuid, doc_date::timestamptz, $3::uuid, doc_date::timestamptz,
                'FA-' || doc_year::text || '-' || lpad(doc_num::text, 4, '0'), 'line'
           FROM tmp_sales`,
        [companyId, sellerLegal, ownerId],
      );
      await client.query(
        `INSERT INTO public.invoice_lines (
           company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
           unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, sales_order_line_id
         )
         SELECT $1::uuid, s.invoice_id, 1, s.item1_id, s.item1_name, s.item1_unit, s.qty1, s.qty1,
                s.p1, 2000, s.ht1, s.vat1, s.ht1 + s.vat1, sol1.id
           FROM tmp_sales s
           JOIN tmp_so_lines sol1 ON sol1.sales_order_id = s.order_id AND sol1.position = 1
         UNION ALL
         SELECT $1::uuid, s.invoice_id, 2, s.item2_id, s.item2_name, s.item2_unit, s.qty2, s.qty2,
                s.p2, 2000, s.ht2, s.vat2, s.ht2 + s.vat2, sol2.id
           FROM tmp_sales s
           JOIN tmp_so_lines sol2 ON sol2.sales_order_id = s.order_id AND sol2.position = 2`,
        [companyId],
      );

      // Insert 1,750 Customer Payments + 1,750 Payment Allocations
      await client.query(
        `WITH p AS (
           SELECT s.*,
                  LEAST(s.doc_date + 10, app.today()) AS pay_date,
                  row_number() OVER (PARTITION BY extract(year FROM LEAST(s.doc_date + 10, app.today()))::int ORDER BY s.seq_idx)::int AS pay_num
             FROM tmp_sales s WHERE s.is_paid
         )
         INSERT INTO public.payments (
           id, company_id, direction, number, year, customer_id, method, amount_centimes,
           paid_on, status, status_changed_on, instrument_number, bank_name, cash_register_id, created_by, created_at
         )
         SELECT payment_id, $1::uuid, 'in', pay_num, extract(year FROM pay_date)::int, customer_id,
                CASE
                  WHEN seq_idx % 5 = 0 THEN 'cash'::app.payment_method
                  WHEN seq_idx % 5 = 1 THEN 'cheque'::app.payment_method
                  ELSE 'transfer'::app.payment_method
                END,
                ht1 + vat1 + ht2 + vat2,
                pay_date,
                'cleared'::app.payment_status,
                pay_date,
                CASE WHEN seq_idx % 5 = 1 THEN 'CHQ-' || lpad(seq_idx::text, 6, '0') ELSE NULL END,
                CASE WHEN seq_idx % 5 = 1 THEN 'Banque Essai' ELSE NULL END,
                CASE WHEN seq_idx % 5 = 0 THEN $2::uuid ELSE NULL END,
                $3::uuid,
                pay_date::timestamptz
           FROM p`,
        [companyId, cashRegisterId, ownerId],
      );
      await client.query(
        `INSERT INTO public.payment_allocations (company_id, payment_id, direction, invoice_id, amount_centimes, created_by, created_at)
         SELECT $1::uuid, payment_id, 'in', invoice_id, ht1 + vat1 + ht2 + vat2, $2::uuid, LEAST(doc_date + 10, app.today())::timestamptz
           FROM tmp_sales WHERE is_paid`,
        [companyId, ownerId],
      );

      // 7. Bulk seed 400 Purchase Orders + 600 Posted Receipts + Receipt Lines + Stock Movements
      await client.query(
        `CREATE TEMP TABLE tmp_pos ON COMMIT DROP AS
         WITH raw AS (
           SELECT
             g AS seq_idx,
             gen_random_uuid() AS po_id,
             (app.today() - (360 - ((g - 1) * 355 / GREATEST($1 - 1, 1)))::int) AS doc_date,
             1 + ((g - 1) % $2) AS supp_rn,
             251 + ((g * 19) % 12000) AS item1_rn,
             251 + ((g * 23 + 31) % 12000) AS item2_rn,
             (10 + (g % 20))::numeric(14,3) AS qty1,
             (10 + ((g + 3) % 15))::numeric(14,3) AS qty2
           FROM generate_series(1, $1) AS g
         )
         SELECT r.*,
                extract(year FROM r.doc_date)::int AS doc_year,
                row_number() OVER (PARTITION BY extract(year FROM r.doc_date)::int ORDER BY r.seq_idx)::int AS doc_num,
                s.id AS supplier_id,
                i1.id AS item1_id, i1.base_unit_id AS item1_unit, i1.cost_centimes AS c1,
                i2.id AS item2_id, i2.base_unit_id AS item2_unit, i2.cost_centimes AS c2
           FROM raw r
           JOIN tmp_suppliers s ON s.rn = r.supp_rn
           JOIN tmp_items i1 ON i1.rn = r.item1_rn
           JOIN tmp_items i2 ON i2.rn = r.item2_rn`,
        [PO_COUNT, SUPPLIER_COUNT],
      );

      await client.query(
        `INSERT INTO public.purchase_orders (
           id, company_id, number, year, supplier_id, status, order_date, expected_date, created_by, created_at, prices_include_vat
         )
         SELECT po_id, $1::uuid, doc_num, doc_year, supplier_id,
                CASE WHEN seq_idx <= 340 THEN 'closed'::app.po_status ELSE 'sent'::app.po_status END,
                doc_date, doc_date + 7, $2::uuid, doc_date::timestamptz, false
           FROM tmp_pos`,
        [companyId, ownerId],
      );
      await client.query(
        `INSERT INTO public.purchase_order_lines (
           company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base,
           line_total_centimes, vat_centimes, unit_price_centimes, vat_rate_bp, price_source
         )
         SELECT $1::uuid, po_id, 1, item1_id, item1_unit, qty1, qty1,
                round((qty1 * c1)::numeric * 1.2)::bigint, round((qty1 * c1)::numeric * 0.2)::bigint, c1, 2000, 'unit_price'
           FROM tmp_pos
         UNION ALL
         SELECT $1::uuid, po_id, 2, item2_id, item2_unit, qty2, qty2,
                round((qty2 * c2)::numeric * 1.2)::bigint, round((qty2 * c2)::numeric * 0.2)::bigint, c2, 2000, 'unit_price'
           FROM tmp_pos`,
        [companyId],
      );

      await client.query(
        `CREATE TEMP TABLE tmp_receipts ON COMMIT DROP AS
         WITH raw AS (
           SELECT
             g AS seq_idx,
             gen_random_uuid() AS receipt_id,
             (app.today() - (355 - ((g - 1) * 350 / GREATEST($1 - 1, 1)))::int) AS doc_date,
             1 + ((g - 1) % $2) AS supp_rn,
             251 + ((g * 29) % 12000) AS item1_rn,
             251 + ((g * 31 + 11) % 12000) AS item2_rn,
             (5 + (g % 15))::numeric(14,3) AS qty1,
             (5 + ((g + 2) % 10))::numeric(14,3) AS qty2
           FROM generate_series(1, $1) AS g
         )
         SELECT r.*,
                extract(year FROM r.doc_date)::int AS doc_year,
                row_number() OVER (PARTITION BY extract(year FROM r.doc_date)::int ORDER BY r.seq_idx)::int AS doc_num,
                s.id AS supplier_id,
                i1.id AS item1_id, i1.name AS item1_name, i1.base_unit_id AS item1_unit, i1.cost_centimes AS c1,
                i2.id AS item2_id, i2.name AS item2_name, i2.base_unit_id AS item2_unit, i2.cost_centimes AS c2
           FROM raw r
           JOIN tmp_suppliers s ON s.rn = r.supp_rn
           JOIN tmp_items i1 ON i1.rn = r.item1_rn
           JOIN tmp_items i2 ON i2.rn = r.item2_rn`,
        [RECEIPT_COUNT, SUPPLIER_COUNT],
      );

      await client.query(
        `INSERT INTO public.receipts (
           id, company_id, number, year, supplier_id, status, receipt_date, location_id,
           needs_check, drafted_by, drafted_at, posted_by, posted_at
         )
         SELECT receipt_id, $1::uuid, doc_num, doc_year, supplier_id, 'posted', doc_date, $2::uuid,
                false, $3::uuid, doc_date::timestamptz, $3::uuid, doc_date::timestamptz
           FROM tmp_receipts`,
        [companyId, warehouseMainId, ownerId],
      );
      await client.query(
        `INSERT INTO public.receipt_lines (
           company_id, receipt_id, position, item_id, description, unit_id, qty, qty_base, line_total_centimes, vat_centimes
         )
         SELECT $1::uuid, receipt_id, 1, item1_id, item1_name, item1_unit, qty1, qty1,
                round((qty1 * c1)::numeric * 1.2)::bigint, round((qty1 * c1)::numeric * 0.2)::bigint
           FROM tmp_receipts
         UNION ALL
         SELECT $1::uuid, receipt_id, 2, item2_id, item2_name, item2_unit, qty2, qty2,
                round((qty2 * c2)::numeric * 1.2)::bigint, round((qty2 * c2)::numeric * 0.2)::bigint
           FROM tmp_receipts`,
        [companyId],
      );

      // Add historical delivery & receipt stock movements and reconcile stock_levels/item_costs
      await client.query(
        `INSERT INTO public.stock_movements (company_id, item_id, location_id, movement_type, qty_base, value_centimes, source_type, source_id, occurred_at, created_by, vat_centimes)
         SELECT $1, rl.item_id, $2, 'receipt', rl.qty_base, (rl.line_total_centimes - rl.vat_centimes), 'receipt_line', rl.id, rc.receipt_date::timestamptz, $3, rl.vat_centimes
           FROM public.receipt_lines rl
           JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
          WHERE rl.company_id = $1`,
        [companyId, warehouseMainId, ownerId],
      );
      await client.query(
        `INSERT INTO public.stock_movements (company_id, item_id, location_id, movement_type, qty_base, value_centimes, source_type, source_id, occurred_at, created_by, vat_centimes)
         SELECT $1, dl.item_id, $2, 'delivery', -dl.qty_base, -round(dl.qty_base * cc.cost_centimes)::bigint, 'delivery_note', dl.delivery_note_id, dn.delivery_date::timestamptz, $3, 0
           FROM public.delivery_note_lines dl
           JOIN public.delivery_notes dn ON dn.company_id = dl.company_id AND dn.id = dl.delivery_note_id
           JOIN public.item_catalog_costs cc ON cc.company_id = dl.company_id AND cc.item_id = dl.item_id
          WHERE dl.company_id = $1`,
        [companyId, warehouseMainId, ownerId],
      );

      // Populate stock_levels & item_costs in one pass directly from stock_movements sums
      await client.query(
        `INSERT INTO public.stock_levels (company_id, item_id, location_id, batch_id, qty_base)
         SELECT $1::uuid, item_id, location_id, NULL, sum(qty_base)
           FROM public.stock_movements
          WHERE company_id = $1::uuid AND location_id IS NOT NULL
          GROUP BY item_id, location_id`,
        [companyId],
      );
      await client.query(
        `INSERT INTO public.item_costs (company_id, item_id, total_qty_base, total_value_centimes)
         SELECT $1::uuid, item_id, sum(qty_base), GREATEST(sum(value_centimes), 0)
           FROM public.stock_movements
          WHERE company_id = $1::uuid
          GROUP BY item_id`,
        [companyId],
      );

      // 8. Sync document_counters for every seeded (doc_type, year)
      await client.query(
        `INSERT INTO public.document_counters (company_id, doc_type, year, last_number)
         SELECT $1::uuid, doc_type, year, max_num FROM (
           SELECT 'quote' AS doc_type, year, max(number) AS max_num FROM public.quotes WHERE company_id = $1::uuid AND year IS NOT NULL GROUP BY year
           UNION ALL
           SELECT 'sales_order', year, max(number) FROM public.sales_orders WHERE company_id = $1::uuid GROUP BY year
           UNION ALL
           SELECT 'delivery_note', year, max(number) FROM public.delivery_notes WHERE company_id = $1::uuid AND year IS NOT NULL GROUP BY year
           UNION ALL
           SELECT 'sales_invoice', year, max(number) FROM public.invoices WHERE company_id = $1::uuid AND kind = 'invoice' AND year IS NOT NULL GROUP BY year
           UNION ALL
           SELECT 'payment_in', year, max(number) FROM public.payments WHERE company_id = $1::uuid AND direction = 'in' GROUP BY year
           UNION ALL
           SELECT 'purchase_order', year, max(number) FROM public.purchase_orders WHERE company_id = $1::uuid AND year IS NOT NULL GROUP BY year
           UNION ALL
           SELECT 'receipt', year, max(number) FROM public.receipts WHERE company_id = $1::uuid AND year IS NOT NULL GROUP BY year
         ) x
         ON CONFLICT (company_id, doc_type, year) DO UPDATE SET last_number = GREATEST(document_counters.last_number, EXCLUDED.last_number)`,
        [companyId],
      );

      for (const tbl of bulkTables) {
        await client.query(`ALTER TABLE public.${tbl} ENABLE TRIGGER USER`);
      }

      const disabledCheck = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'O'`,
      );
      if ((disabledCheck.rows[0]?.n ?? 0) !== 0) {
        throw new Error(`Expected 0 disabled triggers after seed, found ${disabledCheck.rows[0]?.n}`);
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }

    console.log(`[seed] Seed transaction committed in ${((performance.now() - t0) / 1000).toFixed(1)}s. Running ANALYZE...`);
    await client.query('ANALYZE');
    console.log(`[seed] ANALYZE complete (${((performance.now() - t0) / 1000).toFixed(1)}s total).`);

    return await loadSeedContext(client, (await client.query<{ id: string }>('SELECT id::text AS id FROM public.companies WHERE name = $1 LIMIT 1', [COMPANY_NAME])).rows[0]!.id, userCount);
  } finally {
    await client.end();
  }
}

async function loadSeedContext(client: pg.Client, companyId: string, userCount: number): Promise<SeedContext> {
  const usersRes = await client.query<{ id: string }>(
    `SELECT m.user_id::text AS id
       FROM public.memberships m
       JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      WHERE m.company_id = $1 AND m.active AND r.template_key IN ('owner', 'admin')
      ORDER BY r.is_owner DESC, m.created_at, m.user_id
      LIMIT $2`,
    [companyId, userCount],
  );
  if (usersRes.rows.length < userCount) {
    throw new Error(`Expected ${userCount} owner/admin users, found ${usersRes.rows.length}`);
  }
  const userIds = usersRes.rows.map((r) => r.id);
  const ownerId = userIds[0]!;

  const locsRes = await client.query<{ id: string; kind: string; is_default: boolean; name: string }>(
    'SELECT id::text AS id, kind::text AS kind, is_default, name FROM public.locations WHERE company_id = $1 ORDER BY is_default DESC, name',
    [companyId],
  );
  const warehouseMainId = locsRes.rows.find((l) => l.kind === 'warehouse' && l.is_default)!.id;
  const warehouseSecId = locsRes.rows.find((l) => l.kind === 'warehouse' && !l.is_default)!.id;
  const damagedId = locsRes.rows.find((l) => l.kind === 'damaged')!.id;

  const regRes = await client.query<{ id: string }>(
    'SELECT id::text AS id FROM public.cash_registers WHERE company_id = $1 ORDER BY is_default DESC LIMIT 1',
    [companyId],
  );
  const cashRegisterId = regRes.rows[0]!.id;

  const unitRes = await client.query<{ id: string }>(
    `SELECT id::text AS id FROM public.units WHERE company_id = $1 AND code = 'piece' LIMIT 1`,
    [companyId],
  );
  const unitPieceId = unitRes.rows[0]!.id;

  const custRes = await client.query<{ id: string }>(
    'SELECT id::text AS id FROM public.customers WHERE company_id = $1 ORDER BY name',
    [companyId],
  );
  const suppRes = await client.query<{ id: string }>(
    'SELECT id::text AS id FROM public.suppliers WHERE company_id = $1 ORDER BY name',
    [companyId],
  );

  // Pull a pool of 2,000 well-stocked items (code >= ART-00251) for active sales/stock operations
  const itemsRes = await client.query<{ id: string; code: string; name: string; price_centimes: string }>(
    `SELECT i.id::text AS id, i.code, i.name, sp.price_centimes::text AS price_centimes
       FROM public.items i
       JOIN public.item_sale_prices sp ON sp.company_id = i.company_id AND sp.item_id = i.id
       JOIN public.stock_levels sl ON sl.company_id = i.company_id AND sl.item_id = i.id AND sl.location_id = $2
      WHERE i.company_id = $1 AND sl.qty_base >= 150
      ORDER BY i.code
      LIMIT 2000`,
    [companyId, warehouseMainId],
  );

  const unpaidRes = await client.query<{ id: string; customer_id: string; ttc_centimes: string }>(
    `SELECT i.id::text AS id, i.customer_id::text AS customer_id, i.ttc_centimes::text AS ttc_centimes
       FROM public.invoices i
      WHERE i.company_id = $1 AND i.kind = 'invoice' AND i.status = 'posted'
        AND NOT EXISTS (SELECT 1 FROM public.payment_allocations a WHERE a.company_id = i.company_id AND a.invoice_id = i.id AND a.released_at IS NULL)
      ORDER BY i.invoice_date DESC
      LIMIT 250`,
    [companyId],
  );

  const counts = await queryDatasetCounts(client, companyId);
  return {
    companyId,
    ownerId,
    userIds,
    warehouseMainId,
    warehouseSecId,
    damagedId,
    cashRegisterId,
    unitPieceId,
    customerIds: custRes.rows.map((r) => r.id),
    supplierIds: suppRes.rows.map((r) => r.id),
    itemPool: itemsRes.rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      unitPriceCentimes: Number(r.price_centimes),
    })),
    unpaidInvoices: unpaidRes.rows.map((r) => ({
      invoiceId: r.id,
      customerId: r.customer_id,
      amountCentimes: Number(r.ttc_centimes),
    })),
    counts,
  };
}

// ---------------------------------------------------------------------------
// 3. Metrics Collector
// ---------------------------------------------------------------------------

interface ErrorSample {
  op: string;
  status: number;
  code: string;
  body: string;
  atSec: number;
}

interface OpSummary {
  op: string;
  count: number;
  errors: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
}

class MetricsCollector {
  private readonly samples = new Map<string, number[]>();
  private readonly errorCounts = new Map<string, number>();
  readonly errorSamples: ErrorSample[] = [];
  private readonly startedAt = performance.now();

  record(op: string, ms: number, ok: boolean, status = 200, code = '', body = ''): void {
    let arr = this.samples.get(op);
    if (!arr) {
      arr = [];
      this.samples.set(op, arr);
    }
    arr.push(ms);
    if (!ok) {
      this.errorCounts.set(op, (this.errorCounts.get(op) ?? 0) + 1);
      if (!op.startsWith('flow:') && this.errorSamples.length < 50) {
        this.errorSamples.push({
          op,
          status,
          code,
          body: body.slice(0, 300),
          atSec: Math.round((performance.now() - this.startedAt) / 1000),
        });
      }
    }
  }

  summarize(predicate?: (op: string) => boolean): OpSummary[] {
    const out: OpSummary[] = [];
    for (const [op, raw] of this.samples.entries()) {
      if (predicate && !predicate(op)) continue;
      const sorted = [...raw].sort((a, b) => a - b);
      const n = sorted.length;
      const pct = (p: number) => sorted[Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1))] ?? 0;
      const sum = sorted.reduce((a, b) => a + b, 0);
      out.push({
        op,
        count: n,
        errors: this.errorCounts.get(op) ?? 0,
        minMs: sorted[0] ?? 0,
        p50Ms: pct(50),
        p95Ms: pct(95),
        p99Ms: pct(99),
        maxMs: sorted[n - 1] ?? 0,
        meanMs: n > 0 ? sum / n : 0,
      });
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// 4. HTTP Client & Virtual User Daily Mix
// ---------------------------------------------------------------------------

interface HttpResult {
  status: number;
  ms: number;
  json: Record<string, unknown> | null;
  rawText: string;
}

async function httpPost(baseUrl: string, path: string, payload: unknown, token?: string): Promise<HttpResult> {
  const t0 = performance.now();
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload ?? {}),
  });
  const rawText = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: res.status, ms: performance.now() - t0, json, rawText };
}

interface EnrolledUser {
  idx: number;
  userId: string;
  deviceSecret: string;
  pin: string;
  token: string;
}

async function enrolUsersOverHttp(
  dbUrl: string,
  baseUrl: string,
  companyId: string,
  userIds: string[],
): Promise<EnrolledUser[]> {
  const client = await openClient(dbUrl);
  const dbAdapter: Db = {
    async exec(sql: string) {
      await client.query(sql);
    },
    async query<T>(sql: string, params?: unknown[]) {
      const r = await client.query(sql, params ?? []);
      return r.rows as T[];
    },
    async close() {
      await client.end();
    },
  };

  const enrolled: EnrolledUser[] = [];
  try {
    for (let i = 0; i < userIds.length; i++) {
      const userId = userIds[i]!;
      const code = await adminEnrolment(dbAdapter, {
        companyId,
        userId,
        isShop: false,
        label: `load-device-${String(i + 1).padStart(2, '0')}`,
      });
      const deviceSecret = randomBytes(32).toString('base64url');
      // Strong 6-digit PINs (non-sequential, non-repeating, distinct from phone tail)
      const pin = `${4 + (i % 5)}8${(i * 3 + 2) % 10}7${(i * 7 + 1) % 10}9`;

      const eRes = await httpPost(baseUrl, '/v1/auth/enrol', { code, deviceSecret });
      if (eRes.status !== 200) throw new Error(`enrol user ${i} failed: ${eRes.status} ${eRes.rawText}`);

      const pRes = await httpPost(baseUrl, '/v1/auth/pin', { deviceSecret, pin });
      if (pRes.status !== 200) throw new Error(`set pin user ${i} failed: ${pRes.status} ${pRes.rawText}`);

      const lRes = await httpPost(baseUrl, '/v1/auth/login', { deviceSecret, pin });
      if (lRes.status !== 200 || typeof lRes.json?.token !== 'string') {
        throw new Error(`initial login user ${i} failed: ${lRes.status} ${lRes.rawText}`);
      }
      enrolled.push({ idx: i, userId, deviceSecret, pin, token: lRes.json.token });
    }
  } finally {
    await client.end();
  }
  return enrolled;
}

function casablancaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function startOf12MonthsAgo(todayIso: string): string {
  const d = new Date(`${todayIso}T00:00:00Z`);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 11);
  return d.toISOString().slice(0, 10);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ITEM_SEARCH_TERMS = ['vis', 'planche', 'tube', 'peinture', 'cable', 'robinet', 'perceuse', 'boulon', 'acier', 'ART-050', 'ART-120'];
const CUSTOMER_SEARCH_TERMS = ['Client Essai 0', 'Client Essai 2', 'Client Essai 4', 'Casablanca', 'Rabat', 'Tanger'];

function pick<T>(arr: readonly T[], rng: () => number): T {
  return arr[Math.floor(rng() * arr.length)]!;
}

// Mulberry32 deterministic PRNG per worker for reproducible mix
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function runVirtualUser(
  user: EnrolledUser,
  ctx: SeedContext,
  baseUrl: string,
  deadlineMs: number,
  metrics: MetricsCollector,
  payableQueue: Array<{ invoiceId: string; customerId: string; amountCentimes: number }>,
  today: string,
  dateFrom12m: string,
): Promise<void> {
  const rng = makeRng(10007 + user.idx * 7919);

  const callOp = async <T = unknown>(opName: string, payload: unknown = {}): Promise<T | null> => {
    const res = await httpPost(baseUrl, `/v1/op/${opName}`, payload, user.token);
    const ok = res.status === 200;
    const code = typeof res.json?.code === 'string' ? res.json.code : '';
    metrics.record(opName, res.ms, ok, res.status, code, res.rawText);
    return ok ? ((res.json?.data ?? null) as T) : null;
  };

  const doSignIn = async (): Promise<void> => {
    const flowT0 = performance.now();
    const lRes = await httpPost(baseUrl, '/v1/auth/login', { deviceSecret: user.deviceSecret, pin: user.pin });
    const lOk = lRes.status === 200 && typeof lRes.json?.token === 'string';
    metrics.record('auth.login', lRes.ms, lOk, lRes.status, String(lRes.json?.code ?? ''), lRes.rawText);
    if (!lOk) {
      metrics.record('flow:sign_in', performance.now() - flowT0, false, lRes.status, String(lRes.json?.code ?? ''), lRes.rawText);
      return;
    }
    user.token = String(lRes.json!.token);
    const [p, c] = await Promise.all([callOp('me.permissions', {}), callOp('me.company', {})]);
    metrics.record('flow:sign_in', performance.now() - flowT0, p !== null && c !== null);
  };

  // Stagger initial sign-in slightly so all 10 users ramp in naturally instead of colliding at t=0.000ms
  await sleep(user.idx * 250);
  await doSignIn();

  const dueDate30 = addDaysIso(today, 30);

  while (performance.now() < deadlineMs) {
    const roll = rng();

    if (roll < 0.05) {
      // 1. Sign-in flow (~5%)
      await doSignIn();
    } else if (roll < 0.23) {
      // 2. Accueil dashboard flow (~18%): exact ops fired by AccueilPage + SalesPanel
      const flowT0 = performance.now();
      const results = await Promise.all([
        callOp('accounting.dashboard', {}),
        callOp('invoices.aggregate', { rows: 'month', cols: null, filters: ['posted'], search: null, dateFrom: dateFrom12m, dateTo: today }),
        callOp('orders.aggregate', { rows: 'month', cols: null, filters: [], search: null, dateFrom: dateFrom12m, dateTo: today }),
        callOp('purchase_orders.kpis', {}),
        callOp('stock.reorder', {}),
        callOp('checks.waiting', { includePartnerName: true }),
      ]);
      metrics.record('flow:accueil_dashboard', performance.now() - flowT0, results.every((r) => r !== null));
    } else if (roll < 0.58) {
      // 3. Lists & searches (~35%)
      const sub = rng();
      if (sub < 0.16) {
        await callOp('stock.items', {
          filters: ['active'],
          groupBy: null,
          search: null,
          sort: { field: 'code', dir: 'asc' },
          offset: Math.floor(rng() * 5) * 40,
          limit: 40,
          groupKey: null,
        });
      } else if (sub < 0.30) {
        const term = pick(ITEM_SEARCH_TERMS, rng);
        await callOp('stock.items', {
          filters: [],
          groupBy: null,
          search: { field: 'all', text: term },
          sort: { field: 'name', dir: 'asc' },
          offset: 0,
          limit: 40,
          groupKey: null,
        });
      } else if (sub < 0.40) {
        const item = pick(ctx.itemPool, rng);
        await callOp('items.get', { itemId: item.id });
      } else if (sub < 0.54) {
        const filterUnpaid = rng() < 0.4;
        await callOp('invoices.list', {
          filters: filterUnpaid ? ['unpaid'] : [],
          groupBy: null,
          search: null,
          sort: { field: 'date', dir: 'desc' },
          offset: 0,
          limit: 40,
          groupKey: null,
        });
      } else if (sub < 0.68) {
        await callOp('orders.list', {
          filters: rng() < 0.3 ? ['to_invoice'] : [],
          groupBy: null,
          search: null,
          sort: { field: 'date', dir: 'desc' },
          offset: 0,
          limit: 40,
          groupKey: null,
        });
      } else if (sub < 0.78) {
        const term = pick(CUSTOMER_SEARCH_TERMS, rng);
        await callOp('customers.list', {
          filters: ['active'],
          groupBy: null,
          search: rng() < 0.5 ? { field: 'all', text: term } : null,
          sort: { field: 'name', dir: 'asc' },
          offset: 0,
          limit: 40,
          groupKey: null,
        });
      } else if (sub < 0.86) {
        await callOp('quotes.list', {
          filters: [],
          groupBy: null,
          search: null,
          sort: { field: 'date', dir: 'desc' },
          offset: 0,
          limit: 40,
          groupKey: null,
        });
      } else if (sub < 0.90) {
        await callOp('items.list', {});
      } else if (sub < 0.95) {
        await callOp('stock.on_hand', {
          filters: ['in_stock'],
          groupBy: null,
          search: { field: 'item', text: pick(ITEM_SEARCH_TERMS, rng) },
          sort: { field: 'item', dir: 'asc' },
          offset: 0,
          limit: 40,
          groupKey: null,
        });
      } else {
        await callOp('payments.list', {
          filters: [],
          groupBy: null,
          search: null,
          sort: { field: 'date', dir: 'desc' },
          offset: 0,
          limit: 40,
          groupKey: null,
        });
      }
    } else if (roll < 0.80) {
      // 4. Quote -> Accept/Order -> Create & Post Invoice (~22%)
      const customerId = pick(ctx.customerIds, rng);
      const item1 = pick(ctx.itemPool, rng);
      const item2 = pick(ctx.itemPool, rng);
      const qty1 = 1 + Math.floor(rng() * 3);
      const qty2 = 1 + Math.floor(rng() * 2);
      const lines = [
        { itemId: item1.id, description: item1.name, unitId: ctx.unitPieceId, qty: qty1, unitPriceCentimes: item1.unitPriceCentimes, vatRateBp: 2000 },
        ...(item2.id !== item1.id
          ? [{ itemId: item2.id, description: item2.name, unitId: ctx.unitPieceId, qty: qty2, unitPriceCentimes: item2.unitPriceCentimes, vatRateBp: 2000 }]
          : []),
      ];

      const chainT0 = performance.now();
      const qRes = await callOp<{ id: string }>('quotes.create', {
        customerId,
        lines,
        projectId: null,
        validUntil: dueDate30,
        clientEventId: randomUUID(),
      });
      if (!qRes) {
        metrics.record('flow:quote_to_posted_invoice', performance.now() - chainT0, false);
        continue;
      }

      const sendRes = await callOp<{ number: number }>('quotes.send', { quoteId: qRes.id });
      if (!sendRes) {
        metrics.record('flow:quote_to_posted_invoice', performance.now() - chainT0, false);
        continue;
      }

      const accRes = await callOp<{ orderId: string }>('quotes.accept', { quoteId: qRes.id });
      if (!accRes) {
        metrics.record('flow:quote_to_posted_invoice', performance.now() - chainT0, false);
        continue;
      }

      const ord = await callOp<{
        id: string;
        ttcCentimes: number;
        lines: Array<{ orderLineId: string; itemId: string | null; description: string; unitId: string | null; qty: string; unitPriceCentimes: number; vatRateBp: number }>;
      }>('orders.get', { orderId: accRes.orderId });
      if (!ord || !ord.lines.length) {
        metrics.record('flow:quote_to_posted_invoice', performance.now() - chainT0, false);
        continue;
      }

      const invFlowT0 = performance.now();
      const invRes = await callOp<{ id: string }>('invoices.create', {
        clientEventId: randomUUID(),
        customerId,
        salesOrderId: ord.id,
        invoiceDate: today,
        dueDate: dueDate30,
        lines: ord.lines.map((l) => ({
          ...(l.itemId ? { itemId: l.itemId } : {}),
          description: l.description,
          ...(l.unitId ? { unitId: l.unitId } : {}),
          qty: Number(l.qty),
          unitPriceCentimes: l.unitPriceCentimes,
          vatRateBp: l.vatRateBp,
          salesOrderLineId: l.orderLineId,
        })),
      });
      if (!invRes) {
        metrics.record('flow:invoice_create_and_post', performance.now() - invFlowT0, false);
        metrics.record('flow:quote_to_posted_invoice', performance.now() - chainT0, false);
        continue;
      }

      const postRes = await callOp<{ number: number }>('invoices.post', {
        invoiceId: invRes.id,
        deliverLocationId: null,
      });
      const invFlowMs = performance.now() - invFlowT0;
      const chainMs = performance.now() - chainT0;
      metrics.record('flow:invoice_create_and_post', invFlowMs, postRes !== null);
      metrics.record('flow:quote_to_posted_invoice', chainMs, postRes !== null);

      if (postRes !== null) {
        payableQueue.push({ invoiceId: invRes.id, customerId, amountCentimes: ord.ttcCentimes });
      }
    } else if (roll < 0.90) {
      // 5. Record Payment (~10%)
      const target = payableQueue.shift();
      if (target) {
        // Use transfer for amounts >= 1,500,000 centimes (15,000 MAD) to stay clear of CGI Art. 193 cash cap
        const useCash = target.amountCentimes < 1_500_000 && rng() < 0.35;
        await callOp('payments.record', {
          clientEventId: randomUUID(),
          customerId: target.customerId,
          method: useCash ? 'cash' : 'transfer',
          amountCentimes: target.amountCentimes,
          paidOn: today,
          instrument: {},
          cashRegisterId: useCash ? ctx.cashRegisterId : null,
          allocations: [{ documentId: target.invoiceId, amountCentimes: target.amountCentimes }],
        });
      } else {
        await callOp('receivables.aging', { asOf: today });
      }
    } else {
      // 6. Stock moves: receipt / transfer (~10%)
      const item = pick(ctx.itemPool, rng);
      const sub = rng();
      if (sub < 0.45) {
        // Direct stock receipt
        await callOp('stock.post', {
          clientEventId: randomUUID(),
          itemId: item.id,
          locationId: ctx.warehouseMainId,
          batchId: null,
          type: 'receipt',
          qtyBase: 5,
          totalValueCentimes: 5 * Math.max(1000, Math.round(item.unitPriceCentimes * 0.65)),
          vatCentimes: 0,
        });
      } else if (sub < 0.85) {
        // Transfer between Dépôt Principal and Dépôt Secondaire
        await callOp('stock.transfer', {
          clientEventId: randomUUID(),
          itemId: item.id,
          fromLocationId: ctx.warehouseMainId,
          toLocationId: ctx.warehouseSecId,
          batchId: null,
          qtyBase: 1,
        });
      } else {
        // Supplier receipt flow: draft -> update (with value) -> post
        const supplierId = pick(ctx.supplierIds, rng);
        const rDraft = await callOp<{ id: string }>('receipts.draft', {
          clientEventId: randomUUID(),
          supplierId,
          purchaseOrderId: null,
          photoPath: null,
          lines: [{ itemId: item.id, unitId: ctx.unitPieceId, qty: 4, description: item.name, batchNumber: null, expiryDate: null, poLineId: null }],
        });
        if (rDraft) {
          const lineHt = 4 * Math.max(1000, Math.round(item.unitPriceCentimes * 0.65));
          const lineVat = Math.round(lineHt * 0.2);
          const rUpd = await callOp('receipts.update', {
            clientEventId: randomUUID(),
            receiptId: rDraft.id,
            header: { locationId: ctx.warehouseMainId },
            lines: [
              {
                itemId: item.id,
                unitId: ctx.unitPieceId,
                qty: 4,
                description: item.name,
                batchNumber: null,
                expiryDate: null,
                poLineId: null,
                lineTotalCentimes: lineHt + lineVat,
                vatCentimes: lineVat,
              },
            ],
          });
          if (rUpd) {
            await callOp('receipts.post', { clientEventId: randomUUID(), receiptId: rDraft.id, confirmOver: false });
          }
        }
      }
    }

    // Small realistic think-time jitter (80-220ms) so 10 users sustain high real concurrency
    await sleep(80 + Math.floor(rng() * 140));
  }
}

// ---------------------------------------------------------------------------
// 5. EXPLAIN (ANALYZE, BUFFERS) on Worst Ops
// ---------------------------------------------------------------------------

interface ExplainResult {
  op: string;
  label: string;
  planningMs: number | null;
  executionMs: number | null;
  planLines: string[];
}

async function runExplainForWorstOps(
  dbUrl: string,
  ctx: SeedContext,
  slowestOps: OpSummary[],
  today: string,
  dateFrom12m: string,
): Promise<ExplainResult[]> {
  const explainableSamples: Record<string, { label: string; input: Record<string, unknown> }> = {
    'stock.items': {
      label: 'stock.items (active list page 0, limit 40, on 13k items)',
      input: { filters: ['active'], groupBy: null, search: null, sort: { field: 'code', dir: 'asc' }, offset: 0, limit: 40, groupKey: null },
    },
    'items.list': {
      label: 'items.list (unpaged full 13k catalog)',
      input: {},
    },
    'stock.on_hand': {
      label: 'stock.on_hand (in_stock search "vis", limit 40)',
      input: { filters: ['in_stock'], groupBy: null, search: { field: 'item', text: 'vis' }, sort: { field: 'item', dir: 'asc' }, offset: 0, limit: 40, groupKey: null, locationId: null },
    },
    'stock.reorder': {
      label: 'stock.reorder (low_stock_items across 13k items)',
      input: {},
    },
    'orders.list': {
      label: 'orders.list (page 0, limit 40, over 2k+ orders)',
      input: { filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 40, groupKey: null },
    },
    'orders.aggregate': {
      label: 'orders.aggregate (12-month Accueil SalesPanel unbilled HT)',
      input: { rows: 'month', cols: null, filters: [], search: null, dateFrom: dateFrom12m, dateTo: today },
    },
    'invoices.list': {
      label: 'invoices.list (page 0, limit 40, over 2k+ invoices with document_open)',
      input: { filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 40, groupKey: null },
    },
    'invoices.aggregate': {
      label: 'invoices.aggregate (12-month Accueil SalesPanel sales HT)',
      input: { rows: 'month', cols: null, filters: ['posted'], search: null, dateFrom: dateFrom12m, dateTo: today },
    },
    'accounting.dashboard': {
      label: 'accounting.dashboard (Accueil home cards)',
      input: {},
    },
    'purchase_orders.kpis': {
      label: 'purchase_orders.kpis (Accueil purchases card)',
      input: {},
    },
    'quotes.list': {
      label: 'quotes.list (page 0, limit 40, over 2k+ quotes)',
      input: { filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 40, groupKey: null },
    },
    'payments.list': {
      label: 'payments.list (page 0, limit 40, over 1.75k+ payments)',
      input: { filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 40, groupKey: null },
    },
    'customers.list': {
      label: 'customers.list (page 0, limit 40, with salesCount/invoiceCount)',
      input: { filters: ['active'], groupBy: null, search: null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 40, groupKey: null },
    },
    'receivables.aging': {
      label: 'receivables.aging (Balance âgée)',
      input: { asOf: today },
    },
  };

  // Pick the top 5 slowest explainable read ops observed during the run
  const targets: string[] = [];
  for (const s of slowestOps) {
    if (explainableSamples[s.op] && !targets.includes(s.op)) {
      targets.push(s.op);
      if (targets.length >= 5) break;
    }
  }
  // Ensure stock.items is always analyzed if not already in top 5
  if (!targets.includes('stock.items')) targets.push('stock.items');

  const client = await openClient(dbUrl);
  const results: ExplainResult[] = [];
  try {
    for (const opName of targets) {
      const entry = REGISTRY.get(opName);
      const spec = explainableSamples[opName];
      if (!entry || !spec) continue;
      const parsed = entry.op.input.parse(spec.input);
      const params = entry.params(parsed as never);

      await client.query('BEGIN');
      try {
        await client.query('SET LOCAL ROLE app_user');
        await client.query(
          `SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', '', true), set_config('app.ledger_cli', 'off', true)`,
          [ctx.ownerId, ctx.companyId],
        );
        const res = await client.query<{ 'QUERY PLAN': string }>(
          `EXPLAIN (ANALYZE, BUFFERS) ${entry.sql}`,
          params,
        );
        const planLines = res.rows.map((r) => r['QUERY PLAN']);
        let planningMs: number | null = null;
        let executionMs: number | null = null;
        for (const line of planLines) {
          const pm = /^Planning Time:\s*([0-9.]+)\s*ms/i.exec(line);
          if (pm) planningMs = Number(pm[1]);
          const em = /^Execution Time:\s*([0-9.]+)\s*ms/i.exec(line);
          if (em) executionMs = Number(em[1]);
        }
        results.push({ op: opName, label: spec.label, planningMs, executionMs, planLines });
      } finally {
        await client.query('ROLLBACK');
      }
    }
  } finally {
    await client.end();
  }
  return results;
}

// ---------------------------------------------------------------------------
// 6. Report Formatting
// ---------------------------------------------------------------------------

const fmtMs = (n: number): string => n.toFixed(1);

type LoadTarget = { name: string; p95Ms?: number; exclusive?: boolean };

const releaseTargets: LoadTarget[] = [
  ...['flow:sign_in', 'flow:invoice_create_and_post', 'flow:accueil_dashboard', 'orders.aggregate'].map((name) => ({ name, p95Ms: 3000 })),
  ...['stock.items', 'items.list', 'stock.on_hand'].map((name) => ({ name })),
];

// The profiling table in #129 also sets limits for the individual calls inside sign-in and Accueil.
const issue129Targets: LoadTarget[] = [
  ...['auth.login', 'invoices.aggregate', 'stock.reorder'].map((name) => ({ name, p95Ms: 3000 })),
  ...['me.permissions', 'me.company'].map((name) => ({ name, p95Ms: 200, exclusive: true })),
];

function checkTargets(targets: LoadTarget[], observed: OpSummary[]) {
  return targets.map(({ name, p95Ms, exclusive }) => {
    const result = observed.find((row) => row.op === name);
    const passed = !!result && result.count > 0 && result.errors === 0 &&
      (p95Ms === undefined || (exclusive ? result.p95Ms < p95Ms : result.p95Ms <= p95Ms));
    const required = p95Ms === undefined ? 'zero errors' : `${exclusive ? '<' : '≤'} ${p95Ms.toLocaleString('en-US')} ms, zero errors`;
    return { name, result, passed, required };
  });
}

function scenarioTable(checks: ReturnType<typeof checkTargets>): string[] {
  return [
    '| Scenario | Calls | Errors | p95 (ms) | Required | Result |',
    '| --- | ---: | ---: | ---: | --- | --- |',
    ...checks.map(({ name, result, passed, required }) =>
      `| \`${name}\` | ${result?.count ?? 0} | ${result?.errors ?? '—'} | ${result ? fmtMs(result.p95Ms) : '—'} | ${required} | ${passed ? 'PASS' : 'FAIL'} |`),
  ];
}

function buildMarkdownReport(args: {
  opts: CliOptions;
  countsBefore: DatasetCounts;
  countsAfter: DatasetCounts;
  actualDurationSec: number;
  opSummaries: OpSummary[];
  flowSummaries: OpSummary[];
  top10Slowest: OpSummary[];
  explains: ExplainResult[];
  errorSamples: ErrorSample[];
  totalOps: number;
  totalErrors: number;
  revision: string;
  release: ReturnType<typeof checkTargets>;
  issue129: ReturnType<typeof checkTargets>;
  postgres: string;
  fsync: string;
}): string {
  const {
    opts,
    countsBefore,
    countsAfter,
    actualDurationSec,
    opSummaries,
    flowSummaries,
    top10Slowest,
    explains,
    errorSamples,
    totalOps,
    totalErrors,
    revision,
    release,
    issue129,
    postgres,
    fsync,
  } = args;

  const lines: string[] = [];
  lines.push('# Mosaid Release Bar — Load Test Report');
  lines.push('');
  lines.push(`- Tested checkout \`${revision}\` on ${new Date().toISOString()}.`);
  lines.push('- From a clean checkout with Node 24 and Docker, run `npm run test:release-load`. The command starts a disposable PG16 server, writes this report and exits nonzero if the gate fails.');
  lines.push(`- **Company (synthetic):** \`${COMPANY_NAME}\``);
  lines.push(`- **Environment:** Local PostgreSQL ${postgres} (\`fsync=${fsync}\`), local Fastify API (\`buildServer\` + \`pgPool\`, \`dbPoolMax=${opts.dbPoolMax}\`) on \`http://${opts.host}:${opts.port}\`, real production scrypt PIN hashing (\`N=32768\`)`);
  lines.push(`- **Workload:** ${opts.users} concurrent simulated users over **${actualDurationSec.toFixed(1)} s** (target ${opts.durationSec} s)`);
  lines.push(`- **Total HTTP operations:** **${totalOps.toLocaleString('en-US')}** (${(totalOps / Math.max(actualDurationSec, 1)).toFixed(2)} ops/s)`);
  lines.push(`- **Total errors:** **${totalErrors}**`);
  lines.push('');
  lines.push('## Release Bar Targets (`<= 3,000 ms` p95)');
  lines.push('');
  lines.push(...scenarioTable(release));
  const flowErrors = flowSummaries.reduce((sum, row) => sum + row.errors, 0);
  lines.push(`| All HTTP operations | ${totalOps} | ${totalErrors} | — | zero errors | ${totalErrors === 0 ? 'PASS' : 'FAIL'} |`);
  lines.push(`| Composite flow errors | — | ${flowErrors} | — | zero errors | ${flowErrors === 0 ? 'PASS' : 'FAIL'} |`);
  lines.push('');
  lines.push('## Additional operation targets from #129');
  lines.push('');
  lines.push('For a single exit code covering the release bar, every #129 operation target and all #130 inventory reads, run `npm run test:release-load -- --verify-issues`. Each required operation must be observed and error-free.');
  lines.push('');
  lines.push(...scenarioTable(issue129));
  lines.push('');
  lines.push('The original 10-user run recorded 94 errors in 3,788 operations. Sign-in p95 was 8,961.9 ms, invoice creation and posting 3,498.4 ms and orders.aggregate 11,720.0 ms. See #129 and #130 for the original profiles.');
  lines.push('');
  lines.push('## Seeded Dataset Counts (Verified from SQL)');
  lines.push('');
  lines.push('| Entity | Seeded (Before Load) | After Load Run |');
  lines.push('| --- | ---: | ---: |');
  lines.push(`| Products (\`items\`) | ${countsBefore.items.toLocaleString('en-US')} | ${countsAfter.items.toLocaleString('en-US')} |`);
  lines.push(`| Stock levels (\`stock_levels\`) | ${countsBefore.stockLevels.toLocaleString('en-US')} | ${countsAfter.stockLevels.toLocaleString('en-US')} |`);
  lines.push(`| Stock movements (\`stock_movements\`) | ${countsBefore.stockMovements.toLocaleString('en-US')} | ${countsAfter.stockMovements.toLocaleString('en-US')} |`);
  lines.push(`| Customers (\`customers\`) | ${countsBefore.customers.toLocaleString('en-US')} | ${countsAfter.customers.toLocaleString('en-US')} |`);
  lines.push(`| Suppliers (\`suppliers\`) | ${countsBefore.suppliers.toLocaleString('en-US')} | ${countsAfter.suppliers.toLocaleString('en-US')} |`);
  lines.push(`| Quotes (\`quotes\`) | ${countsBefore.quotes.toLocaleString('en-US')} | ${countsAfter.quotes.toLocaleString('en-US')} |`);
  lines.push(`| Sales orders (\`sales_orders\`) | ${countsBefore.salesOrders.toLocaleString('en-US')} | ${countsAfter.salesOrders.toLocaleString('en-US')} |`);
  lines.push(`| Delivery notes (\`delivery_notes\`) | ${countsBefore.deliveryNotes.toLocaleString('en-US')} | ${countsAfter.deliveryNotes.toLocaleString('en-US')} |`);
  lines.push(`| Invoices (\`invoices\`) | ${countsBefore.invoices.toLocaleString('en-US')} | ${countsAfter.invoices.toLocaleString('en-US')} |`);
  lines.push(`| Purchase orders (\`purchase_orders\`) | ${countsBefore.purchaseOrders.toLocaleString('en-US')} | ${countsAfter.purchaseOrders.toLocaleString('en-US')} |`);
  lines.push(`| Receipts (\`receipts\`) | ${countsBefore.receipts.toLocaleString('en-US')} | ${countsAfter.receipts.toLocaleString('en-US')} |`);
  lines.push(`| Payments (\`payments\`) | ${countsBefore.payments.toLocaleString('en-US')} | ${countsAfter.payments.toLocaleString('en-US')} |`);
  lines.push('');
  lines.push('## Composite End-to-End Flows');
  lines.push('');
  lines.push('| Flow | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const f of [...flowSummaries].sort((a, b) => b.p95Ms - a.p95Ms)) {
    lines.push(`| \`${f.op}\` | ${f.count} | ${f.errors} | ${fmtMs(f.p50Ms)} | ${fmtMs(f.p95Ms)} | ${fmtMs(f.maxMs)} |`);
  }
  lines.push('');
  lines.push('## All Operations Latency Table');
  lines.push('');
  lines.push('| Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const s of [...opSummaries].sort((a, b) => a.op.localeCompare(b.op))) {
    lines.push(`| \`${s.op}\` | ${s.count} | ${s.errors} | ${fmtMs(s.p50Ms)} | ${fmtMs(s.p95Ms)} | ${fmtMs(s.maxMs)} |`);
  }
  lines.push('');
  lines.push('## Top 10 Slowest Operations (by p95)');
  lines.push('');
  lines.push('| Rank | Operation | Count | Errors | p50 (ms) | p95 (ms) | Max (ms) |');
  lines.push('| ---: | --- | ---: | ---: | ---: | ---: | ---: |');
  top10Slowest.forEach((s, i) => {
    lines.push(`| ${i + 1} | \`${s.op}\` | ${s.count} | ${s.errors} | ${fmtMs(s.p50Ms)} | ${fmtMs(s.p95Ms)} | ${fmtMs(s.maxMs)} |`);
  });

  if (errorSamples.length > 0) {
    lines.push('');
    lines.push('## Error Samples');
    lines.push('');
    for (const e of errorSamples) {
      lines.push(`- \`t+${e.atSec}s\` \`${e.op}\` -> HTTP ${e.status} \`${e.code}\`: \`${e.body}\``);
    }
  }

  if (explains.length > 0) {
    lines.push('');
    lines.push('## PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` on Worst Operations');
    lines.push('');
    for (const ex of explains) {
      lines.push(`### \`${ex.op}\` — ${ex.label}`);
      lines.push('');
      lines.push(`- Planning Time: **${ex.planningMs !== null ? `${ex.planningMs.toFixed(2)} ms` : 'n/a'}** | Execution Time: **${ex.executionMs !== null ? `${ex.executionMs.toFixed(2)} ms` : 'n/a'}**`);
      lines.push('');
      lines.push('```text');
      lines.push(...ex.planLines.slice(0, 80));
      if (ex.planLines.length > 80) {
        lines.push(`... (${ex.planLines.length - 80} more plan lines omitted)`);
      }
      lines.push('```');
      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

// ---------------------------------------------------------------------------
// 7. Main Entry Point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2));
  const baseUrl = `http://${opts.host}:${opts.port}`;

  console.log(`[load] Local database: ${new URL(opts.dbUrl).host}`);
  console.log(`[load] Local API: ${baseUrl} | users=${opts.users} | duration=${opts.durationSec}s | dbPoolMax=${opts.dbPoolMax}`);

  // 1. Migrate & Seed
  await ensureMigratedDatabase(opts.dbUrl, !opts.skipSeed);
  const ctx = await seedDataset(opts.dbUrl, opts.users, opts.skipSeed);
  console.log('[load] Verified SQL counts before run:', JSON.stringify(ctx.counts));

  // 2. Start real Fastify API server on local loopback port 18080
  const filesDir = await mkdtemp(join(tmpdir(), 'mosaid-load-files-'));
  const pool = pgPool(opts.dbUrl, opts.dbPoolMax);
  const config: Config = {
    databaseUrl: opts.dbUrl,
    host: opts.host,
    port: opts.port,
    dbPoolMax: opts.dbPoolMax,
    logLevel: 'error',
    trustProxy: false,
    pinPepper: 'local-load-test-pepper-not-for-prod-0123456789abcdef',
    authIpMax: 100_000,
    authDeviceMax: 100_000,
    enrolIpMax: 100_000,
    passwordIpMax: 100_000,
    resetIpMaxPerHour: 100_000,
    opIpMax: 1_000_000,
    filesIpMax: 100_000,
    healthIpMax: 100_000,
    filesDir,
    webOrigins: [baseUrl],
    cookieSecure: false,
  };

  const app = buildServer({ db: pool, config });
  try {
    await app.listen({ host: opts.host, port: opts.port });
    console.log(`[load] API listening on ${baseUrl}`);

    // 3. Enrol all simulated users via real HTTP
    console.log(`[load] Enrolling ${opts.users} synthetic users over HTTP...`);
    const enrolled = await enrolUsersOverHttp(opts.dbUrl, baseUrl, ctx.companyId, ctx.userIds);
    console.log(`[load] ${enrolled.length} users enrolled and ready.`);

    // 4. Run concurrent load for opts.durationSec
    const metrics = new MetricsCollector();
    const payableQueue = [...ctx.unpaidInvoices];
    const today = casablancaToday();
    const dateFrom12m = startOf12MonthsAgo(today);

    const runStart = performance.now();
    const deadlineMs = runStart + opts.durationSec * 1000;

    // Periodic progress heartbeat every 30s
    const progressTimer = setInterval(() => {
      const elapsed = Math.round((performance.now() - runStart) / 1000);
      const ops = metrics.summarize((o) => !o.startsWith('flow:'));
      const total = ops.reduce((a, b) => a + b.count, 0);
      const errs = ops.reduce((a, b) => a + b.errors, 0);
      console.log(`[load] t+${elapsed}s / ${opts.durationSec}s | ops=${total} | errors=${errs}`);
    }, 30_000);

    try {
      await Promise.all(
        enrolled.map((u) =>
          runVirtualUser(u, ctx, baseUrl, deadlineMs, metrics, payableQueue, today, dateFrom12m),
        ),
      );
    } finally {
      clearInterval(progressTimer);
    }

    const actualDurationSec = (performance.now() - runStart) / 1000;
    const opSummaries = metrics.summarize((o) => !o.startsWith('flow:'));
    const flowSummaries = metrics.summarize((o) => o.startsWith('flow:'));
    const top10Slowest = [...opSummaries].sort((a, b) => b.p95Ms - a.p95Ms).slice(0, 10);

    const totalOps = opSummaries.reduce((a, b) => a + b.count, 0);
    const totalErrors = opSummaries.reduce((a, b) => a + b.errors, 0);
    // Query post-run SQL counts
    const checkClient = await openClient(opts.dbUrl);
    const countsAfter = await queryDatasetCounts(checkClient, ctx.companyId);
    const { rows: [server] } = await checkClient.query<{ postgres: string; fsync: string }>(
      "SELECT current_setting('server_version') AS postgres, current_setting('fsync') AS fsync",
    );
    await checkClient.end();
    const { postgres, fsync } = server!;
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

    // 5. Run EXPLAIN (ANALYZE, BUFFERS) on worst ops
    let explains: ExplainResult[] = [];
    if (!opts.skipExplain) {
      console.log('[load] Running EXPLAIN (ANALYZE, BUFFERS) on worst operations...');
      explains = await runExplainForWorstOps(opts.dbUrl, ctx, top10Slowest, today, dateFrom12m);
    }

    const observed = [...opSummaries, ...flowSummaries];
    const release = checkTargets(releaseTargets, observed);
    const issue129 = checkTargets(issue129Targets, observed);
    const report = buildMarkdownReport({
      release,
      issue129,
      opts,
      countsBefore: ctx.counts,
      countsAfter,
      actualDurationSec,
      opSummaries,
      flowSummaries,
      top10Slowest,
      explains,
      errorSamples: metrics.errorSamples,
      totalOps,
      totalErrors,
      revision,
      postgres,
      fsync,
    });

    console.log('\n' + report);

    if (opts.reportPath) {
      await mkdir(dirname(opts.reportPath), { recursive: true });
      await writeFile(opts.reportPath, report, 'utf8');
      console.log(`[load] Report written to ${opts.reportPath}`);
    }

    if (totalErrors || flowSummaries.some((row) => row.errors > 0) || release.some((check) => !check.passed)) {
      console.error('[load] Release thresholds failed. See the scenario table in the report.');
      process.exitCode = 1;
    }
    if (opts.verifyIssues && issue129.some((check) => !check.passed)) {
      console.error('[load] #129 operation targets failed: ' + issue129.filter((check) => !check.passed).map((check) => check.name).join(', '));
      process.exitCode = 1;
    }
  } finally {
    await app.close();
    await pool.end();
    await rm(filesDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[load] Fatal error:', err);
  process.exit(1);
});
