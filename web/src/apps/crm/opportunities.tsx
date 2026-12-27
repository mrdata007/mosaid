// CRM › opportunities: the search (CR-02 filters and groups), the lists (CR-02 Pipeline, CR-04 Mes activités, CR-21
// Analyse grouped by stage, CR-20 Prévision cards by month of expected close) and the form (CR-10): the statusbar of
// the company's stages (a click = opportunities.set_stage), Nouveau devis (create_quote, then the quote form in
// Ventes; without a customer: "Créer le client" = customers.create + opportunities.update, then the quote), Gagné,
// Perdu (active reason + note), Restaurer, the "Devis N" smart button and tab (the ordered-quote hint never flips the
// card by itself), Notes internes / Informations complémentaires, the chatter (recordType 'opportunity'). Buttons
// follow the can* flags of opportunities.get and me.permissions; the server decides and its refusals are shown.
// G10: a refused value (invalid_input, e.g. a wrong e-mail) is said under its field (field-errors.ts); "Créer le
// client" creates and links the customer and stays on the card (no quote made behind the person's back).
import { crmLostReasonsList, crmStagesList, customersCreate, opportunitiesArchive, opportunitiesCreate, opportunitiesCreateQuote, opportunitiesGet, opportunitiesList, opportunitiesMarkLost, opportunitiesMarkWon, opportunitiesReopen, opportunitiesSetStage, opportunitiesUpdate, partnerPhoneProblem, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { ApiClient } from '../../api/client';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import type { FieldDef, FormAction, FormDef, Option, SmartButton, Step } from '../../views/form/types';
import { defineKanban } from '../../views/kanban/types';
import { codeGroups } from '../../views/list/group-label';
import { defineList, type ColumnDef, type RowOf } from '../../views/list/types';
import type { SearchDef } from '../../views/search/model';
import { useToast } from '../../views/states/states';
import { grants } from '../permissions';
import { activityTypeLabel } from '../../views/chatter/activity-type-label';
import { CalcPanel, CalcStartDialog } from './calc-link';
import { withCrmEvent } from './events';
import { fieldErrorText, FieldRefusal, fieldRefusalText, fieldsOfRefusal, RefusedValues } from './field-errors';
import { stageLabel, BASE, bpText, ck, monthLabel, moneyInput, NO_ID, oppButtons, orderedHint, parseBp, parseMoney, quotePath, SOURCES, type OppState } from './logic';
import { customerSource, memberSource, Refusal, Row, useTagOptions } from './ui';
import { lostReasonLabel } from '../../i18n/seed-label';

export type Opportunity = NonNullable<OpOutput<typeof opportunitiesGet>>;
export type OppRow = RowOf<typeof opportunitiesList>;

const STATE_TONE = { open: 'info', won: 'success', lost: 'danger' } as const;
const STATE_SHAPE = { open: 'info', won: 'ok', lost: 'danger' } as const;
export const stateKey = (s: OppState) => ck(`state.${s}`);

export const OPP_SEARCH: SearchDef = {
  filters: [
    { id: 'mine', labelKey: ck('filters.mine'), group: 1 },
    { id: 'unassigned', labelKey: ck('filters.unassigned'), group: 2 },
    { id: 'open', labelKey: ck('filters.open'), group: 3 },
    { id: 'won', labelKey: ck('filters.won'), group: 3 },
    { id: 'lost', labelKey: ck('filters.lost'), group: 3 },
    { id: 'my_activities', labelKey: ck('filters.myActivities'), group: 4 },
    { id: 'overdue', labelKey: ck('filters.overdue'), group: 5 },
    { id: 'archived', labelKey: ck('filters.archived'), group: 6 },
  ],
  groupBys: [
    { id: 'stage', labelKey: ck('groupBy.stage') },
    { id: 'salesperson', labelKey: ck('groupBy.salesperson') },
    { id: 'close_month', labelKey: ck('groupBy.close_month') },
    { id: 'source', labelKey: ck('groupBy.source') },
    { id: 'lost_reason', labelKey: ck('groupBy.lost_reason') },
    { id: 'customer', labelKey: ck('groupBy.customer') },
    { id: 'state', labelKey: ck('groupBy.state') },
  ],
  searchFields: [
    { id: 'name', labelKey: ck('search.name') },
    { id: 'contact', labelKey: ck('search.contact') },
    { id: 'customer', labelKey: ck('search.customer') },
  ],
  // the reference opens "Mon pipeline"
  defaultFilters: ['mine'],
  maxGroupBys: 1,
};

const contactOf = (r: OppRow) => r.contactName || r.partnerName || r.customerName || '';

const COL = {
  name: { id: 'name', labelKey: ck('columns.name'), widget: 'text', value: (r: OppRow) => r.name, sort: 'name', grow: true, strong: true },
  contact: { id: 'contact', labelKey: ck('columns.contact'), widget: 'text', value: contactOf, width: 180 },
  email: { id: 'email', labelKey: ck('columns.email'), widget: 'text', value: (r: OppRow) => r.email || null, width: 180, optional: 'show' },
  phone: { id: 'phone', labelKey: ck('columns.phone'), widget: 'text', value: (r: OppRow) => r.phone || null, width: 130, optional: 'show' },
  city: { id: 'city', labelKey: ck('columns.city'), widget: 'text', value: (r: OppRow) => r.city || null, width: 120, optional: 'show' },
  salesperson: { id: 'salesperson', labelKey: ck('columns.salesperson'), widget: 'avatar', value: (r: OppRow) => r.salespersonName, width: 160 },
  stage: { id: 'stage', labelKey: ck('columns.stage'), widget: 'text', value: (r: OppRow) => stageLabel(r.stageName), width: 130 },
  revenue: { id: 'revenue', labelKey: ck('columns.revenue'), widget: 'money', value: (r: OppRow) => r.expectedRevenueCentimes, sort: 'expected_revenue', groupSum: 'htCentimes', groupSumLabelKey: ck('columns.totalEstimated'), width: 150, emphasis: true },
  close: { id: 'close', labelKey: ck('columns.close'), widget: 'date', value: (r: OppRow) => r.expectedClose, sort: 'expected_close', width: 120, optional: 'show' },
  activity: { id: 'activity', phoneLabel: true, labelKey: ck('columns.activity'), widget: 'activity', value: (r: OppRow) => r.activityState, width: 120, optional: 'show' },
  state: {
    id: 'state',
    labelKey: ck('columns.state'),
    widget: 'badge',
    value: (r: OppRow) => r.state,
    badge: (r: OppRow) => ({ tone: STATE_TONE[r.state], s: STATE_SHAPE[r.state], labelKey: stateKey(r.state) }),
    width: 100,
    optional: 'hide',
  },
  nextActivity: { id: 'nextActivity', labelKey: ck('columns.nextActivity'), widget: 'text', value: (r: OppRow) => (r.nextActivity ? r.nextActivity.summary || activityTypeLabel(r.nextActivity.typeName) : null), width: 200 },
  nextDate: { id: 'nextDate', sort: 'next_activity', labelKey: ck('columns.nextDate'), widget: 'date', value: (r: OppRow) => r.nextActivity?.dueDate ?? null, width: 120, danger: (r: OppRow) => r.activityState === 'overdue' },
} satisfies Record<string, ColumnDef<OppRow>>;

const codeGroup = codeGroups({ state: ck('state'), source: ck('source') });
/** A group as the cards say it: the month in words (the server sends "2026-11"), the standard stages in the person's language. */
const groupLabel = (by: string, key: string | null, label: string | null): string | null =>
  by === 'close_month' ? monthLabel(key) : by === 'stage' && label !== null ? stageLabel(label) : by === 'lost_reason' && label !== null ? lostReasonLabel(label) : codeGroup(by, key, label);

const listBase = {
  op: opportunitiesList,
  groupLabel,
  rowId: (r: OppRow) => r.id,
  sortFields: ['position', 'created', 'expected_revenue', 'expected_close', 'priority', 'name'],
  defaultSort: { field: 'position', dir: 'asc' as const },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  newPath: `${BASE}/new`,
  createNeeds: ['crm.manage' as const],
};

/** G6: the lists say why they are empty (read-only views of the board's cards), not "Cliquez sur Nouveau". */
const listEmpty = { titleKey: ck('board.listEmptyTitle'), bodyKeys: [ck('board.listEmptyHelp')] };

/** CR-02: Opportunité · Contact · E-mail · Téléphone · Ville · Vendeur · Étape · Revenu attendu · Clôture prévue. */
export const PIPELINE_LIST = defineList({
  ...listBase,
  key: 'crm.pipeline',
  emptyHelp: listEmpty,
  columns: [COL.name, COL.contact, COL.email, COL.phone, COL.city, COL.salesperson, COL.stage, COL.revenue, COL.close, COL.activity, COL.state] as ColumnDef<OppRow>[],
  search: OPP_SEARCH,
});

/** CR-04: the cards where I have a planned activity, the next one first in view. */
export const ACTIVITES_LIST = defineList({
  ...listBase,
  key: 'crm.mesActivites',
  sortFields: [...listBase.sortFields, 'next_activity'],
  defaultSort: { field: 'next_activity', dir: 'asc' },
  phoneOrder: ['name', 'nextActivity', 'nextDate', 'activity', 'contact', 'stage', 'salesperson', 'revenue'],
  emptyHelp: { titleKey: 'crm:listEmpty.activitiesTitle', bodyKeys: ['crm:listEmpty.activitiesHelp'] },
  columns: [COL.name, COL.nextActivity, COL.nextDate, COL.activity, COL.contact, COL.salesperson, COL.stage, COL.revenue] as ColumnDef<OppRow>[],
  search: { ...OPP_SEARCH, defaultFilters: ['my_activities'] },
});

/** CR-21: the pipeline by stage (opened grouped: the action's initialQuery); counts and sums are the server's groups. */
export const ANALYSE_LIST = defineList({
  ...listBase,
  key: 'crm.analyse',
  emptyHelp: listEmpty,
  columns: [COL.name, COL.contact, COL.salesperson, COL.stage, COL.revenue, COL.close, COL.state] as ColumnDef<OppRow>[],
  search: { ...OPP_SEARCH, defaultFilters: [] },
});

/** CR-20 Prévision: the open cards by month of expected close (opened grouped by close_month). */
export const PREVISION_LIST = defineList({
  ...listBase,
  key: 'crm.prevision',
  emptyHelp: listEmpty,
  columns: [COL.name, COL.contact, COL.salesperson, COL.stage, COL.revenue, COL.close] as ColumnDef<OppRow>[],
  search: { ...OPP_SEARCH, defaultFilters: ['open'] },
});

export const PREVISION_KANBAN = defineKanban({
  list: PREVISION_LIST,
  title: (r) => r.name,
  amount: (r) => r.expectedRevenueCentimes,
  subtitle: (r) => [contactOf(r), stageLabel(r.stageName)].filter(Boolean).join(' · '),
  activity: (r) => r.activityState,
  openPath: (r) => `${BASE}/${r.id}`,
  groupLabelKey: (g, key) => (key !== null && g === 'state' ? stateKey(key as OppState) : key !== null && g === 'source' ? ck(`source.${key}`) : null),
});

// ---- CR-10 form ----------------------------------------------------------------------------------------

export interface OppDraft {
  name: string;
  revenue: string;
  probability: string;
  customer: Option | null;
  contactName: string;
  partnerName: string;
  email: string;
  phone: string;
  city: string;
  salesperson: Option | null;
  close: string | null;
  priority: string;
  tags: string[];
  source: string;
  description: string;
}

export function oppDraft(r: Opportunity | null): OppDraft {
  return {
    name: r?.name ?? '',
    revenue: r ? moneyInput(r.expectedRevenueCentimes) : '',
    probability: r ? bpText(r.probabilityBp) : '10',
    customer: r?.customerId ? { value: r.customerId, label: r.customerName ?? '' } : null,
    contactName: r?.contactName ?? '',
    partnerName: r?.partnerName ?? '',
    email: r?.email ?? '',
    phone: r?.phone ?? '',
    city: r?.city ?? '',
    salesperson: r?.salespersonUserId ? { value: r.salespersonUserId, label: r.salespersonName ?? '' } : null,
    close: r?.expectedClose ?? null,
    priority: String(r?.priority ?? 0),
    tags: r?.tagIds ?? [],
    source: r?.source ?? '',
    description: r?.description ?? '',
  };
}

/** The fields that changed, as opportunities.update takes them (a key absent = unchanged). */
export function oppFields(d: OppDraft, r: Opportunity | null): Record<string, unknown> {
  const b = oppDraft(r);
  const f: Record<string, unknown> = {};
  if (d.name.trim() !== b.name) f.name = d.name.trim();
  if (d.revenue.trim() !== b.revenue) f.expectedRevenueCentimes = d.revenue.trim() ? parseMoney(d.revenue) : 0;
  if (d.probability.trim() !== b.probability) f.probabilityBp = parseBp(d.probability);
  if ((d.customer?.value ?? null) !== (b.customer?.value ?? null)) f.customerId = d.customer?.value ?? null;
  for (const k of ['contactName', 'partnerName', 'email', 'phone', 'city'] as const) if (d[k].trim() !== b[k]) f[k] = d[k].trim();
  if ((d.salesperson?.value ?? null) !== (b.salesperson?.value ?? null)) f.salespersonUserId = d.salesperson?.value ?? null;
  if (d.close !== b.close) f.expectedClose = d.close || null;
  if (d.priority !== b.priority) f.priority = Number(d.priority) || 0;
  if (JSON.stringify(d.tags) !== JSON.stringify(b.tags)) f.tagIds = d.tags;
  if (d.source !== b.source) f.source = d.source || null;
  if (d.description !== b.description) f.description = d.description;
  return f;
}

/** The values of the CR-10 form the op refused, by record (G10): shown under their fields until changed. */
export const OPP_REFUSED = new RefusedValues();
const refusedKey = (r: Opportunity | null) => r?.id ?? 'new';

/** The op's field -> the form's field (the draft key; same name for the plain text fields). */
const OP_TO_DRAFT: Readonly<Record<string, keyof OppDraft>> = {
  expectedRevenueCentimes: 'revenue',
  probabilityBp: 'probability',
  customerId: 'customer',
  salespersonUserId: 'salesperson',
  expectedClose: 'close',
  tagIds: 'tags',
};
const draftKeyOf = (field: string): string => OP_TO_DRAFT[field] ?? field;

export async function saveOpp(client: ApiClient, d: OppDraft, r: Opportunity | null): Promise<string> {
  const fields = oppFields(d, r);
  const key = refusedKey(r);
  try {
    let id = r?.id ?? '';
    if (!r) {
      const { name: _n, ...rest } = fields;
      const content = { name: d.name.trim(), ...rest };
      id = (await withCrmEvent('crm.form.new', (clientEventId) => client.callOp(opportunitiesCreate, { clientEventId, stageId: null, ...(content as { name: string }) }))).id;
    } else if (Object.keys(fields).length > 0) await client.callOp(opportunitiesUpdate, { opportunityId: r.id, fields });
    OPP_REFUSED.clear(key);
    return id;
  } catch (e) {
    // invalid_input: which field, by the op's own schema on what was sent (the client and the server parse the same)
    const bad = r
      ? fieldsOfRefusal(e, opportunitiesUpdate.input, { opportunityId: r.id, fields }, ['fields'])
      : fieldsOfRefusal(e, opportunitiesCreate.input, { clientEventId: NO_ID, stageId: null, ...fields, name: d.name.trim() });
    if (bad.length === 0) throw e;
    const keys = bad.map(draftKeyOf);
    OPP_REFUSED.set(key, Object.fromEntries(keys.map((k) => [k, String(d[k as keyof OppDraft] ?? '')])));
    throw new FieldRefusal(keys);
  }
}

function usePriorityOptions(): Option[] {
  const label = useLabel();
  return [0, 1, 2, 3].map((n) => ({ value: String(n), label: label(ck(`priority.${n}`)) }));
}
function useSourceOptions(): Option[] {
  const label = useLabel();
  return SOURCES.map((s) => ({ value: s, label: label(ck(`source.${s}`)) }));
}

/** The company's stages as the statusbar's steps (the server's names). */
function useStageSteps(): Step[] {
  const q = useOp(crmStagesList, {});
  return (q.data ?? []).map((s) => ({ id: s.id, labelKey: ck('groupBy.stage'), text: stageLabel(s.name) }));
}

type OF = FieldDef<OppDraft, Opportunity>;
const fa = (id: string, o: Partial<FormAction<Opportunity>> = {}): FormAction<Opportunity> => ({ id, labelKey: ck(`actions.${id}`), ...o });
const ERROR_KEYS = {
  customer_required: ck('errors.customer_required'),
  invalid_transition: ck('errors.invalid_transition'),
  already_decided: ck('errors.already_decided'),
  not_found: ck('errors.not_found'),
} as const;

/** CR-10 buttons, by state and rights (the database decides; a refusal is said in plain words). */
export function oppActions(r: Opportunity | null): FormAction<Opportunity>[] {
  if (!r) return [];
  const buttons = oppButtons(r).map((b) => {
    switch (b) {
      case 'newQuote':
        return fa('newQuote', { primary: true, dialog: NewQuoteDialog });
      case 'createCustomer':
        return fa('createCustomer', { dialog: CustomerDialog });
      case 'won':
        return fa('won', { primary: true, run: (c, rec) => c.callOp(opportunitiesMarkWon, { opportunityId: rec.id }), reloadOnDecided: true, errorKeys: ERROR_KEYS });
      case 'lost':
        return fa('lost', { dialog: LostDialog });
      case 'reopen':
        return fa('reopen', { run: (c, rec) => c.callOp(opportunitiesReopen, { opportunityId: rec.id }), reloadOn: ['invalid_transition'], errorKeys: ERROR_KEYS });
    }
  });
  // « Calculer » (Calculateur de devis, 1421): for people with calc.use, on a card that is not lost; before Gagné / Perdu
  if (!r.canManage || r.state === 'lost') return buttons;
  const at = buttons.findIndex((a) => a.id === 'won' || a.id === 'reopen');
  buttons.splice(at < 0 ? buttons.length : at, 0, fa('calc', { dialog: CalcStartDialog, needs: ['calc.use'] }));
  return buttons;
}

export function oppSmartButtons(r: Opportunity): SmartButton[] {
  if (r.quotes === null) return [];
  const newest = r.quotes[0];
  return [{ id: 'quotes', labelKey: ck('smart.quotes'), count: r.quotes.length, icon: 'sales', ...(newest ? { to: quotePath(newest.id) } : { inert: true }) }];
}

/** The "Devis" tab: every linked quote, newest first, each opening its form in Ventes. */
function QuotesPanel({ rec }: { rec: Opportunity }) {
  const label = useLabel();
  const quotes = rec.quotes ?? [];
  if (quotes.length === 0) return <p className="o-crm-muted">{label(ck('quote.none'))}</p>;
  return (
    <ul className="o-crm-quotes">
      {quotes.map((q) => (
        <li key={q.id} className="o-crm-quotes__row">
          <Link to={quotePath(q.id)}>{q.displayNumber ?? label(ck('quote.draft'))}</Link>
          {q.ordered && <span className="o-crm-chip">{label(ck('quote.ordered'))}</span>}
          <Money centimes={q.ttcCentimes} />
        </li>
      ))}
    </ul>
  );
}

const readOnlyText = (id: string, labelKey: ReturnType<typeof ck>, get: (r: Opportunity | null) => string | null): OF => ({ id, labelKey, widget: 'char', get: (_d, r) => get(r) ?? '', readOnly: () => true });
const char = (id: keyof OppDraft & string, key: string, o: Partial<OF> = {}): OF => ({
  id,
  labelKey: ck(`fields.${key}`),
  widget: 'char',
  get: (d) => d[id],
  set: (d, v) => ({ ...d, [id]: String(v ?? '') }),
  // G10: the sentence of a refused value, while the field still holds it
  hintAlways: true, // a warning or the record's data: stays written under the field (not behind the "i")
  useHint: (d, r) => (OPP_REFUSED.useRefused(refusedKey(r), id, String(d[id] ?? '')) ? fieldErrorText(id) : null),
  ...o,
});
/** The label of a form field, for the top line of a refusal. */
const fieldLabel = (field: string) => i18n.t(`fields.${field}` as 'fields.email', { ns: 'crm' });

export const OPP_FORM: FormDef<Opportunity, OppDraft> = {
  key: 'crm.opportunity.form',
  editNeeds: ['crm.manage'],
  useRecord(rid) {
    const q = useOp(opportunitiesGet, { opportunityId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'opportunity', recordId: r.id }),
  titleField: { id: 'name', labelKey: ck('fields.name'), widget: 'char', required: true, placeholderKey: ck('fields.namePlaceholder'), get: (d) => d.name, set: (d, v) => ({ ...d, name: String(v ?? '') }) },
  title: (r) => r?.name ?? null,
  toDraft: oppDraft,
  validate: (d) => {
    const e: Record<string, 'required' | 'invalidNumber' | 'invalidAmount'> = {};
    if (!d.name.trim()) e.name = 'required';
    if (d.revenue.trim() && parseMoney(d.revenue) === null) e.revenue = 'invalidAmount';
    if (Number.isNaN(parseBp(d.probability))) e.probability = 'invalidNumber';
    return e;
  },
  save: saveOpp,
  saveErrorKeys: { invalid_event: ck('errors.invalid_event'), not_found: ck('errors.not_found'), invalid_input: ck('errors.invalid_input') },
  saveErrorText: (e) => fieldRefusalText(e, fieldLabel),
  canEdit: (r) => r === null || r.canManage,
  status: (r) => r?.stageId ?? '',
  steps: [],
  useSteps: () => useStageSteps(),
  stepTo: (r) => (r.canManage && r.state !== 'lost' ? (client, stageId) => client.callOp(opportunitiesSetStage, { opportunityId: r.id, stageId, afterId: null }) : null),
  extraSteps: [],
  ribbon: (r) => (r.state === 'won' ? { labelKey: ck('ribbon.won'), tone: 'success' } : null),
  banner: (r) =>
    r.state === 'lost'
      ? { tone: 'danger', labelKey: ck('banner.lost'), text: r.lostReasonName ? i18n.t('banner.lostReason', { ns: 'crm', reason: lostReasonLabel(r.lostReasonName) }) : undefined }
      : orderedHint(r)
        ? { tone: 'warning', labelKey: ck('banner.ordered') }
        : r.archived
          ? { tone: 'info', labelKey: ck('banner.archived') }
          : null,
  smartButtons: oppSmartButtons,
  actions: (r) => oppActions(r),
  gear: (r) => (r && r.canManage ? [r.archived ? fa('unarchive', { run: (c, rec) => c.callOp(opportunitiesArchive, { opportunityId: rec.id, archived: false }) }) : fa('archive', { run: (c, rec) => c.callOp(opportunitiesArchive, { opportunityId: rec.id, archived: true }) })] : []),
  left: [
    char('revenue', 'revenue', { suffix: () => i18n.t('fields.dh', { ns: 'crm' }) }),
    char('probability', 'probability', { suffix: () => i18n.t('fields.percent', { ns: 'crm' }) }),
    {
      id: 'customer',
      labelKey: ck('fields.customer'),
      widget: 'many2one',
      source: customerSource,
      get: (d) => d.customer,
      set: (d, v) => ({ ...d, customer: (v as Option | null) ?? null }),
      needs: ['partners.view'],
      hidden: (r) => r !== null && !r.canLinkCustomer,
    } satisfies OF,
    char('contactName', 'contactName'),
    char('partnerName', 'partnerName'),
    char('email', 'email'),
    char('phone', 'phone'),
    char('city', 'city'),
  ],
  right: [
    { id: 'salesperson', labelKey: ck('fields.salesperson'), widget: 'many2one', source: memberSource, get: (d) => d.salesperson, set: (d, v) => ({ ...d, salesperson: (v as Option | null) ?? null }) } satisfies OF,
    { id: 'close', labelKey: ck('fields.close'), widget: 'date', get: (d) => d.close, set: (d, v) => ({ ...d, close: (v as string | null) || null }) } satisfies OF,
    { id: 'priority', labelKey: ck('fields.priority'), widget: 'selection', useOptions: usePriorityOptions, get: (d) => d.priority, set: (d, v) => ({ ...d, priority: String(v ?? '0') }) } satisfies OF,
    { id: 'tags', labelKey: ck('fields.tags'), widget: 'tags', useOptions: useTagOptions, get: (d) => d.tags, set: (d, v) => ({ ...d, tags: v as string[] }) } satisfies OF,
  ],
  tabs: [
    {
      id: 'notes',
      labelKey: ck('tabs.notes'),
      left: [{ id: 'description', labelKey: ck('fields.description'), widget: 'text', get: (d) => d.description, set: (d, v) => ({ ...d, description: String(v ?? '') }), placeholderKey: ck('fields.descriptionPlaceholder') } satisfies OF],
    },
    {
      id: 'extra',
      labelKey: ck('tabs.extra'),
      left: [
        { id: 'source', labelKey: ck('fields.source'), widget: 'selection', useOptions: useSourceOptions, get: (d) => d.source, set: (d, v) => ({ ...d, source: String(v ?? '') }) } satisfies OF,
        readOnlyText('createdBy', ck('fields.createdBy'), (r) => r?.createdByName ?? null),
      ],
      right: [readOnlyText('lostReason', ck('fields.lostReason'), (r) => (r?.lostReasonName ? lostReasonLabel(r.lostReasonName) : null)), readOnlyText('lostNote', ck('fields.lostNote'), (r) => r?.lostNote ?? null)],
    },
    { id: 'devis', labelKey: ck('smart.quotes'), panel: QuotesPanel, needs: ['sales.view'], when: (r) => r !== null && r.quotes !== null },
    { id: 'calculs', labelKey: ck('tabs.calcs'), panel: CalcPanel, needs: ['calc.use'], when: (r) => r !== null },
  ],
};

// ---- dialogs ---------------------------------------------------------------------------------------------

/** Runs one write of a dialog: busy guard, the refusal kept for the dialog, everything read again after. */
function useWrite(doneKey: ReturnType<typeof ck> = ck('done')) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const label = useLabel();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  async function run<T>(write: () => Promise<T>, onDone: (out: T) => void) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const out = await write();
      await queryClient.invalidateQueries();
      toast.success(label(doneKey));
      onDone(out);
    } catch (e) {
      setError(e);
      await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

/** Perdu: an active reason is required (the dialog says so before sending), and a note. */
export function LostDialog({ rec, onClose }: { rec: Opportunity; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const reasons = useOp(crmLostReasonsList, {});
  const active = (reasons.data ?? []).filter((r) => r.active);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const submit = () => {
    if (!reason) {
      setMissing(true);
      return;
    }
    void w.run(() => client.callOp(opportunitiesMarkLost, { opportunityId: rec.id, lostReasonId: reason, note: note.trim() }), onClose);
  };
  return (
    <Dialog
      title={label(ck('lost.title'))}
      onClose={onClose}
      buttons={[
        { label: label(ck('lost.submit')), destructive: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('lost.reason')}>
        {(id) => (
          <select id={id} className="o-field__input" value={reason} aria-invalid={missing || undefined} onChange={(e) => (setReason(e.target.value), setMissing(false))}>
            <option value="" />
            {active.map((r) => (
              <option key={r.id} value={r.id}>
                {lostReasonLabel(r.name)}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={ck('lost.note')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" placeholder={label(ck('lost.notePlaceholder'))} value={note} onChange={(e) => setNote(e.target.value)} />}</Row>
      {reasons.isSuccess && active.length === 0 && <p className="o-crm-muted">{label(ck('lost.noReason'))}</p>}
      {missing && (
        <p className="o-field__error" role="alert">
          {label(ck('lost.needReason'))}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

/** Nouveau devis: the draft quote is made at once (one event per card), then the quote form opens in Ventes. */
export function NewQuoteDialog({ rec, onClose }: { rec: Opportunity; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const navigate = useNavigate();
  const w = useWrite();
  const started = useRef(false);
  const go = () => void w.run(() => withCrmEvent(`crm.quote:${rec.id}`, (clientEventId) => client.callOp(opportunitiesCreateQuote, { clientEventId, opportunityId: rec.id })), (out) => (onClose(), void navigate(quotePath(out.id))));
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    go();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Dialog
      title={label(ck('actions.newQuote'))}
      onClose={onClose}
      buttons={[...(w.error !== null ? [{ label: label(ck('actions.newQuote')), primary: true, onClick: go, disabled: w.busy }] : []), { label: label('views:dialog.cancel'), onClick: onClose }]}
    >
      {w.error === null ? <p className="o-crm-muted">{label(ck('redirect'))}</p> : <Refusal error={w.error} />}
    </Dialog>
  );
}

/**
 * Créer le client (no customer on the card): customers.create (its Checker check, as in Ventes) and the link on the
 * card (opportunities.update customerId); then back on the card, the customer linked, a toast (G12, Ali 2026-11-30:
 * no quote is made here; "Nouveau devis" is the next button). The phone follows the contract's partner rule.
 */
export function CustomerDialog({ rec, onClose }: { rec: Opportunity; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const granted = usePermissions();
  const w = useWrite(ck('customer.linked'));
  const [name, setName] = useState(rec.partnerName || rec.contactName || rec.name);
  const [phone, setPhone] = useState(rec.phone);
  const [city, setCity] = useState(rec.city);
  const [isCompany, setIsCompany] = useState(rec.partnerName !== '');
  const [missing, setMissing] = useState(false);
  const [badPhone, setBadPhone] = useState(false);
  const phoneError = useId();
  // the customer made by an earlier try (a failure after it must not make a second one)
  const made = useRef<string | null>(null);
  // customers.create needs partners.edit: without it the dialog says so (the server would refuse)
  const canCreate = grants(granted, ['partners.edit']);
  const submit = () => {
    if (!canCreate) return;
    const noName = !name.trim();
    const wrongPhone = partnerPhoneProblem(phone) !== null;
    setMissing(noName);
    setBadPhone(wrongPhone);
    if (noName || wrongPhone) return;
    void w.run(async () => {
      if (!made.current) made.current = (await client.callOp(customersCreate, { name: name.trim(), legal: { phone: phone.trim() || null, city: city.trim() || null, isCompany } })).id;
      await client.callOp(opportunitiesUpdate, { opportunityId: rec.id, fields: { customerId: made.current } });
    }, onClose);
  };
  return (
    <Dialog
      title={label(ck('customer.title'))}
      onClose={onClose}
      buttons={[
        { label: label(ck('customer.submit')), primary: true, onClick: submit, disabled: w.busy || !canCreate },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-crm-muted">{label(ck(canCreate ? 'customer.body' : 'customer.noRight'))}</p>
      <Row labelKey={ck('customer.name')}>{(id) => <input id={id} className="o-field__input" value={name} aria-invalid={missing || undefined} onChange={(e) => (setName(e.target.value), setMissing(false))} />}</Row>
      <Row labelKey={ck('customer.phone')}>
        {(id) => (
          <>
            <input id={id} type="tel" dir="ltr" className="o-field__input" value={phone} aria-invalid={badPhone || undefined} aria-describedby={badPhone ? phoneError : undefined} onChange={(e) => (setPhone(e.target.value), setBadPhone(false))} />
            {badPhone && (
              <p id={phoneError} className="o-field__error" role="alert">
                {label(ck('fieldErrors.phone'))}
              </p>
            )}
          </>
        )}
      </Row>
      <Row labelKey={ck('customer.city')}>{(id) => <input id={id} className="o-field__input" value={city} onChange={(e) => setCity(e.target.value)} />}</Row>
      <Row labelKey={ck('customer.isCompany')}>{(id) => <input id={id} type="checkbox" className="o-check" checked={isCompany} onChange={(e) => setIsCompany(e.target.checked)} />}</Row>
      {missing && (
        <p className="o-field__error" role="alert">
          {label('views:form.required')}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}
