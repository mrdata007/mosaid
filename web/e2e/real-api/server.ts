// The real API (W4 routes, unchanged code from api/src) on a throw-away in-memory database (PGlite, all
// db/migrations applied), for `npm run e2e:api`. Invented company only; nothing is kept after it stops.
// Run with api's tsx: node ../api/node_modules/tsx/dist/cli.mjs e2e/real-api/server.ts
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePasswordHasher } from '../../../api/src/auth/password.js';
import { makePinHasher } from '../../../api/src/auth/pin.js';
import { adminEnrolment } from '../../../api/src/cli/create-company.js';
import { issueStaffSheet } from '../../../api/src/cli/onboarding.js';
import { singleConnectionPool } from '../../../api/src/db.js';
import { buildServer } from '../../../api/src/server.js';
import { parseMasterKey } from '../../../api/src/files/crypto.js';
import { ensureSilhouette, SILHOUETTE_MIME, SILHOUETTE_PNG, SILHOUETTE_SHA256 } from '../../../api/src/files/silhouette.js';
import { diskStore } from '../../../api/src/files/store.js';
import { fakeGoogleClient } from '../../../api/src/contacts/google.js';
import { makeContactRound } from '../../../api/src/contacts/worker.js';
import { makeAssistantRound } from '../../../api/src/assistant-alerts/worker.js';
import { alertKeys } from '../../../api/src/team-chat/alerts.js';
import { seedCatalog, seedCompany, seedPartners } from '../../../db/src/seed.js';
import { createTestDb, ledgerOn } from '../../../db/src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, serviceLine } from '../../../db/test/fixtures/invoicing.js';

// Ports, origin and state file can be moved so a worktree runs its own copy beside another one; the defaults are the
// ones of playwright.real-api.config.ts. MOSAID_E2E_* (playwright.reco-api.config.ts) first, then E2E_* (imports.spec.ts).
const alertsSent: string[] = [];
const filesMasterKey = parseMasterKey(randomBytes(32).toString('base64'), 'e2e');
const PORT = Number(process.env.MOSAID_E2E_API_PORT ?? process.env.E2E_API_PORT ?? 8080);
const CONTROL_PORT = Number(process.env.MOSAID_E2E_CONTROL_PORT ?? process.env.E2E_CONTROL_PORT ?? 8081);
const ORIGIN = process.env.MOSAID_E2E_WEB_ORIGIN ?? process.env.E2E_WEB_ORIGIN ?? 'http://localhost:4173';
const STATE_FILE = process.env.E2E_STATE_FILE ?? join(tmpdir(), process.env.MOSAID_E2E_STATE ?? 'mosaid-real-api-e2e.json');
const ONBOARDING_OWNER_PHONE = '+212612345687';

const t = await createTestDb();
const company = await seedCompany(t, 'Atelier Démo E2E');
const owner = company.userIds.owner;
// V7 / V9: one customer (legal details approved by the checker) for the quotes the browser makes
const partners = await seedPartners(t, company);
// W4 Achats: two stock items (Planche bois, Vis; base unit piece) for the purchase order the browser makes
await seedCatalog(t, company.companyId);
const pepper = randomBytes(32).toString('hex');
const pins = makePinHasher(pepper, { cost: 1024 });

// Test clock: the harness (not the API) moves the API clock forward so the step-up window expires.
// The database keeps real time, so the test resets the shift before the PIN is sent again.
let shiftMs = 0;
let onboardingRecoveryCode: string | undefined;
const now = () => new Date(Date.now() + shiftMs);
createServer((req, res) => {
  const m = /^\/advance\?ms=(\d+)$/.exec(req.url ?? '');
  if (req.method === 'POST' && m) shiftMs += Number(m[1]);
  if (req.method === 'POST' && req.url === '/reset') shiftMs = 0;
  if (req.method === 'GET' && req.url === '/onboarding-recovery-code') {
    res.statusCode = onboardingRecoveryCode ? 200 : 404;
    res.end(onboardingRecoveryCode);
    return;
  }
  // V7 check: the company's order totals straight from SQL (not through any op), for the pivot to equal
  const sums = /^\/sql\/orders\?from=(\d{4}-\d{2}-\d{2})&to=(\d{4}-\d{2}-\d{2})$/.exec(req.url ?? '');
  if (req.method === 'GET' && sums) {
    t.asAdmin((q) =>
      q<{ n: number; ht: string; ttc: string }>(
        `SELECT count(*)::int AS n, coalesce(sum(ht_centimes), 0)::text AS ht, coalesce(sum(ttc_centimes), 0)::text AS ttc
           FROM sales_orders WHERE company_id = $1 AND status <> 'cancelled' AND order_date BETWEEN $2::date AND $3::date`,
        [company.companyId, sums[1], sums[2]],
      ),
    ).then(
      (rows) => res.end(JSON.stringify(rows[0])),
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // W10a Marchés: a tender's deadline moved into the past (a filing typed late, F5): yesterday, on the hour
  const past = /^\/sql\/tender-past\?id=([0-9a-f-]{36})$/.exec(req.url ?? '');
  if (req.method === 'POST' && past) {
    t.asAdmin((q) =>
      q(`UPDATE tenders SET submission_deadline = date_trunc('hour', now() - interval '1 day') WHERE company_id = $1 AND id = $2`, [company.companyId, past[1]]),
    ).then(
      () => res.end('ok'),
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // Marchés recommandations: invented public notices (the importer never runs here), open for 20 days
  if (req.method === 'POST' && req.url === '/sql/reco-notices') {
    t.asAdmin(async (q) => {
      const notices: [string, string, string, string, string, number, number][] = [
        ['910001', 'AO 52/2026', 'Réfection de la voirie et des trottoirs du quartier Hay Riad', 'Commune de Rabat', 'Rabat', 140_400_000, 1_500_000],
        ['910002', 'AO 90/2026', 'Réfection de la voirie du centre de Salé', 'Commune de Salé', 'Salé', 210_000_000, 2_500_000],
        ['910003', 'AO 61/2026', 'Aménagement d’un jardin public', 'Commune de Kénitra', 'Kénitra', 90_000_000, 900_000],
      ];
      for (const [ref, reference, object, buyer, place, est, caution] of notices)
        await q(
          `INSERT INTO tender_notices (portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place,
                                       estimate_centimes, caution_centimes, submission_deadline, parse_status)
           VALUES ($1, 'e2e', 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=' || $1 || '&orgAcronyme=e2e',
                   'aoo', 'travaux', $2, $3, $4, $5, $6, $7, date_trunc('hour', now() + interval '20 days'), 'ok')
           ON CONFLICT DO NOTHING`,
          [ref, reference, object, buyer, place, est, caution],
        );
    }).then(
      () => res.end('ok'),
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // Work without internet (offline.spec.ts): a building company with a site, its store, the depot and a count sheet
  if (req.method === 'POST' && req.url === '/offline/setup') {
    offlineSetup().then(
      (payload) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      },
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // ... what somebody else does meanwhile: a delivery (qty > 0) into a place; and the level the database really holds
  const off = /^\/offline\/off\?company=([0-9a-f-]{36})$/.exec(req.url ?? '');
  if (req.method === 'POST' && off) {
    t.asAdmin((q) => q('UPDATE companies SET install_app = false WHERE id = $1', [off[1]!])).then(
      () => res.end('ok'),
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  const move = /^\/offline\/(receive|level)\?company=([0-9a-f-]{36})&user=([0-9a-f-]{36})&item=([0-9a-f-]{36})&location=([0-9a-f-]{36})(?:&qty=(\d+))?$/.exec(req.url ?? '');
  if (move) {
    const [, what, companyId, userId, item, location, qty] = move;
    (what === 'receive'
      ? t.asUser({ companyId: companyId!, userId: userId! }, (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', $3, $4, 'e2e', NULL)`, [item, location, Number(qty), Number(qty) * 1000])).then(() => 'ok')
      : t.asAdmin((q) => q<{ v: string }>('SELECT coalesce(sum(qty_base), 0)::text AS v FROM stock_levels WHERE item_id = $1 AND location_id = $2', [item, location])).then((r) => String(Number(r[0]!.v)))
    ).then(
      (out) => res.end(out),
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // Messages (messages.spec.ts): its own company with named office people, and the owner of another company
  // the alerts of Messages the server sent (nothing leaves this machine): the phones' addresses, in order
  if (req.url === '/messages/alerts') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(alertsSent));
    return;
  }
  if (req.method === 'POST' && req.url === '/messages/setup') {
    (async () => {
      const co = await seedCompany(t, 'Menuiserie Messages E2E');
      const other = await seedCompany(t, 'Société voisine E2E');
      await t.asAdmin(async (q) => {
        for (const [who, name] of [['owner', 'Karim Patron'], ['ventes', 'Salma Bennis'], ['achats', 'عمر العلوي'], ['worker', 'Hassan Ouvrier']] as const)
          await q('UPDATE users SET display_name = $2 WHERE id = $1', [co.userIds[who], name]);
      });
      // chat on the work: a quote; Salma may open Marché folders, Omar may not
      const customer = (await seedPartners(t, co)).customer;
      const quote = await t.asAdmin(async (q) => {
        for (const right of ['tenders.view', 'contracts.view'])
          await q('INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [co.companyId, co.roleIds.ventes, right]);
        return (await q<{ id: string }>('INSERT INTO quotes (company_id, customer_id, prices_include_vat, created_by) VALUES ($1, $2, true, $3) RETURNING id::text AS id', [co.companyId, customer, co.userIds.owner]))[0]!.id;
      });
      const code = (c: typeof co, who: 'owner' | 'ventes' | 'achats' | 'worker') => adminEnrolment(t.db, { companyId: c.companyId, userId: c.userIds[who], isShop: false, label: `e2e messages ${who}` });
      return { owner: await code(co, 'owner'), ventes: await code(co, 'ventes'), achats: await code(co, 'achats'), worker: await code(co, 'worker'), other: await code(other, 'owner'), quote, customer };
    })().then(
      (payload) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      },
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // the assistant's alerts (assistant-alerts.spec.ts): a company with something to look at, and one round of the server at a given time
  const round = /^\/assistant\/round\?at=([0-9TZ:.-]+)$/.exec(req.url ?? '');
  if (req.method === 'POST' && (round || req.url === '/assistant/setup' || req.url === '/assistant/night')) {
    (async () => {
      if (round)
        return makeAssistantRound({
          pool: singleConnectionPool(t.db), keys: alertKeys(filesMasterKey)!, contact: 'https://mosaid.ma', financeAgent: 'on', now: () => new Date(round[1]!),
          fetch: async (url) => (alertsSent.push(url), { status: 201 }),
        })();
      // the night of the finance agent, for the companies that switched it on: 25 000 DH taken in cash the day before
      if (req.url === '/assistant/night')
        return t.asAdmin(async (q) => {
          await q(`ALTER TABLE payments DISABLE TRIGGER payments_immutable`);
          await q(`UPDATE payments p SET created_at = now() - interval '1 day' FROM companies c WHERE c.id = p.company_id AND c.name = 'Atlas Alertes E2E'`);
          await q(`ALTER TABLE payments ENABLE TRIGGER payments_immutable`);
          await q(`UPDATE finance_agent_settings SET enabled_at = now() - interval '2 days'`);
          return q(`SELECT finance.run_alerts(s.company_id, app._casablanca_day(now()) - 1) AS r FROM finance_agent_settings s JOIN companies c ON c.id = s.company_id WHERE s.enabled AND c.name = 'Atlas Alertes E2E'`);
        });
      const co = await seedCompany(t, 'Atlas Alertes E2E');
      const { customer } = await seedPartners(t, co);
      const as = { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId };
      const [box] = await t.asUser(as, (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse', NULL)::text AS id`));
      await t.asUser(as, (q) => q(`SELECT app.record_customer_payment($1, 'cash', 2500000, app.today() - 1, '{}'::jsonb, $2, '[]'::jsonb, NULL, NULL)`, [customer, box!.id]));
      const { wood } = await seedCatalog(t, co.companyId);
      await t.asAdmin(async (q) => {
        await q('UPDATE items SET min_qty_base = 5 WHERE id = $1', [wood]);
        await q(`INSERT INTO drive_documents (company_id, folder_id, name, owner_id, doc_type, expires_on)
                 SELECT $1, f.id, 'Attestation CNSS', $2, 'attestation_cnss', app._casablanca_day(now()) + 10 FROM drive_folders f WHERE f.company_id = $1 AND f.system_key = 'societe'`, [co.companyId, co.userIds.owner]);
        await q(`INSERT INTO tenders (company_id, reference, buyer_name, object, nature, stage, submission_deadline, created_by)
                 VALUES ($1, 'AO-12/2026', 'Commune de Salé', 'Réfection de la voirie', 'travaux', 'etude',
                         ((app._casablanca_day(now()) + 7) + interval '10 hours') AT TIME ZONE 'Africa/Casablanca', $2)`, [co.companyId, co.userIds.owner]);
      });
      const code = (who: 'owner' | 'worker') => adminEnrolment(t.db, { companyId: co.companyId, userId: co.userIds[who], isShop: false, label: `e2e alerts ${who}` });
      return { owner: await code('owner'), worker: await code('worker') };
    })().then(
      (payload) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      },
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // the assistant's cards (assistant-cards.spec.ts): a site sold 10 000 DH HT with 7 500 DH of labour, 5 000 DH in the bank,
  // 20 000 DH to pay in 20 days, last month's VAT; a second company without Finance
  if (req.method === 'POST' && req.url === '/cards/setup') {
    (async () => {
      const c = await seedInvoicing(t, 'Atlas Cartes E2E');
      const as = c.as('owner');
      const one = async (sql: string, args: unknown[]) => (await t.asUser(as, (q) => q<{ v: string }>(sql, args)))[0]!.v;
      await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'marches', weekly_money_brief = true, cost_basis = 'ht' WHERE id = $1`, [c.co.companyId]));
      await one('SELECT app.set_cash_forecast(true)::text AS v', []);
      await one('SELECT app.set_bank_balance(app.today(), 500000)::text AS v', []);
      const [day] = await t.asAdmin((q) => q<{ month: string; sold: string; due: string }>(`SELECT (date_trunc('month', app.today()) - interval '1 month')::date::text AS month,
        ((date_trunc('month', app.today()) - interval '1 month')::date + 9)::text AS sold, (app.today() + 40)::text AS due`));
      await ledgerOn(t, c.co.companyId, day!.month);
      await t.asAdmin((q) => q(`UPDATE ledger_settings SET vat_regime = 'debit', vat_period = 'monthly' WHERE company_id = $1`, [c.co.companyId]));
      const site = await one(`SELECT app.create_chantier_once($1, NULL, 'Villa Anfa', NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS v`, [randomUUID()]);
      await one(`SELECT app.create_chantier_once($1, NULL, 'Dépôt Salé', NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS v`, [randomUUID()]);
      const invoice = await one('SELECT app.create_invoice_once($1, $2, $3::jsonb, $4, $5, NULL)::text AS v',
        [randomUUID(), c.p.customer, JSON.stringify([serviceLine(1_200_000)]), day!.sold, day!.due]);
      await approveInvoiceText(t, c, invoice);
      await postInvoice(t, as, invoice);
      await t.asAdmin(async (q) => {
        await q('ALTER TABLE invoices DISABLE TRIGGER USER');
        await q('UPDATE invoices SET project_id = $1 WHERE id = $2', [site, invoice]);
        await q('ALTER TABLE invoices ENABLE TRIGGER USER');
        await q(`INSERT INTO timesheet_lines (company_id, project_id, employee_id, work_date, minutes, hourly_cost_centimes, status, validated_by, validated_at, created_by)
                 VALUES ($1, $2, $3, app.today(), 600, 75000, 'validated', $4, now(), $4)`, [c.co.companyId, site, c.prod.e1, as.userId]);
      });
      await one(`SELECT app.record_supplier_payment_once($1, $2, 'lcn', 2000000, app.today(), jsonb_build_object('number', 'LCN-7', 'bank_name', 'Test', 'due_date', app.today() + 20), NULL, '[]'::jsonb)::text AS v`,
        [randomUUID(), c.p.supplier]);
      const plain = await seedCompany(t, 'Sans Finance E2E');
      await t.asAdmin((q) => q('UPDATE companies SET weekly_money_brief = false WHERE id = $1', [plain.companyId]));
      const code = (companyId: string, userId: string) => adminEnrolment(t.db, { companyId, userId, isShop: false, label: 'e2e cards owner' });
      return { owner: await code(c.co.companyId, as.userId), plain: await code(plain.companyId, plain.userIds.owner) };
    })().then(
      (payload) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      },
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // learned habits (expense-habit.spec.ts): four receipts of one shop, two confirmed the same way; one of a shop never seen
  if (req.method === 'POST' && req.url === '/habit/setup') {
    (async () => {
      const co = await seedCompany(t, 'Atlas Habitudes E2E');
      const as = { userId: co.userIds.owner, companyId: co.companyId };
      const one = async (sql: string, args: unknown[]) => (await t.asUser(as, (q) => q<{ v: string }>(sql, args)))[0]!.v;
      await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'pro', weekly_money_brief = true WHERE id = $1`, [co.companyId]));
      const category = await one(`SELECT app.create_expense_category('Carburant')::text AS v`, []);
      await one(`SELECT app.create_expense_category('Repas')::text AS v`, []);
      const till = await one(`SELECT app.create_cash_register_once($1, 'Caisse bureau')::text AS v`, [randomUUID()]);
      await one(`SELECT app.post_cash_movement_once($1, $2, 'opening', 500000, app.today() - 20, NULL, NULL)::text AS v`, [randomUUID(), till]);
      const receipt = async (shop: string, total: number) => {
        const id = await one(`SELECT app.propose_expense($1, 'test/t.jpg', NULL, jsonb_build_object('total_centimes', $2::int, 'vat_centimes', 0, 'expense_date', app.today()::text))::text AS v`, [randomUUID(), total]);
        // the reading itself (a photo, the AI) is tested in api/test/expense-receipt-confirm.test.ts
        await t.asAdmin(async (q) => {
          await q('SET LOCAL session_replication_role = replica');
          await q(`INSERT INTO capture_results (company_id, item_id, mode, reading, status, target, approved, linked_expense_id, decided_by, decided_at)
                   VALUES ($1, gen_random_uuid(), 'receipt', jsonb_build_object('mode', 'receipt', 'merchantName', $2::text), 'approved', 'expense', '{}'::jsonb, $3, $4, now())`, [co.companyId, shop, id, as.userId]);
        });
        return id;
      };
      for (const total of [30000, 28000]) {
        await one('SELECT app.confirm_expense($1, $2::jsonb)::text AS v', [await receipt('STATION AFRIQUIA', total), JSON.stringify({ category_id: category, paid_from: 'cash', cash_register_id: till })]);
      }
      const known = await receipt('Station Afriquia', 25000);
      const again = await receipt('station  afriquia', 26000);
      const unknown = await receipt('Quincaillerie Atlas', 9000);
      return { owner: await adminEnrolment(t.db, { companyId: co.companyId, userId: as.userId, isShop: false, label: 'e2e habit owner' }), known, again, unknown };
    })().then(
      (payload) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      },
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // Google and phone contacts (contacts.spec.ts): a company whose client is already known, and one read of the invented Google
  if (req.method === 'POST' && (req.url === '/contacts/setup' || req.url === '/contacts/round')) {
    (async () => {
      if (req.url === '/contacts/round') return makeContactRound({ pool: singleConnectionPool(t.db), side: { google: fakeGoogleClient(), masterKey: filesMasterKey } })();
      const co = await seedCompany(t, 'Atlas Contacts E2E');
      const { customer } = await seedPartners(t, co);
      await t.asAdmin((q) => q(`UPDATE customers SET phone = '0661000003' WHERE id = $1`, [customer]));
      return { owner: await adminEnrolment(t.db, { companyId: co.companyId, userId: co.userIds.owner, isShop: false, label: 'e2e contacts owner' }), customer };
    })().then(
      (payload) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      },
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  // Release Top 12: on-demand isolated company with fresh enrolment codes (zero extra boot time, never expires after earlier specs)
  if (req.method === 'POST' && req.url === '/top12/setup') {
    (async () => {
      const top12Co = await seedCompany(t, 'Société Top12 E2E');
      const top12Partners = await seedPartners(t, top12Co);
      const top12Catalog = await seedCatalog(t, top12Co.companyId);
      const top12Extra = await t.asAdmin(async (q) => {
        await q(
          `UPDATE company_legal_details
              SET legal_form = 'SARL', address = '10 Rue Atlas', tax_id = '12345678',
                  trade_register = '100001', trade_register_city = 'Casablanca', professional_tax = '200001'
            WHERE company_id = $1`,
          [top12Co.companyId],
        );
        await q('UPDATE companies SET invoicing_live = true WHERE id = $1', [top12Co.companyId]);
        await q(`UPDATE customers SET address = '20 Rue Client', payment_terms_days = 30 WHERE company_id = $1 AND id = $2`, [top12Co.companyId, top12Partners.customer]);
        const store2 = (await q<{ id: string }>(`INSERT INTO locations (company_id, kind, name, is_default) VALUES ($1, 'warehouse', 'Dépôt Nord', false) RETURNING id::text AS id`, [top12Co.companyId]))[0]!.id;
        const roRole = (await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Lecture seule') RETURNING id::text AS id`, [top12Co.companyId]))[0]!.id;
        const roPerms = ['sales.view', 'purchases.view', 'partners.view', 'sale_prices.view', 'purchase_prices.view', 'payments.view', 'supplier_payments.view', 'stock.view_movements', 'stock_value.view', 'vat.view', 'cash.view', 'expenses.view', 'employees.view', 'drive.view'];
        for (const perm of roPerms) await q('INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3)', [top12Co.companyId, roRole, perm]);
        const reader = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Lecteur Top12') RETURNING id::text AS id`))[0]!.id;
        await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [top12Co.companyId, reader, roRole]);
        return { store2, reader };
      });
      return {
        storeMainId: top12Catalog.warehouse,
        storeSecondId: top12Extra.store2,
        codes: {
          owner: await adminEnrolment(t.db, { companyId: top12Co.companyId, userId: top12Co.userIds.owner, isShop: false, label: 'top12 owner' }),
          checker: await adminEnrolment(t.db, { companyId: top12Co.companyId, userId: top12Co.userIds.checker, isShop: false, label: 'top12 checker' }),
          reader: await adminEnrolment(t.db, { companyId: top12Co.companyId, userId: top12Extra.reader, isShop: false, label: 'top12 reader' }),
        },
      };
    })().then(
      (payload) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      },
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  res.end(String(shiftMs));
}).listen(CONTROL_PORT, '127.0.0.1');

async function offlineSetup() {
  const co = await seedCompany(t, 'Bâtiment Hors Ligne E2E');
  const catalog = await seedCatalog(t, co.companyId);
  const deviceId = co.deviceId;
  const as = { companyId: co.companyId, userId: co.userIds.owner, deviceId };
  await t.asAdmin((q) => q('UPDATE companies SET install_app = true WHERE id = $1', [co.companyId]));
  const site = await t.asUser(as, async (q) => {
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 50, 50000, 'e2e', NULL)`, [catalog.wood, catalog.warehouse]);
    const project = (await q<{ v: string }>(`SELECT app.create_chantier_once($1, NULL, 'Villa Hors Ligne', NULL, '{}'::jsonb, 'suivi', NULL)::text AS v`, [randomUUID()]))[0]!.v;
    return project;
  });
  const store = (await t.asAdmin((q) => q<{ v: string }>('SELECT site_location_id::text AS v FROM chantiers WHERE project_id = $1', [site])))[0]!.v;
  await t.asUser(as, (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 10000, 'e2e', NULL)`, [catalog.wood, store]));
  await t.asUser(as, (q) =>
    q(`SELECT app.save_employee($1::jsonb)`, [
      JSON.stringify({ display_name: 'Hassan Maçon', face_photo_path: `file:${randomUUID()}`, worker_kind: 'journalier', pay_basis: 'jour', day_rate_centimes: 15000 }),
    ]),
  );
  const code = (userId: string, isShop = false) => adminEnrolment(t.db, { companyId: co.companyId, userId, isShop, label: 'e2e offline' });
  return {
    companyId: co.companyId,
    userId: co.userIds.owner,
    site,
    store,
    depot: catalog.warehouse,
    wood: catalog.wood,
    codes: { owner: await code(co.userIds.owner), second: await code(co.userIds.owner), admin: await code(co.userIds.admin) },
  };
}

const filesDir = mkdtempSync(join(tmpdir(), 'mosaid-e2e-files-'));
const files = diskStore(filesDir);
const app = buildServer({
  now,
  pushFetch: async (url) => {
    alertsSent.push(url);
    return { status: 201 };
  },
  pushDelayMs: 4_000,
  googleContacts: fakeGoogleClient(),
  files,
  db: singleConnectionPool(t.db),
  config: {
    databaseUrl: 'pglite://memory',
    host: '127.0.0.1',
    port: PORT,
    dbPoolMax: 1,
    logLevel: 'warn',
    trustProxy: false,
    pinPepper: pepper,
    authIpMax: 1000,
    authDeviceMax: 1000,
    enrolIpMax: 1000,
    opIpMax: 1000,
    filesIpMax: 1000,
    healthIpMax: 1000,
    filesDir,
    webOrigins: [ORIGIN],
    // the installable app and the work without internet: only for their own spec (playwright.offline.config.ts)
    pwaMode: process.env.MOSAID_E2E_PWA === 'on' ? 'on' : 'off',
    // the finance agent (0706, 1636): each company's owner still has to switch it on
    financeAgent: 'on',
    // the written assistant with its scripted model (nothing leaves this machine): each company still switches it on
    textChat: 'fake',
    cookieSecure: false, // dev mode on loopback only (plain cookie names, still httpOnly + SameSite=Strict)
    // W5 Drive: a throw-away master key for this run only (files are encrypted on the temp disk)
    filesMasterKey,
  },
  pins,
  recoverySender: {
    async send(message) {
      if (message.to === ONBOARDING_OWNER_PHONE && message.purpose === 'recovery') onboardingRecoveryCode = message.code;
    },
  },
});

// A second device of the owner (a phone, Bearer): the browser will revoke it, a step-up operation.
const phoneCode = await adminEnrolment(t.db, { companyId: company.companyId, userId: owner, isShop: false, label: 'e2e phone' });
const enrolled = await app.inject({
  method: 'POST',
  url: '/v1/auth/enrol',
  payload: { code: phoneCode, deviceSecret: randomBytes(32).toString('base64url') },
});
const phoneDeviceId = String((enrolled.json() as { deviceId: string }).deviceId);

// The link the admin would send for this computer.
const webCode = await adminEnrolment(t.db, { companyId: company.companyId, userId: owner, isShop: false, label: 'e2e browser' });

// W5 Drive: links for the owner (a second browser), the ventes role and the Checker (RH folder rule, decision 10)
const driveCodes = {
  owner: await adminEnrolment(t.db, { companyId: company.companyId, userId: owner, isShop: false, label: 'e2e drive owner' }),
  ventes: await adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds.ventes, isShop: false, label: 'e2e drive ventes' }),
  checker: await adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds.checker, isShop: false, label: 'e2e drive checker' }),
};

// W8 Projets: the owner's own employee (hourly cost 60 DH: timesheets.log with no employee = mine) and one with no
// hourly cost (his lines are worth 0: the orange flag); links for the owner, admin, production and ventes roles
await t.asAdmin(async (q) => {
  await q(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id)
     SELECT $1, 'Patron E2E', 'placeholder:web', 6000, $2 WHERE NOT EXISTS (SELECT 1 FROM employees WHERE company_id = $1 AND user_id = $2)`,
    [company.companyId, owner],
  );
  await q('UPDATE employees SET hourly_cost_centimes = 6000 WHERE company_id = $1 AND user_id = $2', [company.companyId, owner]);
  await q(`INSERT INTO employees (company_id, display_name, face_photo_path) VALUES ($1, 'Ouvrier sans coût', 'placeholder:web')`, [company.companyId]);
});
const projetCodes = {
  owner: await adminEnrolment(t.db, { companyId: company.companyId, userId: owner, isShop: false, label: 'e2e projets owner' }),
  admin: await adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds.admin, isShop: false, label: 'e2e projets admin' }),
  production: await adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds.production, isShop: false, label: 'e2e projets production' }),
  ventes: await adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds.ventes, isShop: false, label: 'e2e projets ventes' }),
};

// W10a Marchés: links for the owner (go, filing with PIN), ventes (prepares, asks the checks) and the Checker
const marchesCodes = {
  owner: await adminEnrolment(t.db, { companyId: company.companyId, userId: owner, isShop: false, label: 'e2e marches owner' }),
  ventes: await adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds.ventes, isShop: false, label: 'e2e marches ventes' }),
  checker: await adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds.checker, isShop: false, label: 'e2e marches checker' }),
};

// Excel import (plan 2026-11-19 S3): the owner (data.import, partners.edit) imports a customers file
const importsCode = await adminEnrolment(t.db, { companyId: company.companyId, userId: owner, isShop: false, label: 'e2e imports owner' });

// Marchés recommandations / Analyse: the owner's own browser
const recoCodes = { owner: await adminEnrolment(t.db, { companyId: company.companyId, userId: owner, isShop: false, label: 'e2e reco owner' }) };

// Phase B onboarding: separate people who have never signed in, with no seeded legal details or data.
const onboardingCompany = await seedCompany(t, 'Compagnie Premiers pas E2E');
const lockedCompany = await seedCompany(t, 'Compagnie bloquée E2E');
const completionCompany = await seedCompany(t, 'Compagnie progression E2E');
const setupCompany = await seedCompany(t, 'Mise en route E2E');
const sharedPin = await pins.hash('482913');
const shopId = randomUUID();
await t.asAdmin(async (q) => {
  await q('UPDATE users SET display_name = $2 WHERE id = $1', [onboardingCompany.userIds.owner, 'Nadia Exemple']);
  await q('UPDATE users SET display_name = $2 WHERE id = $1', [onboardingCompany.userIds.production, 'أمين مثال']);
  await q('INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)', [onboardingCompany.userIds.owner, ONBOARDING_OWNER_PHONE]);
  await q("UPDATE companies SET plan_state = 'locked' WHERE id = $1", [lockedCompany.companyId]);
  await q("INSERT INTO users (id, display_name, is_shop_account) VALUES ($1, 'Tablette E2E', true)", [shopId]);
  await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [onboardingCompany.companyId, shopId, onboardingCompany.roleIds.worker]);
  // Face selection needs a valid face reference and a PIN, with no earlier login. Each synthetic tile uses the neutral silhouette.
  const sharedPeople = [[onboardingCompany.userIds.worker, 'Samira Exemple'], [onboardingCompany.userIds.magasin, 'Yanis Exemple']] as const;
  for (const [userId, name] of sharedPeople) {
    const faceId = randomUUID();
    await q(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by)
             VALUES ($1, $2, 'face', $3, $4, $5, $6)`, [faceId, onboardingCompany.companyId, SILHOUETTE_MIME, SILHOUETTE_PNG.length, SILHOUETTE_SHA256, userId]);
    await ensureSilhouette(files, onboardingCompany.companyId, faceId);
    await q('UPDATE users SET display_name = $2, face_photo_path = $3 WHERE id = $1', [userId, name, `file:${faceId}`]);
    await q('INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, $2, $3, now())', [userId, sharedPin.hash, sharedPin.salt]);
  }
});
const onboarding = {
  ownerSheet: await issueStaffSheet(t.db, makePasswordHasher(pepper), { companyId: onboardingCompany.companyId, userId: onboardingCompany.userIds.owner }),
  production: await adminEnrolment(t.db, { companyId: onboardingCompany.companyId, userId: onboardingCompany.userIds.production, isShop: false, label: 'e2e onboarding production' }),
  sales: await adminEnrolment(t.db, { companyId: onboardingCompany.companyId, userId: onboardingCompany.userIds.ventes, isShop: false, label: 'e2e onboarding sales' }),
  shared: await adminEnrolment(t.db, { companyId: onboardingCompany.companyId, userId: shopId, isShop: true, label: 'e2e onboarding shared device' }),
  lockedOwner: await adminEnrolment(t.db, { companyId: lockedCompany.companyId, userId: lockedCompany.userIds.owner, isShop: false, label: 'e2e onboarding locked owner' }),
  completionOwner: await adminEnrolment(t.db, { companyId: completionCompany.companyId, userId: completionCompany.userIds.owner, isShop: false, label: 'e2e onboarding completion owner' }),
  setupOwner: await adminEnrolment(t.db, { companyId: setupCompany.companyId, userId: setupCompany.userIds.owner, isShop: false, label: 'e2e onboarding setup owner' }),
};

writeFileSync(STATE_FILE, JSON.stringify({ webCode, phoneDeviceId, customerId: partners.customer, driveCodes, projetCodes, marchesCodes, recoCodes, importsCode, onboarding }));
await app.listen({ host: '127.0.0.1', port: PORT });
console.log(`real API ready on ${PORT}`);
