// Finance agent V1 API tests (spec §12, §13):
// - No finance_* op in MCP, voice tools, or exports
// - Agent op list contains no write op outside finance_* / company.{enable,disable}_finance_agent
// - Worker has no model client and makes zero outbound network requests; tz_stale refusal
// - Template renderer FR + AR (plurals, Arabic dual/few/many, neutral wording, WhatsApp bidi isolates)
// - Server flag off vs test, PIN step-up on enable, no PIN on disable, per-row read projection
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FINANCE_OPS } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { lists as exportLists } from '../src/export/lists/index.js';
import { reportOps as exportReportOps } from '../src/export/reports.js';
import { LRI, PDI, arCount, renderAlertSummary, renderLetter } from '../src/finance/templates.js';
import { runFinanceWorker } from '../src/finance/worker.js';
import { TOOL_OPS } from '../src/mcp/tools.js';
import { buildServer } from '../src/server.js';
import { VOICE_TOOLS } from '../src/voice-chat/tools.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { isRead } from './read-ops.js';

describe('Finance agent V1 static & boundary pins', () => {
  it('no finance_* op exists in MCP tools, voice tools, or exports (spec §8 & §12)', () => {
    const mcpOps = Object.values(TOOL_OPS).flat();
    for (const op of mcpOps) {
      expect(op).not.toMatch(/^finance_/);
      expect(op).not.toContain('finance_agent');
    }
    const voiceOps = VOICE_TOOLS.flatMap((t) => TOOL_OPS[t] ?? []);
    for (const op of voiceOps) {
      expect(op).not.toMatch(/^finance_/);
    }
    for (const op of [...exportLists.keys(), ...Object.values(exportReportOps)]) {
      expect(op).not.toMatch(/^finance_/);
    }
  });

  it('finance op list contains no write op outside its own finance_* / switch ops (acceptance #7)', () => {
    for (const op of FINANCE_OPS) {
      if (isRead(op.name)) continue;
      expect(op.name).toMatch(/^(finance_(agent|letters|alerts)\.|company\.(enable|disable)_finance_agent$)/);
    }
  });

  it('worker and templates have no model client and no outbound HTTP imports (acceptance #3)', () => {
    const workerSrc = readFileSync(fileURLToPath(new URL('../src/finance/worker.ts', import.meta.url)), 'utf8');
    const tplSrc = readFileSync(fileURLToPath(new URL('../src/finance/templates.ts', import.meta.url)), 'utf8');
    for (const src of [workerSrc, tplSrc]) {
      expect(src).not.toMatch(/@anthropic-ai|anthropic|gemini|undici|node:https?|fetch\(/i);
      expect(src).not.toContain('wa.me');
    }
  });
});

describe('Finance agent V1 FR/AR templates & WhatsApp bidi safety', () => {
  it('renders Arabic plural classes (zero, one, two, few, many) and isolates figures with LRI/PDI', () => {
    const forms = { zero: 'لا يوجد', one: 'زبون واحد', two: 'زبونان', few: '{n} زبناء', many: '{n} زبوناً' };
    expect(arCount(0, forms)).toBe('لا يوجد');
    expect(arCount(1, forms)).toBe('زبون واحد');
    expect(arCount(2, forms)).toBe('زبونان');
    expect(arCount(5, forms)).toBe(`${LRI}5${PDI} زبناء`);
    expect(arCount(15, forms)).toBe(`${LRI}15${PDI} زبوناً`);

    const rendered = renderLetter({
      weekStart: '2026-11-16',
      weekEnd: '2026-11-22',
      notEnoughData: false,
      sections: {
        cashFlow: {
          inTotalCentimes: 4_820_000,
          inCashCentimes: 2_000_000,
          inBankCentimes: 2_820_000,
          outTotalCentimes: 5_190_000,
          outSuppliersCashCentimes: 1_000_000,
          outSuppliersBankCentimes: 4_000_000,
          outExpensesCashCentimes: 190_000,
          outExpensesBankCentimes: 0,
        },
        cashPosition: { cashCentimes: 1_200_000, bankCentimes: 8_500_000, bankAsOf: '2026-11-03', bankStale: true },
        lateCustomers: { totalCount: 3, totalCentimes: 1_240_000, moreCount: 0, visibleForYou: false, top: [] },
        billsDue: { count: 2, totalCentimes: 900_000, moreCount: 0, top: [] },
        vat: {
          computed: true,
          source: 'vat_settled_summary_range',
          collectedCentimes: 400_000,
          deductibleCentimes: 150_000,
          deadline: '2026-11-30',
          reminderDate: '2026-11-20',
        },
        openAlertsCount: 2,
      },
    });

    expect(rendered.fr.asOfLine).toBe('Semaine arrêtée au dimanche 22/11');
    expect(rendered.fr.shareText).toContain('48 200 DH');
    expect(rendered.fr.shareText).toContain('mettez-le à jour');
    expect(rendered.fr.shareText).toContain('hors crédit reporté');
    expect(rendered.fr.shareText).toContain('échéance télédéclaration : 30/11/2026');
    expect(rendered.fr.shareText).toContain('rappel interne : 20/11/2026');
    expect(rendered.fr.shareText).not.toContain('à payer');
    expect(rendered.ar.shareText).toContain(LRI);
    expect(rendered.ar.shareText).toContain(PDI);
    expect(rendered.ar.shareText).toContain('تذكير داخلي');
    expect(rendered.ar.shareText).toContain('زبناء متأخرون');
    expect(rendered.ar.shareText).toContain('نقطتان للمراجعة');
  });

  it('uses neutral wording for A3 cash limit (excess vs all modes, CGI art. 106-II) and A6 cash sale (CGI art. 193)', () => {
    const a3 = renderAlertSummary({
      rule: 'A3_cash_limit',
      supplierName: 'Atlas Bois',
      itemName: null,
      locationName: null,
      amountCentimes: 700_000,
      metrics: { excessCentimes: 200_000, periodKind: 'day', cashDeductionMode: 'excess' },
    });
    expect(a3.fr).toContain('seule la part au-delà perd sa déduction TVA');
    expect(a3.fr).toContain('à vérifier avec votre comptable');
    expect(a3.fr.toLowerCase()).not.toContain('vol');

    // NIT-5: mode = 'all' reflects that the entire payment's deduction may be lost
    const a3All = renderAlertSummary({
      rule: 'A3_cash_limit',
      supplierName: 'Atlas Bois',
      itemName: null,
      locationName: null,
      amountCentimes: 700_000,
      metrics: { excessCentimes: 200_000, periodKind: 'day', cashDeductionMode: 'all' },
    });
    expect(a3All.fr).toContain('la déduction TVA du règlement concerné peut être perdue');
    expect(a3All.fr).toContain('à vérifier avec votre comptable');
    expect(a3All.ar).toContain('قد يفقد الأداء المعني حق خصم الضريبة');

    // 1639: the owner's own rules say the amount and the limit
    const own = (rule: 'B1_bill' | 'B2_expense' | 'B3_payment' | 'B4_till', metrics: Record<string, unknown> = {}) =>
      renderAlertSummary({ rule, supplierName: 'Atlas Bois', itemName: null, locationName: null, amountCentimes: 700_050, metrics: { limitCentimes: 500_000, ...metrics } });
    const NB = '\u00a0'; // an amount never breaks onto two lines
    expect(own('B1_bill').fr).toBe(`Facture fournisseur de 7${NB}000,50${NB}DH (Atlas Bois) : au-dessus de votre limite de 5${NB}000${NB}DH.`);
    expect(own('B2_expense').fr).toBe(`Dépense de 7${NB}000,50${NB}DH : au-dessus de votre limite de 5${NB}000${NB}DH.`);
    expect(own('B3_payment').fr).toBe(`Paiement de 7${NB}000,50${NB}DH à Atlas Bois : au-dessus de votre limite de 5${NB}000${NB}DH.`);
    expect(own('B4_till', { registerName: 'Caisse dépôt' }).fr).toBe(`La caisse « Caisse dépôt » contient 7${NB}000,50${NB}DH : au-dessus de votre limite de 5${NB}000${NB}DH.`);
    expect(own('B4_till').fr).toContain('La caisse contient');
    for (const rule of ['B1_bill', 'B2_expense', 'B3_payment', 'B4_till'] as const) expect(own(rule).ar).toContain(`${LRI}5${NB}000${NB}د.م${PDI}`);

    const a6 = renderAlertSummary({
      rule: 'A6_cash_sale',
      supplierName: null,
      itemName: null,
      locationName: null,
      amountCentimes: 2_500_000,
      metrics: { partnerName: 'Client Nord' },
    });
    expect(a6.fr).toContain('CGI art. 193');
    expect(a6.fr).toContain('6 %');
    expect(a6.fr).toContain('à vérifier avec votre comptable');
    expect(a6.ar).toContain(LRI);
  });
});

describe('Finance agent V1 HTTP API & worker end-to-end', () => {
  let t: TestDb;
  let seeded: SeededCompany;
  let realCo: SeededCompany;
  let pool: DbPool;
  let appOff: ReturnType<typeof buildServer>;
  let appTest: ReturnType<typeof buildServer>;

  const tokens = new Map<string, Session>();
  const sessions: SessionResolver = async (_c, tok) => tokens.get(tok) ?? null;

  beforeAll(async () => {
    t = await createTestDb();
    seeded = await seedCompany(t, 'Seeded Finance Co');
    realCo = await seedCompany(t, 'Real Finance Co');
    await t.asAdmin(async (q) => {
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [seeded.companyId]);
      await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'api test')`, [seeded.companyId]);
    });
    tokens.set('owner-fresh', {
      userId: seeded.userIds.owner,
      companyId: seeded.companyId,
      deviceId: seeded.deviceId,
      pinVerifiedAt: new Date(),
      isShop: false,
    });
    tokens.set('owner-stale', {
      userId: seeded.userIds.owner,
      companyId: seeded.companyId,
      deviceId: seeded.deviceId,
      pinVerifiedAt: new Date(Date.now() - 120 * 60_000),
      isShop: false,
    });
    tokens.set('real-owner', {
      userId: realCo.userIds.owner,
      companyId: realCo.companyId,
      deviceId: realCo.deviceId,
      pinVerifiedAt: new Date(),
      isShop: false,
    });
    tokens.set('seeded-admin', {
      userId: seeded.userIds.admin,
      companyId: seeded.companyId,
      deviceId: seeded.deviceId,
      pinVerifiedAt: new Date(),
      isShop: false,
    });
    pool = poolFor(t, 4);
    appOff = buildServer({ db: pool, config: testConfig({ financeAgent: 'off' }), sessions: mirrorSessions(sessions) });
    appTest = buildServer({ db: pool, config: testConfig({ financeAgent: 'test' }), sessions: mirrorSessions(sessions) });
    await appOff.ready();
    await appTest.ready();
  });

  afterAll(async () => {
    await appOff.close();
    await appTest.close();
    await pool.end();
    await t.db.close();
  });

  it('flag off returns no data; flag test refuses real company; PIN required to turn ON, not OFF', async () => {
    const stOff = await appOff.inject({ method: 'POST', url: '/v1/op/finance_agent.status', headers: bearer('owner-fresh'), payload: {} });
    expect(stOff.statusCode).toBe(200);
    expect(stOff.json().data).toMatchObject({ available: false, enabled: false });

    const cntOff = await appOff.inject({ method: 'POST', url: '/v1/op/finance_alerts.count', headers: bearer('owner-fresh'), payload: {} });
    expect(cntOff.json().data).toEqual({ count: 0 });

    // NIT-3: settings_save refused 409 finance_agent_off when flag is off
    const saveOff = await appOff.inject({
      method: 'POST',
      url: '/v1/op/finance_agent.settings_save',
      headers: bearer('owner-fresh'),
      payload: { letterWeekday: 2, vatRegime: 'encaissement', vatPeriod: 'monthly', confirmVat: false },
    });
    expect(saveOff.statusCode).toBe(409);
    expect(saveOff.json().code).toBe('finance_agent_off');

    // 1639: the owner's own rules, through the API; another role and a switched-off server are refused
    const call = (app: typeof appTest, op: string, who: string, payload: object) => app.inject({ method: 'POST', url: `/v1/op/${op}`, headers: bearer(who), payload });
    expect((await call(appOff, 'finance_agent.own_rules', 'owner-fresh', {})).json().code).toBe('finance_agent_off');
    expect((await call(appTest, 'finance_agent.own_rule_save', 'owner-fresh', { rule: 'B4_till', limitCentimes: 2_000_000 })).json().data).toEqual({ ok: true });
    expect((await call(appTest, 'finance_agent.own_rules', 'owner-fresh', {})).json().data).toEqual([
      { rule: 'B1_bill', limitCentimes: null }, { rule: 'B2_expense', limitCentimes: null }, { rule: 'B3_payment', limitCentimes: null }, { rule: 'B4_till', limitCentimes: 2_000_000 },
    ]);
    expect((await call(appTest, 'finance_agent.own_rule_save', 'owner-fresh', { rule: 'A2_bill', limitCentimes: 5000 })).statusCode).toBe(400);

    // Real company refused under FINANCE_AGENT=test
    const realEnable = await appTest.inject({
      method: 'POST',
      url: '/v1/op/company.enable_finance_agent',
      headers: bearer('real-owner'),
      payload: { noticeVersion: '2026-11-27' },
    });
    expect(realEnable.statusCode).toBe(409);
    expect(realEnable.json().code).toBe('finance_agent_off');

    // Stale PIN refused 401 pin_required on enable
    const staleEnable = await appTest.inject({
      method: 'POST',
      url: '/v1/op/company.enable_finance_agent',
      headers: bearer('owner-stale'),
      payload: { noticeVersion: '2026-11-27' },
    });
    expect(staleEnable.statusCode).toBe(401);
    expect(staleEnable.json().code).toBe('pin_required');

    // Fresh PIN enables
    const okEnable = await appTest.inject({
      method: 'POST',
      url: '/v1/op/company.enable_finance_agent',
      headers: bearer('owner-fresh'),
      payload: { noticeVersion: '2026-11-27' },
    });
    expect(okEnable.statusCode).toBe(200);

    // Worker refuses on stale timezone
    const staleTz = await runFinanceWorker({ pool, mode: 'test', kind: 'both', checkNodeTz: () => false });
    expect(staleTz.refused).toBe('tz_stale');

    // Worker runs with zero outbound HTTP calls (override Node tz check on PCs carrying pre-2026 ICU; PG finance.tz_ok() still runs)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('outbound_network_forbidden_in_v1');
    });
    try {
      const ran = await runFinanceWorker({ pool, mode: 'test', kind: 'both', checkNodeTz: () => true });
      expect(ran.refused).toBeNull();
      expect(ran.failed).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }

    // Owner reads latest letter with rendered FR & AR text (never raw facts)
    const latest = await appTest.inject({ method: 'POST', url: '/v1/op/finance_letters.latest', headers: bearer('owner-fresh'), payload: {} });
    expect(latest.statusCode).toBe(200);
    const letter = latest.json().data.letter;
    expect(letter).toBeTruthy();
    expect(letter.rendered.fr.asOfLine).toContain('Semaine arrêtée au dimanche');
    expect(letter.rendered.ar.asOfLine).toContain(LRI);

    // S-1: non-owner admin gets 403 forbidden_role muting A3_cash_limit or A6_cash_sale
    for (const rule of ['A3_cash_limit', 'A6_cash_sale']) {
      const mRes = await appTest.inject({
        method: 'POST',
        url: '/v1/op/finance_alerts.mute',
        headers: bearer('seeded-admin'),
        payload: { clientEventId: '00000000-0000-4000-8000-000000009099', rule, supplierId: '00000000-0000-4000-8000-000000009098', reason: 'test' },
      });
      expect(mRes.statusCode).toBe(403);
      expect(mRes.json().code).toBe('forbidden_role');
    }

    // Disable requires NO PIN (works with stale PIN!)
    const okDisable = await appTest.inject({
      method: 'POST',
      url: '/v1/op/company.disable_finance_agent',
      headers: bearer('owner-stale'),
      payload: {},
    });
    expect(okDisable.statusCode).toBe(200);

    // NIT-2: after disable, finance_letters.get returns 404 not_found
    const getAfterOff = await appTest.inject({
      method: 'POST',
      url: '/v1/op/finance_letters.get',
      headers: bearer('owner-fresh'),
      payload: { letterId: letter.id },
    });
    expect(getAfterOff.statusCode).toBe(404);
    expect(getAfterOff.json().code).toBe('not_found');
  });
});
