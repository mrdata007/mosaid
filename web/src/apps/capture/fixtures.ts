// Showcase-quality Moroccan SME fixtures for Mosaid Capture (Section 4.1).
// Used by both Vitest unit tests and Playwright E2E screenshots (demo- and marketing-ready).
// Every fixture is parsed by its real @erp/contract strict Zod schema so it cannot drift.
import { InboxClass, inboxConfirmNotHr, inboxCreateDraft, inboxGet } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import {
  CaptureApproveFields,
  ReceiptReading,
  captureAccuracy,
  captureApprove,
  captureGet,
  captureList,
  captureReject,
  captureStatus,
  captureUpload,
  companySetCapture,
  whatsappLinkRevoke,
  whatsappLinkSet,
  whatsappMyLinks,
  whatsappStatus,
  type CaptureAccuracyBucket,
  type CaptureAccuracyStats,
  type CaptureMode,
  type CaptureRow,
  type CaptureTarget,
  type WhatsAppMyLinkRow,
} from './ops';

const RECEIPT_CURRENCY = ReceiptReading.parse({ mode: 'receipt' }).currency;

export const CAP_IDS = {
  receiptFuel: '00000000-0000-4000-8000-00000000c001',
  stockShelf: '00000000-0000-4000-8000-00000000c002',
  handwritten: '00000000-0000-4000-8000-00000000c003',
  invoiceAtlas: '00000000-0000-4000-8000-00000000c004',
  waitingHr: '00000000-0000-4000-8000-00000000c005',
  doneApproved: '00000000-0000-4000-8000-00000000c006',
  doneRejected: '00000000-0000-4000-8000-00000000c007',
  waitingHrPending: '00000000-0000-4000-8000-00000000c008',
  doneDrafted: '00000000-0000-4000-8000-00000000c009',
} as const;

export const CAP_FILES = {
  receiptFuel: '00000000-0000-4000-8000-00000000f001',
  stockShelf: '00000000-0000-4000-8000-00000000f002',
  handwritten: '00000000-0000-4000-8000-00000000f003',
  invoiceAtlas: '00000000-0000-4000-8000-00000000f004',
  waitingHr: '00000000-0000-4000-8000-00000000f005',
  doneApproved: '00000000-0000-4000-8000-00000000f006',
  doneRejected: '00000000-0000-4000-8000-00000000f007',
  waitingHrPending: '00000000-0000-4000-8000-00000000f008',
  doneDrafted: '00000000-0000-4000-8000-00000000f009',
} as const;

export interface CaptureOptions {
  on?: boolean;
  isOwner?: boolean;
  canSubmit?: boolean;
  canProcess?: boolean;
  /** Optional simulated failure code for capture.approve (tests error recovery preserving user edits). */
  failApproveCode?: string;
  /** Optional override for capture.accuracy responses (keyed by '30' or 'all'). */
  accuracy?: (days: number | null) => CaptureAccuracyStats;
  /** Optional initial self-service WhatsApp links for the calling member. */
  initialWaLinks?: WhatsAppMyLinkRow[];
  /** Optional override for whatsapp.status().enabled (default true). */
  waEnabled?: boolean;
  /** Optional override for whatsapp.status().displayNumber (default '+212600000000'). */
  waDisplayNumber?: string | null;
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
        <rect x="52" y="40" width="10" height="320" fill="#475569"/>
        <rect x="498" y="40" width="10" height="320" fill="#475569"/>
        <rect x="52" y="148" width="456" height="10" fill="#64748b"/>
        <g fill="#d9a574" stroke="#9a6b3e" stroke-width="1.5">
          <rect x="74" y="88" width="46" height="60" rx="3"/><rect x="126" y="88" width="46" height="60" rx="3"/>
          <rect x="178" y="88" width="46" height="60" rx="3"/><rect x="230" y="88" width="46" height="60" rx="3"/>
          <rect x="282" y="88" width="46" height="60" rx="3"/><rect x="334" y="88" width="46" height="60" rx="3"/>
          <rect x="386" y="88" width="46" height="60" rx="3"/><rect x="438" y="88" width="46" height="60" rx="3"/>
          <rect x="86" y="56" width="46" height="32" rx="3" fill="#e3b689"/><rect x="138" y="56" width="46" height="32" rx="3" fill="#e3b689"/>
          <rect x="190" y="56" width="46" height="32" rx="3" fill="#e3b689"/><rect x="242" y="56" width="46" height="32" rx="3" fill="#e3b689"/>
          <rect x="294" y="56" width="46" height="32" rx="3" fill="#e3b689"/><rect x="346" y="56" width="46" height="32" rx="3" fill="#e3b689"/>
        </g>
        <rect x="52" y="256" width="456" height="10" fill="#64748b"/>
        <g fill="#dbeafe" stroke="#1d4ed8" stroke-width="1.5">
          <rect x="78" y="200" width="44" height="56" rx="5"/><rect x="132" y="200" width="44" height="56" rx="5"/>
          <rect x="186" y="200" width="44" height="56" rx="5"/><rect x="240" y="200" width="44" height="56" rx="5"/>
          <rect x="294" y="200" width="44" height="56" rx="5"/><rect x="348" y="200" width="44" height="56" rx="5"/>
          <rect x="402" y="200" width="44" height="56" rx="5"/>
        </g>
        <rect x="52" y="346" width="456" height="10" fill="#64748b"/>
        <g fill="#d9a574" stroke="#9a6b3e" stroke-width="1.5">
          <rect x="78" y="294" width="60" height="52" rx="3"/><rect x="148" y="294" width="60" height="52" rx="3"/>
          <rect x="218" y="294" width="60" height="52" rx="3"/><rect x="288" y="294" width="60" height="52" rx="3"/>
          <rect x="358" y="294" width="60" height="52" rx="3"/><rect x="428" y="294" width="54" height="52" rx="3"/>
        </g>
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
        <text x="86" y="122" font-size="18" font-style="italic" fill="#1e293b">- 12 sacs ciment CPJ45 · 900 DH</text>
        <text x="86" y="166" font-size="18" font-style="italic" fill="#1e293b">- 6 barres fer 10 mm · 420 DH</text>
        <text x="86" y="210" font-size="18" font-style="italic" fill="#d9480f">- 2 rouleaux film polyane</text>
        <text x="86" y="254" font-size="16" font-style="italic" fill="#475569">Livraison souhaitée demain matin</text>
        <text x="86" y="298" font-size="15" font-style="italic" fill="#475569">Contact: Karim dépôt</text>
      </svg>`;
    case CAP_FILES.invoiceAtlas:
    case CAP_FILES.waitingHr:
    case CAP_FILES.waitingHrPending:
    case CAP_FILES.doneRejected:
    case CAP_FILES.doneDrafted:
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 460 580" font-family="system-ui,sans-serif">
        <rect width="460" height="580" fill="#f3f3f8"/>
        <rect x="28" y="24" width="404" height="532" rx="6" fill="#fff" stroke="#dadbe6"/>
        <rect x="28" y="24" width="404" height="8" fill="#3b2bf5"/>
        <text x="56" y="74" font-size="15.5" font-weight="800" fill="#0e0e14">ATLAS MATÉRIAUX SARL</text>
        <text x="56" y="96" font-size="11" fill="#5a5c70">Zone Industrielle Aïn Sebaâ · Casablanca</text>
        <text x="56" y="114" font-size="11" fill="#5a5c70">ICE: 002314587000019</text>
        <rect x="292" y="54" width="112" height="44" rx="6" fill="#f3f2ff"/>
        <text x="348" y="73" text-anchor="middle" font-size="10" font-weight="700" fill="#2217a3">FACTURE</text>
        <text x="348" y="90" text-anchor="middle" font-size="12.5" font-weight="800" fill="#2217a3">FA-2026-0418</text>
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

function makeInitialRows(): Map<string, CaptureRow> {
  const m = new Map<string, CaptureRow>();

  m.set(CAP_IDS.receiptFuel, {
    id: CAP_IDS.receiptFuel,
    mode: 'receipt',
    review: 'waiting',
    status: 'needs_check',
    checkReason: 'capture_review',
    hrGate: 'clear',
    class: 'payment_proof',
    senderName: 'Karim Chauffeur',
    mine: false,
    receivedAtLocal: '2026-12-18T10:15',
    note: 'Gasoil utilitaire Casablanca',
    pages: 1,
    firstFileId: CAP_FILES.receiptFuel,
    full: true,
    lowCount: 2,
    target: null,
    linkedExpenseId: null,
    linkedType: null,
    linkedId: null,
    decidedAtLocal: null,
    files: [{ fileId: CAP_FILES.receiptFuel, pageNo: 1, mime: 'image/jpeg' }],
    approved: null,
    reading: {
      mode: 'receipt',
      merchantName: 'Station Afriquia — Autoroute Casablanca',
      date: '2026-12-18',
      currency: RECEIPT_CURRENCY,
      htCentimes: 59091,
      vatCentimes: 5909,
      ttcCentimes: 65000,
      vatRateBp: 1000,
      ice: '001584920000048',
      categoryHint: 'Carburant',
      lines: [
        {
          description: 'Gasoil 10 ppm',
          qty: 48.15,
          unitPriceCentimes: 1350,
          totalCentimes: 65000,
          confidence: 0.94,
        },
      ],
      confidence: {
        merchantName: 0.96,
        date: 0.95,
        htCentimes: 0.89,
        vatCentimes: 0.62,
        ttcCentimes: 0.97,
        vatRateBp: 0.9,
        ice: 0.68,
      },
    },
  });

  m.set(CAP_IDS.stockShelf, {
    id: CAP_IDS.stockShelf,
    mode: 'stock_photo',
    review: 'waiting',
    status: 'needs_check',
    checkReason: 'capture_review',
    hrGate: 'clear',
    class: 'other',
    senderName: 'Youssef Dépôt',
    mine: false,
    receivedAtLocal: '2026-12-18T11:30',
    note: 'Étagère allée B — contrôle visuel',
    pages: 1,
    firstFileId: CAP_FILES.stockShelf,
    full: true,
    lowCount: 1,
    target: null,
    linkedExpenseId: null,
    linkedType: null,
    linkedId: null,
    decidedAtLocal: null,
    files: [{ fileId: CAP_FILES.stockShelf, pageNo: 1, mime: 'image/jpeg' }],
    approved: null,
    reading: {
      mode: 'stock_photo',
      locationHint: 'Dépôt principal — Allée B',
      disclaimerCode: 'visual_estimate_only',
      items: [
        { label: 'Cartons de carreaux 60x60', estimate: 24, min: 22, max: 26, unit: 'cartons', confidence: 0.88 },
        { label: 'Seaux de peinture façade 20L', estimate: 18, min: 16, max: 20, unit: 'seaux', confidence: 0.71 },
      ],
      confidence: { locationHint: 0.92 },
    },
  });

  m.set(CAP_IDS.handwritten, {
    id: CAP_IDS.handwritten,
    mode: 'handwritten',
    review: 'waiting',
    status: 'needs_check',
    checkReason: 'capture_review',
    hrGate: 'clear',
    class: 'other',
    senderName: 'Karim Chauffeur',
    mine: false,
    receivedAtLocal: '2026-12-18T12:05',
    note: 'Liste prise sur chantier',
    pages: 1,
    firstFileId: CAP_FILES.handwritten,
    full: true,
    lowCount: 1,
    target: null,
    linkedExpenseId: null,
    linkedType: null,
    linkedId: null,
    decidedAtLocal: null,
    files: [{ fileId: CAP_FILES.handwritten, pageNo: 1, mime: 'image/jpeg' }],
    approved: null,
    reading: {
      mode: 'handwritten',
      title: 'Chantier Anfa — besoins matin',
      date: '2026-12-18',
      noteText: 'Livraison souhaitée demain matin. Contact : Karim dépôt.',
      suggestedTarget: 'note',
      lines: [
        { text: 'Sacs ciment CPJ45', qty: 12, unit: 'sacs', amountCentimes: 90000, confidence: 0.92 },
        { text: 'Barres fer 10 mm', qty: 6, unit: 'barres', amountCentimes: 42000, confidence: 0.87 },
        { text: 'Rouleaux film polyane', qty: 2, unit: 'rouleaux', amountCentimes: null, confidence: 0.69 },
      ],
      confidence: { title: 0.94, date: 0.91, noteText: 0.88 },
    },
  });

  m.set(CAP_IDS.invoiceAtlas, {
    id: CAP_IDS.invoiceAtlas,
    mode: 'invoice',
    review: 'waiting',
    status: 'needs_check',
    checkReason: 'no_supplier',
    hrGate: 'clear',
    class: 'supplier_invoice',
    senderName: 'Karim Chauffeur',
    mine: false,
    receivedAtLocal: '2026-12-18T16:40',
    note: 'Facture FA-2026-0418 — déposée par le chauffeur',
    pages: 1,
    firstFileId: CAP_FILES.invoiceAtlas,
    full: true,
    lowCount: 0,
    target: null,
    linkedExpenseId: null,
    linkedType: null,
    linkedId: null,
    decidedAtLocal: null,
    files: [{ fileId: CAP_FILES.invoiceAtlas, pageNo: 1, mime: 'image/jpeg' }],
    reading: null,
    approved: null,
  });

  m.set(CAP_IDS.waitingHr, {
    id: CAP_IDS.waitingHr,
    mode: 'receipt',
    review: 'waiting_hr',
    status: 'received',
    checkReason: 'hr_gate_unknown',
    hrGate: 'unknown',
    class: null,
    senderName: 'Samir Démo',
    mine: true,
    receivedAtLocal: '2026-12-19T09:10',
    note: 'Reçu parking Aïn Diab',
    pages: 1,
    firstFileId: CAP_FILES.waitingHr,
    full: true,
    lowCount: null,
    target: null,
    linkedExpenseId: null,
    linkedType: null,
    linkedId: null,
    decidedAtLocal: null,
    files: [{ fileId: CAP_FILES.waitingHr, pageNo: 1, mime: 'image/jpeg' }],
    reading: null,
    approved: null,
  });

  m.set(CAP_IDS.waitingHrPending, {
    id: CAP_IDS.waitingHrPending,
    mode: 'receipt',
    review: 'hr_check',
    status: 'received',
    checkReason: null,
    hrGate: 'pending',
    class: null,
    senderName: 'Samir Démo',
    mine: true,
    receivedAtLocal: '2026-12-19T09:05',
    note: 'Ticket péage Mohammedia',
    pages: 1,
    firstFileId: CAP_FILES.waitingHrPending,
    full: true,
    lowCount: null,
    target: null,
    linkedExpenseId: null,
    linkedType: null,
    linkedId: null,
    decidedAtLocal: null,
    files: [{ fileId: CAP_FILES.waitingHrPending, pageNo: 1, mime: 'image/jpeg' }],
    reading: null,
    approved: null,
  });

  m.set(CAP_IDS.doneApproved, {
    id: CAP_IDS.doneApproved,
    mode: 'receipt',
    review: 'approved',
    status: 'done',
    checkReason: null,
    hrGate: 'clear',
    class: 'payment_proof',
    senderName: 'Samir Démo',
    mine: true,
    receivedAtLocal: '2026-12-16T08:45',
    note: 'Ticket péage autoroute',
    pages: 1,
    firstFileId: CAP_FILES.doneApproved,
    full: true,
    lowCount: 0,
    target: 'expense',
    linkedExpenseId: '00000000-0000-4000-8000-00000000e001',
    linkedType: null,
    linkedId: null,
    decidedAtLocal: '2026-12-16T09:12',
    files: [{ fileId: CAP_FILES.doneApproved, pageNo: 1, mime: 'image/jpeg' }],
    approved: { total_centimes: 12000, vat_centimes: 1091, expense_date: '2026-12-16' },
    reading: {
      mode: 'receipt',
      merchantName: 'ADM Autoroutes du Maroc',
      date: '2026-12-16',
      currency: RECEIPT_CURRENCY,
      htCentimes: 10909,
      vatCentimes: 1091,
      ttcCentimes: 12000,
      vatRateBp: 1000,
      ice: null,
      categoryHint: 'Déplacements',
      lines: [],
      confidence: {},
    },
  });

  m.set(CAP_IDS.doneDrafted, {
    id: CAP_IDS.doneDrafted,
    mode: 'invoice',
    review: 'drafted',
    status: 'drafted',
    checkReason: null,
    hrGate: 'clear',
    class: 'supplier_invoice',
    senderName: 'Atlas Matériaux SARL',
    mine: false,
    receivedAtLocal: '2026-12-15T16:10',
    note: 'Facture FA-2026-0402',
    pages: 1,
    firstFileId: CAP_FILES.doneDrafted,
    full: true,
    lowCount: 0,
    target: null,
    linkedExpenseId: null,
    linkedType: 'supplier_invoice',
    linkedId: '00000000-0000-4000-8000-00000000b002',
    decidedAtLocal: '2026-12-15T17:00',
    files: [{ fileId: CAP_FILES.doneDrafted, pageNo: 1, mime: 'image/jpeg' }],
    reading: null,
    approved: null,
  });

  m.set(CAP_IDS.doneRejected, {
    id: CAP_IDS.doneRejected,
    mode: 'invoice',
    review: 'rejected',
    status: 'rejected',
    checkReason: null,
    hrGate: 'clear',
    class: 'supplier_invoice',
    senderName: 'Fournisseur doublon',
    mine: false,
    receivedAtLocal: '2026-12-15T14:20',
    note: 'Doublon déjà saisi',
    pages: 1,
    firstFileId: CAP_FILES.doneRejected,
    full: true,
    lowCount: 0,
    target: null,
    linkedExpenseId: null,
    linkedType: null,
    linkedId: null,
    decidedAtLocal: '2026-12-15T15:00',
    files: [{ fileId: CAP_FILES.doneRejected, pageNo: 1, mime: 'image/jpeg' }],
    reading: null,
    approved: null,
  });

  return m;
}

export function captureServer(opts: CaptureOptions = {}) {
  let on = opts.on ?? false;
  const isOwner = opts.isOwner ?? true;
  const canSubmit = opts.canSubmit ?? true;
  const canProcess = opts.canProcess ?? true;
  const failApproveCode = opts.failApproveCode;
  const items = makeInitialRows();
  const uploadEvents = new Map<string, string>();
  let uploadSeq = 1;
  const waLinks = new Map<string, WhatsAppMyLinkRow>(
    (opts.initialWaLinks ?? []).map((row) => [row.phoneE164, { ...row }]),
  );
  let waSeq = 1;

  const isWaitingHr = (r: CaptureRow) => r.hrGate === 'unknown' || r.hrGate === 'pending';
  const isDone = (r: CaptureRow) =>
    r.status === 'done' ||
    r.status === 'rejected' ||
    r.status === 'drafted' ||
    r.review === 'approved' ||
    r.review === 'rejected' ||
    r.review === 'drafted';
  const isToValidate = (r: CaptureRow) => !isWaitingHr(r) && !isDone(r);

  const emptyBucket = (): CaptureAccuracyBucket => ({
    approvedUnchanged: 0,
    approvedEdited: 0,
    rejected: 0,
    pendingDraft: 0,
    totalDecided: 0,
    unchangedPct: null,
  });
  const makeBucket = (approvedUnchanged: number, approvedEdited: number, rejected: number, pendingDraft: number): CaptureAccuracyBucket => {
    const totalDecided = approvedUnchanged + approvedEdited + rejected;
    return {
      approvedUnchanged,
      approvedEdited,
      rejected,
      pendingDraft,
      totalDecided,
      unchangedPct: totalDecided === 0 ? null : Math.round((100 * approvedUnchanged) / totalDecided),
    };
  };
  const defaultAccuracy = (days: number | null): CaptureAccuracyStats => {
    if (days === 30) {
      const invoice = makeBucket(3, 1, 1, 2);
      const receipt = makeBucket(4, 1, 0, 0);
      const handwritten = makeBucket(1, 1, 0, 0);
      const stockPhoto = emptyBucket();
      return {
        windowDays: 30,
        supplierInvoices: invoice,
        byMode: { invoice, receipt, handwritten, stock_photo: stockPhoto },
        total: makeBucket(8, 3, 1, 2),
      };
    }
    const invoice = makeBucket(10, 2, 1, 2);
    const receipt = makeBucket(8, 2, 1, 0);
    const handwritten = makeBucket(3, 1, 0, 0);
    const stockPhoto = makeBucket(1, 1, 0, 0);
    return {
      windowDays: null,
      supplierInvoices: invoice,
      byMode: { invoice, receipt, handwritten, stock_photo: stockPhoto },
      total: makeBucket(22, 6, 2, 2),
    };
  };

  const entries: FixtureEntry[] = [
    fixture(captureStatus, () => ({ on, isOwner, canSubmit, canProcess })),
    fixture(captureAccuracy, (input) => {
      const days = input.days ?? null;
      return opts.accuracy ? opts.accuracy(days) : defaultAccuracy(days);
    }),
    fixture(companySetCapture, (input) => {
      on = input.on;
      return { on };
    }),
    fixture(captureList, (input) => {
      const all = [...items.values()].sort((a, b) => b.receivedAtLocal.localeCompare(a.receivedAtLocal));
      const filtered =
        input.filter === 'to_validate'
          ? all.filter(isToValidate)
          : input.filter === 'waiting_hr'
            ? all.filter(isWaitingHr)
            : input.filter === 'done'
              ? all.filter(isDone)
              : all;
      return filtered.slice(input.offset, input.offset + input.limit);
    }),
    fixture(captureGet, (input) => {
      const found = items.get(input.id);
      if (!found) throw new Error('not_found');
      return found;
    }),
    fixture(inboxGet, (input) => {
      const found = items.get(input.id);
      if (!found) throw new Error('not_found');
      const isInvoiceAtlas = found.id === CAP_IDS.invoiceAtlas;
      const isDoneDrafted = found.id === CAP_IDS.doneDrafted;
      const isSupplierInvoice = found.mode === 'invoice';
      const partnerName = isInvoiceAtlas || isDoneDrafted ? 'ATLAS MATÉRIAUX SARL' : null;
      const reference = isInvoiceAtlas ? 'FA-2026-0418' : isDoneDrafted ? 'FA-2026-0402' : null;
      const totalCentimes = isInvoiceAtlas ? 1440000 : null;
      const vatCentimes = isInvoiceAtlas ? 240000 : null;
      const status =
        found.status === 'received' ||
        found.status === 'reading' ||
        found.status === 'proposed' ||
        found.status === 'needs_check' ||
        found.status === 'drafted' ||
        found.status === 'done' ||
        found.status === 'rejected' ||
        found.status === 'failed' ||
        found.status === 'not_read'
          ? found.status
          : 'needs_check';
      const parsedClass = InboxClass.safeParse(found.class);
      const inboxClass = parsedClass.success ? parsedClass.data : null;
      return {
        id: found.id,
        channel: 'upload' as const,
        senderId: null,
        senderName: found.senderName,
        external: false,
        externalSender: null,
        acceptedAtLocal: null,
        acceptedByName: null,
        hrGate: found.hrGate,
        hrGateReason: null,
        hrDriveDocumentId: null,
        receivedAtLocal: found.receivedAtLocal,
        note: found.note,
        class: inboxClass,
        status,
        checkReason: found.checkReason,
        pages: found.pages,
        firstFileId: found.firstFileId,
        duplicateOf: null,
        linkedType: found.linkedType,
        linkedId: found.linkedId,
        full: found.full,
        mine: found.mine,
        partnerId: null,
        partnerName,
        matchBasis: null,
        readPartnerName: partnerName,
        reference,
        totalCentimes,
        files: (found.files ?? []).map((f) => ({
          fileId: f.fileId,
          page: f.pageNo,
          mime: f.mime,
        })),
        decidedAtLocal: found.decidedAtLocal,
        fields: found.full && isSupplierInvoice
          ? {
              partnerName,
              partnerIce: isInvoiceAtlas ? '002314587000019' : null,
              reference,
              documentDate: isInvoiceAtlas ? '2026-12-17' : isDoneDrafted ? '2026-12-15' : null,
              dueDate: isInvoiceAtlas ? '2027-01-16' : null,
              totalCentimes,
              vatCentimes,
              lowConfidence: [],
              lines: isInvoiceAtlas
                ? [
                    { description: 'Ciment CPJ45 — 100 sacs', qty: 100, totalCentimes: 750000 },
                    { description: 'Sable lavé — 30 m³', qty: 30, totalCentimes: 450000 },
                  ]
                : [],
            }
          : null,
      };
    }),
    {
      op: captureApprove,
      answer: (rawInput) => {
        if (failApproveCode) {
          return { status: 500, body: { code: failApproveCode } };
        }
        const input = rawInput as { id: string; target: CaptureTarget; fields: Record<string, unknown> };
        const parsed = CaptureApproveFields.safeParse(input.fields);
        if (!parsed.success) {
          return { status: 400, body: { code: 'invalid_input' } };
        }
        const found = items.get(input.id);
        if (!found) return { status: 404, body: { code: 'not_found' } };
        const linkedExpenseId = input.target === 'expense' ? '00000000-0000-4000-8000-00000000e099' : null;
        found.status = 'done';
        found.review = 'approved';
        found.target = input.target;
        found.approved = parsed.data as Record<string, unknown>;
        found.linkedExpenseId = linkedExpenseId;
        found.decidedAtLocal = '2026-12-19T15:00';
        return { status: 200, body: { data: { id: linkedExpenseId ?? found.id } } };
      },
    },
    fixture(captureReject, (input) => {
      const found = items.get(input.id);
      if (found) {
        found.status = 'rejected';
        found.review = 'rejected';
        found.decidedAtLocal = '2026-12-19T15:00';
      }
      return { ok: true as const };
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
        review: 'hr_check',
        status: 'received',
        checkReason: null,
        hrGate: 'pending',
        class: null,
        senderName: 'Samir Démo',
        mine: true,
        receivedAtLocal: '2026-12-19T15:05',
        note: input.note,
        pages: input.fileIds.length,
        firstFileId: input.fileIds[0] ?? null,
        full: true,
        lowCount: null,
        target: null,
        linkedExpenseId: null,
        linkedType: null,
        linkedId: null,
        decidedAtLocal: null,
        files: input.fileIds.map((fileId, i) => ({ fileId, mime: 'image/jpeg', pageNo: i + 1 })),
        reading: null,
        approved: null,
      });
      return { id };
    }),
    fixture(inboxConfirmNotHr, (input) => {
      const found = items.get(input.id);
      if (found) {
        found.hrGate = 'clear';
        found.status = 'needs_check';
        found.review = 'waiting';
        found.lowCount = 0;
        if (!found.reading && found.mode !== 'invoice') {
          found.reading =
            found.mode === 'receipt'
              ? {
                  mode: 'receipt',
                  merchantName: found.note || 'Nouveau reçu',
                  date: '2026-12-19',
                  currency: RECEIPT_CURRENCY,
                  htCentimes: 10000,
                  vatCentimes: 2000,
                  ttcCentimes: 12000,
                  vatRateBp: 2000,
                  ice: null,
                  categoryHint: null,
                  lines: [],
                  confidence: {},
                }
              : found.mode === 'stock_photo'
                ? {
                    mode: 'stock_photo',
                    locationHint: found.note || 'Dépôt',
                    disclaimerCode: 'visual_estimate_only',
                    items: [{ label: 'Cartons', estimate: 10, min: 8, max: 12, unit: 'cartons', confidence: 0.85 }],
                    confidence: {},
                  }
                : {
                    mode: 'handwritten',
                    title: found.note || 'Note manuscrite',
                    date: '2026-12-19',
                    noteText: null,
                    suggestedTarget: 'note',
                    lines: [],
                    confidence: {},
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
        found.review = 'drafted';
        found.linkedType = 'supplier_invoice';
        found.linkedId = billId;
        found.decidedAtLocal = '2026-12-19T15:10';
      }
      return { id: billId };
    }),
    fixture(whatsappStatus, () => {
      const waEnabled = opts.waEnabled ?? true;
      const waDisplayNumber = opts.waDisplayNumber === undefined ? '+212600000000' : opts.waDisplayNumber;
      return {
        enabled: waEnabled && Boolean(waDisplayNumber),
        displayNumber: waEnabled ? waDisplayNumber : null,
      };
    }),
    fixture(whatsappMyLinks, () => [...waLinks.values()]),
    fixture(whatsappLinkSet, (input) => {
      const existing = waLinks.get(input.phoneE164);
      if (existing && existing.status === 'verified') {
        throw Object.assign(new Error('already_verified'), { code: 'already_verified', status: 409 });
      }
      const code = `MOSAID-${String(waSeq++).padStart(8, '0').toUpperCase()}`;
      const now = new Date('2026-12-19T14:00:00.000Z');
      const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();
      waLinks.set(input.phoneE164, {
        userId: '00000000-0000-4000-8000-00000000u001'.replace('u', 'a'),
        phoneE164: input.phoneE164,
        status: 'pending',
        active: false,
        verifyExpiresAt: expiresAt,
        verifiedAt: null,
        createdAt: now.toISOString(),
      });
      return {
        phoneE164: input.phoneE164,
        status: 'pending' as const,
        verifyCode: code,
        verifyExpiresAt: expiresAt,
      };
    }),
    fixture(whatsappLinkRevoke, (input) => {
      const existing = waLinks.get(input.phoneE164);
      if (!existing) {
        throw Object.assign(new Error('not_found'), { code: 'not_found', status: 404 });
      }
      existing.status = 'revoked';
      existing.active = false;
      existing.verifyExpiresAt = null;
      return { ok: true as const };
    }),
  ];

  return { entries, items, waLinks, isEnabled: () => on };
}
