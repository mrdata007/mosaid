// Invented sample data for the Boîte de réception (no company data in git): one in-memory server for inbox.list,
// inbox.counts, inbox.get, inbox.upload, inbox.reclassify, inbox.create_draft, inbox.retry, inbox.reject, the
// supplier picker (suppliers.list) and the upload route (POST /v1/files?kind=inbox). It follows the database's rules
// of 0115: what a caller sees (full = inbox.view + the class right; own = the sender, read fields blanked; else not
// visible), the write rules (not_ready while reading, already_decided once drafted / decided, not_found when the
// caller may not see the item in full) and the replay rule of clientEventId (same content = the same item, other
// content = invalid_event). Times are Casablanca text, fixed, so the screens and baselines do not move.
import { INBOX_BIN_DAYS, inboxBin, inboxBinList, inboxCounts, inboxCreateDraft, inboxGet, inboxList, inboxReclassify, inboxReject, inboxRestore, inboxRetry, inboxUpload, suppliersList, type OpInput } from '@erp/contract';
import type { Answer, FixtureEntry } from '../../api/transport';
import { DEMO_USER_ID } from '../fixtures';
import type { InboxClass, InboxStatus, Item } from './logic';

const id = (n: number) => `00000000-0000-4000-8000-0000000e${String(n).padStart(4, '0')}`;

/** The items of the demo inbox, by what they show. */
export const IB = {
  /** Facture fournisseur, À vérifier (low confidence on the total), matched by ICE, 2 pages (photo + PDF), sent by Karim. */
  invoice: id(1),
  /** Bon de livraison, Lu, matched by name, sent by Samir (me). */
  slip: id(2),
  /** Facture fournisseur made into a draft bill. */
  drafted: id(3),
  /** Paiement (virement), À vérifier. */
  payment: id(4),
  /** Commande client, Lu. */
  order: id(5),
  /** Autre (RIB), Lu. */
  other: id(6),
  /** Sent by Samir, not read yet. */
  unread: id(7),
  /** Reading failed. */
  failed: id(8),
  /** Rejected. */
  rejected: id(9),
  /** Facture fournisseur, unknown supplier (no partner): the picker is required. */
  newSupplier: id(10),
} as const;

export const IB_FILES = {
  invoiceP1: id(101),
  invoiceP2: id(102),
  slip: id(103),
  drafted: id(104),
  payment: id(105),
  order: id(106),
  other: id(107),
  unread: id(108),
  failed: id(109),
  rejected: id(110),
  newSupplier: id(111),
} as const;

export const IB_SUPPLIERS = {
  atlas: id(201),
  souss: id(202),
  rif: id(203),
} as const;

/** The draft bill the "drafted" item became (Comptabilité › Factures fournisseurs). */
export const IB_DRAFT_BILL = id(301);

export const PEOPLE = {
  karim: { id: id(401), name: 'Karim Chauffeur' },
  me: { id: DEMO_USER_ID, name: 'Samir Démo' },
} as const;

/** Every right of the inbox, and enough to see each class and make a draft. */
export const OFFICE = ['inbox.submit', 'inbox.view', 'inbox.process', 'purchases.view', 'purchases.draft', 'partners.view', 'payments.view', 'sales.view'];
/** A sender (driver, site chief): sends papers, sees their own items without the read fields. */
export const SENDER = ['inbox.submit'];
/** Opens the inbox and reads, but does not process. */
export const VIEWER = ['inbox.submit', 'inbox.view', 'purchases.view', 'payments.view', 'sales.view'];

type Fields = NonNullable<Item['fields']>;
interface Stored {
  item: Omit<Item, 'full' | 'mine'>;
  /** In the bin since (Casablanca text) by whom; absent = in the box. */
  bin?: { atLocal: string; byName: string | null };
}

/** The fixed "now" of the demo server (Casablanca text): the 30 days of the bin count from it. */
export const IB_NOW = '2026-11-18T10:45';

const MINUTE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})$/;
/** The text a number of days later (calendar arithmetic on the text, no time zone). */
export function addDays(v: string, days: number): string {
  const m = MINUTE.exec(v)!;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return `${d.toISOString().slice(0, 10)}T${m[4]}`;
}

const NO_FIELDS: Fields = { partnerName: null, partnerIce: null, reference: null, documentDate: null, dueDate: null, totalCentimes: null, vatCentimes: null, lowConfidence: [], lines: [] };

function make(o: {
  id: string;
  sender: { id: string; name: string };
  at: string;
  cls: InboxClass | null;
  status: InboxStatus;
  files: { fileId: string; mime: Item['files'][number]['mime'] }[];
  reason?: string | null;
  note?: string | null;
  partner?: { id: string; name: string; basis: 'ice' | 'name' | 'manual' } | null;
  fields?: Partial<Fields> | null;
  linked?: { type: 'supplier_invoice' | 'receipt'; id: string } | null;
  decidedAt?: string | null;
  duplicateOf?: string | null;
}): Stored {
  const fields = o.fields === null || o.fields === undefined ? null : { ...NO_FIELDS, ...o.fields };
  return {
    item: {
      id: o.id,
      channel: 'upload',
      senderId: o.sender.id,
      senderName: o.sender.name,
      external: false,
      externalSender: null,
      acceptedAtLocal: null,
      acceptedByName: null,
      hrGate: 'clear',
      hrGateReason: null,
      hrDriveDocumentId: null,
      receivedAtLocal: o.at,
      note: o.note ?? null,
      class: o.cls,
      status: o.status,
      checkReason: o.reason ?? null,
      pages: o.files.length,
      firstFileId: o.files[0]?.fileId ?? null,
      duplicateOf: o.duplicateOf ?? null,
      linkedType: o.linked?.type ?? null,
      linkedId: o.linked?.id ?? null,
      partnerId: o.partner?.id ?? null,
      partnerName: o.partner?.name ?? null,
      matchBasis: o.partner?.basis ?? null,
      readPartnerName: fields?.partnerName ?? null,
      reference: fields?.reference ?? null,
      totalCentimes: fields?.totalCentimes ?? null,
      files: o.files.map((f, i) => ({ fileId: f.fileId, page: i + 1, mime: f.mime })),
      decidedAtLocal: o.decidedAt ?? null,
      fields,
    },
  };
}

export function demoInbox(): Stored[] {
  const { karim, me } = PEOPLE;
  return [
    make({
      id: IB.invoice,
      sender: karim,
      at: '2026-11-18T08:42',
      cls: 'supplier_invoice',
      status: 'needs_check',
      reason: 'low_confidence',
      note: 'Facture du gasoil, à payer avant fin du mois',
      files: [
        { fileId: IB_FILES.invoiceP1, mime: 'image/jpeg' },
        { fileId: IB_FILES.invoiceP2, mime: 'application/pdf' },
      ],
      partner: { id: IB_SUPPLIERS.atlas, name: 'Quincaillerie Atlas', basis: 'ice' },
      fields: {
        partnerName: 'QUINCAILLERIE ATLAS SARL',
        partnerIce: '001525874000023',
        reference: 'FA-2026-0412',
        documentDate: '2026-11-15',
        dueDate: '2026-12-15',
        totalCentimes: 1_284_000,
        vatCentimes: 214_000,
        lowConfidence: ['totalCentimes'],
        lines: [
          { description: 'Chevilles nylon 8 mm (boîte de 100)', qty: 12, totalCentimes: 540_000 },
          { description: 'Vis à bois 4 x 40', qty: 30, totalCentimes: 530_000 },
        ],
      },
    }),
    make({
      id: IB.slip,
      sender: me,
      at: '2026-11-18T08:10',
      cls: 'delivery_slip',
      status: 'proposed',
      files: [{ fileId: IB_FILES.slip, mime: 'image/png' }],
      partner: { id: IB_SUPPLIERS.souss, name: 'Matériaux du Souss', basis: 'name' },
      fields: { partnerName: 'Materiaux du Souss', reference: 'BL 7781', documentDate: '2026-11-17', lines: [{ description: 'Ciment CPJ 45 (sac 50 kg)', qty: 40 }] },
    }),
    make({
      id: IB.drafted,
      sender: karim,
      at: '2026-11-17T16:25',
      cls: 'supplier_invoice',
      status: 'drafted',
      files: [{ fileId: IB_FILES.drafted, mime: 'application/pdf' }],
      partner: { id: IB_SUPPLIERS.rif, name: 'Bois du Rif', basis: 'ice' },
      fields: { partnerName: 'BOIS DU RIF', partnerIce: '002233445000011', reference: 'F-1188', documentDate: '2026-11-16', totalCentimes: 960_000, vatCentimes: 160_000 },
      linked: { type: 'supplier_invoice', id: IB_DRAFT_BILL },
    }),
    make({
      id: IB.payment,
      sender: karim,
      at: '2026-11-17T11:03',
      cls: 'payment_proof',
      status: 'needs_check',
      reason: 'bad_reading',
      files: [{ fileId: IB_FILES.payment, mime: 'image/jpeg' }],
      fields: { partnerName: 'Société Nour Bâtiment', reference: 'VIR 552901', documentDate: '2026-11-16', totalCentimes: 2_500_000 },
    }),
    make({
      id: IB.order,
      sender: me,
      at: '2026-11-16T15:47',
      cls: 'customer_order',
      status: 'proposed',
      files: [{ fileId: IB_FILES.order, mime: 'image/jpeg' }],
      fields: { partnerName: 'Café Bab Doukkala', documentDate: '2026-11-16', lines: [{ description: 'Tables bistrot', qty: 6 }] },
    }),
    make({
      id: IB.other,
      sender: karim,
      at: '2026-11-15T10:20',
      cls: 'other',
      status: 'proposed',
      files: [{ fileId: IB_FILES.other, mime: 'image/png' }],
      fields: {},
    }),
    make({ id: IB.unread, sender: me, at: '2026-11-18T09:12', cls: null, status: 'received', files: [{ fileId: IB_FILES.unread, mime: 'image/jpeg' }], note: 'Reçu du transporteur' }),
    make({ id: IB.failed, sender: karim, at: '2026-11-14T18:30', cls: null, status: 'failed', reason: 'read_failed', files: [{ fileId: IB_FILES.failed, mime: 'image/webp' }] }),
    make({ id: IB.rejected, sender: karim, at: '2026-11-13T09:00', cls: 'other', status: 'rejected', files: [{ fileId: IB_FILES.rejected, mime: 'image/jpeg' }], decidedAt: '2026-11-13T11:15', fields: {} }),
    make({
      id: IB.newSupplier,
      sender: karim,
      at: '2026-11-16T09:30',
      cls: 'supplier_invoice',
      status: 'needs_check',
      reason: 'no_supplier',
      files: [{ fileId: IB_FILES.newSupplier, mime: 'application/pdf' }],
      fields: { partnerName: 'ELECTRO SAÏSS', partnerIce: '003344556000077', reference: 'N° 2026/883', documentDate: '2026-11-14', totalCentimes: 418_800, vatCentimes: 69_800 },
    }),
  ];
}

export interface InboxOptions {
  /** The caller's codes (default: OFFICE). */
  permissions?: readonly string[];
  /** Pages the company may still upload today (default: plenty); then 409 quota_exceeded. */
  quotaLeft?: number;
  /** Items of the server (default: demoInbox()). */
  items?: Stored[];
}

const fail = (status: number, code: string): Answer => ({ status, body: { code } });
const data = (d: unknown): Answer => ({ status: 200, body: { data: d } });

/** The inbox server over one in-memory state, plus the upload route (POST /v1/files, kind inbox). */
export function inboxServer(opts: InboxOptions = {}) {
  const perms = new Set(opts.permissions ?? OFFICE);
  const items = new Map((opts.items ?? demoInbox()).map((s) => [s.item.id, s]));
  /** Uploaded pages: id -> mime, bytes, used by an item. */
  const files = new Map<string, { mime: Item['files'][number]['mime']; bytes: number; used: boolean }>();
  const events = new Map<string, { content: string; itemId: string }>();
  let quotaLeft = opts.quotaLeft ?? 1000;
  let next = 1000;
  let minute = 30;

  const classRight = (c: InboxClass | null) =>
    c === 'supplier_invoice' || c === 'delivery_slip' ? perms.has('purchases.view') : c === 'payment_proof' ? perms.has('payments.view') || perms.has('supplier_payments.view') : c === 'customer_order' ? perms.has('sales.view') : true;
  const access = (s: Stored): 'full' | 'own' | 'none' => {
    if (perms.has('inbox.view') && classRight(s.item.class)) return 'full';
    return s.item.senderId === PEOPLE.me.id && perms.has('inbox.submit') ? 'own' : 'none';
  };
  // 0116 app._inbox_may_bin: inbox.process on a full item, open or rejected; the sender on his own open item.
  const mayBin = (s: Stored): boolean =>
    (perms.has('inbox.process') && access(s) === 'full' && ['received', 'proposed', 'needs_check', 'failed', 'not_read', 'rejected'].includes(s.item.status)) ||
    (s.item.senderId === PEOPLE.me.id && perms.has('inbox.submit') && ['received', 'proposed', 'needs_check', 'failed', 'not_read'].includes(s.item.status));
  const view = (s: Stored): Item => {
    const a = access(s);
    const mine = s.item.senderId === PEOPLE.me.id;
    if (a === 'full') return { ...s.item, full: true, mine };
    return { ...s.item, full: false, mine, partnerId: null, partnerName: null, matchBasis: null, readPartnerName: null, reference: null, totalCentimes: null, fields: null };
  };
  const row = (s: Stored) => {
    const { files: _f, decidedAtLocal: _d, fields: _x, ...r } = view(s);
    return r;
  };
  const binned = (s: Stored) => s.bin !== undefined;
  const expired = (s: Stored) => s.bin !== undefined && addDays(s.bin.atLocal, INBOX_BIN_DAYS) < IB_NOW;
  const visible = () => [...items.values()].filter((s) => !binned(s) && access(s) !== 'none');
  const open = (s: Stored) => s.item.status !== 'done' && s.item.status !== 'rejected';

  /** The item for a writer (inbox.process, full access), else the refusal. */
  function lock(raw: unknown): Stored | Answer {
    if (!perms.has('inbox.process')) return fail(403, 'forbidden_role');
    const s = items.get((raw as { id: string }).id);
    if (!s || binned(s) || access(s) !== 'full') return fail(404, 'not_found');
    return s;
  }
  const isAnswer = (x: Stored | Answer): x is Answer => 'status' in x;
  /** inbox.list / counts / get: inbox.submit or inbox.view, else 403 forbidden_role. */
  const reader = () => perms.has('inbox.submit') || perms.has('inbox.view');

  const entries: FixtureEntry[] = [
    {
      op: inboxList,
      answer: (raw) => {
        if (!reader()) return fail(403, 'forbidden_role');
        const q = raw as OpInput<typeof inboxList>;
        const rows = visible()
          .filter((s) => !q.mine || s.item.senderId === PEOPLE.me.id)
          .filter((s) => q.status === null || q.status === undefined || s.item.status === q.status)
          .filter((s) => (q.class === null || q.class === undefined ? true : q.class === 'unread' ? s.item.class === null && (s.item.status === 'received' || s.item.status === 'reading') : s.item.class === q.class))
          .sort((a, b) => b.item.receivedAtLocal.localeCompare(a.item.receivedAtLocal));
        const offset = q.offset ?? 0;
        return data(rows.slice(offset, offset + (q.limit ?? 80)).map(row));
      },
    },
    {
      op: inboxCounts,
      answer: () => {
        if (!reader()) return fail(403, 'forbidden_role');
        const n = new Map<string, number>();
        const add = (k: string) => n.set(k, (n.get(k) ?? 0) + 1);
        for (const s of visible().filter(open)) {
          if (s.item.class === null) {
            if (s.item.status === 'received' || s.item.status === 'reading') add('unread');
          } else add(s.item.class);
          if (s.item.status === 'needs_check') add('needs_check');
        }
        return data([...n].map(([bucket, c]) => ({ bucket, n: c })));
      },
    },
    {
      op: inboxGet,
      answer: (raw) => {
        if (!reader()) return fail(403, 'forbidden_role');
        const s = items.get((raw as { id: string }).id);
        return !s || binned(s) || access(s) === 'none' ? fail(404, 'not_found') : data(view(s));
      },
    },
    {
      op: inboxUpload,
      answer: (raw) => {
        const q = raw as OpInput<typeof inboxUpload>;
        if (!perms.has('inbox.submit')) return fail(403, 'forbidden_role');
        const content = JSON.stringify([q.fileIds, q.note ?? null]);
        const seen = events.get(q.clientEventId);
        if (seen) return seen.content === content ? data({ id: seen.itemId }) : fail(409, 'invalid_event');
        const pages = q.fileIds.map((f) => files.get(f));
        if (pages.some((p) => !p || p.used)) return fail(404, 'not_found');
        const itemId = id(next++);
        const s = make({
          id: itemId,
          sender: PEOPLE.me,
          at: `2026-11-18T10:${String(minute++).padStart(2, '0')}`,
          cls: null,
          status: 'received',
          note: q.note ?? null,
          files: q.fileIds.map((f) => ({ fileId: f, mime: files.get(f)!.mime })),
        });
        for (const f of q.fileIds) files.get(f)!.used = true;
        items.set(itemId, s);
        events.set(q.clientEventId, { content, itemId });
        return data({ id: itemId });
      },
    },
    {
      op: inboxReclassify,
      answer: (raw) => {
        const s = lock(raw);
        if (isAnswer(s)) return s;
        const cls = (raw as OpInput<typeof inboxReclassify>).class;
        if (s.item.status === 'received' || s.item.status === 'reading') return fail(409, 'not_ready');
        if (['drafted', 'done', 'rejected'].includes(s.item.status)) return fail(409, 'already_decided');
        if (!classRight(cls)) return fail(403, 'forbidden_role');
        const bill = cls === 'supplier_invoice' || cls === 'delivery_slip';
        s.item = { ...s.item, class: cls, status: bill ? 'needs_check' : 'proposed', checkReason: bill ? (s.item.checkReason ?? 'reclassified') : null };
        return data({ ok: true });
      },
    },
    {
      op: inboxCreateDraft,
      answer: (raw) => {
        const s = lock(raw);
        if (isAnswer(s)) return s;
        if (!perms.has('purchases.draft')) return fail(403, 'forbidden_role');
        if (s.item.linkedId) return data({ id: s.item.linkedId });
        if (s.item.status !== 'proposed' && s.item.status !== 'needs_check') return fail(409, s.item.status === 'received' || s.item.status === 'reading' ? 'not_ready' : 'already_decided');
        if (s.item.class !== 'supplier_invoice' && s.item.class !== 'delivery_slip') return fail(400, 'invalid_event');
        const supplierId = (raw as OpInput<typeof inboxCreateDraft>).supplierId ?? null;
        if (supplierId) {
          const sup = SUPPLIER_ROWS.find((x) => x.id === supplierId);
          if (!sup) return fail(404, 'not_found');
          s.item = { ...s.item, partnerId: sup.id, partnerName: sup.name, matchBasis: 'manual' };
        } else if (!s.item.partnerId) return fail(400, 'invalid_event');
        const draft = id(next++);
        s.item = { ...s.item, status: 'drafted', linkedId: draft, linkedType: s.item.class === 'supplier_invoice' ? 'supplier_invoice' : 'receipt' };
        return data({ id: draft });
      },
    },
    {
      op: inboxRetry,
      answer: (raw) => {
        const s = lock(raw);
        if (isAnswer(s)) return s;
        if (s.item.status === 'received' || s.item.status === 'reading') return data({ ok: true });
        if (!['failed', 'not_read', 'needs_check', 'proposed'].includes(s.item.status) || s.item.linkedId || s.item.duplicateOf) return fail(409, 'already_decided');
        s.item = { ...s.item, status: 'received', checkReason: null, class: null, partnerId: null, partnerName: null, matchBasis: null, readPartnerName: null, reference: null, totalCentimes: null, fields: null };
        return data({ ok: true });
      },
    },
    {
      op: inboxReject,
      answer: (raw) => {
        const s = lock(raw);
        if (isAnswer(s)) return s;
        if (s.item.status === 'rejected') return data({ ok: true });
        if (['drafted', 'done', 'reading'].includes(s.item.status)) return fail(409, s.item.status === 'reading' ? 'not_ready' : 'already_decided');
        s.item = { ...s.item, status: 'rejected', decidedAtLocal: '2026-11-18T10:45' };
        return data({ ok: true });
      },
    },
    {
      op: inboxBin,
      answer: (raw) => {
        const q = raw as OpInput<typeof inboxBin>;
        if (!perms.has('inbox.submit') && !perms.has('inbox.process')) return fail(403, 'forbidden_role');
        const seen = events.get(q.clientEventId);
        if (seen) return seen.content === `bin:${q.id}` ? data({ id: seen.itemId }) : fail(409, 'invalid_event');
        const s = items.get(q.id);
        if (!s || access(s) === 'none') return fail(404, 'not_found');
        // binning twice does nothing more
        if (binned(s)) return data({ id: s.item.id });
        const st = s.item.status;
        if (st === 'reading') return fail(409, 'not_ready');
        if (st === 'drafted' || st === 'done' || s.item.linkedId) return fail(409, 'already_decided');
        if (!mayBin(s)) return fail(403, 'forbidden_role');
        s.bin = { atLocal: IB_NOW, byName: PEOPLE.me.name };
        events.set(q.clientEventId, { content: `bin:${q.id}`, itemId: s.item.id });
        return data({ id: s.item.id });
      },
    },
    {
      op: inboxRestore,
      answer: (raw) => {
        const q = raw as OpInput<typeof inboxRestore>;
        if (!perms.has('inbox.submit') && !perms.has('inbox.process')) return fail(403, 'forbidden_role');
        const seen = events.get(q.clientEventId);
        if (seen) return seen.content === `restore:${q.id}` ? data({ id: seen.itemId }) : fail(409, 'invalid_event');
        const s = items.get(q.id);
        if (!s || access(s) === 'none') return fail(404, 'not_found');
        if (!binned(s)) return data({ id: s.item.id });
        // after the 30 days the item is as good as gone
        if (expired(s)) return fail(404, 'not_found');
        if (!mayBin(s)) return fail(403, 'forbidden_role');
        delete s.bin;
        events.set(q.clientEventId, { content: `restore:${q.id}`, itemId: s.item.id });
        return data({ id: s.item.id });
      },
    },
    {
      op: inboxBinList,
      answer: () => {
        if (!perms.has('inbox.submit') && !perms.has('inbox.process')) return fail(403, 'forbidden_role');
        const rows = [...items.values()]
          .filter((s) => binned(s) && !expired(s) && mayBin(s))
          .sort((a, b) => b.bin!.atLocal.localeCompare(a.bin!.atLocal))
          .map((s) => ({ ...row(s), binnedAtLocal: s.bin!.atLocal, binnedByName: s.bin!.byName, purgeOnLocal: addDays(s.bin!.atLocal, INBOX_BIN_DAYS) }));
        return data(rows);
      },
    },
    {
      op: suppliersList,
      answer: () => (perms.has('partners.view') ? data({ rows: SUPPLIER_ROWS, total: SUPPLIER_ROWS.length, groups: [], totals: null }) : fail(403, 'forbidden_role')),
    },
  ];

  /** POST /v1/files?id=…&kind=inbox (raw bytes; the mock gets the query and the size). Other kinds: `other`. */
  function uploadRoute(other: (body: unknown) => Answer = () => fail(400, 'invalid_input')) {
    return (body: unknown): Answer => {
      const b = body as { query?: string; bytes?: number };
      const q = new URLSearchParams(b.query ?? '');
      if (q.get('kind') !== 'inbox') return other(body);
      const fid = q.get('id');
      if (!fid) return fail(400, 'invalid_input');
      if (!perms.has('inbox.submit')) return fail(403, 'forbidden_role');
      const bytes = b.bytes ?? 0;
      if (bytes > 5 * 1024 * 1024) return fail(413, 'too_large');
      if (!files.has(fid)) {
        if (quotaLeft <= 0) return fail(409, 'quota_exceeded');
        quotaLeft -= 1;
        files.set(fid, { mime: 'image/png', bytes, used: false });
      }
      return { status: 200, body: { id: fid, mime: files.get(fid)!.mime, bytes } };
    };
  }

  return { entries, uploadRoute, items, files, events };
}

const supplier = (sid: string, name: string, city: string, ice: string | null) => ({ id: sid, name, photoPath: '', legalName: null, ice, city, phone: null, active: true });
export const SUPPLIER_ROWS = [supplier(IB_SUPPLIERS.atlas, 'Quincaillerie Atlas', 'Casablanca', '001525874000023'), supplier(IB_SUPPLIERS.rif, 'Bois du Rif', 'Tétouan', '002233445000011'), supplier(IB_SUPPLIERS.souss, 'Matériaux du Souss', 'Agadir', null)];
