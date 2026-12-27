// me.permissions, me.company, company settings (0059), plan.status (0060).
import {
  companyCostBasisSwitchGet,
  companyCostBasisSwitchLines,
  companyCostBasisSwitchPreview,
  companyAckInvoicingNotice,
  companyInvoiceNumbering,
  companyLegalGet,
  companyPreviewLegal,
  companySetLegalDetails,
  companySetInvoiceNumberFormat,
  companySetInvoiceStartNumber,
  companySetInvoicingLive,
  companySetConstructionPack,
  companySetPayrollEnabled,
  companySetCashForecast,
  companySetCustomerPortal,
  companySetLockConfirmedOrders,
  companySetPricesIncludeVat,
  companySetCostBasis,
  companySwitchCostBasis,
  meCompany,
  mePermissions,
  planStatus,
  planLegacy,
  planInvoicePrint,
  planSummary,
  PlanSubscription,
  PlanOffers,
  PlanInvoiceItem,
  type z,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { idOf, jsonOf, ok, pageOf } from '../rows.js';

/** app.company_cost_basis_status() -> me.company's costBasis + costBasisStatus (an odd answer -> 500 by the contract). */
function costBasisOf(v: unknown) {
  const j = (v ?? {}) as { costBasis?: unknown; locked?: unknown; vatOnSales?: unknown; ledgerLive?: unknown; vatProrataBp?: unknown };
  return {
    costBasis: j.costBasis as 'ht' | 'ttc',
    costBasisStatus: {
      locked: j.locked === true,
      vatOnSales: j.vatOnSales === true,
      ledgerLive: j.ledgerLive === true,
      vatProrataBp: Number(j.vatProrataBp ?? 10000),
    },
  };
}

export const CORE_ENTRIES = [
  registerOp(mePermissions, {
    // The web shows only the codes available with this plan and the company's enabled modules (the construction pack, payroll,
    // Messages, and the staff's per-company module switches, migration 1494: app.company_disabled_codes()).
    sql: `WITH cfg AS MATERIALIZED (
            SELECT app.construction_pack_on() AS pack_on,
                   (app.payroll_enabled() AND NOT app._payroll_ai_channel()) AS payroll_on,
                   app.construction_pack_codes() AS pack_codes,
                   app.plan_excluded_codes() AS plan_excluded,
                   app.company_disabled_codes() AS module_off,
                   app.team_chat_on() AS team_chat_on
          )
          SELECT ARRAY(SELECT u.c FROM unnest(app.my_permissions()) WITH ORDINALITY AS u(c, n), cfg
                        WHERE (cfg.pack_on OR u.c <> ALL (cfg.pack_codes))
                          AND (cfg.payroll_on OR u.c NOT LIKE 'payroll.%')
                          AND (cfg.team_chat_on OR u.c NOT LIKE 'team_chat.%')
                          AND u.c <> ALL (cfg.plan_excluded)
                          AND NOT EXISTS (SELECT 1 FROM unnest(cfg.module_off) AS p (pat) WHERE u.c LIKE p.pat)
                        ORDER BY u.n) AS codes`,
    params: () => [],
    guard: 'member',
    map: (rows) => (rows[0]?.codes as string[] | undefined) ?? [],
  }),
  registerOp(meCompany, {
    sql: `SELECT c.id::text AS id, c.name, c.invoicing_live, c.lock_confirmed_orders, app.company_prices_include_vat() AS prices_include_vat,
                 c.invoice_number_format, app.is_owner() AS is_owner, app.is_sole_checker() AS sole_checker, c.construction_pack,
                 app.recovery_numbering_notice() AS recovery_numbering_notice,
                 app.payroll_enabled() AS payroll_enabled, app.payroll_in_plan() AS payroll_available,
                 app.cash_forecast_enabled() AS cash_forecast,
                 app.customer_portal_enabled() AS customer_portal, app.customer_portal_in_plan() AS customer_portal_available, c.portal_code,
                 app.company_module_enabled('ubl') AS ubl_enabled,
                 app.company_invoicing_status() AS invoicing_status, app.invoicing_auto_notice() AS invoicing_auto_notice, app.company_cost_basis_status() AS cost_basis_status
            FROM public.companies c
           WHERE c.id = app.current_company_id()`,
    params: () => [],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        id: String(r.id),
        name: String(r.name),
        invoicingLive: r.invoicing_live === true,
        pricesIncludeVat: r.prices_include_vat === true,
        lockConfirmedOrders: r.lock_confirmed_orders === true,
        invoiceNumberFormat: String(r.invoice_number_format),
        isOwner: r.is_owner === true,
        soleChecker: r.sole_checker === true,
        constructionPack: r.construction_pack === true,
        payrollEnabled: r.payroll_enabled === true,
        payrollAvailable: r.payroll_available === true,
        cashForecast: r.cash_forecast === true,
        customerPortal: r.customer_portal === true,
        customerPortalAvailable: r.customer_portal_available === true,
        portalCode: r.portal_code === null || r.portal_code === undefined ? null : String(r.portal_code),
        ublEnabled: r.ubl_enabled === true,
        invoicingStatus: r.invoicing_status as never,
        invoicingAutoNotice: r.invoicing_auto_notice === true,
        ...(r.recovery_numbering_notice === true ? { recoveryNumberingHold: true as const } : {}),
        // 0727: one jsonb from app.company_cost_basis_status() (any member)
        ...costBasisOf(r.cost_basis_status),
      };
    },
  }),
  registerOp(companySetLockConfirmedOrders, {
    sql: `SELECT app.set_company_lock_confirmed_orders($1) AS done`,
    params: (i) => [i.on],
    guard: { permission: 'company.edit' },
    map: ok,
  }),
  registerOp(companySetPricesIncludeVat, {
    sql: `SELECT app.set_company_prices_include_vat($1) AS done`,
    params: (i) => [i.on],
    guard: { permission: 'company.edit' },
    map: ok,
  }),
  // Owner switches (0035 / 0036): the database refuses anyone but the owner (forbidden_role); the
  // contract asks a fresh PIN.
  // 0175: owner only in the database (forbidden_role), fresh PIN in the contract. Not a pack op itself:
  // it must run while the pack is off.
  registerOp(companySetConstructionPack, {
    sql: `SELECT app.set_construction_pack($1) AS pack_on`,
    params: (i) => [i.on],
    guard: 'owner',
    map: (rows) => ({ on: rows[0]?.pack_on === true }),
  }),
  // The owner switches payroll off / back on through an ordinary personal session, including while payroll is off.
  // 0972: on is refused on a plan without payroll (403 plan_upgrade_required).
  registerOp(companySetPayrollEnabled, {
    sql: `SELECT app.set_payroll_enabled($1) AS enabled`,
    params: (i) => [i.on],
    guard: 'owner',
    map: (rows) => ({ on: rows[0]?.enabled === true }),
  }),
  // 1190: W5-2 cash forecast per-company rollout switch (owner only, all plans, no PIN).
  registerOp(companySetCashForecast, {
    sql: `SELECT app.set_cash_forecast($1) AS enabled`,
    params: (i) => [i.on],
    guard: 'owner',
    map: (rows) => ({ on: rows[0]?.enabled === true }),
  }),
  // 1250 (W5-7): owner-only + PIN (stepUp in contract); refused on Atelier (403 plan_upgrade_required).
  registerOp(companySetCustomerPortal, {
    sql: `SELECT app.set_customer_portal($1) AS res`,
    params: (i) => [i.on],
    guard: 'owner',
    map: (rows) => {
      const res = (rows[0]?.res ?? {}) as { on?: unknown; portalCode?: unknown };
      return {
        on: res.on === true,
        portalCode: res.portalCode === null || res.portalCode === undefined ? null : String(res.portalCode),
      };
    },
  }),
  registerOp(companySetInvoicingLive, {
    sql: `SELECT app.set_invoicing_live($1) AS done`,
    params: (i) => [i.on],
    guard: 'owner',
    map: ok,
  }),
  // 0742: owner only in the database (forbidden_role); closes the notice "Facturation officielle activée".
  registerOp(companyAckInvoicingNotice, {
    sql: `SELECT app.ack_invoicing_auto_notice() AS done`,
    params: () => [],
    guard: 'owner',
    map: ok,
  }),
  registerOp(companySetInvoiceNumberFormat, {
    sql: `SELECT app.set_invoice_number_format($1) AS done`,
    params: (i) => [i.format],
    guard: 'owner',
    map: ok,
  }),
  // 1162 (Gate 2): owner only (forbidden_role), fresh PIN; sets the starting next invoice/credit note number
  // for a year (nextNumber = N -> next posted document gets N). Locked (already_decided) once any numbered
  // document of that kind exists in any year; warns if nextNumber <= imported Odoo opening refs in that year.
  registerOp(companySetInvoiceStartNumber, {
    sql: `SELECT app.set_invoice_start_number($1::int, $2::int, $3::app.receivable_kind) AS res`,
    params: (i) => [i.year, i.nextNumber, i.kind ?? 'invoice'],
    guard: 'owner',
    map: (rows) => rows[0]?.res as never,
  }),
  // 2026-12-22: where the invoice series stands for a year, read before the op above. The rows are those the op above
  // reads (posted openings of the year with their own reference, at most 9 digits). One difference: the op above takes
  // the last digits of the reference, so "0450/2026" reads 2026 there. Here a year written last (2026 or 26) or stuck
  // in front of the number is skipped. The counter is read with numbering.view only (its RLS): no row would look like 1.
  registerOp(companyInvoiceNumbering, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('sales.view') AS ok),
          y AS MATERIALIZED (
            SELECT g.ok IS NULL AS checked, coalesce($1::int, extract(year FROM app.today())::int) AS year FROM g
          ),
          refs AS (
            SELECT i.opening_ref AS ref, y.year::text AS yyyy, right(y.year::text, 2) AS yy,
                   substring(i.opening_ref FROM '([0-9]+)$') AS last_digits,
                   substring(i.opening_ref FROM '([0-9]+)[^0-9]+[0-9]+$') AS digits_before
              FROM y
              JOIN public.invoices i
                ON i.company_id = app.current_company_id() AND i.kind = 'opening' AND i.status = 'posted'
               AND i.opening_ref ~ '[0-9]$' AND extract(year FROM i.invoice_date)::int = y.year
          ),
          digits AS (
            SELECT r.ref,
                   CASE WHEN r.last_digits IN (r.yyyy, r.yy) AND r.digits_before NOT IN (r.yyyy, r.yy) THEN r.digits_before
                        WHEN length(r.last_digits) > 5 AND left(r.last_digits, 4) = r.yyyy THEN substr(r.last_digits, 5)
                        ELSE r.last_digits END AS n
              FROM refs r
          ),
          numbered AS (
            SELECT d.ref, CASE WHEN length(d.n) <= 9 THEN d.n::int END AS number FROM digits d
          )
          SELECT y.checked, y.year,
                 EXISTS (SELECT 1 FROM public.invoices i
                          WHERE i.company_id = app.current_company_id() AND i.kind = 'invoice' AND i.number IS NOT NULL) AS started,
                 CASE WHEN app.has_permission('numbering.view')
                      THEN coalesce((SELECT dc.last_number FROM public.document_counters dc
                                      WHERE dc.company_id = app.current_company_id() AND dc.doc_type = 'sales_invoice'
                                        AND dc.year = y.year), 0) + 1 END AS next_number,
                 (SELECT json_build_object('ref', n.ref, 'number', n.number)
                    FROM numbered n WHERE n.number >= 1 ORDER BY n.number DESC, n.ref DESC LIMIT 1) AS highest_imported
            FROM y`,
    params: (i) => [i.year ?? null],
    guard: { permission: 'sales.view' },
    map: (rows) => ({
      year: Number(rows[0]?.year),
      started: rows[0]?.started === true,
      nextNumber: rows[0]?.next_number == null ? null : Number(rows[0].next_number),
      highestImported: (rows[0]?.highest_imported ?? null) as never,
    }),
  }),
  // 0727: the owner's answer to "Votre société récupère-t-elle la TVA sur ses achats ?" (owner only in the
  // database, fresh PIN in the contract, replay-safe), basis_locked once a stock movement exists.
  registerOp(companySetCostBasis, {
    sql: `SELECT app.set_company_cost_basis_once($1::uuid, $2::app.cost_basis)::text AS id`,
    params: (i) => [i.clientEventId, i.basis],
    guard: 'owner',
    map: idOf,
  }),
  // 0728 (W3-A5): dry-run preview of the TTC -> HT switch (owner only, pure read).
  registerOp(companyCostBasisSwitchPreview, {
    sql: `SELECT app.switch_cost_basis_to_ht(true, $1) AS v`,
    params: (i) => [i.vatRecovered],
    guard: 'owner',
    map: (rows) => rows[0]?.v as never,
  }),
  // 0728 (W3-A5): execute the TTC -> HT switch (owner only, fresh PIN, replay-safe).
  registerOp(companySwitchCostBasis, {
    sql: `SELECT app.switch_cost_basis_to_ht_once($1::uuid, $2)::text AS id`,
    params: (i) => [i.clientEventId, i.vatRecovered],
    guard: 'owner',
    map: idOf,
  }),
  // 0728 (W3-A5): stored justification report of the latest switch (costs.view, null when never switched).
  registerOp(companyCostBasisSwitchGet, {
    sql: `SELECT app.cost_basis_switch_latest() AS v`,
    params: () => [],
    guard: { permission: 'costs.view' },
    map: (rows) => (rows[0]?.v ?? null) as never,
  }),
  // 0728 (W3-A5): paged receipt-attribution lines of the switch report (dryRun: true -> owner only, false -> stored).
  registerOp(companyCostBasisSwitchLines, {
    sql: `WITH src AS MATERIALIZED (
            SELECT CASE WHEN $1::boolean
                        THEN app.switch_cost_basis_to_ht(true, $2::text)
                        ELSE app.cost_basis_switch_latest() END AS rep
          ),
          base AS (
            SELECT e AS row_obj, (e ->> 'lineNo')::int AS line_no
              FROM src, LATERAL jsonb_array_elements(coalesce(src.rep -> 'lines', '[]'::jsonb)) e
          ),
          ranked AS (
            SELECT b.row_obj,
                   row_number() OVER (
                     ORDER BY CASE WHEN $3::text = 'asc' THEN b.line_no END ASC,
                              CASE WHEN $3::text = 'desc' THEN b.line_no END DESC,
                              b.line_no ASC
                   ) AS rn
              FROM base b
          ),
          page AS (SELECT r.* FROM ranked r WHERE r.rn > $4::int AND r.rn <= $4::int + $5::int)
          SELECT (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(r.row_obj ORDER BY r.rn) FROM page r) AS list,
                 NULL::json AS groups`,
    params: (i) => [i.dryRun, i.vatRecovered, i.sort.dir, i.offset, i.limit],
    guard: { permission: 'costs.view' },
    map: pageOf,
  }),
  // 0106: the legal details (P-21). company.edit; the shapes are checked again in the database.
  registerOp(companyLegalGet, {
    sql: `SELECT app.company_legal_get() || CASE WHEN $1::boolean THEN jsonb_build_object('fiscal', app.company_fiscal_get()) ELSE '{}'::jsonb END AS v`,
    params: (i) => [i.withFiscal === true],
    guard: { permission: 'company.edit' },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(companySetLegalDetails, {
    sql: `SELECT app.company_set_legal_details($1::jsonb) AS rev`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'company.edit' },
    map: (rows) => ({ legalRev: Number(rows[0]?.rev) }),
  }),
  // 0060: the caller's plan; dates for the owner only (the function returns null for others).
  registerOp(planStatus, {
    sql: `SELECT p.state, p.access, p.is_owner, p.trial_ends_on::text AS trial_ends_on, p.days_left, app.company_plan_tier() AS tier,
                 CASE WHEN p.is_owner THEN app.subscription_payment() END AS subscription_payment,
                 CASE WHEN p.is_owner THEN app.subscription_status() END AS subscription,
                 app.plan_offers() AS offers,
                 CASE WHEN p.is_owner THEN app.subscription_invoices() END AS invoices
            FROM app.plan_status() p`,
    params: () => [],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        state: r.state as 'trial' | 'active' | 'locked',
        access: r.access as 'full' | 'read_only' | 'blocked',
        daysLeft: r.days_left === null || r.days_left === undefined ? null : Number(r.days_left),
        trialEndsOn: r.trial_ends_on === null || r.trial_ends_on === undefined ? null : String(r.trial_ends_on),
        ...(r.subscription_payment && typeof r.subscription_payment === 'object' ? { subscriptionPayment: r.subscription_payment as { rib: string; holder: string; bank: string | null } } : {}),
        ...(r.subscription && typeof r.subscription === 'object' ? { subscription: r.subscription as z.output<typeof PlanSubscription> } : {}),
        ...(r.offers && typeof r.offers === 'object' ? { offers: r.offers as z.output<typeof PlanOffers> } : {}),
        ...(Array.isArray(r.invoices) ? { invoices: r.invoices as z.output<typeof PlanInvoiceItem>[] } : {}),
        isOwner: r.is_owner === true,
        ...(r.tier === 'atelier' || r.tier === 'pro' || r.tier === 'marches' ? { tier: r.tier as 'atelier' | 'pro' | 'marches' } : {}),
      };
    },
  }),
  // 1455: the data of one RISMA invoice for the PDF (owner only; the database checks it again and answers null otherwise).
  registerOp(planInvoicePrint, {
    sql: `SELECT app.subscription_invoice($1) AS v`,
    params: (i) => [i.paymentId],
    guard: 'owner',
    map: (rows) => {
      const v = rows[0]?.v;
      if (!v || typeof v !== 'object') throw new ApiError(404, 'not_found');
      return v as never;
    },
  }),
  // plans: read-only pricing plan summary for Paramètres (tier, logins, monthly AI docs).
  registerOp(planSummary, {
    sql: `SELECT p.tier, p.max_logins, p.active_logins, p.monthly_ai_docs, p.extra_ai_docs, p.used_ai_docs FROM app.plan_summary() p`,
    params: () => [],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        planTier: r.tier as 'atelier' | 'pro' | 'marches',
        maxLogins: r.max_logins === null ? null : Number(r.max_logins),
        activeLogins: Number(r.active_logins),
        monthlyAiDocs: Number(r.monthly_ai_docs),
        extraAiDocs: Number(r.extra_ai_docs),
        usedAiDocs: Number(r.used_ai_docs),
      };
    },
  }),
  // 0424: the locked modules with records, and the caller's codes there (read-only entry of the web).
  // S5: in-app Aperçu letterhead & partner legal details, matching the server PDF (1591).
  registerOp(companyPreviewLegal, {
    sql: `SELECT app.company_preview_legal($1, $2, $3) AS v`,
    params: (i) => [i.kind, i.partnerId, i.invoiceId],
    guard: { anyOf: ['sales.view', 'purchases.view'] },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(planLegacy, {
    sql: `SELECT m.module, m.codes FROM app.plan_legacy_modules() m`,
    params: () => [],
    guard: 'member',
    map: (rows) => rows.map((r) => ({ module: r.module as never, codes: (r.codes as string[] | null) ?? [] })),
  }),
];
