// Invented CRM "server" for tests and Playwright (no company data): the four seeded stages (Nouveau · Qualifié ·
// Proposition · Gagné), lost reasons (one inactive), tags and eight cards in every state (open with activities, won,
// lost, archived, unassigned, another rep's). Every answer goes through the op's output schema (fixture() / the
// transport), so it cannot drift from the contract. It plays the database's rules (0145) so the screens are tested
// against them: own cards only without crm.view_all (another's card answers not_found), writes need crm.manage, a
// lost card dragged -> 409 invalid_transition, won / lost twice -> 409 already_decided, lost needs an active reason,
// "Nouveau devis" without a customer -> 409 customer_required (and needs sales.manage), linking a customer needs
// partners.view, stages / lost reasons need crm.configure, same tag / reason name -> 409 code_taken. Creates with a clientEventId replay as the database does
// (same id + same content -> same id; other content -> invalid_event). Positions after a drag are computed here for
// the tests only: the screens never compute them.
import {
  crmLostReasonsList,
  crmLostReasonsSave,
  crmStagesList,
  crmStagesReorder,
  crmStagesSave,
  crmTagsList,
  crmTagsSave,
  opportunitiesAggregate,
  opportunitiesArchive,
  opportunitiesCreate,
  opportunitiesCreateQuote,
  opportunitiesGet,
  opportunitiesList,
  opportunitiesMarkLost,
  opportunitiesMarkWon,
  opportunitiesReopen,
  opportunitiesSetStage,
  opportunitiesUpdate,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import type { Answer, FixtureEntry } from '../../api/transport';
import { DEMO_MEMBERS } from '../chatter-fixtures';
import { DEMO_USER_ID } from '../fixtures';
import { DEMO_CUSTOMERS } from '../ventes/fixtures';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const oppId = (n: number) => id('8150', n);
export const crmStageId = (n: number) => id('8151', n);
export const reasonId = (n: number) => id('8152', n);
export const crmTagId = (n: number) => id('8153', n);
export const crmQuoteId = (n: number) => id('8154', n);

type Row = OpOutput<typeof opportunitiesList>['rows'][number];
type Rec = NonNullable<OpOutput<typeof opportunitiesGet>>;
type Stage = OpOutput<typeof crmStagesList>[number];
type Reason = OpOutput<typeof crmLostReasonsList>[number];
type Tag = OpOutput<typeof crmTagsList>[number];
type Quote = NonNullable<Rec['quotes']>[number];

/** Template roles of db/src/permissions.ts, the codes these screens read. */
export const CRM_ROLE_CODES = {
  owner: ['crm.view', 'crm.view_all', 'crm.manage', 'crm.configure', 'sales.view', 'sales.manage', 'sales.post', 'partners.view', 'partners.edit', 'chatter.post'],
  // the sales role: own cards, quotes, customers
  sales: ['crm.view', 'crm.manage', 'sales.view', 'sales.manage', 'partners.view', 'partners.edit', 'chatter.post'],
  // a distributor rep: own cards, no quote, no customer
  rep: ['production.draft', 'chatter.post', 'crm.view', 'crm.manage'],
  // every card, read only
  reader: ['crm.view', 'crm.view_all'],
} as const;
export type CrmRole = keyof typeof CRM_ROLE_CODES;

export interface CrmOptions {
  /** The caller's codes (default: the owner's). */
  codes?: readonly string[];
  /** No card at all (the empty board). */
  empty?: boolean;
  /** The company's customers (default: the sales fixtures' first ones; a live getter sees new customers). */
  customers?: () => readonly { id: string; name: string }[];
  /** Makes the draft quote of "Nouveau devis" in the sales server; answers its id (default: an id only). */
  createQuote?: (o: { customerId: string; customerName: string }) => string;
}

interface Opp {
  id: string;
  name: string;
  customerId: string | null;
  contactName: string;
  partnerName: string;
  phone: string;
  email: string;
  city: string;
  expectedRevenueCentimes: number;
  probabilityBp: number;
  stageId: string;
  salespersonUserId: string | null;
  priority: number;
  expectedClose: string | null;
  source: Row['source'];
  state: Row['state'];
  lostReasonId: string | null;
  lostNote: string;
  archived: boolean;
  position: number;
  tagIds: string[];
  activityState: Row['activityState'];
  nextActivity: Row['nextActivity'];
  myActivity: boolean;
  createdAt: string;
  createdBy: string;
  description: string;
  wonAt: string | null;
  lostAt: string | null;
  quotes: Quote[];
}

const NADIA = DEMO_MEMBERS[1]!.userId;
const YOUSSEF = DEMO_MEMBERS[2]!.userId;

export function crmServer(opts: CrmOptions = {}) {
  const codes = new Set(opts.codes ?? CRM_ROLE_CODES.owner);
  const has = (c: string) => codes.has(c);
  const me = DEMO_USER_ID;
  const customers = opts.customers ?? (() => DEMO_CUSTOMERS);
  let clock = Date.UTC(2026, 10, 19, 9, 0);
  const now = () => new Date((clock += 60_000)).toISOString();
  const events = new Map<string, { content: string; answer: unknown }>();
  const calls: { name: string; input: unknown }[] = [];
  let nOpp = 50;
  let nStage = 50;
  let nReason = 50;
  let nTag = 50;
  let nQuote = 50;

  const stages: Stage[] = [
    { id: crmStageId(1), name: 'Nouveau', position: 1, folded: false, isWon: false },
    { id: crmStageId(2), name: 'Qualifié', position: 2, folded: false, isWon: false },
    { id: crmStageId(3), name: 'Proposition', position: 3, folded: false, isWon: false },
    { id: crmStageId(4), name: 'Gagné', position: 4, folded: false, isWon: true },
  ];
  const reasons: (Omit<Reason, 'useCount'>)[] = [
    { id: reasonId(1), name: 'Trop cher', active: true },
    { id: reasonId(2), name: 'Nous ne disposons pas de personnes/compétences', active: true },
    { id: reasonId(3), name: 'Pas assez de stock', active: true },
    { id: reasonId(4), name: 'Délai trop long', active: false },
  ];
  const tags: Tag[] = [
    { id: crmTagId(1), name: 'Cuisine', color: 2 },
    { id: crmTagId(2), name: 'Urgent', color: 1 },
    { id: crmTagId(3), name: 'Bureau', color: 8 },
  ];
  const cust = (n: number) => customers()[n]!;
  const base = (n: number, name: string, stage: number, o: Partial<Opp>): Opp => ({
    id: oppId(n),
    name,
    customerId: null,
    contactName: '',
    partnerName: '',
    phone: '',
    email: '',
    city: '',
    expectedRevenueCentimes: 0,
    probabilityBp: 1000,
    stageId: crmStageId(stage),
    salespersonUserId: me,
    priority: 0,
    expectedClose: null,
    source: null,
    state: 'open',
    lostReasonId: null,
    lostNote: '',
    archived: false,
    position: n,
    tagIds: [],
    activityState: 'none',
    nextActivity: null,
    myActivity: false,
    createdAt: `2026-11-${String(10 + n).padStart(2, '0')}T09:00:00.000Z`,
    createdBy: me,
    description: '',
    wonAt: null,
    lostAt: null,
    quotes: [],
    ...o,
  });
  const opps: Opp[] = opts.empty
    ? []
    : [
        base(1, 'Cuisine sur mesure', 1, {
          contactName: 'Karim Démo',
          partnerName: 'Villa Démo Anfa',
          phone: '06 00 00 00 01',
          email: 'karim@exemple.ma',
          city: 'Casablanca',
          expectedRevenueCentimes: 4_500_000,
          priority: 2,
          tagIds: [crmTagId(1)],
          activityState: 'overdue',
          nextActivity: { summary: 'Rappeler pour les plans', dueDate: '2026-11-17', typeName: 'Appeler' },
          myActivity: true,
          expectedClose: '2026-12-10',
          source: 'phone',
          position: 1,
        }),
        base(2, 'Dressing chambre', 1, { contactName: 'Salma Démo', city: 'Rabat', expectedRevenueCentimes: 1_800_000, salespersonUserId: NADIA, createdBy: NADIA, position: 2, expectedClose: '2026-12-20', source: 'whatsapp' }),
        base(3, 'Portes intérieures', 2, {
          customerId: cust(0).id,
          partnerName: cust(0).name,
          contactName: 'Omar Démo',
          city: 'Marrakech',
          expectedRevenueCentimes: 3_200_000,
          probabilityBp: 3000,
          priority: 1,
          tagIds: [crmTagId(2)],
          activityState: 'today',
          nextActivity: { summary: null, dueDate: '2026-11-19', typeName: 'Réunion' },
          myActivity: true,
          position: 1,
          expectedClose: '2027-01-15',
          source: 'referral',
        }),
        base(4, 'Bureau open space', 3, {
          partnerName: 'Bureaux Démo Agdal',
          expectedRevenueCentimes: 9_000_000,
          salespersonUserId: null,
          createdBy: YOUSSEF,
          tagIds: [crmTagId(3)],
          activityState: 'planned',
          nextActivity: { summary: 'Envoyer les plans', dueDate: '2026-11-25', typeName: 'Email' },
          position: 1,
          source: 'tender',
        }),
        base(5, 'Bibliothèque salon', 4, {
          customerId: cust(1).id,
          partnerName: cust(1).name,
          expectedRevenueCentimes: 2_500_000,
          probabilityBp: 10_000,
          state: 'won',
          wonAt: '2026-11-18T10:00:00.000Z',
          position: 1,
          quotes: [{ id: crmQuoteId(1), displayNumber: 'DV-2026-0101', status: 'accepted', ttcCentimes: 3_000_000, ordered: true, createdAt: '2026-11-16T10:00:00.000Z' }],
        }),
        base(6, 'Comptoir magasin', 2, { partnerName: 'Boutique Démo', expectedRevenueCentimes: 1_200_000, probabilityBp: 0, state: 'lost', lostReasonId: reasonId(1), lostNote: 'Budget trop serré', lostAt: '2026-11-17T12:00:00.000Z', position: 2 }),
        base(7, 'Escalier bois', 1, { partnerName: 'Riad Démo', expectedRevenueCentimes: 700_000, archived: true, position: 3 }),
        base(8, 'Tables restaurant', 3, {
          customerId: cust(0).id,
          partnerName: cust(0).name,
          expectedRevenueCentimes: 5_600_000,
          probabilityBp: 6000,
          position: 2,
          expectedClose: '2026-12-05',
          quotes: [{ id: crmQuoteId(2), displayNumber: 'DV-2026-0102', status: 'accepted', ttcCentimes: 6_720_000, ordered: true, createdAt: '2026-11-15T10:00:00.000Z' }],
        }),
      ];

  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  const guard = (code: string): Answer | null => (has(code) ? null : fail(403, 'forbidden'));
  const stageOf = (sid: string) => stages.find((s) => s.id === sid);
  const memberName = (uid: string | null) => (uid ? (DEMO_MEMBERS.find((m) => m.userId === uid)?.displayName ?? null) : null);
  const custName = (cid: string | null) => (cid ? (customers().find((c) => c.id === cid)?.name ?? null) : null);
  const visible = (o: Opp) => has('crm.view_all') || o.salespersonUserId === me || o.createdBy === me;
  const find = (oid: string) => {
    const o = opps.find((x) => x.id === oid);
    return o && visible(o) ? o : undefined;
  };
  const sorted = (list: Stage[]) => [...list].sort((a, b) => a.position - b.position);
  const firstStage = () => sorted(stages)[0]!;

  const row = (o: Opp): Row => ({
    id: o.id,
    name: o.name,
    customerId: o.customerId,
    customerName: has('partners.view') ? custName(o.customerId) : null,
    contactName: o.contactName,
    partnerName: o.partnerName,
    phone: o.phone,
    email: o.email,
    city: o.city,
    expectedRevenueCentimes: o.expectedRevenueCentimes,
    probabilityBp: o.probabilityBp,
    stageId: o.stageId,
    stageName: stageOf(o.stageId)?.name ?? '',
    salespersonUserId: o.salespersonUserId,
    salespersonName: memberName(o.salespersonUserId),
    priority: o.priority,
    expectedClose: o.expectedClose,
    source: o.source,
    state: o.state,
    lostReasonId: o.lostReasonId,
    lostReasonName: reasons.find((r) => r.id === o.lostReasonId)?.name ?? null,
    archived: o.archived,
    position: o.position,
    tagIds: [...o.tagIds],
    activityState: o.activityState,
    nextActivity: o.nextActivity,
    myActivity: o.myActivity,
    createdAt: o.createdAt,
  });
  const get = (o: Opp): Rec => ({
    ...row(o),
    description: o.description,
    lostNote: o.lostNote,
    wonAt: o.wonAt,
    lostAt: o.lostAt,
    createdByName: memberName(o.createdBy),
    quotes: has('sales.view') ? [...o.quotes].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : null,
    canManage: has('crm.manage'),
    canCreateQuote: has('crm.manage') && has('sales.manage'),
    canLinkCustomer: has('partners.view'),
  });

  const contains = (hay: string | null, text: string) => (hay ?? '').toLocaleLowerCase('fr').includes(text.toLocaleLowerCase('fr'));
  /** The list / aggregate rule of the contract: states OR-ed (none = open and won), archived only when asked, the rest AND-ed. */
  function matching(q: { filters?: readonly string[] | undefined; search?: { field: string; text: string } | null | undefined; tagId?: string | null | undefined; stageId?: string | null | undefined }): Opp[] {
    const f = q.filters ?? [];
    const st = f.filter((x) => x === 'open' || x === 'won' || x === 'lost');
    let rows = opps.filter(visible).filter((o) => (f.includes('archived') ? o.archived : !o.archived));
    rows = rows.filter((o) => (st.length ? st.includes(o.state) : o.state !== 'lost'));
    if (f.includes('mine')) rows = rows.filter((o) => o.salespersonUserId === me);
    if (f.includes('unassigned')) rows = rows.filter((o) => o.salespersonUserId === null);
    if (f.includes('my_activities')) rows = rows.filter((o) => o.myActivity);
    if (f.includes('overdue')) rows = rows.filter((o) => o.activityState === 'overdue');
    if (q.tagId) rows = rows.filter((o) => o.tagIds.includes(q.tagId!));
    if (q.stageId) rows = rows.filter((o) => o.stageId === q.stageId);
    const s = q.search;
    if (s) rows = rows.filter((o) => (s.field === 'name' ? contains(o.name, s.text) : s.field === 'customer' ? contains(custName(o.customerId), s.text) : [o.contactName, o.partnerName, o.email, o.phone].some((x) => contains(x, s.text))));
    return rows;
  }

  function list(q: OpInput<typeof opportunitiesList>): OpOutput<typeof opportunitiesList> {
    let rows = matching(q);
    const sort = q.sort ?? { field: 'position', dir: 'asc' };
    const dir = sort.dir === 'asc' ? 1 : -1;
    const stagePos = (o: Opp) => stageOf(o.stageId)?.position ?? 0;
    const val = (o: Opp): string | number =>
      sort.field === 'next_activity' ? (o.nextActivity?.dueDate ?? (sort.dir === 'asc' ? '9999' : '')) :
      sort.field === 'position' ? stagePos(o) * 10_000 + o.position : sort.field === 'expected_revenue' ? o.expectedRevenueCentimes : sort.field === 'expected_close' ? (o.expectedClose ?? '9999') : sort.field === 'priority' ? o.priority : sort.field === 'name' ? o.name : o.createdAt;
    rows.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'fr'));
    });
    const g = q.groupBy;
    const key = (o: Opp): string | null =>
      g === 'stage' ? o.stageId : g === 'salesperson' ? o.salespersonUserId : g === 'state' ? o.state : g === 'close_month' ? (o.expectedClose?.slice(0, 7) ?? null) : g === 'source' ? o.source : g === 'customer' ? o.customerId : g === 'lost_reason' ? o.lostReasonId : g === 'priority' ? String(o.priority) : null;
    const labelOf = (o: Opp): string | null =>
      g === 'stage' ? (stageOf(o.stageId)?.name ?? null) : g === 'salesperson' ? memberName(o.salespersonUserId) : g === 'customer' ? custName(o.customerId) : g === 'lost_reason' ? (reasons.find((r) => r.id === o.lostReasonId)?.name ?? null) : key(o);
    const groups = new Map<string | null, { key: string | null; label: string | null; count: number; htCentimes: number | null; ttcCentimes: number | null }>();
    if (g) {
      // stages come in board order, the other groups in order of appearance
      const ordered = g === 'stage' ? [...rows].sort((a, b) => stagePos(a) - stagePos(b)) : rows;
      for (const o of ordered) {
        const k = key(o);
        const x = groups.get(k) ?? { key: k, label: labelOf(o), count: 0, htCentimes: 0, ttcCentimes: null };
        x.count++;
        x.htCentimes! += o.expectedRevenueCentimes;
        groups.set(k, x);
      }
    }
    const totals = { count: rows.length, htCentimes: rows.reduce((n, o) => n + o.expectedRevenueCentimes, 0), ttcCentimes: null };
    if (g && q.groupKey) rows = rows.filter((o) => key(o) === q.groupKey!.value);
    const offset = q.offset ?? 0;
    const limit = q.limit ?? 80;
    return { rows: rows.slice(offset, offset + limit).map(row), total: rows.length, groups: [...groups.values()], totals };
  }

  function once(eventId: string, content: unknown, run: () => Answer): Answer {
    const c = JSON.stringify(content);
    const seen = events.get(eventId);
    if (seen) return seen.content === c ? ok(seen.answer) : fail(400, 'invalid_event');
    const a = run();
    if (a.status === 200) events.set(eventId, { content: c, answer: (a.body as { data: unknown }).data });
    return a;
  }

  /** The drag: the card after `after` in `sid`; positions 1..n in every stage touched. */
  function place(o: Opp, sid: string, after: string | null) {
    const from = o.stageId;
    const target = opps.filter((x) => x.stageId === sid && x.id !== o.id).sort((a, b) => a.position - b.position);
    const i = after === null ? 0 : target.findIndex((x) => x.id === after) + 1;
    target.splice(i, 0, o);
    o.stageId = sid;
    target.forEach((x, n) => (x.position = n + 1));
    opps.filter((x) => x.stageId === from).sort((a, b) => a.position - b.position).forEach((x, n) => (x.position = n + 1));
  }
  function win(o: Opp) {
    o.state = 'won';
    o.probabilityBp = 10_000;
    o.wonAt = now();
  }

  /** Writes on a card: crm.manage, the card visible, else forbidden / not_found. */
  const writable = (oid: string): Opp | Answer => {
    const g = guard('crm.manage');
    if (g) return g;
    return find(oid) ?? fail(404, 'not_found');
  };
  const isAnswer = (x: Opp | Answer): x is Answer => 'status' in x;

  function applyFields(o: Opp, f: Partial<OpInput<typeof opportunitiesUpdate>['fields']>): Answer | null {
    if (f.customerId !== undefined && f.customerId !== o.customerId) {
      if (!has('partners.view')) return fail(403, 'forbidden');
      if (f.customerId !== null && !customers().some((c) => c.id === f.customerId)) return fail(404, 'not_found');
    }
    if (f.salespersonUserId && !DEMO_MEMBERS.some((m) => m.userId === f.salespersonUserId)) return fail(404, 'not_found');
    if (f.tagIds && f.tagIds.some((t) => !tags.some((x) => x.id === t))) return fail(404, 'not_found');
    for (const [k, v] of Object.entries(f)) if (v !== undefined) (o as unknown as Record<string, unknown>)[k] = Array.isArray(v) ? [...v] : v;
    return null;
  }

  const call = (name: string, run: (input: never) => Answer) => (input: unknown) => {
    calls.push({ name, input });
    return run(input as never);
  };
  const entry = (op: { name: string }, run: (input: never) => Answer): FixtureEntry => ({ op: op as never, answer: call(op.name, run) });

  const entries: FixtureEntry[] = [
    entry(opportunitiesList, (q: OpInput<typeof opportunitiesList>) => guard('crm.view') ?? ok(list(q))),
    entry(opportunitiesAggregate, (q: OpInput<typeof opportunitiesAggregate>) => {
      const g = guard('crm.view');
      if (g) return g;
      const rows = matching(q);
      return ok({
        byStage: sorted(stages).map((s) => {
          const mine = rows.filter((o) => o.stageId === s.id);
          const n = (st: string) => mine.filter((o) => o.activityState === st).length;
          return { stageId: s.id, count: mine.length, expectedRevenueCentimes: mine.reduce((x, o) => x + o.expectedRevenueCentimes, 0), overdue: n('overdue'), today: n('today'), planned: n('planned'), none: n('none') };
        }),
        total: { count: rows.length, expectedRevenueCentimes: rows.reduce((x, o) => x + o.expectedRevenueCentimes, 0) },
      });
    }),
    entry(opportunitiesGet, (i: OpInput<typeof opportunitiesGet>) => {
      const g = guard('crm.view');
      if (g) return g;
      const o = find(i.opportunityId);
      return ok(o ? get(o) : null);
    }),
    entry(opportunitiesCreate, (i: OpInput<typeof opportunitiesCreate>) =>
      guard('crm.manage') ??
      once(i.clientEventId, i, () => {
        const sid = i.stageId ?? firstStage().id;
        const s = stageOf(sid);
        if (!s) return fail(404, 'not_found');
        const { clientEventId: _e, name, stageId: _s, ...fields } = i;
        const o = base(nOpp++, name, 1, { stageId: sid, position: opps.filter((x) => x.stageId === sid).length + 1, createdAt: now(), createdBy: me, salespersonUserId: me });
        const bad = applyFields(o, fields);
        if (bad) return bad;
        if (s.isWon) win(o);
        opps.push(o);
        return ok({ id: o.id });
      }),
    ),
    entry(opportunitiesUpdate, (i: OpInput<typeof opportunitiesUpdate>) => {
      const o = writable(i.opportunityId);
      if (isAnswer(o)) return o;
      return applyFields(o, i.fields) ?? ok({ ok: true });
    }),
    entry(opportunitiesSetStage, (i: OpInput<typeof opportunitiesSetStage>) => {
      const o = writable(i.opportunityId);
      if (isAnswer(o)) return o;
      const s = stageOf(i.stageId);
      if (!s) return fail(404, 'not_found');
      if (o.state === 'lost') return fail(409, 'invalid_transition');
      place(o, s.id, i.afterId ?? null);
      if (s.isWon && o.state !== 'won') win(o);
      else if (!s.isWon && o.state === 'won') {
        o.state = 'open';
        o.wonAt = null;
      }
      return ok({ ok: true });
    }),
    entry(opportunitiesMarkWon, (i: OpInput<typeof opportunitiesMarkWon>) => {
      const o = writable(i.opportunityId);
      if (isAnswer(o)) return o;
      if (o.state !== 'open') return fail(409, 'already_decided');
      const w = sorted(stages).find((s) => s.isWon);
      if (w) place(o, w.id, null);
      win(o);
      return ok({ ok: true });
    }),
    entry(opportunitiesMarkLost, (i: OpInput<typeof opportunitiesMarkLost>) => {
      const o = writable(i.opportunityId);
      if (isAnswer(o)) return o;
      if (o.state !== 'open') return fail(409, 'already_decided');
      const r = reasons.find((x) => x.id === i.lostReasonId);
      if (!r || !r.active) return fail(400, 'invalid_input');
      o.state = 'lost';
      o.lostReasonId = r.id;
      o.lostNote = i.note ?? '';
      o.lostAt = now();
      o.probabilityBp = 0;
      return ok({ ok: true });
    }),
    entry(opportunitiesReopen, (i: OpInput<typeof opportunitiesReopen>) => {
      const o = writable(i.opportunityId);
      if (isAnswer(o)) return o;
      if (o.state === 'open') return fail(409, 'invalid_transition');
      o.state = 'open';
      o.lostReasonId = null;
      o.lostNote = '';
      o.lostAt = null;
      o.wonAt = null;
      if (stageOf(o.stageId)?.isWon) {
        const back = sorted(stages).filter((s) => !s.isWon);
        const to = back[back.length - 1];
        if (to) place(o, to.id, null);
      }
      return ok({ ok: true });
    }),
    entry(opportunitiesArchive, (i: OpInput<typeof opportunitiesArchive>) => {
      const o = writable(i.opportunityId);
      if (isAnswer(o)) return o;
      o.archived = i.archived;
      return ok({ ok: true });
    }),
    entry(opportunitiesCreateQuote, (i: OpInput<typeof opportunitiesCreateQuote>) => {
      const g = guard('crm.manage') ?? guard('sales.manage');
      if (g) return g;
      const o = find(i.opportunityId);
      if (!o) return fail(404, 'not_found');
      return once(i.clientEventId, i, () => {
        if (o.state === 'lost') return fail(409, 'invalid_transition');
        if (!o.customerId) return fail(409, 'customer_required');
        const qid = opts.createQuote?.({ customerId: o.customerId, customerName: custName(o.customerId) ?? '' }) ?? crmQuoteId(nQuote++);
        o.quotes.push({ id: qid, displayNumber: null, status: 'draft', ttcCentimes: 0, ordered: false, createdAt: now() });
        return ok({ id: qid });
      });
    }),
    entry(crmStagesList, () => guard('crm.view') ?? ok(sorted(stages))),
    entry(crmStagesSave, (i: OpInput<typeof crmStagesSave>) => {
      const g = guard('crm.configure');
      if (g) return g;
      if (i.id === null || i.id === undefined) {
        const s = { id: crmStageId(nStage++), name: i.name, position: stages.length + 1, folded: i.folded ?? false, isWon: i.isWon ?? false };
        stages.push(s);
        return ok({ id: s.id });
      }
      const s = stageOf(i.id);
      if (!s) return fail(404, 'not_found');
      Object.assign(s, { name: i.name, folded: i.folded ?? false, isWon: i.isWon ?? false });
      return ok({ id: s.id });
    }),
    entry(crmStagesReorder, (i: OpInput<typeof crmStagesReorder>) => {
      const g = guard('crm.configure');
      if (g) return g;
      if (i.stageIds.length !== stages.length || new Set(i.stageIds).size !== stages.length || i.stageIds.some((x) => !stageOf(x))) return fail(400, 'invalid_event');
      i.stageIds.forEach((x, n) => (stageOf(x)!.position = n + 1));
      return ok({ ok: true });
    }),
    entry(crmLostReasonsList, () => guard('crm.view') ?? ok([...reasons].sort((a, b) => a.name.localeCompare(b.name, 'fr')).map((r) => ({ ...r, useCount: opps.filter((o) => o.lostReasonId === r.id).length })))),
    entry(crmLostReasonsSave, (i: OpInput<typeof crmLostReasonsSave>) => {
      const g = guard('crm.configure');
      if (g) return g;
      if (reasons.some((r) => r.id !== i.id && r.name.toLocaleLowerCase('fr') === i.name.toLocaleLowerCase('fr'))) return fail(409, 'code_taken');
      if (!i.id) {
        const r = { id: reasonId(nReason++), name: i.name, active: i.active ?? true };
        reasons.push(r);
        return ok({ id: r.id });
      }
      const r = reasons.find((x) => x.id === i.id);
      if (!r) return fail(404, 'not_found');
      Object.assign(r, { name: i.name, active: i.active ?? true });
      return ok({ id: r.id });
    }),
    entry(crmTagsList, () => guard('crm.view') ?? ok([...tags].sort((a, b) => a.name.localeCompare(b.name, 'fr')))),
    entry(crmTagsSave, (i: OpInput<typeof crmTagsSave>) => {
      const g = guard('crm.manage');
      if (g) return g;
      if (tags.some((t) => t.id !== i.id && t.name.toLocaleLowerCase('fr') === i.name.toLocaleLowerCase('fr'))) return fail(409, 'code_taken');
      if (!i.id) {
        const t = { id: crmTagId(nTag++), name: i.name, color: i.color ?? 0 };
        tags.push(t);
        return ok({ id: t.id });
      }
      const t = tags.find((x) => x.id === i.id);
      if (!t) return fail(404, 'not_found');
      Object.assign(t, { name: i.name, color: i.color ?? 0 });
      return ok({ id: t.id });
    }),
  ];

  return { entries, opps, stages, reasons, tags, calls };
}

/** The CRM ops added to a fixture set, only those it does not answer yet (replica gates, e2e mixes). */
export function withCrm(existing: FixtureEntry[], opts?: CrmOptions): FixtureEntry[] {
  const have = new Set(existing.map((e) => e.op.name));
  return [...existing, ...crmServer(opts).entries.filter((e) => !have.has(e.op.name))];
}
