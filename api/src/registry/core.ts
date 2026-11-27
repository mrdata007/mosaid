// me.permissions, me.company, company settings (0059), plan.status (0060).
import {
  companyAckInvoicingNotice,
  companyLegalGet,
  companySetLegalDetails,
  companySetInvoiceNumberFormat,
  companySetInvoicingLive,
  companySetConstructionPack,
  companySetLockConfirmedOrders,
  companySetCostBasis,
  meCompany,
  mePermissions,
  planStatus,
  planLegacy,
  planSummary,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { idOf, jsonOf, ok } from '../rows.js';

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
    // 0175 / 0420: construction pack codes (when pack is off) and plan-excluded codes are left out
    // so the web hides gated apps; the database's own permission checks are unchanged.
    sql: `SELECT ARRAY(SELECT u.c FROM unnest(app.my_permissions()) WITH ORDINALITY AS u(c, n)
                         WHERE (app.construction_pack_on() OR u.c <> ALL (app.construction_pack_codes()))
                           AND u.c <> ALL (app.plan_excluded_codes())
                         ORDER BY u.n) AS codes`,
    params: () => [],
    guard: 'member',
    map: (rows) => (rows[0]?.codes as string[] | undefined) ?? [],
  }),
  registerOp(meCompany, {
    sql: `SELECT c.id::text AS id, c.name, c.invoicing_live, c.lock_confirmed_orders, app.company_prices_include_vat() AS prices_include_vat,
                 c.invoice_number_format, app.is_owner() AS is_owner, c.construction_pack,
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
        invoicingStatus: r.invoicing_status as never,
        invoicingAutoNotice: r.invoicing_auto_notice === true,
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
  // 0727: the owner's answer to "Votre société récupère-t-elle la TVA sur ses achats ?" (owner only in the
  // database, fresh PIN in the contract, replay-safe); basis_locked once a stock movement exists.
  registerOp(companySetCostBasis, {
    sql: `SELECT app.set_company_cost_basis_once($1::uuid, $2::app.cost_basis)::text AS id`,
    params: (i) => [i.clientEventId, i.basis],
    guard: 'owner',
    map: idOf,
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
    sql: `SELECT p.state, p.access, p.is_owner, p.trial_ends_on::text AS trial_ends_on, p.days_left, app.company_plan_tier() AS tier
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
        isOwner: r.is_owner === true,
        ...(r.tier === 'atelier' || r.tier === 'pro' || r.tier === 'marches' ? { tier: r.tier as 'atelier' | 'pro' | 'marches' } : {}),
      };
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
        maxLogins: Number(r.max_logins),
        activeLogins: Number(r.active_logins),
        monthlyAiDocs: Number(r.monthly_ai_docs),
        extraAiDocs: Number(r.extra_ai_docs),
        usedAiDocs: Number(r.used_ai_docs),
      };
    },
  }),
  // 0424: the locked modules with records, and the caller's codes there (read-only entry of the web).
  registerOp(planLegacy, {
    sql: `SELECT m.module, m.codes FROM app.plan_legacy_modules() m`,
    params: () => [],
    guard: 'member',
    map: (rows) => rows.map((r) => ({ module: r.module as never, codes: (r.codes as string[] | null) ?? [] })),
  }),
];
