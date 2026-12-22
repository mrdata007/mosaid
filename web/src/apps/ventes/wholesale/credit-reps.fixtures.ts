// Invented credit (GW2c) and reps (GW3) data for tests and Playwright (no company data). The server's figures
// are IMITATED here only so the screens can be driven: the first demo customer has a limit of 1 000,00 DH and
// 800,00 DH already owed (orange); a quote of 1 360,00 DH TTC passes the limit (V-46 alert), confirming stays
// allowed. The rep "Karim Terrain" owns the first two demo customers; rep.quote_create / update / submit are
// replay-safe as the API (same clientEventId + same content -> the first answer).
// 0186 manual credit hold: customers.credit_hold (sales.view) / set_credit_hold (replay-safe, reason required; a new
// reason on a held customer replaces it), rep.credit_holds (own scope only) and holdGuard,
// which makes quotes.confirm / accept and deliveries.post answer 409 credit_hold for a customer on hold.
import {
  companySetCreditWarnPct,
  customersCreditCheck,
  customersCreditHold,
  customersCreditColour,
  customersExposure,
  customersSetCredit,
  customersSetCreditHold,
  customersSetSalesperson,
  customersSetVisit,
  deliveryZonesList,
  deliveryZonesSave,
  membersPick,
  repCreditHolds,
  repCustomers,
  repOrders,
  repQuoteCreate,
  repQuoteGet,
  repQuoteSubmit,
  repQuotes,
  repQuoteUpdate,
  repScopesList,
  repScopesSet,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type FixtureEntry } from '../../../api/transport';
import { DEMO_CUSTOMERS, DEMO_ITEMS, hasUnitPrice } from '../fixtures';
import { refundsServer } from '../refund.fixtures';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const REP_ID = uuid(4100);
export const OFFICE_ID = uuid(4101);
export const REP_ROLE = uuid(4110);
export const VENTES_ROLE_ID = uuid(4111);
export const ZONE_ID = uuid(4200);
/** The rep's customers (the first two demo customers); the third is someone else's. */
export const REP_CUSTOMERS = [DEMO_CUSTOMERS[0]!, DEMO_CUSTOMERS[1]!];
export const OTHER_CUSTOMER = DEMO_CUSTOMERS[2]!;

type Exposure = OpOutput<typeof customersExposure>;
type QuoteLine = OpInput<typeof repQuoteCreate>['lines'][number] & { unitPriceCentimes: number; quoteLineId: string };
interface RepQuote {
  id: string;
  customerId: string;
  lines: QuoteLine[];
  submittedAt: string | null;
  status: 'draft' | 'sent' | 'accepted';
  source: 'office' | 'rep';
  createdAt: string;
}

export interface CreditRepsOptions {
  /** Owed already by the first customer (centimes TTC). Default 80 000 (orange against 100 000). */
  owed?: number;
  /** 0186: customers on manual credit hold at the start (customer id -> reason). */
  holds?: Record<string, string>;
  /** The caller's codes: customers.credit_hold answers 403 without sales.view (the API's guard). Default: allowed. */
  permissions?: readonly string[];
}

/** 0186: one customer's manual credit hold as the server keeps it (since = Casablanca text). */
export interface DemoHold {
  reason: string;
  since: string;
  byName: string;
}

export function creditRepsServer(opts: CreditRepsOptions = {}) {
  let warnPct = 80;
  const limits = new Map<string, { limit: number | null; days: number | null }>([[DEMO_CUSTOMERS[0]!.id, { limit: 100_000, days: 60 }]]);
  const owed = new Map<string, number>([[DEMO_CUSTOMERS[0]!.id, opts.owed ?? 80_000]]);
  const salesperson = new Map<string, string | null>(REP_CUSTOMERS.map((c) => [c.id, REP_ID]));
  const visits = new Map<string, { zoneId: string | null; note: string | null }>([[DEMO_CUSTOMERS[0]!.id, { zoneId: ZONE_ID, note: 'Fermé le vendredi après-midi' }]]);
  const zones = [
    { id: ZONE_ID, name: 'Maârif', position: 1, active: true },
    { id: uuid(4201), name: 'Aïn Sebaâ', position: 2, active: true },
  ];
  const scopes = {
    roles: [
      { roleId: VENTES_ROLE_ID, roleName: 'Ventes', scope: null as 'own' | 'all' | null },
      { roleId: REP_ROLE, roleName: 'Vendeur terrain', scope: null as 'own' | 'all' | null },
    ],
    people: [
      { userId: OFFICE_ID, name: 'Samir Démo', roleId: VENTES_ROLE_ID, scope: null as 'own' | 'all' | null },
      { userId: REP_ID, name: 'Karim Terrain', roleId: REP_ROLE, scope: null as 'own' | 'all' | null },
    ],
  };
  const quotes: RepQuote[] = [];
  const holds = new Map<string, DemoHold>(Object.entries(opts.holds ?? {}).map(([id, reason]) => [id, { reason, since: '2026-11-20T09:30', byName: 'Samir Démo' }]));
  const events = new Map<string, { content: string; answer: { id: string } }>();
  const members = [
    { userId: REP_ID, displayName: 'Karim Terrain', facePhotoPath: null },
    { userId: OFFICE_ID, displayName: 'Samir Démo', facePhotoPath: null },
  ];
  let next = 4300;

  const exposureOf = (customerId: string): Exposure => {
    const l = limits.get(customerId) ?? { limit: null, days: null };
    const invoices = owed.get(customerId) ?? 0;
    const pending = 0;
    const exposure = invoices + pending;
    return {
      customerId,
      creditLimitCentimes: l.limit,
      maxOverdueDays: l.days,
      warnPct,
      invoicesOpenCentimes: invoices,
      pendingInstrumentsCentimes: pending,
      onAccountCentimes: 0,
      receivableCentimes: invoices + pending,
      deliveredNotInvoicedCentimes: 0,
      openOrdersCentimes: 0,
      exposureCentimes: exposure,
      oldestOverdueDays: null,
      bouncedCount: 0,
      bouncedCentimes: 0,
      bouncedUnsettled: false,
      colour: colourOf(l.limit, exposure),
    };
  };
  const colourOf = (limit: number | null, exposure: number) => (limit === null ? 'green' : exposure > limit ? 'red' : exposure * 100 >= limit * warnPct ? 'orange' : 'green') as Exposure['colour'];
  const customerName = (id: string) => DEMO_CUSTOMERS.find((c) => c.id === id)?.name ?? '';
  const mine = (id: string) => salesperson.get(id) === REP_ID;
  const ttc = (lines: readonly QuoteLine[]) => lines.reduce((s, l) => s + Math.round(l.unitPriceCentimes * l.qty * (1 + l.vatRateBp / 10000)), 0);
  const ht = (lines: readonly QuoteLine[]) => lines.reduce((s, l) => s + Math.round(l.unitPriceCentimes * l.qty), 0);
  /** Replay-safe write: same id + same content -> the first answer; other content -> invalid_event. */
  const once = (eventId: string, content: unknown, run: () => { id: string } | { status: number; code: string }) => {
    const key = JSON.stringify(content);
    const seen = events.get(eventId);
    if (seen) return seen.content === key ? { status: 200, body: { data: seen.answer } } : { status: 400, body: { code: 'invalid_event' } };
    const r = run();
    if ('code' in r) return { status: r.status, body: { code: r.code } };
    events.set(eventId, { content: key, answer: r });
    return { status: 200, body: { data: r } };
  };
  const itemName = (id: string | undefined) => DEMO_ITEMS.find((i) => i.id === id)?.name ?? '';

  const entries: FixtureEntry[] = [
    ...refundsServer().entries,
    fixture(customersExposure, (i) => exposureOf(i.customerId)),
    fixture(customersCreditCheck, (i) => {
      const e = exposureOf(i.customerId);
      const total = e.exposureCentimes + i.extraCentimes;
      const overLimit = e.creditLimitCentimes !== null && total > e.creditLimitCentimes;
      return {
        customerId: i.customerId,
        creditLimitCentimes: e.creditLimitCentimes,
        maxOverdueDays: e.maxOverdueDays,
        exposureCentimes: e.exposureCentimes,
        extraCentimes: i.extraCentimes,
        totalAfterCentimes: total,
        oldestOverdueDays: null,
        bouncedUnsettled: false,
        overLimit,
        overDays: false,
        warn: overLimit,
        colour: colourOf(e.creditLimitCentimes, total),
      };
    }),
    fixture(customersCreditColour, (i) => ({ colour: exposureOf(i.customerId).colour })),
    {
      op: customersSetCredit,
      answer: (input) => {
        const i = input as OpInput<typeof customersSetCredit>;
        return once(i.clientEventId, i, () => (limits.set(i.customerId, { limit: i.creditLimitCentimes, days: i.maxOverdueDays }), { id: i.customerId }));
      },
    },
    {
      op: customersCreditHold,
      answer: (input) => {
        const i = input as OpInput<typeof customersCreditHold>;
        // the API: sales.view / payments.view, or a rep (sales.own) for a customer of his own scope
        const p = opts.permissions;
        if (p && !p.includes('sales.view') && !p.includes('payments.view') && !(p.includes('sales.own') && mine(i.customerId))) return { status: 403, body: { code: 'forbidden_role' } };
        const h = holds.get(i.customerId);
        return { status: 200, body: { data: { customerId: i.customerId, onHold: !!h, reason: h?.reason ?? null, since: h?.since ?? null, byName: h?.byName ?? null } } };
      },
    },
    {
      op: customersSetCreditHold,
      answer: (input) => {
        const i = input as OpInput<typeof customersSetCreditHold>;
        return once(i.clientEventId, i, () => {
          if (!DEMO_CUSTOMERS.some((c) => c.id === i.customerId)) return { status: 404, code: 'not_found' };
          if (i.onHold) holds.set(i.customerId, { reason: i.reason.trim(), since: '2026-11-20T10:15', byName: 'Samir Démo' });
          else holds.delete(i.customerId);
          return { id: i.customerId };
        });
      },
    },
    // rep.credit_holds: the held customers of the rep's own scope only (read-only)
    fixture(repCreditHolds, () => [...holds].filter(([id]) => mine(id)).map(([customerId, h]) => ({ customerId, reason: h.reason, since: h.since }))),
    fixture(companySetCreditWarnPct, (i) => ((warnPct = i.pct), { ok: true as const })),
    fixture(customersSetSalesperson, (i) => (salesperson.set(i.customerId, i.userId), { ok: true as const })),
    fixture(customersSetVisit, (i) => (visits.set(i.customerId, { zoneId: i.zoneId, note: i.visitNote }), { ok: true as const })),
    fixture(deliveryZonesList, () => zones.map((z) => ({ ...z })).sort((a, b) => a.position - b.position)),
    fixture(deliveryZonesSave, (i) => {
      let z = i.id ? zones.find((x) => x.id === i.id) : undefined;
      if (!z) {
        z = { id: uuid(next++), name: i.name ?? '', position: i.position ?? zones.length + 1, active: true };
        zones.push(z);
      } else Object.assign(z, Object.fromEntries(Object.entries(i).filter(([key, v]) => key !== 'id' && v !== undefined)));
      return { id: z.id };
    }),
    fixture(membersPick, () => members),
    fixture(repScopesList, () => ({
      roles: scopes.roles.map((r) => ({ ...r, effective: r.roleId === VENTES_ROLE_ID ? ('all' as const) : (r.scope ?? 'own') })),
      people: scopes.people.map((p) => ({ ...p, effective: p.roleId === VENTES_ROLE_ID ? ('all' as const) : (p.scope ?? scopes.roles.find((r) => r.roleId === p.roleId)?.scope ?? 'own') })),
    })),
    {
      op: repScopesSet,
      answer: (input) => {
        const i = input as { roleId?: string | null; userId?: string | null; scope: 'own' | 'all' | null };
        if (i.userId === OFFICE_ID || i.roleId === VENTES_ROLE_ID) return { status: 403, body: { code: 'forbidden_role' } };
        const r = scopes.roles.find((x) => x.roleId === i.roleId);
        const p = scopes.people.find((x) => x.userId === i.userId);
        if (r) r.scope = i.scope;
        else if (p) p.scope = i.scope;
        else return { status: 404, body: { code: 'not_found' } };
        return { status: 200, body: { data: { ok: true } } };
      },
    },
    fixture(repCustomers, () =>
      DEMO_CUSTOMERS.filter((c) => mine(c.id)).map((c) => {
        const v = visits.get(c.id);
        return {
          id: c.id,
          name: c.name,
          photoPath: 'placeholder:odoo-import',
          city: 'Casablanca',
          phone: '0522 00 00 00',
          zoneId: v?.zoneId ?? null,
          zoneName: zones.find((z) => z.id === v?.zoneId)?.name ?? null,
          visitNote: v?.note ?? null,
          salespersonUserId: REP_ID,
          colour: exposureOf(c.id).colour,
          openBalanceCentimes: owed.get(c.id) ?? 0,
        };
      }),
    ),
    fixture(repQuotes, () =>
      quotes
        .filter((q) => mine(q.customerId))
        .slice()
        .reverse()
        .map((q) => ({ id: q.id, displayNumber: null, status: q.status, customerId: q.customerId, customerName: customerName(q.customerId), quoteDate: null, ttcCentimes: ttc(q.lines), source: q.source, createdAt: q.createdAt, submittedAt: q.submittedAt })),
    ),
    fixture(repOrders, () => []),
    fixture(repQuoteGet, (i) => {
      const q = quotes.find((x) => x.id === i.quoteId && mine(x.customerId));
      if (!q) return null;
      return {
        id: q.id,
        displayNumber: null,
        status: q.status,
        customerId: q.customerId,
        customerName: customerName(q.customerId),
        quoteDate: null,
        pricesIncludeVat: false,
        htCentimes: ht(q.lines),
        vatCentimes: ttc(q.lines) - ht(q.lines),
        ttcCentimes: ttc(q.lines),
        source: q.source,
        createdAt: q.createdAt,
        deviceAt: null,
        submittedAt: q.submittedAt,
        submittedDeviceAt: null,
        lines: q.lines.map((l, n) => ({
          quoteLineId: l.quoteLineId,
          position: n + 1,
          itemId: l.itemId ?? null,
          description: itemName(l.itemId),
          unitId: l.unitId ?? null,
          qty: l.qty.toFixed(3),
          unitPriceCentimes: l.unitPriceCentimes,
          vatRateBp: l.vatRateBp,
          ttcCentimes: Math.round(l.unitPriceCentimes * l.qty * (1 + l.vatRateBp / 10000)),
          listPriceCentimes: l.listPriceCentimes ?? null,
          discountBp: l.discountBp ?? null,
          priceSource: l.priceSource ?? 'manual',
        })),
      };
    }),
    {
      op: repQuoteCreate,
      answer: (input) => {
        const i = input as OpInput<typeof repQuoteCreate>;
        const { deviceAt: _d, ...content } = i;
        return once(i.clientEventId, content, () => {
          if (!mine(i.customerId)) return { status: 404, code: 'not_found' };
          if (!i.lines.every(hasUnitPrice)) return { status: 400, code: 'price_required' };
          const q: RepQuote = { id: uuid(next++), customerId: i.customerId, lines: i.lines.map((l) => ({ ...l, quoteLineId: uuid(next++) })), submittedAt: null, status: 'draft', source: 'rep', createdAt: '2026-11-19T09:00:00Z' };
          quotes.push(q);
          return { id: q.id };
        });
      },
    },
    {
      op: repQuoteUpdate,
      answer: (input) => {
        const i = input as OpInput<typeof repQuoteUpdate>;
        const { deviceAt: _d, ...content } = i;
        return once(i.clientEventId, content, () => {
          const q = quotes.find((x) => x.id === i.quoteId && mine(x.customerId));
          if (!q) return { status: 404, code: 'not_found' };
          if (q.submittedAt) return { status: 409, code: 'already_decided' };
          const updated: QuoteLine[] = [];
          for (const l of i.lines) {
            const saved = q.lines.find((old) => old.quoteLineId === l.quoteLineId);
            if (l.quoteLineId && !saved) return { status: 404, code: 'not_found' };
            const unitPriceCentimes = l.unitPriceCentimes ?? saved?.unitPriceCentimes;
            if (unitPriceCentimes === undefined) return { status: 400, code: 'price_required' };
            updated.push({ ...saved, ...l, quoteLineId: saved?.quoteLineId ?? uuid(next++), unitPriceCentimes });
          }
          q.lines = updated;
          return { id: q.id };
        });
      },
    },
    {
      op: repQuoteSubmit,
      answer: (input) => {
        const i = input as OpInput<typeof repQuoteSubmit>;
        return once(i.clientEventId, { quoteId: i.quoteId }, () => {
          const q = quotes.find((x) => x.id === i.quoteId && mine(x.customerId));
          if (!q) return { status: 404, code: 'not_found' };
          if (q.submittedAt) return { status: 409, code: 'already_decided' };
          if (q.lines.length === 0) return { status: 400, code: 'empty_document' };
          q.submittedAt = '2026-11-19T09:30:00Z';
          return { id: q.id };
        });
      },
    },
  ];
  return { entries, quotes, limits, salesperson, visits, zones, scopes, holds, warnPct: () => warnPct };
}

/**
 * 0186: wraps quotes.confirm / quotes.accept / deliveries.post: 409 credit_hold when the document's customer is on
 * manual credit hold (`customerOf` finds it from the op's input), else the wrapped answer.
 */
export function holdGuard(entry: FixtureEntry, server: ReturnType<typeof creditRepsServer>, customerOf: (input: unknown) => string | null): FixtureEntry {
  return {
    op: entry.op,
    answer: (input) => {
      const c = customerOf(input);
      return c !== null && server.holds.has(c) ? { status: 409, body: { code: 'credit_hold' } } : entry.answer(input);
    },
  };
}

/** The customer of a document from its .get entry's answer (e.g. quotes.get for a quoteId). */
export function customerFrom(getEntry: FixtureEntry, toGetInput: (input: unknown) => unknown): (input: unknown) => string | null {
  return (input) => {
    const a = getEntry.answer(toGetInput(input)) as { status: number; body: { data?: { customerId?: string } | null } };
    return a.status === 200 ? (a.body.data?.customerId ?? null) : null;
  };
}

/** Wraps a customers.get / quotes.get / orders.get answer with the 0166 fields (Vendeur, zone, visit note). */
export function withRepFields(entry: FixtureEntry, server: ReturnType<typeof creditRepsServer>): FixtureEntry {
  return {
    op: entry.op,
    answer: (input) => {
      const a = entry.answer(input) as { status: number; body: { data?: Record<string, unknown> | null } };
      const data = a.body.data;
      if (a.status !== 200 || !data) return a;
      const customerId = (data.customerId ?? data.id) as string;
      const rep = server.salesperson.get(customerId) ?? null;
      const name = rep === REP_ID ? 'Karim Terrain' : null;
      if (entry.op.name !== 'customers.get') return { ...a, body: { data: { ...data, salespersonUserId: rep, salespersonName: name } } };
      const v = server.visits.get(customerId);
      return {
        ...a,
        body: { data: { ...data, salespersonUserId: rep, salespersonName: name, zoneId: v?.zoneId ?? null, zoneName: server.zones.find((z) => z.id === v?.zoneId)?.name ?? null, visitNote: v?.note ?? null } },
      };
    },
  };
}
