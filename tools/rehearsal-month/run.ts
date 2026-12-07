// Gate #7 Simulated-Month VAT Recount — Runner & CLI Entry Point.
// Runnable BOTH in-process against a Fastify server (tests & --in-process) AND against an HTTP target
// (--target http://...) with a HARD live-host guard refusing production hosts by default and verifying
// the target company is strictly synthetic/rehearsal before executing any write.

import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isIP, isIPv4 } from 'node:net';
import { join, resolve } from 'node:path';
import { checkR4Target, validateR4Target } from '../r4-target.js';
import {
  compareRehearsalVat,
  formatDh,
  recountRehearsalMonth,
  type MosaidLedgerVatReturnRow,
  type MosaidVatActuals,
  type MosaidVatSummaryResponse,
  type RehearsalRecount,
  type VatComparisonResult,
} from './recount.js';
import {
  buildRehearsalScenario,
  isValidMod97Ice,
  type RehearsalItemKey,
  type RehearsalScenario,
} from './scenario.js';
import { buildRehearsalXlsx } from './xlsx-report.js';

export type RehearsalRole = 'owner' | 'ventes' | 'achats' | 'finance' | 'checker' | 'rh';

export interface RehearsalApiClient {
  op<T = Record<string, unknown>>(name: string, role: RehearsalRole, payload?: object): Promise<T>;
}

export interface RehearsalHooks {
  /**
   * Prepare the expense category (mapped in ledger) and proposed expense row
   * (currently no standalone /v1/op/expenses.propose op exists; in-process / DB tests hook here).
   */
  prepareCashExpense?: (ctx: {
    categoryName: string;
    ledgerAccountCode: string;
    totalCentimes: number;
    client: RehearsalApiClient;
  }) => Promise<{ expenseId: string; categoryId: string }>;
  /**
   * Alternatively, for HTTP `--target` runs against a throwaway copy, pass a pre-seeded proposed
   * expense ID and mapped expense category ID so execution does not require direct DB access.
   */
  preseededCashExpense?: {
    readonly expenseId: string;
    readonly categoryId: string;
  };
  /**
   * Prepare synthetic permanent employees + verified statutory 2026 payroll parameters
   * and no-earlier-pay marker so March 2026 payroll run executes end-to-end.
   */
  preparePayroll?: (scenario: RehearsalScenario) => Promise<{ employeeIds: readonly string[] }>;
}

export interface RehearsalStockSnapshot {
  readonly panWh1Qty: number;
  readonly panWh2Qty: number;
  readonly quiWh1Qty: number;
  readonly quiDamagedQty: number;
  readonly expWh1Qty: number;
  readonly panCmupCentimes: number | null;
}

export interface RehearsalPayrollSnapshot {
  readonly runId: string;
  readonly number: string | null;
  readonly status: string;
  readonly payslipCount: number;
  readonly payslipNumbers: readonly string[];
}

export interface RehearsalExecutionResult {
  readonly scenario: RehearsalScenario;
  readonly expected: RehearsalRecount;
  readonly actual: MosaidVatActuals;
  readonly comparison: VatComparisonResult;
  readonly ledgerChecksBlockingDiffs: readonly { code: string; diffCentimes: string; blocking: boolean }[];
  readonly stock: RehearsalStockSnapshot;
  readonly payroll: RehearsalPayrollSnapshot | null;
  readonly generatedAtIso: string;
  readonly invoiceNumbers: Readonly<Record<string, string | null>>;
}

// ---- Hard Live-Host & Synthetic-Company Guards --------------------------------------------------

const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' || host === '[::1]' || (isIPv4(host) && host.startsWith('127.'));

export type RehearsalAddressLookup = (host: string) => Promise<{ address: string }[]>;

/**
 * HARD target URL guard.
 * UNCONDITIONALLY refuses production hosts (mosaid.ma, *.mosaid.ma, production IP, IPv4-mapped IPv6,
 * and any hostname resolving to them via tools/r4-target.ts), even when `--allow-rehearsal-company` is passed.
 * Refuses non-loopback hosts unless `--allow-rehearsal-company` is explicitly passed (for throwaway staging
 * hostnames only; raw non-loopback IPs are always refused).
 */
export async function validateRehearsalTarget(
  targetUrl: string,
  opts: { allowRehearsalCompany?: boolean; addresses?: RehearsalAddressLookup } = {},
): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error(`Invalid rehearsal target URL: ${targetUrl}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('Target URL must be a plain HTTP(S) origin with no credentials, path, query, or hash');
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) throw new Error('Empty rehearsal target hostname');

  // ALWAYS run the canonical R4 production-host and DNS-resolution guard unconditionally.
  const env: NodeJS.ProcessEnv = {
    R4_APP_ORIGIN: parsed.origin,
    R4_ALLOW_TARGET: host,
  };
  validateR4Target(env);
  await checkR4Target(env, opts.addresses);

  if (!opts.allowRehearsalCompany) {
    if (!isLoopbackHost(host)) {
      throw new Error(
        `Refusing non-loopback target host "${host}" without --allow-rehearsal-company (and synthetic company verification)`,
      );
    }
  } else if (isIP(host.replace(/^\[|\]$/g, '')) && !isLoopbackHost(host)) {
    throw new Error(
      `Refusing raw non-loopback IP literal "${host}" — use an explicit rehearsal hostname with --allow-rehearsal-company`,
    );
  }

  return parsed.origin;
}

export const SYNTHETIC_REHEARSAL_ICE_PREFIX = '00999999';

const ALLOWED_SYNTHETIC_COMPANY_NAME_PATTERNS: readonly RegExp[] = [
  /^atelier\s+repetition\s+sarl$/i,
  /\bmosaid\s+rehearsal\b/i,
  /\brehearsal\s+month\b/i,
  /\bsociete\s+(?:de\s+)?repetition\b/i,
];

/**
 * Verifies the authenticated company returned by `me.company` + `company.legal_get` is strictly
 * a dedicated synthetic rehearsal company.
 * Requires BOTH:
 *   1. A valid mod-97 synthetic ICE starting with `00999999` (e.g. `009999999000012`), AND
 *   2. An exact/word-bounded synthetic rehearsal company name (never loose substrings like "test"
 *      that match real Moroccan companies such as Géotest, Labotest, or Batitest).
 */
export function verifySyntheticRehearsalCompany(company: { id: string; name: string; ice?: string | null }): void {
  const normalizedIce = (company.ice ?? '').replace(/\s+/g, '');
  const hasSyntheticIce =
    normalizedIce.startsWith(SYNTHETIC_REHEARSAL_ICE_PREFIX) && isValidMod97Ice(normalizedIce);

  const foldedName = company.name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  const hasSyntheticName = ALLOWED_SYNTHETIC_COMPANY_NAME_PATTERNS.some((re) => re.test(foldedName));

  if (!hasSyntheticIce || !hasSyntheticName) {
    throw new Error(
      `Refusing to run rehearsal writes against non-synthetic company "${company.name}" (id=${company.id}, ice=${company.ice ?? 'null'}). ` +
        `Expected an approved synthetic rehearsal name (e.g. "Atelier Répétition SARL") and a valid mod-97 synthetic ICE starting with "${SYNTHETIC_REHEARSAL_ICE_PREFIX}".`,
    );
  }
}

// ---- HTTP Client Factory ------------------------------------------------------------------------

export function createHttpClient(
  baseUrl: string,
  tokens: string | Readonly<Record<RehearsalRole, string>>,
): RehearsalApiClient {
  const origin = baseUrl.replace(/\/+$/, '');
  return {
    async op<T = Record<string, unknown>>(name: string, role: RehearsalRole, payload: object = {}): Promise<T> {
      const token = typeof tokens === 'string' ? tokens : tokens[role];
      const res = await fetch(`${origin}/v1/op/${name}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { data?: T; code?: string; detail?: string };
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} on ${name} (${role}): ${JSON.stringify(json)}`);
      }
      return json.data as T;
    },
  };
}

// ---- Core End-to-End Simulated Month Executor ---------------------------------------------------

type InvoiceGetResp = {
  id: string;
  displayNumber: string | null;
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  openCentimes: number | null;
  paymentState: string | null;
  lines: { lineId: string; position: number; vatRateBp: number; htCentimes: number; vatCentimes: number; ttcCentimes: number }[];
};

export async function executeRehearsalMonth(
  client: RehearsalApiClient,
  scenario: RehearsalScenario = buildRehearsalScenario(),
  hooks: RehearsalHooks = {},
): Promise<RehearsalExecutionResult> {
  // 0a. Fail-fast BEFORE any API call or write if cash-expense preparation is missing.
  const hasCashExpenseSource =
    typeof hooks.prepareCashExpense === 'function' ||
    (typeof hooks.preseededCashExpense?.expenseId === 'string' &&
      hooks.preseededCashExpense.expenseId.trim().length > 0 &&
      typeof hooks.preseededCashExpense?.categoryId === 'string' &&
      hooks.preseededCashExpense.categoryId.trim().length > 0);
  if (!hasCashExpenseSource) {
    throw new Error(
      'Missing cash expense hook: supply hooks.prepareCashExpense (or preseededCashExpense / --expense-id and --expense-category-id) before running executeRehearsalMonth so no partial writes occur',
    );
  }

  // 0b. Sanity-check all synthetic ICEs satisfy Moroccan mod-97 before touching the API.
  const allIces = [
    scenario.company.ice,
    ...scenario.customers.map((c) => c.ice).filter((x): x is string => x !== null),
    ...scenario.suppliers.map((s) => s.ice),
  ];
  for (const ice of allIces) {
    if (!isValidMod97Ice(ice)) {
      throw new Error(`Invalid synthetic mod-97 ICE in scenario: ${ice}`);
    }
  }

  // 1. Read-only preflight: verify target company is strictly synthetic/rehearsal AND has empty posted books.
  const companyInfo = await client.op<{ id: string; name: string; pricesIncludeVat: boolean; costBasis: string }>('me.company', 'owner');
  const legalInfo = await client.op<{ ice: string | null; legalName: string | null }>('company.legal_get', 'owner');
  verifySyntheticRehearsalCompany({ id: companyInfo.id, name: companyInfo.name, ice: legalInfo.ice });

  const existingInvoices = await client.op<{ rows: unknown[]; total: number }>('invoices.list', 'owner', {
    filters: ['posted'],
    limit: 1,
  });
  const existingBills = await client.op<{ rows: unknown[]; total: number }>('bills.list', 'owner', {
    filters: ['confirmed'],
    limit: 1,
  });
  if (existingInvoices.rows.length > 0 || existingBills.rows.length > 0) {
    throw new Error(
      `Refusing to run rehearsal writes against non-empty company "${companyInfo.name}" ` +
        `(existing posted invoices=${existingInvoices.total}, confirmed bills=${existingBills.total})`,
    );
  }

  if (companyInfo.pricesIncludeVat) {
    throw new Error('Rehearsal scenario requires HT mode (pricesIncludeVat = false)');
  }
  if (companyInfo.costBasis !== 'ht') {
    await client.op('company.set_cost_basis', 'owner', { clientEventId: randomUUID(), basis: 'ht' });
  }

  // 2. Activate general ledger from 2026-01-01 in cash basis (encaissement).
  const settings = await client.op<{ live: boolean; vatRegime: string }>('ledger.settings', 'owner');
  if (!settings.live) {
    await client.op('ledger.activate', 'owner', {
      clientEventId: randomUUID(),
      booksStart: scenario.period.booksStart,
      recoversVat: true,
    });
  }
  if (settings.vatRegime !== 'encaissement') {
    await client.op('ledger.settings_save', 'owner', { fields: { vatRegime: 'encaissement' } });
  }

  // 3. Cash register + opening balance (for cash sales, cash supplier bill > 5 000 DH/day, cash expense).
  const { id: cashRegisterId } = await client.op<{ id: string }>('cash.create_register', 'owner', {
    clientEventId: randomUUID(),
    name: scenario.company.cashRegisterName,
  });
  await client.op('cash.move', 'owner', {
    clientEventId: randomUUID(),
    registerId: cashRegisterId,
    kind: 'opening',
    amountCentimes: scenario.company.cashOpeningCentimes,
    occurredOn: scenario.company.cashOpeningDate,
  });

  // 4. Locations (default warehouse WH1 + secondary depot WH2 + damaged store).
  const locs = await client.op<{ id: string; kind: string; name: string; isDefault: boolean }[]>('locations.list', 'owner');
  const wh1 = locs.find((l) => l.kind === 'warehouse' && l.isDefault) ?? locs.find((l) => l.kind === 'warehouse');
  if (!wh1) throw new Error('Default warehouse location not found');
  const damagedLoc = locs.find((l) => l.kind === 'damaged');
  if (!damagedLoc) throw new Error('Damaged location not found');
  const { id: wh2Id } = await client.op<{ id: string }>('locations.save', 'owner', {
    kind: 'warehouse',
    name: scenario.company.secondaryDepotName,
  });

  // 5. Base unit (piece).
  const units = await client.op<{ id: string; code: string }[]>('units.list', 'owner');
  const baseUnit = units.find((u) => ['pce', 'piece', 'u', 'unite'].includes(u.code.toLowerCase())) ?? units[0];
  if (!baseUnit) throw new Error('No base unit found');

  // Helper to approve any waiting Checker checks for a given subject.
  const approveChecksFor = async (subjectId: string) => {
    const waiting = await client.op<{ id: string; subjectId: string }[]>('checks.waiting', 'checker');
    for (const w of waiting.filter((x) => x.subjectId === subjectId)) {
      await client.op('checks.decide', 'checker', { checkId: w.id, approve: true });
    }
  };

  // 6. Customers (B2B with mod-97 synthetic ICE + Particulier).
  const customerIds: Record<'C1' | 'C2', string> = { C1: '', C2: '' };
  for (const cust of scenario.customers) {
    const { id } = await client.op<{ id: string }>('customers.create', 'owner', {
      name: cust.name,
      legal: {
        isCompany: cust.isCompany,
        ...(cust.ice ? { ice: cust.ice } : {}),
        ...(cust.taxId ? { taxId: cust.taxId } : {}),
        address: cust.address,
        city: cust.city,
        paymentTermsDays: cust.paymentTermsDays,
      },
    });
    customerIds[cust.key] = id;
    await approveChecksFor(id);
  }

  // 7. Suppliers (with mod-97 synthetic ICE + IF).
  const supplierIds: Record<'S1' | 'S2', string> = { S1: '', S2: '' };
  for (const supp of scenario.suppliers) {
    const { id } = await client.op<{ id: string }>('suppliers.create', 'owner', {
      name: supp.name,
      legal: {
        isCompany: true,
        ice: supp.ice,
        taxId: supp.taxId,
        address: supp.address,
        city: supp.city,
      },
    });
    supplierIds[supp.key] = id;
    await approveChecksFor(id);
  }

  // 8. Items (20%, 10%, 0% Art. 92) + Opening stock in WH1.
  const itemIds: Record<RehearsalItemKey, string> = { PAN20: '', QUI20: '', TRP10: '', EXP00: '' };
  for (const it of scenario.items) {
    const { id } = await client.op<{ id: string }>('items.save', 'owner', {
      code: it.code,
      name: it.name,
      itemType: it.itemType,
      baseUnitId: baseUnit.id,
      salePriceCentimes: it.salePriceCentimes,
      saleVatRateBp: it.saleVatRateBp,
    });
    itemIds[it.key] = id;

    if (it.openingQty > 0) {
      await client.op('stock.post', 'owner', {
        clientEventId: randomUUID(),
        itemId: id,
        locationId: wh1.id,
        type: 'opening',
        qtyBase: it.openingQty,
        totalValueCentimes: it.openingTotalValueCentimes,
      });
    }
  }

  // 9. Opening items (kind = 'opening') settled in March -> 0 VAT impact!
  for (const opItem of scenario.openingItems) {
    if (opItem.side === 'customer') {
      const custId = customerIds[opItem.partnerKey as 'C1'];
      const { id: openId } = await client.op<{ id: string }>('customer_open_items.add', 'ventes', {
        clientEventId: randomUUID(),
        customerId: custId,
        reference: opItem.reference,
        amountCentimes: opItem.amountCentimes,
        date: opItem.date,
        dueDate: opItem.dueDate,
      });
      // Confirm 0 VAT on prior-year opening item so ledger.vat_return does not apply unconfirmed default 20% VAT.
      await client.op('ledger.opening_vat_set', 'owner', {
        clientEventId: randomUUID(),
        kind: 'invoice',
        documentId: openId,
        vatCentimes: 0,
        rateBp: 0,
      });
      await client.op('payments.record', 'finance', {
        clientEventId: randomUUID(),
        customerId: custId,
        method: opItem.settlementMethod,
        amountCentimes: opItem.amountCentimes,
        paidOn: opItem.settledOn,
        allocations: [{ documentId: openId, amountCentimes: opItem.amountCentimes }],
      });
    } else {
      const suppId = supplierIds[opItem.partnerKey as 'S1'];
      const { id: openId } = await client.op<{ id: string }>('supplier_open_items.add', 'achats', {
        clientEventId: randomUUID(),
        supplierId: suppId,
        reference: opItem.reference,
        supplierRef: opItem.supplierRef ?? opItem.reference,
        amountCentimes: opItem.amountCentimes,
        date: opItem.date,
        dueDate: opItem.dueDate,
      });
      await client.op('ledger.opening_vat_set', 'owner', {
        clientEventId: randomUUID(),
        kind: 'supplier_invoice',
        documentId: openId,
        vatCentimes: 0,
        rateBp: 0,
      });
      await client.op('supplier_payments.record', 'finance', {
        clientEventId: randomUUID(),
        supplierId: suppId,
        method: opItem.settlementMethod,
        amountCentimes: opItem.amountCentimes,
        paidOn: opItem.settledOn,
        allocations: [{ documentId: openId, amountCentimes: opItem.amountCentimes }],
      });
    }
  }

  // 10. Purchase Order PO-1 -> Receipt BRF (stock in + CMUP update).
  const poSpec = scenario.purchaseOrder;
  const poSuppId = supplierIds[poSpec.supplierKey];
  const { id: po1Id } = await client.op<{ id: string }>('purchase_orders.create', 'achats', {
    clientEventId: randomUUID(),
    supplierId: poSuppId,
    supplierRef: poSpec.supplierRef,
    expectedDate: poSpec.receiptDate,
    lines: poSpec.lines.map((l) => ({
      itemId: itemIds[l.itemKey],
      unitId: baseUnit.id,
      qty: l.qty,
      unitPriceCentimes: l.unitPriceHtCentimes,
      vatRateBp: l.vatRateBp,
    })),
  });
  await client.op('purchase_orders.send', 'achats', { clientEventId: randomUUID(), purchaseOrderId: po1Id });
  const poDetail = await client.op<{
    lines: { poLineId: string; itemId: string; qty: string; lineTotalCentimes: number; vatCentimes: number }[];
  }>('purchase_orders.get', 'achats', { purchaseOrderId: po1Id });

  const { id: receiptId } = await client.op<{ id: string }>('receipts.draft', 'achats', {
    clientEventId: randomUUID(),
    supplierId: poSuppId,
    purchaseOrderId: po1Id,
    lines: poDetail.lines.map((l) => ({
      itemId: l.itemId,
      unitId: baseUnit.id,
      qty: Number(l.qty),
      poLineId: l.poLineId,
    })),
  });
  await client.op('receipts.update', 'achats', {
    clientEventId: randomUUID(),
    receiptId,
    header: {
      supplierId: poSuppId,
      receiptDate: poSpec.receiptDate,
      locationId: wh1.id,
      supplierRef: poSpec.supplierRef,
      purchaseOrderId: po1Id,
    },
    lines: poDetail.lines.map((l) => ({
      itemId: l.itemId,
      unitId: baseUnit.id,
      qty: Number(l.qty),
      poLineId: l.poLineId,
      lineTotalCentimes: l.lineTotalCentimes,
      vatCentimes: l.vatCentimes,
    })),
  });
  await client.op('receipts.post', 'achats', { clientEventId: randomUUID(), receiptId });

  // 11. Stock moves: internal transfer WH1 -> WH2 and scrap to damaged store.
  await client.op('stock.transfer', 'owner', {
    clientEventId: randomUUID(),
    itemId: itemIds[scenario.stockMoves.transfer.itemKey],
    fromLocationId: wh1.id,
    toLocationId: wh2Id,
    qtyBase: scenario.stockMoves.transfer.qty,
  });
  await client.op('stock.scrap', 'owner', {
    clientEventId: randomUUID(),
    itemId: itemIds[scenario.stockMoves.scrap.itemKey],
    fromLocationId: wh1.id,
    qtyBase: scenario.stockMoves.scrap.qty,
    reason: scenario.stockMoves.scrap.reason,
    kind: 'quarantine',
  });

  // 12. Sales invoices (quotes -> orders -> deliveries -> posted invoices + 1 draft) in date order.
  const invoiceDetails = new Map<string, InvoiceGetResp>();
  const invoiceNumbers: Record<string, string | null> = {};

  for (const invSpec of scenario.salesInvoices) {
    const custId = customerIds[invSpec.customerKey];
    let salesOrderId: string | null = null;
    let orderLineIds: string[] = [];

    if (invSpec.flow === 'quote_order_delivery_invoice' || invSpec.flow === 'quote_order_invoice') {
      const { id: quoteId } = await client.op<{ id: string }>('quotes.create', 'owner', {
        clientEventId: randomUUID(),
        customerId: custId,
        lines: invSpec.lines.map((l) => ({
          itemId: itemIds[l.itemKey],
          description: l.description,
          qty: l.qty,
          unitPriceCentimes: l.unitPriceCentimes,
          ...(l.listPriceCentimes !== undefined ? { listPriceCentimes: l.listPriceCentimes } : {}),
          ...(l.discountBp !== undefined ? { discountBp: l.discountBp } : {}),
          priceSource: 'manual' as const,
          vatRateBp: l.vatRateBp,
        })),
      });
      const confirmed = await client.op<{ orderId: string }>('quotes.confirm', 'owner', { quoteId });
      salesOrderId = confirmed.orderId;
      const ord = await client.op<{ lines: { orderLineId: string; position: number; itemId: string | null }[] }>(
        'orders.get',
        'owner',
        { orderId: salesOrderId },
      );
      orderLineIds = ord.lines.sort((a, b) => a.position - b.position).map((l) => l.orderLineId);

      // Delivery note (stock out) for stockable items on quote->order flows.
      const deliverableLines = invSpec.lines
        .map((l, idx) => ({ spec: l, orderLineId: orderLineIds[idx]! }))
        .filter(({ spec }) => scenario.items.find((i) => i.key === spec.itemKey)?.itemType === 'stockable');
      if (deliverableLines.length > 0) {
        const { id: delId } = await client.op<{ id: string }>('deliveries.create', 'ventes', {
          clientEventId: randomUUID(),
          customerId: custId,
          salesOrderId,
          locationId: wh1.id,
          lines: deliverableLines.map(({ spec, orderLineId }) => ({
            itemId: itemIds[spec.itemKey],
            description: spec.description,
            qty: spec.qty,
            salesOrderLineId: orderLineId,
          })),
        });
        await client.op('deliveries.post', 'ventes', { clientEventId: randomUUID(), deliveryNoteId: delId });
      }
    }

    const invoiceActor: RehearsalRole = invSpec.lines.some((l) => (l.discountBp ?? 0) > 0) ? 'owner' : 'ventes';
    const { id: invId } = await client.op<{ id: string }>('invoices.create', invoiceActor, {
      clientEventId: randomUUID(),
      customerId: custId,
      invoiceDate: invSpec.invoiceDate,
      dueDate: invSpec.dueDate,
      salesOrderId,
      lines: invSpec.lines.map((l, idx) => {
        const isService = scenario.items.find((i) => i.key === l.itemKey)?.itemType === 'service';
        return {
          ...(!isService || orderLineIds[idx] ? { itemId: itemIds[l.itemKey] } : {}),
          description: l.description,
          qty: l.qty,
          unitPriceCentimes: l.unitPriceCentimes,
          vatRateBp: l.vatRateBp,
          ...(orderLineIds[idx] ? { salesOrderLineId: orderLineIds[idx] } : {}),
        };
      }),
    });

    const draft = await client.op<InvoiceGetResp>('invoices.get', 'ventes', { invoiceId: invId });
    if (invSpec.status === 'draft') {
      invoiceDetails.set(invSpec.key, draft);
      invoiceNumbers[invSpec.key] = draft.displayNumber;
      continue;
    }

    // Attach CGI Art. 92 proof on any 0% lines before Checker approval.
    const zeroExemptions = draft.lines
      .filter((l) => l.vatRateBp === 0)
      .map((l) => {
        const specLine = invSpec.lines.find((s) => s.position === l.position);
        return {
          lineId: l.lineId,
          article: specLine?.zeroRateArticle ?? ('92' as const),
          reference: specLine?.zeroRateReference ?? 'EXP-REP-ART92',
        };
      });
    if (zeroExemptions.length > 0) {
      await client.op('invoices.update', 'ventes', {
        invoiceId: invId,
        vatExemptions: zeroExemptions,
      });
    }

    const { checkId } = await client.op<{ checkId: string }>('invoices.request_check', 'ventes', { invoiceId: invId });
    await client.op('checks.decide', 'checker', { checkId, approve: true });

    const deliverLoc = invSpec.flow === 'direct_deliver' ? wh1.id : null;
    await client.op('invoices.post', 'ventes', { invoiceId: invId, deliverLocationId: deliverLoc });

    const posted = await client.op<InvoiceGetResp>('invoices.get', 'finance', { invoiceId: invId });
    invoiceDetails.set(invSpec.key, posted);
    invoiceNumbers[invSpec.key] = posted.displayNumber;
  }

  // 13. Customer payments, cheque deposit slips (REM-), clear & bounce (impayé).
  const paymentIds = new Map<string, string>();
  const depositBatches = new Map<string, { depositedOn: string; paymentIds: string[] }>();

  for (const pay of scenario.customerPayments) {
    const inv = invoiceDetails.get(pay.invoiceKey);
    if (!inv) throw new Error(`Invoice ${pay.invoiceKey} missing`);
    const { id: payId } = await client.op<{ id: string }>('payments.record', 'finance', {
      clientEventId: randomUUID(),
      customerId: customerIds[pay.customerKey],
      method: pay.method,
      amountCentimes: pay.amountCentimes,
      paidOn: pay.paidOn,
      ...(pay.method === 'cash' ? { cashRegisterId } : {}),
      ...(pay.method === 'cheque'
        ? {
            instrument: {
              instrumentNumber: pay.instrumentNumber,
              bankName: pay.bankName,
              drawerName: scenario.customers.find((c) => c.key === pay.customerKey)?.name,
            },
          }
        : {}),
      allocations: [{ documentId: inv.id, amountCentimes: pay.amountCentimes }],
    });
    paymentIds.set(pay.key, payId);

    if (pay.depositBatch && pay.depositedOn) {
      const batch = depositBatches.get(pay.depositBatch) ?? { depositedOn: pay.depositedOn, paymentIds: [] };
      batch.paymentIds.push(payId);
      depositBatches.set(pay.depositBatch, batch);
    }
  }

  // Save & complete bank deposit slips (REM-).
  for (const [, batch] of [...depositBatches.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const { id: slipId } = await client.op<{ id: string }>('bank_deposits.save', 'finance', {
      paymentIds: batch.paymentIds,
      bankName: 'Banque Atlas Test',
    });
    await client.op('bank_deposits.done', 'finance', {
      clientEventId: randomUUID(),
      id: slipId,
      depositedOn: batch.depositedOn,
    });
  }

  // Apply final cheque outcomes (cleared vs bounced; portfolio cheque stays deposited).
  for (const pay of scenario.customerPayments) {
    if (pay.method !== 'cheque') continue;
    const payId = paymentIds.get(pay.key)!;
    if (pay.finalStatus === 'cleared' || pay.finalStatus === 'bounced') {
      await client.op('payments.set_status', 'finance', {
        clientEventId: randomUUID(),
        paymentId: payId,
        status: pay.finalStatus,
        statusOn: pay.finalStatusOn ?? pay.paidOn,
      });
    }
  }

  // 14. Credit notes: AV-1 (WITH stock return) & AV-2 (WITHOUT stock return).
  for (const cn of scenario.creditNotes) {
    const orig = invoiceDetails.get(cn.invoiceKey);
    if (!orig) throw new Error(`Original invoice ${cn.invoiceKey} missing`);
    const { id: cnId } = await client.op<{ id: string }>('credit_notes.create', 'ventes', {
      clientEventId: randomUUID(),
      invoiceId: orig.id,
      date: cn.date,
      lines: cn.lines.map((cl) => {
        const line = orig.lines.find((l) => l.position === cl.invoiceLinePosition);
        if (!line) throw new Error(`Line position ${cl.invoiceLinePosition} missing on ${cn.invoiceKey}`);
        return {
          invoiceLineId: line.lineId,
          qty: cl.qty,
          ...(cn.returnTo ? { returnTo: cn.returnTo } : {}),
        };
      }),
    });
    await client.op('credit_notes.post', 'ventes', { clientEventId: randomUUID(), creditNoteId: cnId });
    const postedCn = await client.op<InvoiceGetResp>('invoices.get', 'finance', { invoiceId: cnId });
    invoiceNumbers[cn.key] = postedCn.displayNumber;
  }

  // 15. Supplier bills (BILL-1 from PO-1, BILL-2 partial, BILL-3 unpaid, BILL-4 cash > 5 000 DH/day CGI Art. 106).
  for (const bill of scenario.supplierBills) {
    const suppId = supplierIds[bill.supplierKey];
    const { id: billId } = await client.op<{ id: string }>('bills.propose', 'achats', {
      clientEventId: randomUUID(),
      fileId: null,
      ...(bill.fromPurchaseOrderKey ? { purchaseOrderId: po1Id } : {}),
      header: {
        supplierId: suppId,
        supplierRef: bill.supplierRef,
        invoiceDate: bill.invoiceDate,
        dueDate: bill.dueDate,
        totalCentimes: bill.fromPurchaseOrderKey ? null : bill.ttcCentimes,
        vatCentimes: bill.fromPurchaseOrderKey ? null : bill.vatCentimes,
      },
      lines: bill.fromPurchaseOrderKey
        ? []
        : [
            {
              description: bill.description,
              lineTotalCentimes: bill.ttcCentimes,
              vatCentimes: bill.vatCentimes,
              vatRateBp: bill.vatRateBp,
            },
          ],
    });
    const { checkId } = await client.op<{ checkId: string }>('bills.request_check', 'achats', { billId });
    await client.op('checks.decide', 'checker', { checkId, approve: true });
    await client.op('bills.confirm', 'achats', { clientEventId: randomUUID(), billId });

    if (bill.payment) {
      await client.op('supplier_payments.record', 'finance', {
        clientEventId: randomUUID(),
        supplierId: suppId,
        method: bill.payment.method,
        amountCentimes: bill.payment.amountCentimes,
        paidOn: bill.payment.paidOn,
        ...(bill.payment.method === 'cash' ? { cashRegisterId } : {}),
        allocations: [{ documentId: billId, amountCentimes: bill.payment.amountCentimes }],
      });
    }
  }

  // 16. Cash expense EXP-1 (guaranteed available by Step 0a preflight).
  const { expenseId, categoryId } = hooks.prepareCashExpense
    ? await hooks.prepareCashExpense({
        categoryName: scenario.company.expenseCategoryName,
        ledgerAccountCode: scenario.company.expenseLedgerAccountCode,
        totalCentimes: scenario.cashExpense.ttcCentimes,
        client,
      })
    : hooks.preseededCashExpense!;
  await client.op('expenses.confirm', 'owner', {
    clientEventId: randomUUID(),
    expenseId,
    fields: {
      totalCentimes: scenario.cashExpense.ttcCentimes,
      vatCentimes: scenario.cashExpense.vatCentimes,
      vatRateBp: scenario.cashExpense.vatRateBp,
      expenseDate: scenario.cashExpense.expenseDate,
      paidFrom: 'cash',
      cashRegisterId,
      categoryId,
      supplierId: supplierIds[scenario.cashExpense.supplierKey],
    },
  });

  // 17. March 2026 Monthly Payroll Run (open -> fill -> compute -> check -> post with PIN).
  let payrollSnapshot: RehearsalPayrollSnapshot | null = null;
  if (hooks.preparePayroll) {
    const { employeeIds } = await hooks.preparePayroll(scenario);
    const { id: runId } = await client.op<{ id: string }>('payroll.run_open', 'rh', {
      clientEventId: randomUUID(),
      year: scenario.payroll.year,
      month: scenario.payroll.month,
    });
    const firstEmpSpec = scenario.payroll.employees[0]!;
    if (employeeIds[0] && (firstEmpSpec.bonusCentimes > 0 || firstEmpSpec.restDayOvertimeMinutes > 0)) {
      await client.op('payroll.run_fill', 'rh', {
        clientEventId: randomUUID(),
        runId,
        employeeId: employeeIds[0],
        typed: {
          variables: firstEmpSpec.bonusCentimes > 0 ? [{ rubric: 'prime_imposable', amountCentimes: firstEmpSpec.bonusCentimes }] : [],
          overtimeMinutes: firstEmpSpec.restDayOvertimeMinutes > 0 ? { restDay: firstEmpSpec.restDayOvertimeMinutes } : {},
        },
      });
    }
    const comp = await client.op<{ included: number; excluded: number; blocking: number }>('payroll.run_compute', 'rh', { runId });
    if (comp.blocking > 0) {
      throw new Error(`Payroll run compute reported ${comp.blocking} blocking errors`);
    }
    await client.op('payroll.run_check', 'owner', { clientEventId: randomUUID(), runId });
    await client.op('payroll.run_post', 'owner', { clientEventId: randomUUID(), runId });

    const runView = await client.op<{ status: string; number: string | null }>('payroll.run_get', 'rh', { runId });
    const slips = await client.op<{ id: string; number: string | null; status: string }[]>('payroll.payslips_list', 'rh', { runId });
    payrollSnapshot = {
      runId,
      number: runView.number,
      status: runView.status,
      payslipCount: slips.length,
      payslipNumbers: slips.map((s) => s.number ?? ''),
    };
  }

  // 18. Read Mosaid VAT figures, ledger checks, and stock balances.
  const vatSummary = await client.op<MosaidVatSummaryResponse>('vat.summary', 'finance', {
    year: scenario.period.year,
    month: scenario.period.month,
  });
  const ledgerVatReturn = await client.op<MosaidLedgerVatReturnRow[]>('ledger.vat_return', 'finance', {
    year: scenario.period.year,
    period: scenario.period.month,
  });
  const checks = await client.op<{ code: string; diffCentimes: string; blocking: boolean }[]>('ledger.checks', 'owner', {
    asOf: scenario.period.to,
  });
  const ledgerChecksBlockingDiffs = checks.filter((k) => k.blocking && k.diffCentimes !== '0');

  const onHandPage = await client.op<{ rows: { itemId: string; locationId: string; qtyBase: string }[] }>('stock.on_hand', 'owner', {});
  const qtyAt = (itemKey: RehearsalItemKey, locationId: string) =>
    Number(onHandPage.rows.find((r) => r.itemId === itemIds[itemKey] && r.locationId === locationId)?.qtyBase ?? '0');
  const panItem = await client.op<{ unitCostCentimes: number | null }>('items.get', 'owner', { itemId: itemIds.PAN20 });

  const stock: RehearsalStockSnapshot = {
    panWh1Qty: qtyAt('PAN20', wh1.id),
    panWh2Qty: qtyAt('PAN20', wh2Id),
    quiWh1Qty: qtyAt('QUI20', wh1.id),
    quiDamagedQty: qtyAt('QUI20', damagedLoc.id),
    expWh1Qty: qtyAt('EXP00', wh1.id),
    panCmupCentimes: panItem.unitCostCentimes,
  };

  // 19. Independent pure-TypeScript VAT recount & comparison.
  const expected = recountRehearsalMonth(scenario);
  const actual: MosaidVatActuals = { vatSummary, ledgerVatReturn };
  const comparison = compareRehearsalVat(expected, actual);

  return {
    scenario,
    expected,
    actual,
    comparison,
    ledgerChecksBlockingDiffs,
    stock,
    payroll: payrollSnapshot,
    generatedAtIso: new Date().toISOString().slice(0, 19) + 'Z',
    invoiceNumbers,
  };
}

// ---- Markdown + JSON + XLSX Report Writer -------------------------------------------------------

export function renderMarkdownReport(res: RehearsalExecutionResult): string {
  const { scenario, expected, comparison, stock, payroll, generatedAtIso } = res;
  const lines: string[] = [
    `# Gate #7 — Recalcul TVA Mois Simulé (${scenario.period.year}-${String(scenario.period.month).padStart(2, '0')})`,
    '',
    `- **Société (synthétique)** : ${scenario.company.name} (ICE mod-97 test : \`${scenario.company.ice}\`)`,
    `- **Régime TVA** : \`${scenario.company.vatRegime}\` | **Mode prix / stock** : HT / HT`,
    `- **Généré le** : \`${generatedAtIso}\``,
    `- **Verdict recalcul indépendant** : **${comparison.exactMatch ? 'EXACT MATCH — 0 centime d\'écart sur 100 % des lignes' : `ECART (${comparison.mismatches.length} lignes)`}**`,
    `- **Ledger checks bloquants** : ${res.ledgerChecksBlockingDiffs.length === 0 ? '0 écart' : JSON.stringify(res.ledgerChecksBlockingDiffs)}`,
    `- **Paie mars 2026** : ${payroll ? `${payroll.status} (${payroll.number ?? payroll.runId}, ${payroll.payslipCount} bulletins)` : 'non exécutée'}`,
    '',
    '## Synthèse TVA — Régime des Encaissements (`ledger.vat_return`)',
    '',
    `- **TVA collectée** : \`${expected.ledgerVatReturn.collectedTotalCentimes} c\` (**${formatDh(expected.ledgerVatReturn.collectedTotalCentimes)}**) — 20% : ${formatDh(expected.ledgerVatReturn.collectedByRate[2000]?.vatCentimes ?? 0)}, 10% : ${formatDh(expected.ledgerVatReturn.collectedByRate[1000]?.vatCentimes ?? 0)}, 0% Art. 92 : ${formatDh(expected.ledgerVatReturn.collectedByRate[0]?.vatCentimes ?? 0)}`,
    `- **TVA déductible (CGI Art. 106)** : \`${expected.ledgerVatReturn.deductibleTotalCentimes} c\` (**${formatDh(expected.ledgerVatReturn.deductibleTotalCentimes)}**) — 20% : ${formatDh(expected.ledgerVatReturn.deductibleByRate[2000]?.vatCentimes ?? 0)}, 10% : ${formatDh(expected.ledgerVatReturn.deductibleByRate[1000]?.vatCentimes ?? 0)}`,
    `- **TVA perdue plafond espèces (5 000 DH/j)** : \`${expected.ledgerVatReturn.lostCashCapCentimes} c\` (**${formatDh(expected.ledgerVatReturn.lostCashCapCentimes)}**)`,
    `- **TVA nette à payer** : \`${expected.ledgerVatReturn.dueCentimes} c\` (**${formatDh(expected.ledgerVatReturn.dueCentimes)}**) | **Crédit** : \`${expected.ledgerVatReturn.creditCentimes} c\``,
    '',
    '## Table de réconciliation complète (centimes & DH)',
    '',
    '| Catégorie | Indicateur | Attendu (c) | Mosaid (c) | Écart (c) | Attendu (DH) | Statut |',
    '|---|---|---:|---:|---:|---:|---|',
    ...comparison.rows.map(
      (r) =>
        `| \`${r.category}\` | ${r.label} | ${r.expectedCentimes} | ${r.actualCentimes} | ${r.diffCentimes} | ${formatDh(r.expectedCentimes)} | ${r.status} |`,
    ),
    '',
    '## Contrôle Stock & CMUP',
    '',
    `- \`PAN-20\` : Dépôt principal = **${stock.panWh1Qty}**, Dépôt annexe = **${stock.panWh2Qty}**, CMUP = \`${stock.panCmupCentimes ?? 'n/a'} c\``,
    `- \`QUI-20\` : Dépôt principal = **${stock.quiWh1Qty}**, Rebut / endommagé = **${stock.quiDamagedQty}**`,
    `- \`EXP-00\` : Dépôt principal = **${stock.expWh1Qty}**`,
    '',
  ];
  return lines.join('\n');
}

export async function writeRehearsalReports(
  outDir: string,
  result: RehearsalExecutionResult,
): Promise<{ jsonPath: string; mdPath: string; xlsxPath: string }> {
  const absDir = resolve(outDir);
  mkdirSync(absDir, { recursive: true });
  const stem = `rehearsal-vat-${result.scenario.period.year}-${String(result.scenario.period.month).padStart(2, '0')}`;
  const jsonPath = join(absDir, `${stem}.json`);
  const mdPath = join(absDir, `${stem}.md`);
  const xlsxPath = join(absDir, `${stem}.xlsx`);

  writeFileSync(jsonPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  writeFileSync(mdPath, renderMarkdownReport(result), 'utf8');
  const xlsxBuf = await buildRehearsalXlsx({
    scenario: result.scenario,
    expected: result.expected,
    actual: result.actual,
    comparison: result.comparison,
    generatedAtIso: result.generatedAtIso,
    payrollRunNumber: result.payroll?.number ?? null,
  });
  writeFileSync(xlsxPath, xlsxBuf);

  return { jsonPath, mdPath, xlsxPath };
}

// ---- CLI Entrypoint -----------------------------------------------------------------------------

interface CliArgs {
  inProcess: boolean;
  target: string | null;
  token: string | null;
  allowRehearsalCompany: boolean;
  expenseId: string | null;
  expenseCategoryId: string | null;
  outDir: string;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    inProcess: false,
    target: null,
    token: null,
    allowRehearsalCompany: false,
    expenseId: null,
    expenseCategoryId: null,
    outDir: resolve(process.cwd(), 'rehearsal-out'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--in-process') args.inProcess = true;
    else if (a === '--allow-rehearsal-company') args.allowRehearsalCompany = true;
    else if (a === '--target' && argv[i + 1]) args.target = argv[++i]!;
    else if (a === '--token' && argv[i + 1]) args.token = argv[++i]!;
    else if (a === '--expense-id' && argv[i + 1]) args.expenseId = argv[++i]!;
    else if (a === '--expense-category-id' && argv[i + 1]) args.expenseCategoryId = argv[++i]!;
    else if (a === '--out' && argv[i + 1]) args.outDir = resolve(argv[++i]!);
    else if (a === '--help' || a === '-h') {
      console.log(
        [
          'Usage:',
          '  npx tsx tools/rehearsal-month/run.ts --in-process [--out <dir>]',
          '  npx tsx tools/rehearsal-month/run.ts --target http://127.0.0.1:PORT --token <bearer> --expense-id <uuid> --expense-category-id <uuid> [--allow-rehearsal-company] [--out <dir>]',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI argument: ${a}`);
    }
  }
  return args;
}

async function runInProcessCli(outDir: string): Promise<void> {
  // Dynamically load test DB + Fastify server only when running --in-process.
  const { createTestDb, payrollNoEarlierPay } = await import('../../db/src/testing.js');
  const { seedInvoicing } = await import('../../db/test/fixtures/invoicing.js');
  const { buildServer } = await import('../../api/src/server.js');
  const { bearer, mirrorSessions, poolFor, testConfig } = await import('../../api/test/helpers.js');

  const scenario = buildRehearsalScenario();
  const t = await createTestDb();
  const pool = poolFor(t, 4);
  const contexts = new Map<string, { userId: string; companyId: string; deviceId: string; isShop: boolean }>();
  const sessions = async (_c: unknown, token: string) => {
    const ctx = contexts.get(token);
    return ctx ? { ...ctx, pinVerifiedAt: new Date() } : null;
  };
  const app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();

  try {
    const c = await seedInvoicing(t, scenario.company.name, { live: true, oldRates: false });
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    await t.asAdmin((q) =>
      q(
        `UPDATE company_legal_details
            SET legal_name = $2, legal_form = $3, capital_text = $4, ice = $5, tax_id = $6,
                trade_register = $7, trade_register_city = $8, professional_tax = $9,
                cnss_number = $10, address = $11, city = $12
          WHERE company_id = $1`,
        [
          c.co.companyId,
          scenario.company.name,
          scenario.company.legalForm,
          scenario.company.capitalText,
          scenario.company.ice,
          scenario.company.taxId,
          scenario.company.tradeRegister,
          scenario.company.tradeRegisterCity,
          scenario.company.professionalTax,
          scenario.company.cnssNumber,
          scenario.company.address,
          scenario.company.city,
        ],
      ),
    );

    const tok = (role: RehearsalRole): string => {
      const k = `${c.co.companyId}.${role}`;
      contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
      return k;
    };

    const client: RehearsalApiClient = {
      async op<T = Record<string, unknown>>(name: string, role: RehearsalRole, payload: object = {}): Promise<T> {
        const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(tok(role)), payload });
        const body = res.json() as { data?: T; code?: string };
        if (res.statusCode !== 200) throw new Error(`${name} (${role}) -> ${res.statusCode} ${JSON.stringify(body)}`);
        return body.data as T;
      },
    };

    const result = await executeRehearsalMonth(client, scenario, {
      async prepareCashExpense({ categoryName, ledgerAccountCode, totalCentimes, client: api }) {
        const [cat] = await t.asAdmin((q) =>
          q<{ id: string }>(
            `INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, $2, 'icons/box.svg') RETURNING id::text AS id`,
            [c.co.companyId, categoryName],
          ),
        );
        const accounts = await api.op<{ id: string; code: string }[]>('ledger.accounts', 'owner');
        const acc = accounts.find((a) => a.code === ledgerAccountCode);
        if (!acc) throw new Error(`Ledger account ${ledgerAccountCode} not found`);
        await api.op('ledger.rule_save', 'owner', {
          key: 'expense_default',
          scopeType: 'expense_category',
          scopeId: cat!.id,
          accountId: acc.id,
          vatDeductible: true,
        });
        const [exp] = await t.asUser(c.as('driver'), (q) =>
          q<{ id: string }>(
            `SELECT app.propose_expense($1, 'test/rehearsal-ticket.jpg', NULL, $2::jsonb)::text AS id`,
            [randomUUID(), JSON.stringify({ total_centimes: totalCentimes })],
          ),
        );
        return { expenseId: exp!.id, categoryId: cat!.id };
      },
      async preparePayroll(sc) {
        await t.asAdmin((q) =>
          q(
            `SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable Test', '2026-01-15T09:00:00Z', 'Validation test')
               FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`,
          ),
        );
        await t.asUser({ companyId: c.co.companyId, userId: c.co.userIds.owner, deviceId: c.co.deviceId }, (q) =>
          q('SELECT app.set_payroll_enabled(true)'),
        );
        const employeeIds: string[] = [];
        for (const emp of sc.payroll.employees) {
          const [row] = await t.asAdmin((q) =>
            q<{ id: string }>(
              `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, trade, id_number)
               VALUES ($1, $2, 'p/f.jpg', 0, 'permanent', $3, 'immatricule', '2020-01-01', $4, $5) RETURNING id::text AS id`,
              [c.co.companyId, emp.displayName, emp.cnssNumber, emp.trade, emp.cin],
            ),
          );
          employeeIds.push(row!.id);
          await t.asUser({ companyId: c.co.companyId, userId: c.co.userIds.owner, deviceId: c.co.deviceId }, async (q) => {
            await q(
              `SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', $3, 'manual', '2020-01-01', false, 'cdi')`,
              [randomUUID(), row!.id, emp.monthlyBaseCentimes],
            );
            await q(
              `SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 1, 'marie', '10 rue Test, Casablanca', 'virement')`,
              [randomUUID(), row!.id],
            );
          });
        }
        await payrollNoEarlierPay(t, { companyId: c.co.companyId, userId: c.co.userIds.owner, deviceId: c.co.deviceId }, sc.payroll.year);
        return { employeeIds };
      },
    });

    const files = await writeRehearsalReports(outDir, result);
    console.log(renderMarkdownReport(result));
    console.log('Reports written:', files);
    if (!result.comparison.exactMatch) {
      console.error('VAT MISMATCHES:', result.comparison.mismatches);
      process.exitCode = 1;
    }
  } finally {
    await app.close();
    await pool.end();
    await t.db.close();
  }
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.inProcess) {
    await runInProcessCli(args.outDir);
    return;
  }
  if (!args.target) {
    throw new Error('Specify either --in-process or --target http://... (see --help)');
  }
  const origin = await validateRehearsalTarget(args.target, {
    allowRehearsalCompany: args.allowRehearsalCompany,
  });
  const token = args.token ?? process.env.REHEARSAL_TOKEN;
  if (!token) {
    throw new Error('Provide --token <bearer> or REHEARSAL_TOKEN env var when using --target');
  }
  if (!args.expenseId || !args.expenseCategoryId) {
    throw new Error(
      'HTTP --target mode requires --expense-id <uuid> and --expense-category-id <uuid> upfront (refusing to start partial writes without a pre-seeded proposed expense and mapped category)',
    );
  }
  const client = createHttpClient(origin, token);
  const result = await executeRehearsalMonth(client, buildRehearsalScenario(), {
    preseededCashExpense: {
      expenseId: args.expenseId,
      categoryId: args.expenseCategoryId,
    },
  });
  const files = await writeRehearsalReports(args.outDir, result);
  console.log(renderMarkdownReport(result));
  console.log('Reports written:', files);
  if (!result.comparison.exactMatch) {
    process.exitCode = 1;
  }
}

const isDirectCli =
  typeof process.argv[1] === 'string' &&
  /(?:^|[\\/])tools[\\/]rehearsal-month[\\/]run\.ts$/.test(resolve(process.argv[1]));

if (isDirectCli) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
