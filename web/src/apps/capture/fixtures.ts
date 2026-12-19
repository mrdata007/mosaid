// Showcase-quality Moroccan SME fixtures for Mosaid Capture (Section 4.1).
// Used by both Vitest unit tests and Playwright E2E screenshots (demo- and marketing-ready).
// Every fixture is parsed by its op's strict Zod output schema so it cannot drift from ops.ts.
import { inboxConfirmNotHr, inboxCreateDraft } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import {
  captureApprove,
  captureGet,
  captureList,
  captureReject,
  captureStatus,
  captureUpload,
  companySetCapture,
  type CaptureDetail,
  type CaptureMode,
  type CaptureSummary,
  type CaptureTarget,
} from './ops';

export const CAP_IDS = {
  receiptFuel: '00000000-0000-4000-8000-00000000c001',
  stockShelf: '00000000-0000-4000-8000-00000000c002',
  handwritten: '00000000-0000-4000-8000-00000000c003',
  invoiceAtlas: '00000000-0000-4000-8000-00000000c004',
  waitingHr: '00000000-0000-4000-8000-00000000c005',
  doneApproved: '00000000-0000-4000-8000-00000000c006',
  doneRejected: '00000000-0000-4000-8000-00000000c007',
} as const;

export const CAP_FILES = {
  receiptFuel: '00000000-0000-4000-8000-00000000f001',
  stockShelf: '00000000-0000-4000-8000-00000000f002',
  handwritten: '00000000-0000-4000-8000-00000000f003',
  invoiceAtlas: '00000000-0000-4000-8000-00000000f004',
  waitingHr: '00000000-0000-4000-8000-00000000f005',
  doneApproved: '00000000-0000-4000-8000-00000000f006',
  doneRejected: '00000000-0000-4000-8000-00000000f007',
} as const;

export interface CaptureOptions {
  on?: boolean;
  isOwner?: boolean;
  canSubmit?: boolean;
  canProcess?: boolean;
  /** Optional simulated failure code for capture.approve (tests error recovery preserving user edits). */
  failApproveCode?: string;
}

/** Handles POST /v1/files?kind=inbox&id=<uuid> for Capture mock uploads. */
export function captureFileUploadRoute(
  fallback: (body: unknown) => { status: number; body: unknown },
): (body: unknown) => { status: number; body: unknown } {
  return (body: unknown) => {
    const b = body as { query?: string; bytes?: number };
    const q = new URLSearchParams(b.query ?? '');
    if (q.get('kind') === 'inbox' && q.get('id')) {
      return { status: 200, body: { id: q.get('id'), mime: 'image/jpeg', bytes: b.bytes ?? 0 } };
    }
    return fallback(body);
  };
}

/** Realistic inline SVG previews for demo documents & shelf photo (zero external assets, zero PNGs). */
export function capturePreviewSvg(fileId: string): string | null {
  switch (fileId) {
    case CAP_FILES.receiptFuel:
    case CAP_FILES.doneApproved:
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 580" font-family="system-ui,sans-serif">
        <rect width="420" height="580" fill="#fafafa"/>
        <rect x="40" y="28" width="340" height="524" rx="4" fill="#fff" stroke="#d4d4dc"/>
        <rect x="40" y="28" width="340" height="6" fill="#3b2bf5"/>
        <text x="210" y="78" text-anchor="middle" font-size="22" font-weight="700" fill="#0e0e14">STATION AFRIQUIA</text>
        <text x="210" y="102" text-anchor="middle" font-size="12" fill="#5a5c70">Autoroute Casablanca - Rabat · KM 14</text>
        <text x="210" y="122" text-anchor="middle" font-size="11" fill="#5a5c70">ICE: 001584920000048</text>
        <line x1="68" y1="146" x2="352" y2="146" stroke="#dadbe6" stroke-dasharray="4 4"/>
        <text x="68" y="178" font-size="12" fill="#3e4052">Ticket N°: 04892</text>
        <text x="352" y="178" text-anchor="end" font-size="12" fill="#3e4052">18/12/2026</text>
        <line x1="68" y1="198" x2="352" y2="198" stroke="#dadbe6" stroke-dasharray="4 4"/>
        <text x="68" y="236" font-size="14" font-weight="600" fill="#0e0e14">Gasoil 10 ppm</text>
        <text x="352" y="236" text-anchor="end" font-size="14" fill="#0e0e14">48,15 L × 13,50</text>
        <text x="68" y="266" font-size="13" fill="#5a5c70">Pompe 03 · Utilitaire</text>
        <text x="352" y="266" text-anchor="end" font-size="13" fill="#5a5c70">650,00 DH</text>
        <line x1="68" y1="310" x2="352" y2="310" stroke="#dadbe6"/>
        <text x="68" y="346" font-size="13" fill="#3e4052">Total HT</text>
        <text x="352" y="346" text-anchor="end" font-size="13" fill="#0e0e14">590,91 DH</text>
        <text x="68" y="376" font-size="13" fill="#3e4052">TVA 10 %</text>
        <text x="352" y="376" text-anchor="end" font-size="13" fill="#d9480f" font-weight="600">59,09 DH</text>
        <line x1="68" y1="398" x2="352" y2="398" stroke="#0e0e14" stroke-width="1.5"/>
        <text x="68" y="432" font-size="18" font-weight="700" fill="#0e0e14">TOTAL TTC</text>
        <text x="352" y="432" text-anchor="end" font-size="20" font-weight="800" fill="#3b2bf5">650,00 DH</text>
        <text x="210" y="484" text-anchor="middle" font-size="12" fill="#5a5c70">Paiement carte bancaire · Merci</text>
        <rect x="96" y="502" width="228" height="26" fill="#ececf2" rx="2"/>
        <text x="210" y="520" text-anchor="middle" font-size="11" letter-spacing="4" fill="#3e4052">|| ||| | |||| || |||</text>
      </svg>`;
    case CAP_FILES.stockShelf:
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 400" font-family="system-ui,sans-serif">
        <rect width="560" height="400" fill="#e8eaf0"/>
        <rect x="28" y="24" width="504" height="352" rx="8" fill="#f8f8fc" stroke="#c5c7d4" stroke-width="2"/>
        <!-- Metal rack uprights -->
        <rect x="52" y="40" width="10" height="320" fill="#475569"/>
        <rect x="498" y="40" width="10" height="320" fill="#475569"/>
        <!-- Shelf 1 -->
        <rect x="52" y="148" width="456" height="10" fill="#64748b"/>
        <!-- Row of cartons on shelf 1 -->
        <g fill="#d9a574" stroke="#9a6b3e" stroke-width="1.5">
          <rect x="74" y="88" width="46" height="60" rx="3"/><rect x="126" y="88" width="46" height="60" rx="3"/>
          <rect x="178" y="88" width="46" height="60" rx="3"/><rect x="230" y="88" width="46" height="60" rx="3"/>
          <rect x="282" y="88" width="46" height="60" rx="3"/><rect x="334" y="88" width="46" height="60" rx="3"/>
          <rect x="386" y="88" width="46" height="60" rx="3"/><rect x="438" y="88" width="46" height="60" rx="3"/>
          <rect x="86" y="56" width="46" height="32" rx="3" fill="#e3b689"/><rect x="138" y="56" width="46" height="32" rx="3" fill="#e3b689"/>
          <rect x="190" y="56" width="46" height="32" rx="3" fill="#e3b689"/><rect x="242" y="56" width="46" height="32" rx="3" fill="#e3b689"/>
          <rect x="294" y="56" width="46" height="32" rx="3" fill="#e3b689"/><rect x="346" y="56" width="46" height="32" rx="3" fill="#e3b689"/>
        </g>
        <!-- Shelf 2 -->
        <rect x="52" y="256" width="456" height="10" fill="#64748b"/>
        <!-- Row of paint buckets -->
        <g fill="#dbeafe" stroke="#1d4ed8" stroke-width="1.5">
          <rect x="78" y="200" width="44" height="56" rx="5"/><rect x="132" y="200" width="44" height="56" rx="5"/>
          <rect x="186" y="200" width="44" height="56" rx="5"/><rect x="240" y="200" width="44" height="56" rx="5"/>
          <rect x="294" y="200" width="44" height="56" rx="5"/><rect x="348" y="200" width="44" height="56" rx="5"/>
          <rect x="402" y="200" width="44" height="56" rx="5"/>
        </g>
        <!-- Shelf 3 -->
        <rect x="52" y="346" width="456" height="10" fill="#64748b"/>
        <g fill="#d9a574" stroke="#9a6b3e" stroke-width="1.5">
          <rect x="78" y="294" width="60" height="52" rx="3"/><rect x="148" y="294" width="60" height="52" rx="3"/>
          <rect x="218" y="294" width="60" height="52" rx="3"/><rect x="288" y="294" width="60" height="52" rx="3"/>
          <rect x="358" y="294" width="60" height="52" rx="3"/><rect x="428" y="294" width="54" height="52" rx="3"/>
        </g>
        <!-- Clean label badge -->
        <rect x="70" y="36" width="150" height="24" rx="12" fill="#0e0e14" fill-opacity="0.82"/>
        <text x="145" y="52" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">DÉPÔT · ALLÉE B</text>
      </svg>`;
    case CAP_FILES.handwritten:
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 520" font-family="Georgia,serif">
        <rect width="420" height="520" fill="#fdfbf5"/>
        <rect x="24" y="20" width="372" height="480" rx="6" fill="#fffdf7" stroke="#ddd5be"/>
        <line x1="68" y1="20" x2="68" y2="500" stroke="#e9b4b4" stroke-width="1.5"/>
        <g stroke="#e4e7f0" stroke-width="1">
          <line x1="24" y1="88" x2="396" y2="88"/><line x1="24" y1="132" x2="396" y2="132"/>
          <line x1="24" y1="176" x2="396" y2="176"/><line x1="24" y1="220" x2="396" y2="220"/>
          <line x1="24" y1="264" x2="396" y2="264"/><line x1="24" y1="308" x2="396" y2="308"/>
          <line x1="24" y1="352" x2="396" y2="352"/><line x1="24" y1="396" x2="396" y2="396"/>
        </g>
        <text x="86" y="76" font-size="22" font-style="italic" font-weight="700" fill="#1e293b">Chantier Anfa — 18/12</text>
        <text x="86" y="122" font-size="18" font-style="italic" fill="#1e293b">- 12 sacs ciment CPJ45</text>
        <text x="86" y="166" font-size="18" font-style="italic" fill="#1e293b">- 6 barres fer 10 mm</text>
        <text x="86" y="210" font-size="18" font-style="italic" fill="#d9480f">- 2 rouleaux film polyane</text>
        <text x="86" y="254" font-size="16" font-style="italic" fill="#475569">Livraison souhaitée demain matin</text>
        <text x="86" y="298" font-size="15" font-style="italic" fill="#475569">Contact: Karim dépôt</text>
      </svg>`;
    case CAP_FILES.invoiceAtlas:
    case CAP_FILES.waitingHr:
    case CAP_FILES.doneRejected:
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 460 580" font-family="system-ui,sans-serif">
        <rect width="460" height="580" fill="#f3f3f8"/>
        <rect x="28" y="24" width="404" height="532" rx="6" fill="#fff" stroke="#dadbe6"/>
        <rect x="28" y="24" width="404" height="8" fill="#3b2bf5"/>
        <text x="56" y="74" font-size="20" font-weight="800" fill="#0e0e14">ATLAS MATÉRIAUX SARL</text>
        <text x="56" y="96" font-size="11" fill="#5a5c70">Zone Industrielle Aïn Sebaâ · Casablanca</text>
        <text x="56" y="114" font-size="11" fill="#5a5c70">ICE: 002314587000019</text>
        <rect x="288" y="54" width="116" height="44" rx="6" fill="#f3f2ff"/>
        <text x="346" y="73" text-anchor="middle" font-size="10" font-weight="700" fill="#2217a3">FACTURE</text>
        <text x="346" y="90" text-anchor="middle" font-size="13" font-weight="800" fill="#2217a3">FA-2026-0418</text>
        <line x1="56" y1="142" x2="404" y2="142" stroke="#dadbe6"/>
        <text x="56" y="172" font-size="12" fill="#5a5c70">Date : 17/12/2026</text>
        <text x="404" y="172" text-anchor="end" font-size="12" fill="#5a5c70">Échéance : 16/01/2027</text>
        <rect x="56" y="200" width="348" height="30" rx="4" fill="#f8f8fc"/>
        <text x="68" y="219" font-size="11" font-weight="700" fill="#3e4052">Désignation</text>
        <text x="392" y="219" text-anchor="end" font-size="11" font-weight="700" fill="#3e4052">Total HT</text>
        <text x="68" y="256" font-size="12" fill="#0e0e14">Ciment CPJ45 — 100 sacs</text>
        <text x="392" y="256" text-anchor="end" font-size="12" fill="#0e0e14">7 500,00 DH</text>
        <text x="68" y="286" font-size="12" fill="#0e0e14">Sable lavé — 30 m³</text>
        <text x="392" y="286" text-anchor="end" font-size="12" fill="#0e0e14">4 500,00 DH</text>
        <line x1="56" y1="330" x2="404" y2="330" stroke="#dadbe6"/>
        <text x="230" y="366" font-size="13" fill="#3e4052">Total HT</text>
        <text x="392" y="366" text-anchor="end" font-size="13" font-weight="600" fill="#0e0e14">12 000,00 DH</text>
        <text x="230" y="394" font-size="13" fill="#3e4052">TVA 20 %</text>
        <text x="392" y="394" text-anchor="end" font-size="13" font-weight="600" fill="#0e0e14">2 400,00 DH</text>
        <rect x="218" y="416" width="186" height="44" rx="8" fill="#3b2bf5"/>
        <text x="234" y="443" font-size="13" font-weight="700" fill="#fff">TOTAL TTC</text>
        <text x="390" y="443" text-anchor="end" font-size="15" font-weight="800" fill="#fff">14 400,00 DH</text>
        <text x="230" y="516" text-anchor="middle" font-size="11" fill="#5a5c70">Virement bancaire · RIB sur demande</text>
      </svg>`;
    default:
      return null;
  }
}

function makeInitialDetails(canProcess: boolean): Map<string, CaptureDetail> {
  const m = new Map<string, CaptureDetail>();

  m.set(CAP_IDS.receiptFuel, {
    id: CAP_IDS.receiptFuel,
    mode: 'receipt',
    status: 'needs_check',
    hrGate: 'clear',
    note: 'Gasoil utilitaire Casablanca',
    channel: 'upload',
    createdAt: '2026-12-18T10:15:00Z',
    visible: true,
    canProcess,
    linkedBillId: null,
    files: [{ fileId: CAP_FILES.receiptFuel, mime: 'image/svg+xml', pageNo: 1 }],
    invoiceReading: null,
    result: {
      mode: 'receipt',
      lowCount: 2,
      status: 'pending',
      target: null,
      approved: null,
      linkedExpenseId: null,
      decidedAt: null,
      reading: {
        merchantName: 'Station Afriquia — Autoroute Casablanca',
        date: '2026-12-18',
        htCentimes: 59091,
        vatCentimes: 5909,
        ttcCentimes: 65000,
        ice: '001584920000048',
        categoryHint: 'Carburant',
        lines: [{ label: 'Gasoil 10 ppm', qty: 48.15, amountCentimes: 65000, confidence: 0.94 }],
        confidence: {
          merchantName: 0.96,
          date: 0.95,
          htCentimes: 0.89,
          vatCentimes: 0.62,
          ttcCentimes: 0.97,
          ice: 0.68,
        },
      },
    },
  });

  m.set(CAP_IDS.stockShelf, {
    id: CAP_IDS.stockShelf,
    mode: 'stock_photo',
    status: 'needs_check',
    hrGate: 'clear',
    note: 'Étagère allée B — contrôle visuel',
    channel: 'upload',
    createdAt: '2026-12-18T11:30:00Z',
    visible: true,
    canProcess,
    linkedBillId: null,
    files: [{ fileId: CAP_FILES.stockShelf, mime: 'image/svg+xml', pageNo: 1 }],
    invoiceReading: null,
    result: {
      mode: 'stock_photo',
      lowCount: 1,
      status: 'pending',
      target: null,
      approved: null,
      linkedExpenseId: null,
      decidedAt: null,
      reading: {
        locationHint: 'Dépôt principal — Allée B',
        disclaimerCode: 'visual_estimate_only',
        items: [
          { label: 'Cartons de carreaux 60x60', estimate: 24, min: 22, max: 26, unit: 'cartons', confidence: 0.88 },
          { label: 'Seaux de peinture façade 20L', estimate: 18, min: 16, max: 20, unit: 'seaux', confidence: 0.71 },
        ],
      },
    },
  });

  m.set(CAP_IDS.handwritten, {
    id: CAP_IDS.handwritten,
    mode: 'handwritten',
    status: 'needs_check',
    hrGate: 'clear',
    note: 'Liste prise sur chantier',
    channel: 'upload',
    createdAt: '2026-12-18T12:05:00Z',
    visible: true,
    canProcess,
    linkedBillId: null,
    files: [{ fileId: CAP_FILES.handwritten, mime: 'image/svg+xml', pageNo: 1 }],
    invoiceReading: null,
    result: {
      mode: 'handwritten',
      lowCount: 1,
      status: 'pending',
      target: null,
      approved: null,
      linkedExpenseId: null,
      decidedAt: null,
      reading: {
        title: 'Chantier Anfa — besoins matin',
        date: '2026-12-18',
        noteText: 'Livraison souhaitée demain matin. Contact : Karim dépôt.',
        suggestedTarget: 'note',
        lines: [
          { text: 'Sacs ciment CPJ45', qty: 12, unit: 'sacs', confidence: 0.92 },
          { text: 'Barres fer 10 mm', qty: 6, unit: 'barres', confidence: 0.87 },
          { text: 'Rouleaux film polyane', qty: 2, unit: 'rouleaux', confidence: 0.69 },
        ],
      },
    },
  });

  m.set(CAP_IDS.invoiceAtlas, {
    id: CAP_IDS.invoiceAtlas,
    mode: 'invoice',
    status: 'needs_check',
    hrGate: 'clear',
    note: 'Facture mensuelle fournisseur',
    channel: 'upload',
    createdAt: '2026-12-17T16:40:00Z',
    visible: true,
    canProcess,
    linkedBillId: null,
    files: [{ fileId: CAP_FILES.invoiceAtlas, mime: 'image/svg+xml', pageNo: 1 }],
    result: null,
    invoiceReading: {
      supplierName: 'Atlas Matériaux SARL',
      number: 'FA-2026-0418',
      date: '2026-12-17',
      htCentimes: 1200000,
      vatCentimes: 240000,
      ttcCentimes: 1440000,
      ice: '002314587000019',
      confidence: { supplierName: 0.96, number: 0.94, ttcCentimes: 0.98 },
    },
  });

  m.set(CAP_IDS.waitingHr, {
    id: CAP_IDS.waitingHr,
    mode: 'receipt',
    status: 'received',
    hrGate: 'unknown',
    note: 'Reçu parking Aïn Diab',
    channel: 'upload',
    createdAt: '2026-12-19T09:10:00Z',
    visible: true,
    canProcess,
    linkedBillId: null,
    files: [{ fileId: CAP_FILES.waitingHr, mime: 'image/svg+xml', pageNo: 1 }],
    result: null,
    invoiceReading: null,
  });

  m.set(CAP_IDS.doneApproved, {
    id: CAP_IDS.doneApproved,
    mode: 'receipt',
    status: 'done',
    hrGate: 'clear',
    note: 'Ticket péage autoroute',
    channel: 'upload',
    createdAt: '2026-12-16T08:45:00Z',
    visible: true,
    canProcess,
    linkedBillId: null,
    files: [{ fileId: CAP_FILES.doneApproved, mime: 'image/svg+xml', pageNo: 1 }],
    invoiceReading: null,
    result: {
      mode: 'receipt',
      lowCount: 0,
      status: 'approved',
      target: 'expense',
      approved: { merchantName: 'ADM Autoroutes du Maroc', ttcCentimes: 12000 },
      linkedExpenseId: '00000000-0000-4000-8000-00000000e001',
      decidedAt: '2026-12-16T09:12:00Z',
      reading: {
        merchantName: 'ADM Autoroutes du Maroc',
        date: '2026-12-16',
        htCentimes: 10909,
        vatCentimes: 1091,
        ttcCentimes: 12000,
        ice: null,
        categoryHint: 'Déplacements',
        lines: [],
      },
    },
  });

  m.set(CAP_IDS.doneRejected, {
    id: CAP_IDS.doneRejected,
    mode: 'invoice',
    status: 'rejected',
    hrGate: 'clear',
    note: 'Doublon déjà saisi',
    channel: 'upload',
    createdAt: '2026-12-15T14:20:00Z',
    visible: true,
    canProcess,
    linkedBillId: null,
    files: [{ fileId: CAP_FILES.doneRejected, mime: 'image/svg+xml', pageNo: 1 }],
    result: null,
    invoiceReading: {
      supplierName: 'Fournisseur doublon',
      number: 'FA-2026-0399',
      date: '2026-12-15',
      htCentimes: 500000,
      vatCentimes: 100000,
      ttcCentimes: 600000,
      ice: null,
    },
  });

  return m;
}

function summarize(d: CaptureDetail): CaptureSummary {
  const reading = d.result?.reading as Record<string, unknown> | undefined;
  const title =
    d.mode === 'invoice'
      ? (d.invoiceReading?.supplierName ?? d.note)
      : d.mode === 'receipt'
        ? (typeof reading?.merchantName === 'string' ? reading.merchantName : d.note)
        : d.mode === 'stock_photo'
          ? (typeof reading?.locationHint === 'string' ? reading.locationHint : d.note)
          : (typeof reading?.title === 'string' ? reading.title : d.note);

  return {
    id: d.id,
    mode: d.mode,
    status: d.status,
    hrGate: d.hrGate,
    note: d.note,
    channel: d.channel,
    createdAt: d.createdAt,
    lowCount: d.result?.lowCount ?? 0,
    resultStatus: d.result?.status ?? null,
    target: d.result?.target ?? null,
    linkedExpenseId: d.result?.linkedExpenseId ?? null,
    linkedBillId: d.linkedBillId,
    title: title ?? null,
    visible: d.visible,
    fileCount: d.files.length,
    firstFileId: d.files[0]?.fileId ?? null,
    firstFileMime: d.files[0]?.mime ?? null,
  };
}

export function captureServer(opts: CaptureOptions = {}) {
  let on = opts.on ?? false;
  const isOwner = opts.isOwner ?? true;
  const canSubmit = opts.canSubmit ?? true;
  const canProcess = opts.canProcess ?? true;
  const failApproveCode = opts.failApproveCode;
  const items = makeInitialDetails(canProcess);
  const uploadEvents = new Map<string, string>();
  let uploadSeq = 1;

  const isWaitingHr = (d: CaptureDetail) => d.hrGate === 'unknown' || d.hrGate === 'pending';
  const isDone = (d: CaptureDetail) =>
    d.status === 'done' || d.status === 'rejected' || d.result?.status === 'approved' || d.result?.status === 'rejected';
  const isToValidate = (d: CaptureDetail) => !isWaitingHr(d) && !isDone(d);

  const entries: FixtureEntry[] = [
    fixture(captureStatus, () => ({ on, isOwner, canSubmit, canProcess })),
    fixture(companySetCapture, (input) => {
      on = input.on;
      return { on };
    }),
    fixture(captureList, (input) => {
      const all = [...items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const counts = {
        toValidate: all.filter(isToValidate).length,
        waitingHr: all.filter(isWaitingHr).length,
        done: all.filter(isDone).length,
      };
      const filtered =
        input.filter === 'to_validate'
          ? all.filter(isToValidate)
          : input.filter === 'waiting_hr'
            ? all.filter(isWaitingHr)
            : input.filter === 'done'
              ? all.filter(isDone)
              : all;
      return {
        items: filtered.slice(input.offset, input.offset + input.limit).map(summarize),
        counts,
      };
    }),
    fixture(captureGet, (input) => {
      const found = items.get(input.id);
      if (!found) throw new Error('not_found');
      return found;
    }),
    {
      op: captureApprove,
      answer: (rawInput) => {
        if (failApproveCode) {
          return { status: 500, body: { code: failApproveCode } };
        }
        const input = rawInput as { id: string; target: CaptureTarget; fields: Record<string, unknown> };
        const found = items.get(input.id);
        if (!found) return { status: 404, body: { code: 'not_found' } };
        const linkedExpenseId = input.target === 'expense' ? '00000000-0000-4000-8000-00000000e099' : null;
        if (found.result) {
          found.result = {
            ...found.result,
            status: 'approved',
            target: input.target,
            approved: input.fields,
            linkedExpenseId,
            decidedAt: '2026-12-19T15:00:00Z',
          };
        }
        found.status = 'done';
        return { status: 200, body: { data: { id: found.id, target: input.target, linkedExpenseId } } };
      },
    },
    fixture(captureReject, (input) => {
      const found = items.get(input.id);
      if (found) {
        found.status = 'rejected';
        if (found.result) {
          found.result = { ...found.result, status: 'rejected', decidedAt: '2026-12-19T15:00:00Z' };
        }
      }
      return { ok: true };
    }),
    fixture(captureUpload, (input) => {
      const existing = uploadEvents.get(input.clientEventId);
      if (existing) return { id: existing };
      const hex = String(uploadSeq++).padStart(4, '0');
      const id = `00000000-0000-4000-8000-00000000ca${hex.slice(-2)}`;
      uploadEvents.set(input.clientEventId, id);
      const mode: CaptureMode = input.mode;
      items.set(id, {
        id,
        mode,
        status: 'received',
        hrGate: 'unknown',
        note: input.note,
        channel: 'upload',
        createdAt: '2026-12-19T15:05:00Z',
        visible: true,
        canProcess,
        linkedBillId: null,
        files: input.fileIds.map((fileId, i) => ({ fileId, mime: 'image/svg+xml', pageNo: i + 1 })),
        result: null,
        invoiceReading: null,
      });
      return { id };
    }),
    fixture(inboxConfirmNotHr, (input) => {
      const found = items.get(input.id);
      if (found) {
        found.hrGate = 'clear';
        found.status = 'needs_check';
        if (!found.result && found.mode !== 'invoice') {
          found.result = {
            mode: found.mode,
            lowCount: 0,
            status: 'pending',
            target: null,
            approved: null,
            linkedExpenseId: null,
            decidedAt: null,
            reading:
              found.mode === 'receipt'
                ? { merchantName: found.note || 'Nouveau reçu', date: '2026-12-19', htCentimes: 10000, vatCentimes: 2000, ttcCentimes: 12000, ice: null, categoryHint: null, lines: [] }
                : found.mode === 'stock_photo'
                  ? { locationHint: found.note || 'Dépôt', disclaimerCode: 'visual_estimate_only', items: [{ label: 'Cartons', estimate: 10, min: 8, max: 12, unit: 'cartons', confidence: 0.85 }] }
                  : { title: found.note || 'Note manuscrite', date: '2026-12-19', noteText: '', suggestedTarget: 'note', lines: [] },
          };
        }
      }
      return { ok: true as const };
    }),
    fixture(inboxCreateDraft, (input) => {
      const found = items.get(input.id);
      const billId = '00000000-0000-4000-8000-00000000b001';
      if (found) {
        found.status = 'drafted';
        found.linkedBillId = billId;
      }
      return { id: billId };
    }),
  ];

  return { entries, items, isEnabled: () => on };
}
