// me.permissions, me.company, company settings (0059), plan.status (0060).
import {
  companyCostBasisSwitchGet,
  companyCostBasisSwitchLines,
  companyCostBasisSwitchPreview,
  companyAckInvoicingNotice,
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
    // and the staff's per-company module switches, migration 1494: app.company_disabled_codes()).
    sql: `WITH cfg AS MATERIALIZED (
            SELECT app.construction_pack_on() AS pack_on,
                   (app.payroll_enabled() AND NOT app._payroll_ai_channel()) AS payroll_on,
                   app.construction_pack_codes() AS pack_codes,
                   app.plan_excluded_codes() AS plan_excluded,
                   app.company_disabled_codes() AS module_off
          )
          SELECT ARRAY(SELECT u.c FROM unnest(app.my_permissions()) WITH ORDINALITY AS u(c, n), cfg
                        WHERE (cfg.pack_on OR u.c <> ALL (cfg.pack_codes))
                          AND (cfg.payroll_on OR u.c NOT LIKE 'payroll.%')
                          AND u.c <> ALL (cfg.plan_excluded)
                          AND NOT EXISTS (SELECT 1 FROM unnest(cfg.module_off) AS p (pat) WHERE u.c LIKE p.pat)
                        ORDER BY u.n) AS codes`,
    params: () => [],
    guard: 'member',
    map: (rows) => (rows[0]?.codes as string[] | undefined) ?? [],
  }),
  registerOp(meCompany, {
    sql: `SELECT c.id::text AS id, c.name, c.invoicing_live, c.lock_confirmed_orders, app.company_prices_include_vat() AS prices_include_vat,
                 c.invoice_number_format, app.is_owner() AS is_owner, c.construction_pack,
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
    sql: `SELECT app.company_legal_get() AS v`,
    params: () => [],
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
  // S5: in-app Aperçu letterhead & partner legal details, matching the server PDF.
  registerOp(companyPreviewLegal, {
    sql: `WITH g AS (
            SELECT app.require_permission(CASE WHEN $1::text = 'purchase' THEN 'purchases.view' ELSE 'sales.view' END) AS ok
          ),
          inv AS (
            SELECT i.seller_legal, i.buyer_legal
              FROM public.invoices i
             WHERE $1::text = 'sale' AND $3::uuid IS NOT NULL
               AND i.company_id = app.current_company_id() AND i.id = $3::uuid
          ),
          live_seller AS (
            SELECT jsonb_build_object(
              'legal_name', d.legal_name, 'legal_form', d.legal_form, 'capital', d.capital_text,
              'ice', d.ice, 'if', d.tax_id, 'rc', d.trade_register, 'trade_register_city', d.trade_register_city,
              'patente', d.professional_tax, 'cnss', d.cnss_number,
              'address', d.address, 'city', d.city, 'phone', d.phone, 'email', d.email
            ) AS v
              FROM public.company_legal_details d
             WHERE d.company_id = app.current_company_id()
          ),
          cust AS (
            SELECT jsonb_build_object(
              'name', x.name, 'legal_name', x.legal_name, 'ice', x.ice, 'if', x.tax_id,
              'rc', CASE WHEN x.trade_register IS NOT NULL THEN concat_ws(' ', x.trade_register, x.trade_register_city) END,
              'patente', x.professional_tax, 'address', x.address, 'city', x.city, 'phone', x.phone
            ) AS v
              FROM public.customers x
             WHERE $1::text = 'sale' AND $2::uuid IS NOT NULL
               AND x.company_id = app.current_company_id() AND x.id = $2::uuid
          ),
          supp AS (
            SELECT jsonb_build_object(
              'name', x.name, 'legal_name', x.legal_name, 'ice', x.ice, 'if', x.tax_id,
              'rc', CASE WHEN x.trade_register IS NOT NULL THEN concat_ws(' ', x.trade_register, x.trade_register_city) END,
              'patente', x.professional_tax, 'address', x.address, 'city', x.city, 'phone', x.phone
            ) AS v
              FROM public.suppliers x
             WHERE $1::text = 'purchase' AND $2::uuid IS NOT NULL
               AND x.company_id = app.current_company_id() AND x.id = $2::uuid
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT c.name FROM public.companies c WHERE c.id = app.current_company_id()) AS company_name,
                 coalesce(nullif((SELECT inv.seller_legal FROM inv), '{}'::jsonb), (SELECT live_seller.v FROM live_seller)) AS seller,
                 CASE WHEN $1::text = 'purchase'
                      THEN (SELECT supp.v FROM supp)
                      ELSE coalesce(nullif((SELECT inv.buyer_legal FROM inv), '{}'::jsonb), (SELECT cust.v FROM cust))
                 END AS partner
            FROM g`,
    params: (i) => [i.kind, i.partnerId, i.invoiceId],
    guard: { anyOf: ['sales.view', 'purchases.view'] },
    map: (rows) => {
      const r = rows[0] ?? {};
      const pick = (o: unknown, k: string): string | null => {
        if (!o || typeof o !== 'object') return null;
        const v = (o as Record<string, unknown>)[k];
        return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
      };
      const s = r.seller;
      const p = r.partner;
      return {
        companyName: String(r.company_name ?? ''),
        seller: s && typeof s === 'object' ? {
          legalName: pick(s, 'legal_name'),
          legalForm: pick(s, 'legal_form'),
          capital: pick(s, 'capital'),
          ice: pick(s, 'ice'),
          if: pick(s, 'if'),
          rc: pick(s, 'rc'),
          tradeRegisterCity: pick(s, 'trade_register_city'),
          patente: pick(s, 'patente'),
          cnss: pick(s, 'cnss'),
          address: pick(s, 'address'),
          city: pick(s, 'city'),
          phone: pick(s, 'phone'),
          email: pick(s, 'email'),
        } : null,
        partner: p && typeof p === 'object' ? {
          name: pick(p, 'name'),
          legalName: pick(p, 'legal_name'),
          ice: pick(p, 'ice'),
          if: pick(p, 'if'),
          rc: pick(p, 'rc'),
          patente: pick(p, 'patente'),
          address: pick(p, 'address'),
          city: pick(p, 'city'),
          phone: pick(p, 'phone'),
        } : null,
      };
    },
  }),
  registerOp(planLegacy, {
    sql: `SELECT m.module, m.codes FROM app.plan_legacy_modules() m`,
    params: () => [],
    guard: 'member',
    map: (rows) => rows.map((r) => ({ module: r.module as never, codes: (r.codes as string[] | null) ?? [] })),
  }),
];
