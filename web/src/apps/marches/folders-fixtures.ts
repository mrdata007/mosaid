// Invented "server" of Marchés › Dossiers (marche_folders.*, 1627): one folder of its own, one that follows a contract.
// The figures are written out: the arithmetic is the database's (api/test/marche-folders.test.ts).
import {
  marcheFoldersAddExpense,
  marcheFoldersArchive,
  marcheFoldersCandidates,
  marcheFoldersClients,
  marcheFoldersExpenses,
  marcheFoldersFile,
  marcheFoldersGet,
  marcheFoldersInvoices,
  marcheFoldersList,
  marcheFoldersProductRemove,
  marcheFoldersProducts,
  marcheFoldersProductSave,
  marcheFoldersSave,
  marcheFoldersSetStatus,
} from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import type { Folder, FolderInvoice, FolderRow } from './folders-logic';

export const folderId = (n: number) => `00000000-0000-4000-87d0-${String(n).padStart(12, '0')}`;
const CLIENT = { id: folderId(90), name: 'Résidence Exemple SARL' };

const FIGURES: FolderRow['figures'] = {
  basis: 'ht', invoiceCount: 1, draftCount: 0, draftCentimes: 0, billedCentimes: 14_400_000, receivedCentimes: 10_000_000, pendingCentimes: 0, owedCentimes: 4_400_000,
  overdueCentimes: 0, overdueCount: 0, payment: 'partial', costCentimes: 7_250_000, receivedBasisCentimes: 8_333_333, resultCentimes: 1_083_333, resultBp: 1300, itemsMade: '12', itemsUnderWay: '24',
};
const NO_FIGURES: FolderRow['figures'] = {
  basis: 'ht', invoiceCount: null, draftCount: null, draftCentimes: null, billedCentimes: null, receivedCentimes: null, pendingCentimes: null, owedCentimes: null,
  overdueCentimes: null, overdueCount: null, payment: null, costCentimes: null, receivedBasisCentimes: null, resultCentimes: null, resultBp: null, itemsMade: '12', itemsUnderWay: '24',
};
const ROWS: FolderRow[] = [
  { id: folderId(1), code: 'MAR-2026-014', title: 'Portes et fenêtres', customerId: CLIENT.id, customerName: CLIENT.name, status: 'in_progress', archived: false, startOn: '2026-12-01', endOn: '2027-02-15', valueCentimes: 48_000_000, late: false, contractId: null, figures: FIGURES },
  { id: folderId(2), code: '12/2026', title: 'Voirie Démo', customerId: folderId(91), customerName: 'Commune Démo', status: 'in_progress', archived: false, startOn: null, endOn: '2026-10-01', valueCentimes: 720_000_000, late: true, contractId: folderId(80), figures: { ...FIGURES, payment: 'overdue', overdueCentimes: 100_000, receivedCentimes: 0, resultCentimes: -7_250_000, resultBp: null } },
];

export const INVOICE: FolderInvoice = {
  id: folderId(30), number: 'FA-2026-0003', on: '2026-12-10', dueOn: '2027-01-09', customerId: CLIENT.id, customerName: CLIENT.name, isDeposit: false, opening: false,
  htCentimes: 12_000_000, vatCentimes: 2_400_000, ttcCentimes: 14_400_000, creditedCentimes: 0, receivedCentimes: 10_000_000, owedCentimes: 4_400_000, overdueDays: null, state: 'partial', situationId: null, situationNumber: null, canUnlink: true,
};

export interface FoldersOptions {
  empty?: boolean;
  /** A person who sees neither money nor buttons. */
  readOnly?: boolean;
  /** The folder opened is not started yet. */
  draft?: boolean;
}

export function foldersServer({ empty = false, readOnly = false, draft = false }: FoldersOptions = {}): FixtureEntry[] {
  const seen = (r: FolderRow): FolderRow => (readOnly ? { ...r, figures: NO_FIGURES } : r);
  const may = !readOnly;
  const get = (id: string): Folder => {
    const r = seen(ROWS.find((x) => x.id === id) ?? ROWS[0]!);
    const own = r.contractId === null;
    return {
      ...r,
      ...(draft ? { status: 'draft' as const } : {}),
      notes: 'Pose en deux étapes.',
      valueVatCentimes: 8_000_000,
      contractCount: own ? 0 : 1,
      costKinds: may ? [{ kind: 'materials', centimes: 6_000_000 }, { kind: 'labour', centimes: 950_000 }, { kind: 'transport', centimes: 300_000 }] : null,
      can: { edit: may, start: may && draft, complete: may && own && !draft, cancel: may && own, reopen: false, archive: may, addExpense: may, confirmExpense: may, addProduct: may, invoice: may, pay: may, linkInvoice: may, linkCost: may, linkRun: may },
    };
  };
  const ok = { ok: true as const };
  return [
    fixture(marcheFoldersList, (i) => {
      const rows = empty ? [] : ROWS.filter((r) => (i.status ?? []).length === 0 || i.status!.includes(r.status)).filter((r) => !i.search || r.title.toLowerCase().includes(i.search.toLowerCase()));
      const m = (n: number) => (readOnly ? null : n);
      return { rows: rows.map(seen), total: rows.length, totals: { valueCentimes: 768_000_000, withoutValue: 0, billedCentimes: m(28_800_000), receivedCentimes: m(10_000_000), owedCentimes: m(8_800_000), overdueCentimes: m(100_000) }, canCreate: may };
    }),
    fixture(marcheFoldersClients, [CLIENT]),
    fixture(marcheFoldersGet, (i) => get(i.folderId)),
    fixture(marcheFoldersExpenses, {
      totalCentimes: 7_250_000, stockCentimes: 0, hoursCentimes: 0, basis: 'ht',
      rows: [
        { source: 'expense', id: folderId(10), docId: folderId(10), on: '2026-12-05', kind: 'materials', label: 'Profilés aluminium', supplierName: 'Alu Démo', centimes: 6_000_000, counted: true, receipt: folderId(70) },
        { source: 'expense', id: folderId(11), docId: folderId(11), on: '2026-12-06', kind: 'transport', label: 'Livraison sur site', supplierName: null, centimes: 300_000, counted: false, receipt: null },
      ],
    }),
    fixture(marcheFoldersProducts, [
      { source: 'note', id: folderId(20), itemId: null, label: 'Porte alu', sku: 'P-01', qty: '12', unit: 'pièces', on: '2026-12-08', unitCostCentimes: may ? 185_000 : null, status: 'finished', notes: '' },
      { source: 'run', id: folderId(21), itemId: folderId(60), label: 'Fenêtre coulissante', sku: 'F-02', qty: '24', unit: 'pièces', on: '2026-12-09', unitCostCentimes: null, status: 'in_production', notes: '' },
    ]),
    fixture(marcheFoldersInvoices, { invoices: [INVOICE], payments: [{ id: folderId(40), paymentId: folderId(41), on: '2026-12-15', method: 'transfer', status: 'cleared', reference: 'VIR-88', centimes: 10_000_000, invoiceId: INVOICE.id, invoiceNumber: INVOICE.number }] }),
    fixture(marcheFoldersCandidates, [{ kind: 'expense', id: folderId(50), label: 'Visserie', who: 'Quincaillerie Démo', on: '2026-12-01', centimes: 45_000 }]),
    fixture(marcheFoldersSave, { id: folderId(1) }),
    fixture(marcheFoldersAddExpense, { id: folderId(12) }),
    fixture(marcheFoldersProductSave, { id: folderId(22) }),
    fixture(marcheFoldersProductRemove, ok),
    fixture(marcheFoldersSetStatus, ok),
    fixture(marcheFoldersArchive, ok),
    fixture(marcheFoldersFile, ok),
  ];
}
