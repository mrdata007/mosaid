// Gate #7 Simulated-Month VAT Recount — Deterministic Synthetic Scenario (March 2026).
// Pure TypeScript data definitions with ZERO imports from Mosaid's VAT/ledger SQL or API calculators.
// Synthetic test entities, identifiers, and amounts only (no real company, customer, or IP data).

export const REHEARSAL_PERIOD = {
  year: 2026,
  month: 3,
  from: '2026-03-01',
  to: '2026-03-31',
  booksStart: '2026-01-01',
} as const;

/**
 * Moroccan ICE check: exactly 15 ASCII digits, not all the same digit, and divisible by 97 (mod-97).
 */
export function isValidMod97Ice(ice: string): boolean {
  if (!/^[0-9]{15}$/.test(ice)) return false;
  if (/^([0-9])\1{14}$/.test(ice)) return false;
  return BigInt(ice) % 97n === 0n;
}

export interface RehearsalCompanySpec {
  readonly name: string;
  readonly legalForm: 'SARL';
  readonly capitalText: string;
  readonly ice: string;
  readonly taxId: string;
  readonly tradeRegister: string;
  readonly tradeRegisterCity: string;
  readonly professionalTax: string;
  readonly cnssNumber: string;
  readonly address: string;
  readonly city: string;
  readonly pricesIncludeVat: false;
  readonly costBasis: 'ht';
  readonly vatRegime: 'encaissement';
  readonly cashRegisterName: string;
  readonly cashOpeningCentimes: number;
  readonly cashOpeningDate: string;
  readonly secondaryDepotName: string;
  readonly expenseCategoryName: string;
  readonly expenseLedgerAccountCode: string;
}

export interface RehearsalCustomerSpec {
  readonly key: 'C1' | 'C2';
  readonly name: string;
  readonly isCompany: boolean;
  readonly ice: string | null;
  readonly taxId: string | null;
  readonly address: string;
  readonly city: string;
  readonly paymentTermsDays: number;
}

export interface RehearsalSupplierSpec {
  readonly key: 'S1' | 'S2';
  readonly name: string;
  readonly ice: string;
  readonly taxId: string;
  readonly address: string;
  readonly city: string;
}

export type RehearsalItemKey = 'PAN20' | 'QUI20' | 'TRP10' | 'EXP00';

export interface RehearsalItemSpec {
  readonly key: RehearsalItemKey;
  readonly code: string;
  readonly name: string;
  readonly itemType: 'stockable' | 'service';
  readonly salePriceCentimes: number;
  readonly saleVatRateBp: 2000 | 1000 | 0;
  readonly openingQty: number;
  readonly openingTotalValueCentimes: number;
}

export interface RehearsalOpeningItemSpec {
  readonly key: string;
  readonly side: 'customer' | 'supplier';
  readonly partnerKey: 'C1' | 'S1';
  readonly reference: string;
  readonly supplierRef?: string;
  readonly amountCentimes: number;
  readonly date: string;
  readonly dueDate: string;
  readonly settledOn: string;
  readonly settlementMethod: 'transfer';
}

export interface RehearsalSaleLineInput {
  readonly position: number;
  readonly itemKey: RehearsalItemKey;
  readonly description: string;
  readonly qty: number;
  /** Net unit price (HT) passed on the document line. */
  readonly unitPriceCentimes: number;
  /** List price (HT) before discount, when a line discount applies (GA-09 single rounding). */
  readonly listPriceCentimes?: number;
  /** Line discount in basis points (e.g. 600 = 6.00%). */
  readonly discountBp?: number;
  readonly vatRateBp: 2000 | 1000 | 0;
  readonly zeroRateArticle?: '92';
  readonly zeroRateReference?: string;
}

export interface RehearsalSaleInvoiceSpec {
  readonly key: 'INV-1' | 'INV-2' | 'INV-3' | 'INV-4' | 'INV-5' | 'INV-6' | 'INV-DRAFT';
  readonly customerKey: 'C1' | 'C2';
  readonly invoiceDate: string;
  readonly dueDate: string;
  readonly status: 'posted' | 'draft';
  /** Flow used in Mosaid API: quote->order->delivery->invoice, quote->order->invoice, or direct invoice. */
  readonly flow: 'quote_order_delivery_invoice' | 'quote_order_invoice' | 'direct_deliver' | 'direct_no_stock' | 'draft_only';
  readonly note: string;
  readonly lines: readonly RehearsalSaleLineInput[];
}

export interface RehearsalCreditNoteSpec {
  readonly key: 'AV-1' | 'AV-2';
  readonly invoiceKey: 'INV-3' | 'INV-4';
  readonly date: string;
  readonly returnTo?: 'stock';
  readonly reason: string;
  readonly lines: readonly { readonly invoiceLinePosition: number; readonly qty: number }[];
}

export interface RehearsalCustomerPaymentSpec {
  readonly key: string;
  readonly customerKey: 'C1' | 'C2';
  readonly invoiceKey: 'INV-1' | 'INV-2' | 'INV-3' | 'INV-4' | 'INV-5' | 'INV-6';
  readonly method: 'transfer' | 'cash' | 'cheque';
  readonly amountCentimes: number;
  readonly paidOn: string;
  readonly instrumentNumber?: string;
  readonly bankName?: string;
  readonly depositBatch?: 'REM-1' | 'REM-2';
  readonly depositedOn?: string;
  readonly finalStatus: 'cleared' | 'deposited' | 'bounced';
  readonly finalStatusOn?: string;
  readonly label: string;
}

export interface RehearsalPurchaseOrderSpec {
  readonly key: 'PO-1';
  readonly supplierKey: 'S1';
  readonly supplierRef: string;
  readonly orderDate: string;
  readonly receiptDate: string;
  readonly lines: readonly {
    readonly itemKey: RehearsalItemKey;
    readonly qty: number;
    readonly unitPriceHtCentimes: number;
    readonly vatRateBp: 2000 | 1000 | 0;
  }[];
}

export interface RehearsalSupplierBillSpec {
  readonly key: 'BILL-1' | 'BILL-2' | 'BILL-3' | 'BILL-4';
  readonly supplierKey: 'S1' | 'S2';
  readonly supplierRef: string;
  readonly invoiceDate: string;
  readonly dueDate: string;
  readonly fromPurchaseOrderKey?: 'PO-1';
  readonly description: string;
  readonly htCentimes: number;
  readonly vatCentimes: number;
  readonly ttcCentimes: number;
  readonly vatRateBp: 2000 | 1000 | 0;
  readonly payment?: {
    readonly key: string;
    readonly method: 'transfer' | 'cash';
    readonly amountCentimes: number;
    readonly paidOn: string;
    readonly label: string;
  };
}

export interface RehearsalCashExpenseSpec {
  readonly key: 'EXP-1';
  readonly supplierKey: 'S2';
  readonly expenseDate: string;
  readonly description: string;
  readonly htCentimes: number;
  readonly vatCentimes: number;
  readonly ttcCentimes: number;
  readonly vatRateBp: 2000 | 1000 | 0;
}

export interface RehearsalStockMoveSpec {
  readonly transfer: {
    readonly itemKey: RehearsalItemKey;
    readonly qty: number;
    readonly note: string;
  };
  readonly scrap: {
    readonly itemKey: RehearsalItemKey;
    readonly qty: number;
    readonly reason: string;
  };
}

export interface RehearsalPayrollSpec {
  readonly year: 2026;
  readonly month: 3;
  readonly employees: readonly {
    readonly displayName: string;
    readonly cnssNumber: string;
    readonly cin: string;
    readonly trade: string;
    readonly monthlyBaseCentimes: number;
    readonly bonusCentimes: number;
    readonly restDayOvertimeMinutes: number;
  }[];
}

export interface RehearsalScenario {
  readonly period: typeof REHEARSAL_PERIOD;
  readonly company: RehearsalCompanySpec;
  readonly customers: readonly RehearsalCustomerSpec[];
  readonly suppliers: readonly RehearsalSupplierSpec[];
  readonly items: readonly RehearsalItemSpec[];
  readonly openingItems: readonly RehearsalOpeningItemSpec[];
  readonly purchaseOrder: RehearsalPurchaseOrderSpec;
  readonly stockMoves: RehearsalStockMoveSpec;
  readonly salesInvoices: readonly RehearsalSaleInvoiceSpec[];
  readonly creditNotes: readonly RehearsalCreditNoteSpec[];
  readonly customerPayments: readonly RehearsalCustomerPaymentSpec[];
  readonly supplierBills: readonly RehearsalSupplierBillSpec[];
  readonly cashExpense: RehearsalCashExpenseSpec;
  readonly payroll: RehearsalPayrollSpec;
  /** CGI Art. 106 statutory cash deduction caps (centimes TTC). */
  readonly cashCaps: {
    readonly dailyPerSupplierCentimes: number;
    readonly monthlyPerSupplierCentimes: number;
  };
}

export const REHEARSAL_COMPANY: RehearsalCompanySpec = {
  name: 'Atelier Répétition SARL',
  legalForm: 'SARL',
  capitalText: '200 000 DH',
  // Synthetic mod-97 valid 15-digit test ICE: 9999999000012 % 97 === 0
  ice: '009999999000012',
  taxId: '99000011',
  tradeRegister: '99001',
  tradeRegisterCity: 'Casablanca',
  professionalTax: '99000011',
  cnssNumber: '9900012',
  address: '14 rue Synthétique, Quartier Test',
  city: 'Casablanca',
  pricesIncludeVat: false,
  costBasis: 'ht',
  vatRegime: 'encaissement',
  cashRegisterName: 'Caisse Principale (Test)',
  cashOpeningCentimes: 2_000_000, // 20 000.00 DH
  cashOpeningDate: '2026-01-01',
  secondaryDepotName: 'Dépôt Annexe Nord (Test)',
  expenseCategoryName: 'Fournitures Atelier (Test)',
  expenseLedgerAccountCode: '6145',
};

export const REHEARSAL_CUSTOMERS: readonly RehearsalCustomerSpec[] = [
  {
    key: 'C1',
    name: 'Menuiserie Atlas Test SARL',
    isCompany: true,
    // Synthetic mod-97 valid 15-digit test ICE: 9999998000039 % 97 === 0
    ice: '009999998000039',
    taxId: '99000022',
    address: '10 avenue Test B2B',
    city: 'Casablanca',
    paymentTermsDays: 30,
  },
  {
    key: 'C2',
    name: 'Karim Mansouri (Client Test Particulier)',
    isCompany: false,
    ice: null,
    taxId: null,
    address: '22 rue Synthétique',
    city: 'Rabat',
    paymentTermsDays: 0,
  },
];

export const REHEARSAL_SUPPLIERS: readonly RehearsalSupplierSpec[] = [
  {
    key: 'S1',
    name: 'Bois & Panneaux Synthétique SARL',
    // Synthetic mod-97 valid 15-digit test ICE: 9999997000066 % 97 === 0
    ice: '009999997000066',
    taxId: '99000033',
    address: '45 Zone Industrielle Test',
    city: 'Casablanca',
  },
  {
    key: 'S2',
    name: 'Quincaillerie Répétition SARL',
    // Synthetic mod-97 valid 15-digit test ICE: 9999996000093 % 97 === 0
    ice: '009999996000093',
    taxId: '99000044',
    address: '8 boulevard Test',
    city: 'Mohammedia',
  },
];

export const REHEARSAL_ITEMS: readonly RehearsalItemSpec[] = [
  {
    key: 'PAN20',
    code: 'PAN-20',
    name: 'Panneau MDF 18mm (Test)',
    itemType: 'stockable',
    salePriceCentimes: 42_000, // 420.00 DH HT
    saleVatRateBp: 2000,
    openingQty: 50,
    openingTotalValueCentimes: 1_250_000, // CMUP = 25 000 c (250.00 DH)
  },
  {
    key: 'QUI20',
    code: 'QUI-20',
    name: 'Lot Charnières Acier (Test)',
    itemType: 'stockable',
    salePriceCentimes: 1_002, // 10.02 DH HT — triggers +1 c per-rate VAT rounding across 3 lines
    saleVatRateBp: 2000,
    openingQty: 100,
    openingTotalValueCentimes: 50_000, // CMUP = 500 c (5.00 DH)
  },
  {
    key: 'TRP10',
    code: 'TRP-10',
    name: 'Livraison & Manutention (Test 10%)',
    itemType: 'service',
    salePriceCentimes: 15_000, // 150.00 DH HT
    saleVatRateBp: 1000,
    openingQty: 0,
    openingTotalValueCentimes: 0,
  },
  {
    key: 'EXP00',
    code: 'EXP-00',
    name: 'Lot Mobilier Export Art. 92 (Test 0%)',
    itemType: 'stockable',
    salePriceCentimes: 50_000, // 500.00 DH HT
    saleVatRateBp: 0,
    openingQty: 10,
    openingTotalValueCentimes: 300_000, // CMUP = 30 000 c (300.00 DH)
  },
];

export const REHEARSAL_OPENING_ITEMS: readonly RehearsalOpeningItemSpec[] = [
  {
    key: 'OPEN-CUST-1',
    side: 'customer',
    partnerKey: 'C1',
    reference: 'OLD-FA-2025-901',
    amountCentimes: 180_000, // 1 800.00 DH
    date: '2026-02-15',
    dueDate: '2026-03-15',
    settledOn: '2026-03-04',
    settlementMethod: 'transfer',
  },
  {
    key: 'OPEN-SUPP-1',
    side: 'supplier',
    partnerKey: 'S1',
    reference: 'OLD-FF-2025-801',
    supplierRef: 'FOURN-OLD-801',
    amountCentimes: 140_000, // 1 400.00 DH
    date: '2026-02-15',
    dueDate: '2026-03-15',
    settledOn: '2026-03-06',
    settlementMethod: 'transfer',
  },
];

export const REHEARSAL_PURCHASE_ORDER: RehearsalPurchaseOrderSpec = {
  key: 'PO-1',
  supplierKey: 'S1',
  supplierRef: 'DEVIS-BOIS-2026-03',
  orderDate: '2026-03-02',
  receiptDate: '2026-03-04',
  lines: [
    {
      itemKey: 'PAN20',
      qty: 20,
      unitPriceHtCentimes: 28_000, // 280.00 DH HT -> 560 000 HT, 112 000 VAT, 672 000 TTC
      vatRateBp: 2000,
    },
  ],
};

export const REHEARSAL_STOCK_MOVES: RehearsalStockMoveSpec = {
  transfer: {
    itemKey: 'PAN20',
    qty: 10,
    note: 'Approvisionnement Dépôt Annexe Nord (test répétition)',
  },
  scrap: {
    itemKey: 'QUI20',
    qty: 2,
    reason: 'Charnières oxydées — mise au rebut (test répétition)',
  },
};

// Posted invoices MUST be in non-decreasing invoiceDate order (enforced by _date_guard).
export const REHEARSAL_SALES_INVOICES: readonly RehearsalSaleInvoiceSpec[] = [
  {
    key: 'INV-1',
    customerKey: 'C1',
    invoiceDate: '2026-03-03',
    dueDate: '2026-04-02',
    status: 'posted',
    flow: 'quote_order_delivery_invoice',
    note: 'Devis -> Commande -> BL (sortie stock) -> Facture multi-taux 20%/10%/0% Art. 92 avec remise 6%',
    lines: [
      {
        position: 1,
        itemKey: 'PAN20',
        description: 'Panneau MDF 18mm — remise 6% (Test)',
        qty: 25,
        listPriceCentimes: 42_000,
        discountBp: 600,
        unitPriceCentimes: 39_480, // exact 42000 * 0.94 = 39480 -> 25 * 39480 = 987 000 HT, 197 400 VAT
        vatRateBp: 2000,
      },
      {
        position: 2,
        itemKey: 'TRP10',
        description: 'Livraison & Manutention (Test 10%)',
        qty: 2,
        unitPriceCentimes: 15_000,
        vatRateBp: 1000,
      },
      {
        position: 3,
        itemKey: 'EXP00',
        description: 'Lot Mobilier Export Art. 92 (Test 0%)',
        qty: 1,
        unitPriceCentimes: 50_000,
        vatRateBp: 0,
        zeroRateArticle: '92',
        zeroRateReference: 'EXP-REP-2026-001',
      },
    ],
  },
  {
    key: 'INV-2',
    customerKey: 'C1',
    invoiceDate: '2026-03-07',
    dueDate: '2026-04-06',
    status: 'posted',
    flow: 'quote_order_invoice',
    note: 'Facture multi-taux 20%/10% avec arrondi TVA par taux (+1 c) et virement partiel',
    lines: [
      {
        position: 1,
        itemKey: 'QUI20',
        description: 'Lot Charnières Acier #1 (Test)',
        qty: 1,
        unitPriceCentimes: 1_002,
        vatRateBp: 2000,
      },
      {
        position: 2,
        itemKey: 'QUI20',
        description: 'Lot Charnières Acier #2 (Test)',
        qty: 1,
        unitPriceCentimes: 1_002,
        vatRateBp: 2000,
      },
      {
        position: 3,
        itemKey: 'QUI20',
        description: 'Lot Charnières Acier #3 (Test)',
        qty: 1,
        unitPriceCentimes: 1_002,
        vatRateBp: 2000,
      },
      {
        position: 4,
        itemKey: 'PAN20',
        description: 'Panneau MDF 18mm (Test)',
        qty: 3,
        unitPriceCentimes: 42_000,
        vatRateBp: 2000,
      },
      {
        position: 5,
        itemKey: 'TRP10',
        description: 'Livraison & Manutention (Test 10%)',
        qty: 4,
        unitPriceCentimes: 15_000,
        vatRateBp: 1000,
      },
    ],
  },
  {
    key: 'INV-3',
    customerKey: 'C2',
    invoiceDate: '2026-03-10',
    dueDate: '2026-03-10',
    status: 'posted',
    flow: 'direct_deliver',
    note: 'Vente comptoir Particulier payée espèces (sous plafond Art. 193) + avoir partiel avec retour stock',
    lines: [
      {
        position: 1,
        itemKey: 'PAN20',
        description: 'Panneau MDF 18mm — vente comptoir (Test)',
        qty: 2,
        unitPriceCentimes: 42_000,
        vatRateBp: 2000,
      },
    ],
  },
  {
    key: 'INV-4',
    customerKey: 'C1',
    invoiceDate: '2026-03-12',
    dueDate: '2026-04-11',
    status: 'posted',
    flow: 'direct_deliver',
    note: 'Vente réglée par chèque remis et encaissé en mars + avoir commercial sans retour stock',
    lines: [
      {
        position: 1,
        itemKey: 'PAN20',
        description: 'Panneau MDF 18mm — lot atelier (Test)',
        qty: 4,
        unitPriceCentimes: 42_000,
        vatRateBp: 2000,
      },
    ],
  },
  {
    key: 'INV-5',
    customerKey: 'C1',
    invoiceDate: '2026-03-18',
    dueDate: '2026-04-17',
    status: 'posted',
    flow: 'direct_no_stock',
    note: 'Vente 10% réglée par chèque en portefeuille (remis non encaissé -> 0 TVA encaissement)',
    lines: [
      {
        position: 1,
        itemKey: 'TRP10',
        description: 'Prestation transport chantier (Test 10%)',
        qty: 3,
        unitPriceCentimes: 15_000,
        vatRateBp: 1000,
      },
    ],
  },
  {
    key: 'INV-6',
    customerKey: 'C1',
    invoiceDate: '2026-03-21',
    dueDate: '2026-04-20',
    status: 'posted',
    flow: 'direct_deliver',
    note: 'Vente 20% avec chèque impayé (rejeté -> 0 TVA encaissement, facture rouverte)',
    lines: [
      {
        position: 1,
        itemKey: 'PAN20',
        description: 'Panneau MDF 18mm — lot impayé (Test)',
        qty: 3,
        unitPriceCentimes: 42_000,
        vatRateBp: 2000,
      },
    ],
  },
  {
    key: 'INV-DRAFT',
    customerKey: 'C1',
    invoiceDate: '2026-03-29',
    dueDate: '2026-04-28',
    status: 'draft',
    flow: 'draft_only',
    note: 'Facture brouillon (exclue de toute déclaration TVA)',
    lines: [
      {
        position: 1,
        itemKey: 'PAN20',
        description: 'Brouillon non validé (Test)',
        qty: 2,
        unitPriceCentimes: 42_000,
        vatRateBp: 2000,
      },
    ],
  },
];

export const REHEARSAL_CREDIT_NOTES: readonly RehearsalCreditNoteSpec[] = [
  {
    key: 'AV-1',
    invoiceKey: 'INV-3',
    date: '2026-03-15',
    returnTo: 'stock',
    reason: 'Retour 1 panneau en stock (avoir avec mouvement retour)',
    lines: [{ invoiceLinePosition: 1, qty: 1 }],
  },
  {
    key: 'AV-2',
    invoiceKey: 'INV-4',
    date: '2026-03-24',
    reason: 'Remise commerciale après coup sans retour stock',
    lines: [{ invoiceLinePosition: 1, qty: 1 }],
  },
];

export const REHEARSAL_CUSTOMER_PAYMENTS: readonly RehearsalCustomerPaymentSpec[] = [
  {
    key: 'PAY-C1-VIR-FULL',
    customerKey: 'C1',
    invoiceKey: 'INV-1',
    method: 'transfer',
    amountCentimes: 1_267_400,
    paidOn: '2026-03-08',
    finalStatus: 'cleared',
    label: 'Virement intégral INV-1',
  },
  {
    key: 'PAY-C1-VIR-PART',
    customerKey: 'C1',
    invoiceKey: 'INV-2',
    method: 'transfer',
    amountCentimes: 110_400,
    paidOn: '2026-03-14',
    finalStatus: 'cleared',
    label: 'Virement partiel INV-2 (pro-rata 20%/10%)',
  },
  {
    key: 'PAY-C2-CASH',
    customerKey: 'C2',
    invoiceKey: 'INV-3',
    method: 'cash',
    amountCentimes: 100_800,
    paidOn: '2026-03-10',
    finalStatus: 'cleared',
    label: 'Règlement espèces INV-3',
  },
  {
    key: 'PAY-C1-CHQ-CLR',
    customerKey: 'C1',
    invoiceKey: 'INV-4',
    method: 'cheque',
    amountCentimes: 201_600,
    paidOn: '2026-03-13',
    instrumentNumber: 'CHQ-REP-2026-01',
    bankName: 'Banque Atlas Test',
    depositBatch: 'REM-1',
    depositedOn: '2026-03-16',
    finalStatus: 'cleared',
    finalStatusOn: '2026-03-20',
    label: 'Chèque remis et encaissé INV-4',
  },
  {
    key: 'PAY-C1-CHQ-PORT',
    customerKey: 'C1',
    invoiceKey: 'INV-5',
    method: 'cheque',
    amountCentimes: 49_500,
    paidOn: '2026-03-22',
    instrumentNumber: 'CHQ-REP-2026-02',
    bankName: 'Banque Atlas Test',
    depositBatch: 'REM-2',
    depositedOn: '2026-03-25',
    finalStatus: 'deposited',
    label: 'Chèque en portefeuille (remis, non encaissé) INV-5',
  },
  {
    key: 'PAY-C1-CHQ-BNC',
    customerKey: 'C1',
    invoiceKey: 'INV-6',
    method: 'cheque',
    amountCentimes: 151_200,
    paidOn: '2026-03-23',
    instrumentNumber: 'CHQ-REP-2026-03',
    bankName: 'Banque Atlas Test',
    depositBatch: 'REM-2',
    depositedOn: '2026-03-25',
    finalStatus: 'bounced',
    finalStatusOn: '2026-03-28',
    label: 'Chèque impayé (rejeté) INV-6',
  },
];

export const REHEARSAL_SUPPLIER_BILLS: readonly RehearsalSupplierBillSpec[] = [
  {
    key: 'BILL-1',
    supplierKey: 'S1',
    supplierRef: 'FF-BOIS-2026-031',
    invoiceDate: '2026-03-05',
    dueDate: '2026-04-04',
    fromPurchaseOrderKey: 'PO-1',
    description: '20 Panneaux MDF 18mm (sur BCF/BRF)',
    htCentimes: 560_000,
    vatCentimes: 112_000,
    ttcCentimes: 672_000,
    vatRateBp: 2000,
    payment: {
      key: 'SPAY-S1-FULL',
      method: 'transfer',
      amountCentimes: 672_000,
      paidOn: '2026-03-11',
      label: 'Virement intégral BILL-1',
    },
  },
  {
    key: 'BILL-2',
    supplierKey: 'S2',
    supplierRef: 'FF-QUI-2026-014',
    invoiceDate: '2026-03-09',
    dueDate: '2026-04-08',
    description: 'Fournitures quincaillerie 10% (Test)',
    htCentimes: 100_000,
    vatCentimes: 10_000,
    ttcCentimes: 110_000,
    vatRateBp: 1000,
    payment: {
      key: 'SPAY-S2-PART',
      method: 'transfer',
      amountCentimes: 55_000,
      paidOn: '2026-03-19',
      label: 'Virement partiel 50% BILL-2',
    },
  },
  {
    key: 'BILL-3',
    supplierKey: 'S2',
    supplierRef: 'FF-QUI-2026-019',
    invoiceDate: '2026-03-14',
    dueDate: '2026-04-13',
    description: 'Accessoires atelier impayés en mars (Test)',
    htCentimes: 80_000,
    vatCentimes: 16_000,
    ttcCentimes: 96_000,
    vatRateBp: 2000,
  },
  {
    key: 'BILL-4',
    supplierKey: 'S1',
    supplierRef: 'FF-BOIS-2026-045',
    invoiceDate: '2026-03-17',
    dueDate: '2026-03-17',
    description: 'Achat espèces > plafond 5 000 DH/jour CGI Art. 106 (Test)',
    htCentimes: 500_000,
    vatCentimes: 100_000,
    ttcCentimes: 600_000,
    vatRateBp: 2000,
    payment: {
      key: 'SPAY-S1-CASH-CAP',
      method: 'cash',
      amountCentimes: 600_000,
      paidOn: '2026-03-17',
      label: 'Paiement espèces BILL-4 (plafond CGI Art. 106 = 5 000 DH/j)',
    },
  },
];

export const REHEARSAL_CASH_EXPENSE: RehearsalCashExpenseSpec = {
  key: 'EXP-1',
  supplierKey: 'S2',
  expenseDate: '2026-03-20',
  description: 'Petites fournitures atelier espèces (Test)',
  htCentimes: 30_000,
  vatCentimes: 6_000,
  ttcCentimes: 36_000,
  vatRateBp: 2000,
};

export const REHEARSAL_PAYROLL: RehearsalPayrollSpec = {
  year: 2026,
  month: 3,
  employees: [
    {
      displayName: 'Youssef Bakkali (Test)',
      cnssNumber: '123456785',
      cin: 'ZT901101',
      trade: 'Menuisier',
      monthlyBaseCentimes: 450_000,
      bonusCentimes: 25_000,
      restDayOvertimeMinutes: 60,
    },
    {
      displayName: 'Salma Idrissi (Test)',
      cnssNumber: '150077249',
      cin: 'ZT901102',
      trade: 'Chef atelier',
      monthlyBaseCentimes: 750_000,
      bonusCentimes: 0,
      restDayOvertimeMinutes: 0,
    },
  ],
};

export function buildRehearsalScenario(): RehearsalScenario {
  return {
    period: REHEARSAL_PERIOD,
    company: REHEARSAL_COMPANY,
    customers: REHEARSAL_CUSTOMERS,
    suppliers: REHEARSAL_SUPPLIERS,
    items: REHEARSAL_ITEMS,
    openingItems: REHEARSAL_OPENING_ITEMS,
    purchaseOrder: REHEARSAL_PURCHASE_ORDER,
    stockMoves: REHEARSAL_STOCK_MOVES,
    salesInvoices: REHEARSAL_SALES_INVOICES,
    creditNotes: REHEARSAL_CREDIT_NOTES,
    customerPayments: REHEARSAL_CUSTOMER_PAYMENTS,
    supplierBills: REHEARSAL_SUPPLIER_BILLS,
    cashExpense: REHEARSAL_CASH_EXPENSE,
    payroll: REHEARSAL_PAYROLL,
    cashCaps: {
      dailyPerSupplierCentimes: 500_000, // 5 000.00 DH / day / supplier (CGI Art. 106)
      monthlyPerSupplierCentimes: 5_000_000, // 50 000.00 DH / month / supplier (CGI Art. 106)
    },
  };
}
