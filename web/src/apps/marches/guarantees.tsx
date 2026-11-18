// Marchés › Cautions (M-MP-40; Verdict MP1 W10b). "Argent bloqué en banque" on top of the list and the board (the
// server's tenders.aggregate: active + to release + release asked, and what is still to set up; the web adds nothing).
// List and board (cards by the list op) from guarantees.list; the form (guarantees.get / save): bank, reference,
// amount, dates while "à constituer" or "active"; "Activer" once the bank's paper came in; "Demander la vérification"
// on an active caution (F4: the Checker approves it at its current revision before the bid can be filed; any change
// of amount, bank or reference is a new revision and asks again); mainlevée, libérée, saisie. Rights are the server's
// (canManage); a refusal is said in plain words.
import { guaranteesGet, guaranteesList, guaranteesMarkCalled, guaranteesMarkReleased, guaranteesRequestCheck, guaranteesRequestRelease, guaranteesSave, tendersAggregate, type OpInput } from '@erp/contract';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import type { FieldDef, FormAction, FormDef, Option } from '../../views/form/types';
import { moneyInput, parseMoney } from '../../views/form/parse';
import { defineKanban } from '../../views/kanban/types';
import { defineList, type BadgeTone, type ColumnDef, type RowOf } from '../../views/list/types';
import { ErrorState } from '../../views/states/states';
import { guaranteeButtons, guaranteeFields, type Guarantee, type GuaranteeDraft } from './logic';
import { mk, mt } from './ui';

type GRow = RowOf<typeof guaranteesList>;
const NO_ID = '00000000-0000-4000-8000-000000000000';
export const G_BASE = '/a/marches/cautions';
const STATUS_TONE: Record<GRow['status'], BadgeTone> = { a_constituer: 'warning', active: 'info', a_liberer: 'primary', mainlevee_demandee: 'primary', liberee: 'success', saisie: 'danger' };
const FORMS = ['caution_bancaire', 'depot', 'retenue_sur_acomptes'] as const;

/** "Argent bloqué en banque" (tenders.aggregate): the figure is the server's. */
export function BlockedMoney() {
  const label = useLabel();
  const q = useOp(tendersAggregate, {});
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return null;
  const a = q.data;
  return (
    <section className="o-mp-blocked" aria-label={label(mk('blocked.title'))}>
      <div className="o-mp-blocked__main">
        <span className="o-mp-blocked__label">{label(mk('blocked.title'))}</span>
        <span className="o-mp-blocked__amount" data-testid="blocked-amount">
          <Money centimes={a.blockedCentimes} />
        </span>
        <span className="o-mp-muted">{mt('blocked.count', { count: a.blockedCount })}</span>
      </div>
      {a.toSetUpCentimes > 0 && (
        <div className="o-mp-blocked__side">
          <span className="o-mp-blocked__label">{label(mk('blocked.toSetUp'))}</span>
          <Money centimes={a.toSetUpCentimes} />
        </div>
      )}
    </section>
  );
}

const statusBadge = (r: GRow) => ({ tone: STATUS_TONE[r.status], s: 'info' as const, labelKey: mk(`guaranteeStatus.${r.status}`) });

export const GUARANTEES_LIST = defineList({
  op: guaranteesList,
  key: 'marches.guarantees',
  rowId: (r: GRow) => r.id,
  columns: [
    { id: 'tender', labelKey: mk('guarantees.tender'), widget: 'text', value: (r: GRow) => r.tenderReference, strong: true, width: 140 },
    { id: 'buyer', labelKey: mk('columns.buyer'), widget: 'text', value: (r: GRow) => r.buyerName, grow: true },
    { id: 'lot', labelKey: mk('papers.lot'), widget: 'text', value: (r: GRow) => (r.lotNo === null ? '' : String(r.lotNo)), width: 60 },
    { id: 'kind', labelKey: mk('guarantees.kind'), widget: 'text', value: (r: GRow) => mt(`guaranteeKind.${r.kind}`), width: 110 },
    { id: 'bank', labelKey: mk('guarantees.bank'), widget: 'text', value: (r: GRow) => r.bank, width: 150 },
    { id: 'reference', labelKey: mk('guarantees.reference'), widget: 'text', value: (r: GRow) => r.reference, width: 140, optional: 'show' },
    { id: 'release', labelKey: mk('guarantees.expectedReleaseOn'), widget: 'date', value: (r: GRow) => r.expectedReleaseOn, sort: 'release', width: 130, optional: 'show' },
    { id: 'amount', labelKey: mk('guarantees.amount'), widget: 'money', value: (r: GRow) => r.amountCentimes, sort: 'amount', width: 140 },
    { id: 'status', labelKey: mk('guarantees.status'), widget: 'badge', value: (r: GRow) => r.status, badge: statusBadge, width: 150 },
  ] as ColumnDef<GRow>[],
  search: {
    filters: [
      { id: 'to_set_up', labelKey: mk('guaranteeStatus.a_constituer'), group: 1 },
      { id: 'active', labelKey: mk('guaranteeStatus.active'), group: 1 },
      { id: 'to_release', labelKey: mk('guaranteeStatus.a_liberer'), group: 1 },
      { id: 'released', labelKey: mk('guaranteeStatus.liberee'), group: 1 },
      { id: 'called', labelKey: mk('guaranteeStatus.saisie'), group: 1 },
    ],
    groupBys: [
      { id: 'status', labelKey: mk('guarantees.status') },
      { id: 'bank', labelKey: mk('guarantees.bank') },
      { id: 'kind', labelKey: mk('guarantees.kind') },
    ],
    searchFields: [
      { id: 'tender', labelKey: mk('guarantees.tender') },
      { id: 'bank', labelKey: mk('guarantees.bank') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['created', 'amount', 'release'],
  defaultSort: { field: 'created', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  // the provisoire is prepared with its tender (tenders.create / lots): nothing to create here
  noCreate: true,
  banner: BlockedMoney,
});

export const GUARANTEES_KANBAN = defineKanban({
  list: GUARANTEES_LIST,
  title: (r) => r.tenderReference ?? mt(`guaranteeKind.${r.kind}`),
  amount: (r) => r.amountCentimes,
  subtitle: (r) => [r.buyerName, r.bank].filter(Boolean).join(' · '),
  badge: statusBadge,
  groupLabelKey: (groupBy, key) => (groupBy === 'status' && key ? mk(`guaranteeStatus.${key}`) : null),
});

// ---- form ----------------------------------------------------------------------------------------------

function useFormOptions(): Option[] {
  const label = useLabel();
  return FORMS.map((x) => ({ value: x, label: label(mk(`guaranteeForm.${x}`)) }));
}

type GF = FieldDef<GuaranteeDraft, Guarantee>;
const editable = (r: Guarantee | null) => r !== null && r.canManage && (r.status === 'a_constituer' || r.status === 'active');
const ro = (r: Guarantee | null) => !editable(r);
const char = (id: 'bank' | 'reference' | 'amount' | 'amountReason', labelKey: string, o: Partial<GF> = {}): GF => ({ id, labelKey: mk(labelKey), widget: 'char', get: (d) => d[id], set: (d, v) => ({ ...d, [id]: String(v ?? '') }), readOnly: ro, ...o });
const date = (id: 'issuedOn' | 'expectedReleaseOn', labelKey: string): GF => ({ id, labelKey: mk(labelKey), widget: 'date', get: (d) => d[id], set: (d, v) => ({ ...d, [id]: (v as string | null) ?? null }), readOnly: ro });
const shown = (labelKey: string, value: (r: Guarantee) => string | null): GF => ({ id: labelKey, labelKey: mk(labelKey), widget: 'char', get: (_d, r) => (r ? value(r) : null), readOnly: () => true });
const ga = (id: string, o: Partial<FormAction<Guarantee>> = {}): FormAction<Guarantee> => ({ id, labelKey: mk(`gActions.${id}`), ...o });

export function guaranteeActions(r: Guarantee | null): FormAction<Guarantee>[] {
  if (!r) return [];
  const which = guaranteeButtons(r);
  const out: FormAction<Guarantee>[] = [];
  if (which.includes('activate'))
    out.push(
      ga('activate', {
        primary: true,
        confirm: { titleKey: mk('gActivate.title'), bodyKey: mk('gActivate.body') },
        run: (c, rec) => c.callOp(guaranteesSave, { guaranteeId: rec.id, fields: { status: 'active' } }),
        errorKeys: { invalid_event: mk('errors.activate_missing'), invalid_amount: mk('errors.invalid_amount_caution') },
      }),
    );
  if (which.includes('requestCheck'))
    out.push(ga('requestCheck', { primary: true, run: (c, rec) => c.callOp(guaranteesRequestCheck, { guaranteeId: rec.id }), doneKey: mk('check.asked'), reloadOnDecided: true }));
  if (which.includes('requestRelease')) out.push(ga('requestRelease', { confirm: { titleKey: mk('gRelease.title'), bodyKey: mk('gRelease.body') }, run: (c, rec) => c.callOp(guaranteesRequestRelease, { guaranteeId: rec.id, on: null }), reloadOn: ['invalid_transition'] }));
  if (which.includes('released')) out.push(ga('released', { confirm: { titleKey: mk('gReleased.title'), bodyKey: mk('gReleased.body') }, run: (c, rec) => c.callOp(guaranteesMarkReleased, { guaranteeId: rec.id, on: null }), reloadOn: ['invalid_transition'] }));
  if (which.includes('called')) out.push(ga('called', { confirm: { titleKey: mk('gCalled.title'), bodyKey: mk('gCalled.body') }, run: (c, rec) => c.callOp(guaranteesMarkCalled, { guaranteeId: rec.id, on: null, note: null }), reloadOn: ['invalid_transition'] }));
  return out;
}

export function guaranteeDraft(r: Guarantee | null): GuaranteeDraft {
  return {
    form: r?.form ?? 'caution_bancaire',
    bank: r?.bank ?? '',
    reference: r?.reference ?? '',
    amount: r ? moneyInput(r.amountCentimes) : '',
    amountReason: r?.amountReason ?? '',
    issuedOn: r?.issuedOn ?? null,
    expectedReleaseOn: r?.expectedReleaseOn ?? null,
  };
}

export const GUARANTEE_FORM: FormDef<Guarantee, GuaranteeDraft> = {
  key: 'marches.guarantee.form',
  editNeeds: ['tenders.manage'],
  useRecord(rid) {
    const q = useOp(guaranteesGet, { guaranteeId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'guarantee', recordId: r.id }),
  titleLabelKey: mk('guarantees.title'),
  title: (r) => (r ? [r.tenderReference, r.lotNo !== null ? mt('guarantees.lotNo', { no: r.lotNo }) : null].filter(Boolean).join(' · ') || mt(`guaranteeKind.${r.kind}`) : null),
  toDraft: guaranteeDraft,
  validate: (d) => {
    const e: Record<string, 'required' | 'invalidAmount'> = {};
    if (!d.amount.trim()) e.amount = 'required';
    else if (parseMoney(d.amount) === null || parseMoney(d.amount) === 0) e.amount = 'invalidAmount';
    return e;
  },
  async save(client, d, r) {
    if (!r) throw new Error('a provisoire is prepared with its tender');
    const fields = guaranteeFields(d, r);
    if (Object.keys(fields).length > 0) await client.callOp(guaranteesSave, { guaranteeId: r.id, fields: fields as OpInput<typeof guaranteesSave>['fields'] });
    return r.id;
  },
  saveErrorKeys: { invalid_amount: mk('errors.invalid_amount_caution'), invalid_event: mk('errors.activate_missing'), already_decided: mk('errors.guarantee_decided') },
  canEdit: editable,
  status: (r) => r?.status ?? 'a_constituer',
  steps: (['a_constituer', 'active', 'a_liberer', 'mainlevee_demandee', 'liberee'] as const).map((s) => ({ id: s, labelKey: mk(`guaranteeStatus.${s}`) })),
  extraSteps: [{ id: 'saisie', labelKey: mk('guaranteeStatus.saisie') }],
  banner: (r) => {
    if (r.status !== 'active') return null;
    if (r.checkState === 'approved') return { tone: 'success', labelKey: mk('gBanner.approved') };
    if (r.checkState === 'waiting') return { tone: 'info', labelKey: mk('gBanner.waiting') };
    if (r.checkState === 'rejected') return { tone: 'danger', labelKey: mk('gBanner.rejected') };
    return { tone: 'warning', labelKey: mk('gBanner.none') };
  },
  smartButtons: (r) => (r.tenderId ? [{ id: 'tender', labelKey: mk('guarantees.tender'), count: null, icon: 'document', to: `/a/marches/appels-offres/${r.tenderId}` }] : []),
  actions: (r) => guaranteeActions(r),
  left: [
    shown('guarantees.tender', (r) => [r.tenderReference, r.buyerName].filter(Boolean).join(' — ') || null),
    shown('guarantees.kind', (r) => mt(`guaranteeKind.${r.kind}`)),
    { id: 'form', labelKey: mk('guarantees.form'), widget: 'selection', useOptions: useFormOptions, get: (d) => d.form, set: (d, v) => ({ ...d, form: String(v ?? 'caution_bancaire') }), readOnly: ro } satisfies GF,
    char('bank', 'guarantees.bank'),
    char('reference', 'guarantees.reference'),
  ],
  right: [
    char('amount', 'guarantees.amount', { required: true, suffix: () => mt('fields.dh') }),
    shown('guarantees.rule', (r) => (r.ruleCentimes === null ? null : `${moneyInput(r.ruleCentimes)} ${mt('fields.dh')}`)),
    char('amountReason', 'guarantees.amountReason', { widget: 'text' }),
    date('issuedOn', 'guarantees.issuedOn'),
    date('expectedReleaseOn', 'guarantees.expectedReleaseOn'),
  ],
  tabs: [],
};
