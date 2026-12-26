// Marchés > Dossiers (database 1627): one folder per client contract or project, with its costs, what was made, its
// invoices and the money received.
//
// A folder IS a project: nothing is copied. Costs, stock taken, worked hours, production orders and invoices are the
// project's own; a contract (contracts.*) is a folder with nothing to type, and then gives the reference, the client, the
// dates, the value (avenants included) and the state.
//
// Rights (checked in the database): contracts.view opens; contracts.manage creates, edits, starts, archives, notes a product,
// files an invoice; projects.close completes, cancels, reopens; sales.view the invoices; payments.view (+ sales.view) the money
// received and owed; costs.view the costs, the result, the unit costs; expenses.draft adds an expense; projects.assign_run
// files an existing cost or production order. A figure without its right is null: the screen leaves it out, never writes 0.
// No new permission code. Every op is in the construction pack (prefix `marche_folders.` in pack.ts).
//
// Result = money received - costs on one basis: `basis` 'ht' (the company recovers its VAT): both without VAT; 'ttc': both VAT
// included. Every other amount is VAT included.
//
// Errors: 404 not_found; 400 invalid_amount / invalid_date / invalid_event; 409 duplicate_document (reference taken),
// partner_mismatch (another client's invoice), document_linked (already filed elsewhere, or a contract decides this field),
// invalid_transition, already_decided, project_closed (completed, cancelled or archived), project_not_closable.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id, IdAnswer, LIST_MAX, Ok, PhotoPath, SortDir } from './common.js';
import { CostKind } from './projects.js';
import { IsoDate } from './sales.js';

const Amount = z.number().int();
const Money = z.number().int().min(0).max(100_000_000_000_000);
const Text = (max: number) => z.string().trim().min(1).max(max);
const VatRateBp = z.number().int().min(0).max(10_000);

export const FolderStatus = z.enum(['draft', 'in_progress', 'completed', 'cancelled']);
/** none = nothing invoiced; overdue wins over partial and unpaid. */
export const FolderPayment = z.enum(['none', 'unpaid', 'partial', 'paid', 'overdue']);
/** The list's filter: unpaid = something is still owed (late or not); overdue = something is late. */
export const FolderPaymentFilter = z.enum(['none', 'unpaid', 'overdue', 'paid']);
export const FolderSort = z.enum(['created', 'code', 'title', 'value', 'start', 'end']);

export const FolderFigures = z.strictObject({
  basis: z.enum(['ht', 'ttc']),
  // sales.view
  invoiceCount: z.number().int().nullable(),
  draftCount: z.number().int().nullable(),
  draftCentimes: Amount.nullable(),
  /** Posted invoices less their credit notes. */
  billedCentimes: Amount.nullable(),
  // sales.view + payments.view
  receivedCentimes: Amount.nullable(),
  /** Part of what is owed: cheques and drafts received, not cashed yet. */
  pendingCentimes: Amount.nullable(),
  owedCentimes: Amount.nullable(),
  overdueCentimes: Amount.nullable(),
  overdueCount: z.number().int().nullable(),
  payment: FolderPayment.nullable(),
  // costs.view
  costCentimes: Amount.nullable(),
  // costs.view + sales.view + payments.view, on `basis`
  receivedBasisCentimes: Amount.nullable(),
  resultCentimes: Amount.nullable(),
  /** Result over money received (1 % = 100); null while nothing is received. */
  resultBp: z.number().int().nullable(),
  /** Finished + delivered. */
  itemsMade: Decimal,
  itemsUnderWay: Decimal,
});

const FolderHead = {
  id: Id,
  code: z.string().nullable(),
  title: z.string(),
  customerId: Id.nullable(),
  customerName: z.string().nullable(),
  status: FolderStatus,
  archived: z.boolean(),
  startOn: IsoDate.nullable(),
  endOn: IsoDate.nullable(),
  valueCentimes: Amount.nullable(),
  /** In progress past its end date. */
  late: z.boolean(),
  /** Set = the folder of a contract (it decides the reference, client, dates, value and state). */
  contractId: Id.nullable(),
  figures: FolderFigures,
};

/** contracts.view. from / to: the folder's dates overlap the range. payment needs payments.view + sales.view (else 403). */
export const marcheFoldersList = defineOp({
  name: 'marche_folders.list',
  input: z.strictObject({
    status: z.array(FolderStatus).max(4).default([]),
    payment: FolderPaymentFilter.nullable().default(null),
    customerId: Id.nullable().default(null),
    from: IsoDate.nullable().default(null),
    to: IsoDate.nullable().default(null),
    archived: z.boolean().default(false),
    search: z.string().trim().max(100).default(''),
    sort: FolderSort.default('created'),
    dir: SortDir.default('desc'),
    offset: z.number().int().min(0).max(1_000_000).default(0),
    limit: z.number().int().min(1).max(LIST_MAX).default(40),
  }),
  output: z.strictObject({
    rows: z.array(z.strictObject(FolderHead)),
    total: z.number().int(),
    /** Over every folder found, not only this page. */
    totals: z.strictObject({
      valueCentimes: Amount,
      withoutValue: z.number().int(),
      billedCentimes: Amount.nullable(),
      receivedCentimes: Amount.nullable(),
      owedCentimes: Amount.nullable(),
      overdueCentimes: Amount.nullable(),
    }),
    canCreate: z.boolean(),
  }),
});

/** contracts.view. The clients who have a folder (the filter). */
export const marcheFoldersClients = defineOp({
  name: 'marche_folders.clients',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ id: Id, name: z.string() })),
});

/** contracts.view. `can` = what this person may do now in this folder. */
export const marcheFoldersGet = defineOp({
  name: 'marche_folders.get',
  input: z.strictObject({ folderId: Id }),
  output: z.strictObject({
    ...FolderHead,
    notes: z.string(),
    valueVatCentimes: Amount.nullable(),
    contractCount: z.number().int(),
    /** costs.view. Adds up to figures.costCentimes. */
    costKinds: z.array(z.strictObject({ kind: CostKind, centimes: Amount })).nullable(),
    can: z.strictObject({
      edit: z.boolean(),
      start: z.boolean(),
      complete: z.boolean(),
      cancel: z.boolean(),
      reopen: z.boolean(),
      archive: z.boolean(),
      addExpense: z.boolean(),
      confirmExpense: z.boolean(),
      addProduct: z.boolean(),
      invoice: z.boolean(),
      pay: z.boolean(),
      linkInvoice: z.boolean(),
      linkCost: z.boolean(),
      linkRun: z.boolean(),
    }),
  }),
});

/** contracts.view + costs.view. counted false = an expense still to confirm: shown, not in the total. stock + hours + counted rows = total. */
export const marcheFoldersExpenses = defineOp({
  name: 'marche_folders.expenses',
  input: z.strictObject({ folderId: Id }),
  output: z.strictObject({
    totalCentimes: Amount,
    stockCentimes: Amount,
    hoursCentimes: Amount,
    basis: z.enum(['ht', 'ttc']),
    rows: z.array(
      z.strictObject({
        source: z.enum(['expense', 'supplier_invoice_line', 'cost_basis_switch']),
        id: Id,
        docId: Id,
        on: IsoDate.nullable(),
        kind: CostKind,
        label: z.string().nullable(),
        supplierName: z.string().nullable(),
        centimes: Amount.nullable(),
        counted: z.boolean(),
        /** The stored file of the receipt; null without one. */
        receipt: Id.nullable(),
      }),
    ),
  }),
});

export const FolderProductStatus = z.enum(['in_production', 'finished', 'delivered']);
/** contracts.view. run = a production order of the project; delivery = goods delivered without one; note = noted by hand. */
export const marcheFoldersProducts = defineOp({
  name: 'marche_folders.products',
  input: z.strictObject({ folderId: Id }),
  output: z.array(
    z.strictObject({
      source: z.enum(['run', 'delivery', 'note']),
      id: Id,
      itemId: Id.nullable(),
      label: z.string(),
      sku: z.string().nullable(),
      qty: Decimal,
      unit: z.string().nullable(),
      on: IsoDate,
      /** costs.view. */
      unitCostCentimes: Amount.nullable(),
      status: FolderProductStatus,
      notes: z.string(),
    }),
  ),
});

/** sent = posted, nothing received yet; credited = cancelled by credit notes. Without payments.view: draft or sent only. */
export const FolderInvoiceState = z.enum(['draft', 'sent', 'partial', 'paid', 'overdue', 'credited']);
/** contracts.view + sales.view. payments null without payments.view. */
export const marcheFoldersInvoices = defineOp({
  name: 'marche_folders.invoices',
  input: z.strictObject({ folderId: Id }),
  output: z.strictObject({
    invoices: z.array(
      z.strictObject({
        id: Id,
        number: z.string().nullable(),
        on: IsoDate.nullable(),
        dueOn: IsoDate.nullable(),
        customerId: Id,
        customerName: z.string(),
        isDeposit: z.boolean(),
        opening: z.boolean(),
        htCentimes: Amount,
        vatCentimes: Amount,
        ttcCentimes: Amount,
        creditedCentimes: Amount,
        receivedCentimes: Amount.nullable(),
        owedCentimes: Amount.nullable(),
        overdueDays: z.number().int().nullable(),
        state: FolderInvoiceState,
        /** The contract's décompte it bills. */
        situationId: Id.nullable(),
        situationNumber: z.number().int().nullable(),
        canUnlink: z.boolean(),
      }),
    ),
    payments: z
      .array(
        z.strictObject({
          id: Id,
          paymentId: Id,
          on: IsoDate,
          method: z.string(),
          status: z.string(),
          reference: z.string().nullable(),
          /** The part of the payment that went to this invoice. */
          centimes: Amount,
          invoiceId: Id,
          invoiceNumber: z.string().nullable(),
        }),
      )
      .nullable(),
  }),
});

export const FolderCandidateKind = z.enum(['invoice', 'cost', 'run']);
export const FolderFileKind = z.enum(['invoice', 'expense', 'supplier_invoice_line', 'run']);
/** Existing records filed nowhere yet: this client's invoices, confirmed costs, production orders. At most 30, newest first. */
export const marcheFoldersCandidates = defineOp({
  name: 'marche_folders.candidates',
  input: z.strictObject({ folderId: Id, kind: FolderCandidateKind, search: z.string().trim().max(100).default('') }),
  output: z.array(
    z.strictObject({
      kind: FolderFileKind,
      id: Id,
      label: z.string().nullable(),
      who: z.string().nullable(),
      on: IsoDate.nullable(),
      centimes: Amount.nullable(),
    }),
  ),
});

/**
 * contracts.manage. Create (folderId null: code, title and customerId needed) or edit (a key left out stays). valueCentimes is
 * VAT included. start (create only): straight to "in progress", needs the value. On a contract's folder only title and notes.
 */
export const marcheFoldersSave = defineOp({
  name: 'marche_folders.save',
  input: z.strictObject({
    clientEventId: Id,
    folderId: Id.nullable().default(null),
    fields: z.strictObject({
      code: Text(60).optional(),
      title: Text(120).optional(),
      customerId: Id.optional(),
      startOn: IsoDate.nullable().optional(),
      endOn: IsoDate.nullable().optional(),
      valueCentimes: Money.nullable().optional(),
      vatRateBp: VatRateBp.optional(),
      notes: z.string().trim().max(4000).optional(),
      start: z.boolean().optional(),
    }),
  }),
  output: IdAnswer,
});

/** in_progress: starts a draft (contracts.manage) or reopens (projects.close); completed, cancelled (reason needed): projects.close. */
export const marcheFoldersSetStatus = defineOp({
  name: 'marche_folders.set_status',
  input: z.strictObject({ folderId: Id, status: z.enum(['in_progress', 'completed', 'cancelled']), reason: Text(500).nullable().default(null) }),
  output: Ok,
});

/** contracts.manage. An archived folder leaves the list and takes no more writing; restored, it is as before. */
export const marcheFoldersArchive = defineOp({
  name: 'marche_folders.archive',
  input: z.strictObject({ folderId: Id, archived: z.boolean() }),
  output: Ok,
});

/** expenses.draft. An ordinary expense, filed here: to confirm (expenses.confirm: how it was paid) before it counts. */
export const marcheFoldersAddExpense = defineOp({
  name: 'marche_folders.add_expense',
  input: z.strictObject({
    clientEventId: Id,
    folderId: Id,
    expenseDate: IsoDate,
    kind: CostKind,
    description: Text(300),
    totalCentimes: Money.min(1),
    vatCentimes: Money.default(0),
    vatRateBp: VatRateBp.nullable().default(null),
    supplierId: Id.nullable().default(null),
    receipt: PhotoPath.nullable().default(null),
  }),
  output: IdAnswer,
});

/** contracts.manage. A product noted by hand (productId null = new). Moves no stock and adds no cost. The unit cost is ignored without costs.view. */
export const marcheFoldersProductSave = defineOp({
  name: 'marche_folders.product_save',
  input: z.strictObject({
    clientEventId: Id,
    folderId: Id,
    productId: Id.nullable().default(null),
    fields: z.strictObject({
      itemId: Id.nullable().default(null),
      label: Text(200),
      sku: Text(60).nullable().default(null),
      qty: z.number().positive().max(999_999_999),
      unit: Text(20).nullable().default(null),
      madeOn: IsoDate,
      unitCostCentimes: Money.max(1_000_000_000_000).nullable().optional(),
      status: FolderProductStatus,
      notes: z.string().trim().max(2000).default(''),
    }),
  }),
  output: IdAnswer,
});

/** contracts.manage. Removes a line noted by hand. */
export const marcheFoldersProductRemove = defineOp({
  name: 'marche_folders.product_remove',
  input: z.strictObject({ folderId: Id, productId: Id }),
  output: Ok,
});

/** Files an existing record in the folder, or takes it out (on false; a production order stays). Never from another project. */
export const marcheFoldersFile = defineOp({
  name: 'marche_folders.file',
  input: z.strictObject({ folderId: Id, kind: FolderFileKind, id: Id, on: z.boolean() }),
  output: Ok,
});

export const MARCHE_FOLDERS_OPS = [
  marcheFoldersList,
  marcheFoldersClients,
  marcheFoldersGet,
  marcheFoldersExpenses,
  marcheFoldersProducts,
  marcheFoldersInvoices,
  marcheFoldersCandidates,
  marcheFoldersSave,
  marcheFoldersSetStatus,
  marcheFoldersArchive,
  marcheFoldersAddExpense,
  marcheFoldersProductSave,
  marcheFoldersProductRemove,
  marcheFoldersFile,
] as const;
