// Gate #7 Simulated-Month VAT Recount — Independent Pure-TypeScript Recomputation.
// STRICT ISOLATION: ZERO imports from api/, db/, or contract/ VAT/ledger calculators.
// All arithmetic is performed in exact integer centimes using BigInt half-away-from-zero rounding
// matching Moroccan CGI / EN 16931 BR-CO-17 per-rate VAT rounding (docs/launch/golden-cases.md).

import type {
  RehearsalSaleLineInput,
  RehearsalScenario,
} from './scenario.js';

/** Exact half-away-from-zero integer division: round(num / den). */
export function roundHalfAwayFromZero(num: bigint, den: bigint): number {
  if (den <= 0n) throw new Error('roundHalfAwayFromZero: denominator must be positive');
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const q = absNum / den;
  const r = absNum % den;
  const rounded = r * 2n >= den ? q + 1n : q;
  return Number(neg ? -rounded : rounded);
}

/** Convert a decimal quantity (up to 3 decimals) into exact millesimals for BigInt arithmetic. */
function qtyToMilli(qty: number): bigint {
  return BigInt(Math.round(qty * 1000));
}

export interface ComputedSaleLine {
  readonly position: number;
  readonly itemKey: string;
  readonly description: string;
  readonly qty: number;
  readonly unitPriceCentimes: number;
  readonly listPriceCentimes: number | null;
  readonly discountBp: number | null;
  readonly vatRateBp: 2000 | 1000 | 0;
  readonly htCentimes: number;
  readonly initVatCentimes: number;
  readonly perRateAdjCentimes: number;
  readonly vatCentimes: number;
  readonly ttcCentimes: number;
}

export interface RateBucket {
  readonly vatRateBp: number;
  readonly baseHtCentimes: number;
  readonly vatCentimes: number;
}

export interface ComputedSaleDocument {
  readonly key: string;
  readonly kind: 'invoice' | 'credit_note';
  readonly customerKey: 'C1' | 'C2';
  readonly date: string;
  readonly status: 'posted' | 'draft';
  readonly correctsInvoiceKey?: string;
  readonly returnTo?: 'stock';
  readonly lines: readonly ComputedSaleLine[];
  readonly htCentimes: number;
  readonly vatCentimes: number;
  readonly ttcCentimes: number;
  readonly vatBreakdown: readonly RateBucket[];
}

export interface ComputedPurchaseDocument {
  readonly key: string;
  readonly source: 'supplier_invoice' | 'expense';
  readonly supplierKey: 'S1' | 'S2';
  readonly supplierRef: string;
  readonly date: string;
  readonly description: string;
  readonly vatRateBp: 2000 | 1000 | 0;
  readonly htCentimes: number;
  readonly vatCentimes: number;
  readonly ttcCentimes: number;
}

export interface ComputedSettlementEvent {
  readonly key: string;
  readonly side: 'collected' | 'deductible';
  readonly source: 'customer_payment' | 'credit_note_reversal' | 'supplier_payment' | 'cash_expense' | 'opening_settlement';
  readonly date: string;
  readonly partnerKey: string;
  readonly documentKey: string;
  readonly method: 'transfer' | 'cash' | 'cheque' | 'credit_note';
  readonly status: 'cleared' | 'deposited' | 'bounced';
  readonly countedForCashVat: boolean;
  readonly amountCentimes: number;
  readonly eligibleGrossCentimes: number;
  readonly vatRateBp: number | null;
  readonly collectedVatCentimes: number;
  readonly deductiblePreCapVatCentimes: number;
  readonly deductibleLedgerVatCentimes: number;
  readonly lostCashCapVatCentimes: number;
  readonly note: string;
}

export interface DebitSummaryLine {
  readonly side: 'collected' | 'deductible';
  readonly source: 'invoice' | 'credit_note' | 'supplier_invoice' | 'expense';
  readonly vatRateBp: number;
  readonly baseHtCentimes: number;
  readonly vatCentimes: number;
}

export interface RehearsalRecount {
  readonly period: { readonly year: number; readonly month: number; readonly from: string; readonly to: string };
  readonly salesDocuments: readonly ComputedSaleDocument[];
  readonly purchaseDocuments: readonly ComputedPurchaseDocument[];
  readonly settlements: readonly ComputedSettlementEvent[];
  readonly debitSummary: {
    readonly lines: readonly DebitSummaryLine[];
    readonly collectedByRate: Readonly<Record<number, { readonly baseHtCentimes: number; readonly vatCentimes: number }>>;
    readonly deductibleByRate: Readonly<Record<number, { readonly baseHtCentimes: number; readonly vatCentimes: number }>>;
    readonly collectedTotalCentimes: number;
    readonly deductibleTotalCentimes: number;
    readonly netVatCentimes: number;
  };
  readonly cashSummarySettled: {
    readonly collectedCentimes: number;
    readonly deductiblePreCapCentimes: number;
    readonly openingSettled: {
      readonly collected: { readonly count: number; readonly totalCentimes: number };
      readonly deductible: { readonly count: number; readonly totalCentimes: number };
    };
  };
  readonly ledgerVatReturn: {
    readonly collectedByRate: Readonly<Record<number, { readonly baseCentimes: number; readonly vatCentimes: number }>>;
    readonly deductibleByRate: Readonly<Record<number, { readonly baseCentimes: number; readonly vatCentimes: number }>>;
    readonly collectedTotalCentimes: number;
    readonly deductibleTotalCentimes: number;
    readonly lostCashCapCentimes: number;
    readonly dueCentimes: number;
    readonly creditCentimes: number;
  };
}

/**
 * Compute HT-mode lines with GA-09 single-round line discounts and EN 16931 BR-CO-17 per-rate VAT rounding.
 * Delta (rate_vat - sum(init_line_vat)) is distributed +/- 1 centime ordered by line_ht DESC, position ASC.
 */
export function computeHtLines(lines: readonly RehearsalSaleLineInput[]): {
  lines: ComputedSaleLine[];
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  vatBreakdown: RateBucket[];
} {
  type WorkLine = {
    input: RehearsalSaleLineInput;
    ht: number;
    initVat: number;
    adj: number;
  };

  const work: WorkLine[] = lines.map((line) => {
    const qMilli = qtyToMilli(line.qty);
    const ht =
      line.listPriceCentimes !== undefined && line.discountBp !== undefined
        ? roundHalfAwayFromZero(
            qMilli * BigInt(line.listPriceCentimes) * BigInt(10_000 - line.discountBp),
            1_000n * 10_000n,
          )
        : roundHalfAwayFromZero(qMilli * BigInt(line.unitPriceCentimes), 1_000n);
    const initVat = roundHalfAwayFromZero(BigInt(ht) * BigInt(line.vatRateBp), 10_000n);
    return { input: line, ht, initVat, adj: 0 };
  });

  // Group by VAT rate ascending and apply per-rate rounding adjustment.
  const rates = [...new Set(work.map((w) => w.input.vatRateBp))].sort((a, b) => a - b);
  const vatBreakdown: RateBucket[] = [];

  for (const rateBp of rates) {
    const group = work.filter((w) => w.input.vatRateBp === rateBp);
    const sumHt = group.reduce((s, w) => s + w.ht, 0);
    const sumInitVat = group.reduce((s, w) => s + w.initVat, 0);
    const targetVat = roundHalfAwayFromZero(BigInt(sumHt) * BigInt(rateBp), 10_000n);
    let diff = targetVat - sumInitVat;

    if (diff !== 0) {
      const ordered = [...group].sort((a, b) => b.ht - a.ht || a.input.position - b.input.position);
      const step = diff > 0 ? 1 : -1;
      let idx = 0;
      while (diff !== 0) {
        ordered[idx % ordered.length]!.adj += step;
        diff -= step;
        idx++;
      }
    }

    vatBreakdown.push({
      vatRateBp: rateBp,
      baseHtCentimes: sumHt,
      vatCentimes: targetVat,
    });
  }

  const computed: ComputedSaleLine[] = work.map((w) => {
    const vat = w.initVat + w.adj;
    return {
      position: w.input.position,
      itemKey: w.input.itemKey,
      description: w.input.description,
      qty: w.input.qty,
      unitPriceCentimes: w.input.unitPriceCentimes,
      listPriceCentimes: w.input.listPriceCentimes ?? null,
      discountBp: w.input.discountBp ?? null,
      vatRateBp: w.input.vatRateBp,
      htCentimes: w.ht,
      initVatCentimes: w.initVat,
      perRateAdjCentimes: w.adj,
      vatCentimes: vat,
      ttcCentimes: w.ht + vat,
    };
  });

  const htCentimes = computed.reduce((s, l) => s + l.htCentimes, 0);
  const vatCentimes = computed.reduce((s, l) => s + l.vatCentimes, 0);
  const ttcCentimes = computed.reduce((s, l) => s + l.ttcCentimes, 0);

  return { lines: computed, htCentimes, vatCentimes, ttcCentimes, vatBreakdown };
}

/**
 * Independent full-month VAT recount computed strictly from scenario inputs.
 */
export function recountRehearsalMonth(scenario: RehearsalScenario): RehearsalRecount {
  const { from, to, year, month } = scenario.period;
  const inMonth = (date: string) => date >= from && date <= to;

  // 1. Compute all sales invoices (HT mode, per-rate VAT rounding).
  const invoiceMap = new Map<string, ComputedSaleDocument>();
  const salesDocuments: ComputedSaleDocument[] = [];

  for (const inv of scenario.salesInvoices) {
    const calc = computeHtLines(inv.lines);
    const doc: ComputedSaleDocument = {
      key: inv.key,
      kind: 'invoice',
      customerKey: inv.customerKey,
      date: inv.invoiceDate,
      status: inv.status,
      lines: calc.lines,
      htCentimes: calc.htCentimes,
      vatCentimes: calc.vatCentimes,
      ttcCentimes: calc.ttcCentimes,
      vatBreakdown: calc.vatBreakdown,
    };
    invoiceMap.set(inv.key, doc);
    salesDocuments.push(doc);
  }

  // 2. Compute credit notes (exact cumulative per-rate rounding against original invoice).
  const creditNotesByInvoice = new Map<string, ComputedSaleDocument[]>();
  const cumulativeCreditedByInvoiceRate = new Map<string, { ht: number; vat: number }>();

  for (const cn of scenario.creditNotes) {
    const orig = invoiceMap.get(cn.invoiceKey);
    if (!orig) throw new Error(`Unknown invoice ${cn.invoiceKey} for credit note ${cn.key}`);

    const cnInputs: RehearsalSaleLineInput[] = cn.lines.map((cl, idx) => {
      const origLine = orig.lines.find((l) => l.position === cl.invoiceLinePosition);
      if (!origLine) throw new Error(`Unknown line position ${cl.invoiceLinePosition} on ${cn.invoiceKey}`);
      return {
        position: idx + 1,
        itemKey: origLine.itemKey as RehearsalSaleLineInput['itemKey'],
        description: origLine.description,
        qty: cl.qty,
        unitPriceCentimes: origLine.unitPriceCentimes,
        ...(origLine.listPriceCentimes !== null ? { listPriceCentimes: origLine.listPriceCentimes } : {}),
        ...(origLine.discountBp !== null ? { discountBp: origLine.discountBp } : {}),
        vatRateBp: origLine.vatRateBp,
      };
    });

    const baseCalc = computeHtLines(cnInputs);
    // Apply cumulative per-rate VAT adjustment if multiple partial credit notes exist on the same invoice.
    const adjustedLines: ComputedSaleLine[] = baseCalc.lines.map((l) => ({ ...l }));
    const adjustedBreakdown: RateBucket[] = [];
    for (const bucket of baseCalc.vatBreakdown) {
      const k = `${cn.invoiceKey}:${bucket.vatRateBp}`;
      const prev = cumulativeCreditedByInvoiceRate.get(k) ?? { ht: 0, vat: 0 };
      const cumHt = prev.ht + bucket.baseHtCentimes;
      const cumTargetVat = roundHalfAwayFromZero(BigInt(cumHt) * BigInt(bucket.vatRateBp), 10_000n);
      const cnVat = cumTargetVat - prev.vat;
      const delta = cnVat - bucket.vatCentimes;
      if (delta !== 0) {
        const firstLine = adjustedLines.find((l) => l.vatRateBp === bucket.vatRateBp);
        if (firstLine) {
          const idx = adjustedLines.indexOf(firstLine);
          adjustedLines[idx] = {
            ...firstLine,
            perRateAdjCentimes: firstLine.perRateAdjCentimes + delta,
            vatCentimes: firstLine.vatCentimes + delta,
            ttcCentimes: firstLine.htCentimes + firstLine.vatCentimes + delta,
          };
        }
      }
      cumulativeCreditedByInvoiceRate.set(k, { ht: cumHt, vat: cumTargetVat });
      adjustedBreakdown.push({
        vatRateBp: bucket.vatRateBp,
        baseHtCentimes: bucket.baseHtCentimes,
        vatCentimes: cnVat,
      });
    }

    const cnDoc: ComputedSaleDocument = {
      key: cn.key,
      kind: 'credit_note',
      customerKey: orig.customerKey,
      date: cn.date,
      status: 'posted',
      correctsInvoiceKey: cn.invoiceKey,
      ...(cn.returnTo ? { returnTo: cn.returnTo } : {}),
      lines: adjustedLines,
      htCentimes: adjustedLines.reduce((s, l) => s + l.htCentimes, 0),
      vatCentimes: adjustedLines.reduce((s, l) => s + l.vatCentimes, 0),
      ttcCentimes: adjustedLines.reduce((s, l) => s + l.ttcCentimes, 0),
      vatBreakdown: adjustedBreakdown,
    };
    salesDocuments.push(cnDoc);
    const list = creditNotesByInvoice.get(cn.invoiceKey) ?? [];
    list.push(cnDoc);
    creditNotesByInvoice.set(cn.invoiceKey, list);
  }

  // 3. Purchase documents (supplier bills + cash expense).
  const purchaseDocuments: ComputedPurchaseDocument[] = [
    ...scenario.supplierBills.map((b) => ({
      key: b.key,
      source: 'supplier_invoice' as const,
      supplierKey: b.supplierKey,
      supplierRef: b.supplierRef,
      date: b.invoiceDate,
      description: b.description,
      vatRateBp: b.vatRateBp,
      htCentimes: b.htCentimes,
      vatCentimes: b.vatCentimes,
      ttcCentimes: b.ttcCentimes,
    })),
    {
      key: scenario.cashExpense.key,
      source: 'expense' as const,
      supplierKey: scenario.cashExpense.supplierKey,
      supplierRef: scenario.cashExpense.key,
      date: scenario.cashExpense.expenseDate,
      description: scenario.cashExpense.description,
      vatRateBp: scenario.cashExpense.vatRateBp,
      htCentimes: scenario.cashExpense.htCentimes,
      vatCentimes: scenario.cashExpense.vatCentimes,
      ttcCentimes: scenario.cashExpense.ttcCentimes,
    },
  ];

  // 4. Debit-basis summary (matches vat.summary.lines: posted invoices, credit notes, confirmed bills, confirmed expenses in March).
  const debitMap = new Map<string, { side: 'collected' | 'deductible'; source: DebitSummaryLine['source']; vatRateBp: number; baseHt: number; vat: number }>();
  const addDebit = (side: 'collected' | 'deductible', source: DebitSummaryLine['source'], vatRateBp: number, baseHt: number, vat: number) => {
    const k = `${side}|${source}|${vatRateBp}`;
    const cur = debitMap.get(k) ?? { side, source, vatRateBp, baseHt: 0, vat: 0 };
    cur.baseHt += baseHt;
    cur.vat += vat;
    debitMap.set(k, cur);
  };

  for (const doc of salesDocuments) {
    if (doc.status !== 'posted' || !inMonth(doc.date)) continue;
    const sign = doc.kind === 'credit_note' ? -1 : 1;
    for (const b of doc.vatBreakdown) {
      addDebit('collected', doc.kind, b.vatRateBp, sign * b.baseHtCentimes, sign * b.vatCentimes);
    }
  }
  for (const p of purchaseDocuments) {
    if (!inMonth(p.date)) continue;
    addDebit('deductible', p.source, p.vatRateBp, p.htCentimes, p.vatCentimes);
  }

  const debitLines: DebitSummaryLine[] = [...debitMap.values()]
    .map((v) => ({
      side: v.side,
      source: v.source,
      vatRateBp: v.vatRateBp,
      baseHtCentimes: v.baseHt,
      vatCentimes: v.vat,
    }))
    .sort((a, b) => a.side.localeCompare(b.side) || a.source.localeCompare(b.source) || a.vatRateBp - b.vatRateBp);

  const debitCollectedByRate: Record<number, { baseHtCentimes: number; vatCentimes: number }> = {};
  const debitDeductibleByRate: Record<number, { baseHtCentimes: number; vatCentimes: number }> = {};
  for (const l of debitLines) {
    const target = l.side === 'collected' ? debitCollectedByRate : debitDeductibleByRate;
    const cur = target[l.vatRateBp] ?? { baseHtCentimes: 0, vatCentimes: 0 };
    target[l.vatRateBp] = {
      baseHtCentimes: cur.baseHtCentimes + l.baseHtCentimes,
      vatCentimes: cur.vatCentimes + l.vatCentimes,
    };
  }
  const debitCollectedTotal = debitLines.filter((l) => l.side === 'collected').reduce((s, l) => s + l.vatCentimes, 0);
  const debitDeductibleTotal = debitLines.filter((l) => l.side === 'deductible').reduce((s, l) => s + l.vatCentimes, 0);

  // 5. Cash-basis settlements & CGI Art. 106 cash cap recomputation.
  const settlements: ComputedSettlementEvent[] = [];

  // 5a. Opening settlements (excluded from VAT, tracked separately in openingSettled).
  let openCustCount = 0;
  let openCustTotal = 0;
  let openSuppCount = 0;
  let openSuppTotal = 0;

  for (const opItem of scenario.openingItems) {
    if (!inMonth(opItem.settledOn)) continue;
    if (opItem.side === 'customer') {
      openCustCount += 1;
      openCustTotal += opItem.amountCentimes;
    } else {
      openSuppCount += 1;
      openSuppTotal += opItem.amountCentimes;
    }
    settlements.push({
      key: `SETTLE-${opItem.key}`,
      side: opItem.side === 'customer' ? 'collected' : 'deductible',
      source: 'opening_settlement',
      date: opItem.settledOn,
      partnerKey: opItem.partnerKey,
      documentKey: opItem.reference,
      method: opItem.settlementMethod,
      status: 'cleared',
      countedForCashVat: false,
      amountCentimes: opItem.amountCentimes,
      eligibleGrossCentimes: 0,
      vatRateBp: null,
      collectedVatCentimes: 0,
      deductiblePreCapVatCentimes: 0,
      deductibleLedgerVatCentimes: 0,
      lostCashCapVatCentimes: 0,
      note: 'Règlement pièce d\'ouverture (kind=opening) -> 0 TVA',
    });
  }

  // 5b. Customer payments & credit note cash-basis reversals (encaissement).
  const ledgerCollectedByRate: Record<number, { baseCentimes: number; vatCentimes: number }> = {};
  const addLedgerCollected = (rateBp: number, base: number, vat: number) => {
    const cur = ledgerCollectedByRate[rateBp] ?? { baseCentimes: 0, vatCentimes: 0 };
    ledgerCollectedByRate[rateBp] = {
      baseCentimes: cur.baseCentimes + base,
      vatCentimes: cur.vatCentimes + vat,
    };
  };

  let settledCollectedTotal = 0;

  // Track cleared payments per invoice to compute exact net settled VAT including credit notes.
  const clearedByInvoice = new Map<string, number>();

  for (const pay of scenario.customerPayments) {
    const inv = invoiceMap.get(pay.invoiceKey);
    if (!inv) throw new Error(`Unknown invoice ${pay.invoiceKey} for payment ${pay.key}`);
    const effectiveDate = pay.finalStatusOn ?? pay.paidOn;
    const isClearedInMonth = pay.finalStatus === 'cleared' && inMonth(effectiveDate);

    if (!isClearedInMonth) {
      settlements.push({
        key: pay.key,
        side: 'collected',
        source: 'customer_payment',
        date: effectiveDate,
        partnerKey: pay.customerKey,
        documentKey: pay.invoiceKey,
        method: pay.method,
        status: pay.finalStatus,
        countedForCashVat: false,
        amountCentimes: pay.amountCentimes,
        eligibleGrossCentimes: 0,
        vatRateBp: inv.vatBreakdown.length === 1 ? inv.vatBreakdown[0]!.vatRateBp : null,
        collectedVatCentimes: 0,
        deductiblePreCapVatCentimes: 0,
        deductibleLedgerVatCentimes: 0,
        lostCashCapVatCentimes: 0,
        note: pay.finalStatus === 'deposited' ? 'Chèque en portefeuille (non encaissé) -> 0 TVA' : 'Chèque impayé -> 0 TVA',
      });
      continue;
    }

    clearedByInvoice.set(pay.invoiceKey, (clearedByInvoice.get(pay.invoiceKey) ?? 0) + pay.amountCentimes);

    // Pro-rata per VAT rate of the invoice.
    const isFullPayment = pay.amountCentimes >= inv.ttcCentimes;
    let payTotalVat = 0;
    for (const bucket of inv.vatBreakdown) {
      const rateVat = isFullPayment
        ? bucket.vatCentimes
        : roundHalfAwayFromZero(BigInt(pay.amountCentimes) * BigInt(bucket.vatCentimes), BigInt(inv.ttcCentimes));
      const rateBase = isFullPayment
        ? bucket.baseHtCentimes
        : roundHalfAwayFromZero(BigInt(pay.amountCentimes) * BigInt(bucket.baseHtCentimes), BigInt(inv.ttcCentimes));
      addLedgerCollected(bucket.vatRateBp, rateBase, rateVat);
      payTotalVat += rateVat;
    }
    settledCollectedTotal += payTotalVat;

    settlements.push({
      key: pay.key,
      side: 'collected',
      source: 'customer_payment',
      date: effectiveDate,
      partnerKey: pay.customerKey,
      documentKey: pay.invoiceKey,
      method: pay.method,
      status: 'cleared',
      countedForCashVat: true,
      amountCentimes: pay.amountCentimes,
      eligibleGrossCentimes: pay.amountCentimes,
      vatRateBp: inv.vatBreakdown.length === 1 ? inv.vatBreakdown[0]!.vatRateBp : null,
      collectedVatCentimes: payTotalVat,
      deductiblePreCapVatCentimes: 0,
      deductibleLedgerVatCentimes: 0,
      lostCashCapVatCentimes: 0,
      note: pay.label,
    });
  }

  // Credit note reversals under encaissement (G20 / app.vat_settled_summary_range rule):
  // When an invoice has cleared payments exceeding its net-of-credit TTC, the credit note reverses collected VAT.
  for (const [invoiceKey, cns] of creditNotesByInvoice.entries()) {
    const orig = invoiceMap.get(invoiceKey)!;
    const paid = clearedByInvoice.get(invoiceKey) ?? 0;
    if (paid === 0) continue;

    for (const cn of cns) {
      if (!inMonth(cn.date)) continue;
      // Here paid === orig.ttcCentimes (full payment), so full credit note VAT & base reverse in March.
      const netTtcAfter = orig.ttcCentimes - cn.ttcCentimes;
      if (paid < netTtcAfter) {
        throw new Error(`Partial-payment credit note scenario not expected on ${invoiceKey}`);
      }
      for (const bucket of cn.vatBreakdown) {
        addLedgerCollected(bucket.vatRateBp, -bucket.baseHtCentimes, -bucket.vatCentimes);
      }
      settledCollectedTotal -= cn.vatCentimes;

      settlements.push({
        key: `REV-${cn.key}`,
        side: 'collected',
        source: 'credit_note_reversal',
        date: cn.date,
        partnerKey: cn.customerKey,
        documentKey: cn.key,
        method: 'credit_note',
        status: 'cleared',
        countedForCashVat: true,
        amountCentimes: -cn.ttcCentimes,
        eligibleGrossCentimes: -cn.ttcCentimes,
        vatRateBp: cn.vatBreakdown.length === 1 ? cn.vatBreakdown[0]!.vatRateBp : null,
        collectedVatCentimes: -cn.vatCentimes,
        deductiblePreCapVatCentimes: 0,
        deductibleLedgerVatCentimes: 0,
        lostCashCapVatCentimes: 0,
        note: `Avoir sur facture encaissée (${invoiceKey})${cn.returnTo === 'stock' ? ' avec retour stock' : ' commercial sans retour'}`,
      });
    }
  }

  // 5c. Supplier payments + cash expense with CGI Art. 106 daily (5 000 DH) & monthly (50 000 DH) cash cap per supplier.
  const ledgerDeductibleByRate: Record<number, { baseCentimes: number; vatCentimes: number }> = {};
  const addLedgerDeductible = (rateBp: number, base: number, vat: number) => {
    const cur = ledgerDeductibleByRate[rateBp] ?? { baseCentimes: 0, vatCentimes: 0 };
    ledgerDeductibleByRate[rateBp] = {
      baseCentimes: cur.baseCentimes + base,
      vatCentimes: cur.vatCentimes + vat,
    };
  };

  let settledDeductiblePreCapTotal = 0;
  let ledgerLostTotal = 0;

  // Track cumulative cash gross paid per (supplier, day) and per (supplier, month).
  const cashUsedDay = new Map<string, number>();
  const cashUsedMonth = new Map<string, number>();

  type DeductibleEvent = {
    key: string;
    source: 'supplier_payment' | 'cash_expense';
    supplierKey: 'S1' | 'S2';
    documentKey: string;
    date: string;
    method: 'transfer' | 'cash';
    grossCentimes: number;
    docTtcCentimes: number;
    docHtCentimes: number;
    docVatCentimes: number;
    vatRateBp: 2000 | 1000 | 0;
    label: string;
  };

  const deductibleEvents: DeductibleEvent[] = [];
  for (const bill of scenario.supplierBills) {
    if (!bill.payment || !inMonth(bill.payment.paidOn)) continue;
    deductibleEvents.push({
      key: bill.payment.key,
      source: 'supplier_payment',
      supplierKey: bill.supplierKey,
      documentKey: bill.key,
      date: bill.payment.paidOn,
      method: bill.payment.method,
      grossCentimes: bill.payment.amountCentimes,
      docTtcCentimes: bill.ttcCentimes,
      docHtCentimes: bill.htCentimes,
      docVatCentimes: bill.vatCentimes,
      vatRateBp: bill.vatRateBp,
      label: bill.payment.label,
    });
  }
  if (inMonth(scenario.cashExpense.expenseDate)) {
    deductibleEvents.push({
      key: scenario.cashExpense.key,
      source: 'cash_expense',
      supplierKey: scenario.cashExpense.supplierKey,
      documentKey: scenario.cashExpense.key,
      date: scenario.cashExpense.expenseDate,
      method: 'cash',
      grossCentimes: scenario.cashExpense.ttcCentimes,
      docTtcCentimes: scenario.cashExpense.ttcCentimes,
      docHtCentimes: scenario.cashExpense.htCentimes,
      docVatCentimes: scenario.cashExpense.vatCentimes,
      vatRateBp: scenario.cashExpense.vatRateBp,
      label: scenario.cashExpense.description,
    });
  }

  // Chronological order so daily/monthly cash caps accumulate deterministically.
  deductibleEvents.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));

  for (const ev of deductibleEvents) {
    const isFull = ev.grossCentimes >= ev.docTtcCentimes;
    const preCapVat = isFull
      ? ev.docVatCentimes
      : roundHalfAwayFromZero(BigInt(ev.grossCentimes) * BigInt(ev.docVatCentimes), BigInt(ev.docTtcCentimes));
    const preCapBase = isFull
      ? ev.docHtCentimes
      : roundHalfAwayFromZero(BigInt(ev.grossCentimes) * BigInt(ev.docHtCentimes), BigInt(ev.docTtcCentimes));

    settledDeductiblePreCapTotal += preCapVat;

    let eligibleGross = ev.grossCentimes;
    let deductibleVat = preCapVat;
    let deductibleBase = preCapBase;
    let lostVat = 0;

    if (ev.method === 'cash') {
      const dayKey = `${ev.supplierKey}|${ev.date}`;
      const monthKey = `${ev.supplierKey}|${ev.date.slice(0, 7)}`;
      const remDay = Math.max(0, scenario.cashCaps.dailyPerSupplierCentimes - (cashUsedDay.get(dayKey) ?? 0));
      const remMonth = Math.max(0, scenario.cashCaps.monthlyPerSupplierCentimes - (cashUsedMonth.get(monthKey) ?? 0));
      eligibleGross = Math.min(ev.grossCentimes, remDay, remMonth);
      cashUsedDay.set(dayKey, (cashUsedDay.get(dayKey) ?? 0) + ev.grossCentimes);
      cashUsedMonth.set(monthKey, (cashUsedMonth.get(monthKey) ?? 0) + ev.grossCentimes);

      if (eligibleGross < ev.grossCentimes) {
        deductibleVat = roundHalfAwayFromZero(BigInt(preCapVat) * BigInt(eligibleGross), BigInt(ev.grossCentimes));
        deductibleBase = roundHalfAwayFromZero(BigInt(preCapBase) * BigInt(eligibleGross), BigInt(ev.grossCentimes));
        lostVat = preCapVat - deductibleVat;
      }
    }

    addLedgerDeductible(ev.vatRateBp, deductibleBase, deductibleVat);
    ledgerLostTotal += lostVat;

    settlements.push({
      key: ev.key,
      side: 'deductible',
      source: ev.source,
      date: ev.date,
      partnerKey: ev.supplierKey,
      documentKey: ev.documentKey,
      method: ev.method,
      status: 'cleared',
      countedForCashVat: true,
      amountCentimes: ev.grossCentimes,
      eligibleGrossCentimes: eligibleGross,
      vatRateBp: ev.vatRateBp,
      collectedVatCentimes: 0,
      deductiblePreCapVatCentimes: preCapVat,
      deductibleLedgerVatCentimes: deductibleVat,
      lostCashCapVatCentimes: lostVat,
      note: lostVat > 0 ? `${ev.label} — plafond espèces dépassé (-${lostVat} c perdus)` : ev.label,
    });
  }

  const ledgerCollectedTotal = Object.values(ledgerCollectedByRate).reduce((s, r) => s + r.vatCentimes, 0);
  const ledgerDeductibleTotal = Object.values(ledgerDeductibleByRate).reduce((s, r) => s + r.vatCentimes, 0);
  const netLedger = ledgerCollectedTotal - ledgerDeductibleTotal;
  const dueCentimes = Math.max(0, netLedger);
  const creditCentimes = Math.max(0, -netLedger);

  return {
    period: { year, month, from, to },
    salesDocuments,
    purchaseDocuments,
    settlements,
    debitSummary: {
      lines: debitLines,
      collectedByRate: debitCollectedByRate,
      deductibleByRate: debitDeductibleByRate,
      collectedTotalCentimes: debitCollectedTotal,
      deductibleTotalCentimes: debitDeductibleTotal,
      netVatCentimes: debitCollectedTotal - debitDeductibleTotal,
    },
    cashSummarySettled: {
      collectedCentimes: settledCollectedTotal,
      deductiblePreCapCentimes: settledDeductiblePreCapTotal,
      openingSettled: {
        collected: { count: openCustCount, totalCentimes: openCustTotal },
        deductible: { count: openSuppCount, totalCentimes: openSuppTotal },
      },
    },
    ledgerVatReturn: {
      collectedByRate: ledgerCollectedByRate,
      deductibleByRate: ledgerDeductibleByRate,
      collectedTotalCentimes: ledgerCollectedTotal,
      deductibleTotalCentimes: ledgerDeductibleTotal,
      lostCashCapCentimes: ledgerLostTotal,
      dueCentimes,
      creditCentimes,
    },
  };
}

// ---- Comparison against Mosaid API responses ----------------------------------------------------

export interface MosaidVatSummaryResponse {
  readonly lines: readonly {
    readonly side: string;
    readonly source: string;
    readonly vatRateBp: number | null;
    readonly baseHtCentimes: number;
    readonly vatCentimes: number;
  }[];
  readonly settled: readonly { readonly side: string; readonly vatCentimes: number }[];
  readonly openingSettled?: readonly { readonly side: 'collected' | 'deductible'; readonly count: number; readonly totalCentimes: number }[];
}

export interface MosaidLedgerVatReturnRow {
  readonly side: string;
  readonly line: string;
  readonly vatRateBp: number | null;
  readonly baseCentimes: string;
  readonly vatCentimes: string;
  readonly flag: string | null;
}

export interface MosaidVatActuals {
  readonly vatSummary: MosaidVatSummaryResponse;
  readonly ledgerVatReturn: readonly MosaidLedgerVatReturnRow[];
}

export interface VatComparisonRow {
  readonly category: 'ledger_vat_return' | 'vat_summary_debit' | 'vat_summary_settled' | 'opening_excluded';
  readonly key: string;
  readonly label: string;
  readonly vatRateBp: number | null;
  readonly expectedCentimes: number;
  readonly actualCentimes: number;
  readonly diffCentimes: number;
  readonly status: 'OK' | 'DIFF';
}

export interface VatComparisonResult {
  readonly exactMatch: boolean;
  readonly rows: readonly VatComparisonRow[];
  readonly mismatches: readonly VatComparisonRow[];
}

export function compareRehearsalVat(expected: RehearsalRecount, actual: MosaidVatActuals): VatComparisonResult {
  const rows: VatComparisonRow[] = [];

  const push = (
    category: VatComparisonRow['category'],
    key: string,
    label: string,
    vatRateBp: number | null,
    expectedCentimes: number,
    actualCentimes: number,
  ) => {
    const diffCentimes = actualCentimes - expectedCentimes;
    rows.push({
      category,
      key,
      label,
      vatRateBp,
      expectedCentimes,
      actualCentimes,
      diffCentimes,
      status: diffCentimes === 0 ? 'OK' : 'DIFF',
    });
  };

  // Helpers on actual Mosaid responses
  const retTotal = (line: string) =>
    Number(actual.ledgerVatReturn.find((r) => r.side === 'total' && r.line === line)?.vatCentimes ?? '0');

  const retCollectedRateVat = (rateBp: number) =>
    actual.ledgerVatReturn
      .filter((r) => r.side === 'collected' && r.vatRateBp === rateBp)
      .reduce((s, r) => s + Number(r.vatCentimes), 0);

  const retCollectedRateBase = (rateBp: number) =>
    actual.ledgerVatReturn
      .filter((r) => r.side === 'collected' && r.line !== 'old_invoice' && r.vatRateBp === rateBp)
      .reduce((s, r) => s + Number(r.baseCentimes), 0);

  const retOldInvoiceVat = () =>
    actual.ledgerVatReturn
      .filter((r) => r.side === 'collected' && r.line === 'old_invoice')
      .reduce((s, r) => s + Number(r.vatCentimes), 0);

  const retDeductibleRateVat = (rateBp: number) =>
    actual.ledgerVatReturn
      .filter((r) => r.side === 'deductible' && r.vatRateBp === rateBp)
      .reduce((s, r) => s + Number(r.vatCentimes), 0);

  // 1. ledger.vat_return (encaissement + CGI Art. 106 cash cap)
  for (const rateBp of [2000, 1000, 0]) {
    const exp = expected.ledgerVatReturn.collectedByRate[rateBp] ?? { baseCentimes: 0, vatCentimes: 0 };
    push(
      'ledger_vat_return',
      `ledger.collected.vat.${rateBp}`,
      `TVA collectée (encaissement) ${rateBp / 100}%`,
      rateBp,
      exp.vatCentimes,
      retCollectedRateVat(rateBp),
    );
    push(
      'ledger_vat_return',
      `ledger.collected.base.${rateBp}`,
      `Base HT encaissée ${rateBp / 100}%`,
      rateBp,
      exp.baseCentimes,
      retCollectedRateBase(rateBp),
    );
  }
  push(
    'ledger_vat_return',
    'ledger.collected.total',
    'Total TVA collectée (ledger.vat_return)',
    null,
    expected.ledgerVatReturn.collectedTotalCentimes,
    retTotal('collected'),
  );

  for (const rateBp of [2000, 1000]) {
    const exp = expected.ledgerVatReturn.deductibleByRate[rateBp] ?? { baseCentimes: 0, vatCentimes: 0 };
    push(
      'ledger_vat_return',
      `ledger.deductible.vat.${rateBp}`,
      `TVA déductible CGI Art. 106 ${rateBp / 100}%`,
      rateBp,
      exp.vatCentimes,
      retDeductibleRateVat(rateBp),
    );
  }
  push(
    'ledger_vat_return',
    'ledger.deductible.total',
    'Total TVA déductible (ledger.vat_return)',
    null,
    expected.ledgerVatReturn.deductibleTotalCentimes,
    retTotal('deductible'),
  );
  push(
    'ledger_vat_return',
    'ledger.lost.total',
    'TVA perdue plafond espèces CGI Art. 106 (ledger.vat_return)',
    null,
    expected.ledgerVatReturn.lostCashCapCentimes,
    retTotal('lost'),
  );
  push(
    'ledger_vat_return',
    'ledger.due',
    'TVA nette à payer (ledger.vat_return)',
    null,
    expected.ledgerVatReturn.dueCentimes,
    retTotal('due'),
  );
  push(
    'ledger_vat_return',
    'ledger.credit',
    'Crédit de TVA reportable (ledger.vat_return)',
    null,
    expected.ledgerVatReturn.creditCentimes,
    retTotal('credit'),
  );

  // 2. vat.summary.lines (debit / accrual view by side and rate)
  const sumLines = (side: 'collected' | 'deductible', rateBp?: number) =>
    actual.vatSummary.lines
      .filter((l) => l.side === side && (rateBp === undefined || l.vatRateBp === rateBp))
      .reduce((s, l) => s + l.vatCentimes, 0);

  const sumLinesBase = (side: 'collected' | 'deductible', rateBp: number) =>
    actual.vatSummary.lines
      .filter((l) => l.side === side && l.vatRateBp === rateBp)
      .reduce((s, l) => s + l.baseHtCentimes, 0);

  for (const rateBp of [2000, 1000, 0]) {
    const exp = expected.debitSummary.collectedByRate[rateBp] ?? { baseHtCentimes: 0, vatCentimes: 0 };
    push('vat_summary_debit', `debit.collected.base.${rateBp}`, `Vue débits — Base ventes ${rateBp / 100}%`, rateBp, exp.baseHtCentimes, sumLinesBase('collected', rateBp));
    push('vat_summary_debit', `debit.collected.vat.${rateBp}`, `Vue débits — TVA ventes ${rateBp / 100}%`, rateBp, exp.vatCentimes, sumLines('collected', rateBp));
  }
  push('vat_summary_debit', 'debit.collected.total', 'Vue débits — Total TVA collectée', null, expected.debitSummary.collectedTotalCentimes, sumLines('collected'));

  for (const rateBp of [2000, 1000]) {
    const exp = expected.debitSummary.deductibleByRate[rateBp] ?? { baseHtCentimes: 0, vatCentimes: 0 };
    push('vat_summary_debit', `debit.deductible.base.${rateBp}`, `Vue débits — Base achats/dépenses ${rateBp / 100}%`, rateBp, exp.baseHtCentimes, sumLinesBase('deductible', rateBp));
    push('vat_summary_debit', `debit.deductible.vat.${rateBp}`, `Vue débits — TVA achats/dépenses ${rateBp / 100}%`, rateBp, exp.vatCentimes, sumLines('deductible', rateBp));
  }
  push('vat_summary_debit', 'debit.deductible.total', 'Vue débits — Total TVA déductible', null, expected.debitSummary.deductibleTotalCentimes, sumLines('deductible'));
  push(
    'vat_summary_debit',
    'debit.net',
    'Vue débits — TVA nette (collectée - déductible)',
    null,
    expected.debitSummary.netVatCentimes,
    sumLines('collected') - sumLines('deductible'),
  );

  // 3. vat.summary.settled (cash basis pre-cap)
  const actualSettled = (side: 'collected' | 'deductible') =>
    actual.vatSummary.settled.find((s) => s.side === side)?.vatCentimes ?? 0;

  push(
    'vat_summary_settled',
    'settled.collected',
    'vat.summary.settled — TVA encaissée',
    null,
    expected.cashSummarySettled.collectedCentimes,
    actualSettled('collected'),
  );
  push(
    'vat_summary_settled',
    'settled.deductible',
    'vat.summary.settled — TVA décaissée (avant plafond Art. 106)',
    null,
    expected.cashSummarySettled.deductiblePreCapCentimes,
    actualSettled('deductible'),
  );

  // 4. Opening items settled in March (excluded from VAT, reported in openingSettled)
  const actualOpening = (side: 'collected' | 'deductible') =>
    actual.vatSummary.openingSettled?.find((o) => o.side === side)?.totalCentimes ?? 0;

  push(
    'opening_excluded',
    'opening.ledger.old_invoice.vat',
    'TVA sur règlements ouvertures clients (ledger.vat_return old_invoice = 0)',
    0,
    0,
    retOldInvoiceVat(),
  );
  push(
    'opening_excluded',
    'opening.collected.total',
    'Règlements ouvertures clients exclus TVA (openingSettled)',
    null,
    expected.cashSummarySettled.openingSettled.collected.totalCentimes,
    actualOpening('collected'),
  );
  push(
    'opening_excluded',
    'opening.deductible.total',
    'Règlements ouvertures fournisseurs exclus TVA (openingSettled)',
    null,
    expected.cashSummarySettled.openingSettled.deductible.totalCentimes,
    actualOpening('deductible'),
  );

  const mismatches = rows.filter((r) => r.status === 'DIFF');
  return {
    exactMatch: mismatches.length === 0,
    rows,
    mismatches,
  };
}

/** Format integer centimes as Western-digit DH string (e.g. 123456 -> "1 234.56 DH"). */
export function formatDh(centimes: number): string {
  const neg = centimes < 0;
  const abs = Math.abs(centimes);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${grouped}.${frac} DH`;
}
