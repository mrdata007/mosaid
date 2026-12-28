// Marchés › Décomptes (MP3, spec 2026-11-19 "Web"): the list, M-MP-31 décompte form and M-MP-30 attachement form.
// The décompte form puts our figures beside the buyer's (Nous / Maître d'ouvrage, "Client" on a private contract,
// "Situation n°" instead of "Décompte n°"): the lines with the server's gap mark, the totals cumulative and for the
// period, the retenue and the penalty with "plafond atteint" — every figure is app.decompte_compute's, the web adds
// nothing up. Buttons follow the status: Proposer, Saisir les chiffres approuvés (the buyer's quantities, amounts and
// the net printed on the buyer's paper in one decomptes.record_approved; the server compares the net) (the buyer's
// paper, compared by the server), Demander la vérification, Créer la facture (decomptes.create_invoice; no PIN
// since the 2026-12-04 PIN reduction: it makes a DRAFT invoice; the same clientEventId kept for a retry as comptabilité
// money.tsx does). The attachement form takes the quantities of the period, line by line.
import { attachementsAccept, attachementsFile, attachementsGet, attachementsSave, contractsGet, decomptesCreateInvoice, decomptesGet, decomptesList, decomptesPropose, decomptesRecordApproved, decomptesRequestCheck, decomptesSave, paymentClocksSave } from '@erp/contract';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import type { Status } from '../../mosaid/Shape';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import type { FieldDef, FormAction, FormDef } from '../../views/form/types';
import { dateText, moneyInput, parseDateText, parseMoney } from '../../views/form/parse';
import { defineList, type BadgeTone, type ColumnDef, type RowOf } from '../../views/list/types';
import { InfoHint } from '../../views/info/InfoHint';
import { Loading } from '../../views/states/states';
import { parseSignedMoney, NewDecompteDialog, A_BASE } from './contract-panels';
import { C_BASE } from './contracts';
import { ATTACHEMENT_STEPS, attachementButtons, DECOMPTE_STEPS, decompteButtons, decompteNoKey, parseDays, parseLineQty, partyKey, qtyCum, qtyText, type Attachement, type Decompte } from './contract-logic';
import { CONTENT_EVENT_MS, contentKey, withTenderEvent } from './events';
import { mk, mt, Refusal, Row, useWrite } from './ui';
import { CONTRACT_WINDOWS } from './refusals';

type DRow = RowOf<typeof decomptesList>;
const NO_ID = '00000000-0000-4000-8000-000000000000';
const STATUS_TONE: Record<Decompte['status'], BadgeTone> = { brouillon: 'neutral', propose: 'info', approuve: 'primary', facture: 'success' };
const STATUS_SHAPE: Record<Decompte['status'], Status> = { brouillon: 'draft', propose: 'warn', approuve: 'ok', facture: 'ok' };
const decStatusKey = (s: string) => mk(`decompteStatus.${s}`);

// ---- list --------------------------------------------------------------------------------------------------

/** ?contract=<id> (the contract's smart button) narrows the list to one contract. */
function useContractFilter(): Record<string, unknown> {
  const [params] = useSearchParams();
  return { contractId: params.get('contract') };
}

export const DECOMPTES_LIST = defineList({
  op: decomptesList,
  key: 'marches.decomptes',
  phoneOrder: ['number', 'period', 'contract', 'netPeriod', 'netCum', 'buyerNet', 'status'],
  rowId: (r: DRow) => r.id,
  columns: [
    { id: 'contract', labelKey: mk('pay.contract'), widget: 'text', value: (r: DRow) => r.contractNumber, strong: true, width: 120 },
    { id: 'number', labelKey: mk('dec.number'), widget: 'text', value: (r: DRow) => mt(decompteNoKey(r.clientKind), { no: r.number }), sort: 'number', width: 140 },
    { id: 'kind', labelKey: mk('dec.kind'), widget: 'text', value: (r: DRow) => mt(`decompteKind.${r.kind}`), width: 140, optional: 'show' },
    { id: 'period', labelKey: mk('dec.periodTo'), widget: 'date', value: (r: DRow) => r.periodTo, sort: 'period', width: 120 },
    { id: 'netCum', labelKey: mk('dec.netCum'), widget: 'money', value: (r: DRow) => r.netCumCentimes, width: 150 },
    { id: 'netPeriod', labelKey: mk('dec.netPeriod'), widget: 'money', value: (r: DRow) => r.netPeriodCentimes, width: 150, grow: true },
    { id: 'buyerNet', labelKey: mk('dec.buyerNet'), widget: 'money', value: (r: DRow) => r.buyerNetCumCentimes, width: 150, optional: 'show' },
    { id: 'check', labelKey: mk('dec.check'), widget: 'text', value: (r: DRow) => mt(`checkState.${r.checkState}`), width: 160, optional: 'hide' },
    { id: 'status', labelKey: mk('dec.status'), widget: 'badge', value: (r: DRow) => r.status, badge: (r: DRow) => ({ tone: STATUS_TONE[r.status], s: STATUS_SHAPE[r.status], labelKey: decStatusKey(r.status) }), width: 120 },
  ] as ColumnDef<DRow>[],
  search: {
    filters: [
      ...DECOMPTE_STEPS.map((s) => ({ id: s, labelKey: mk(`filterSets.decompte.${s}`), group: 1 })),
      { id: 'public', labelKey: mk('filterSets.client.public'), group: 2 },
      { id: 'private', labelKey: mk('filterSets.client.private'), group: 2 },
    ],
    groupBys: [
      { id: 'status', labelKey: mk('dec.status') },
      { id: 'contract', labelKey: mk('pay.contract') },
    ],
    searchFields: [{ id: 'contract', labelKey: mk('pay.contract') }],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['period', 'number', 'created'],
  defaultSort: { field: 'period', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  // a décompte is made from its contract ("Nouveau décompte")
  noCreate: true,
  useInput: useContractFilter,
});

// ---- M-MP-31 the comparison --------------------------------------------------------------------------------

const TOTAL_ROWS = [
  ['worksHt', 'totals.worksHt'],
  ['revisionHt', 'totals.revisionHt'],
  ['ht', 'totals.ht'],
  ['vat', 'totals.vat'],
  ['ttc', 'totals.ttc'],
  ['retenue', 'totals.retenue'],
  ['penalty', 'totals.penalty'],
  ['advance', 'totals.advance'],
  ['withholding', 'totals.withholding'],
  ['other', 'totals.other'],
  ['net', 'totals.net'],
] as const;

/** The lines (ours beside the buyer's, gap rows marked), ours editable while brouillon; then the server's totals. */
export function DecomptePanel({ rec }: { rec: Decompte }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const party = mt(partyKey(rec.clientKind));
  const editing = rec.status === 'brouillon' && rec.canEdit;
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(rec.lines.map((l) => [l.priceLineId, qtyText(l.qtyCumOurs)])));
  const [days, setDays] = useState(String(rec.penaltyDaysOurs));
  const [bad, setBad] = useState<string[]>([]);
  const setQ = (lid: string, v: string) => (setQty((x) => ({ ...x, [lid]: v })), setBad([]));
  const save = () => {
    const errors: string[] = [];
    const lines = rec.lines.map((l) => {
      const o = parseLineQty(qty[l.priceLineId] ?? '');
      if (o === 'invalid' || o === null) errors.push(`${l.priceLineId}:ours`);
      return { priceLineId: l.priceLineId, qtyCumOurs: typeof o === 'number' ? o : 0 };
    });
    const pd = parseDays(days, 3650);
    if (pd === null || pd === 'invalid') errors.push('days');
    setBad(errors);
    if (errors.length > 0) return;
    void w.run(() => client.callOp(decomptesSave, { decompteId: rec.id, fields: pd === rec.penaltyDaysOurs ? {} : { penaltyDaysOurs: pd as number }, lines }), () => undefined, mk('saved'));
  };
  const b = rec.buyer;
  return (
    <div className="o-mp-tab o-mp-dec">
      {editing && <p className="o-mp-muted">{mt('decompte.editHelp', { party })}</p>}
      <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('decompte.linesTitle'))}>
        <table className="o-mp-table o-mp-dec__lines" aria-label={label(mk('decompte.linesTitle'))}>
          <thead>
            <tr className="o-mp-dec__sides">
              <th colSpan={4} />
              <th colSpan={2} className="o-mp-dec__side" data-side="ours">
                {label(mk('decompte.ours'))}
              </th>
              <th colSpan={2} className="o-mp-dec__side" data-side="buyer">
                {party}
              </th>
              <th />
            </tr>
            <tr>
              <th>{label(mk('lines.priceNo'))}</th>
              <th>{label(mk('lines.designation'))}</th>
              <th>{label(mk('lines.unit'))}</th>
              <th className="o-mp-num">{label(mk('lines.unitPrice'))}</th>
              <th className="o-mp-num">{label(mk('decompte.qtyCum'))}</th>
              <th className="o-mp-num">{label(mk('lines.totalHt'))}</th>
              <th className="o-mp-num">{label(mk('decompte.qtyCum'))}</th>
              <th className="o-mp-num">{label(mk('lines.totalHt'))}</th>
              <th className="o-mp-end" />
            </tr>
          </thead>
          <tbody>
            {rec.lines.map((l) => (
              <tr key={l.priceLineId} data-gap={l.gap || undefined} className={l.gap ? 'o-mp-dec__gap' : undefined}>
                <td dir="ltr">{l.priceNo ?? ''}</td>
                <td>{l.designation}</td>
                <td>{l.unit ?? ''}</td>
                <td className="o-mp-num">
                  <Money centimes={l.unitPriceCentimes} />
                </td>
                <td className="o-mp-num" dir="ltr">
                  {editing ? (
                    <input className="o-field__input o-mp-qty" inputMode="decimal" aria-label={mt('decompte.qtyOursOf', { line: l.designation })} aria-invalid={bad.includes(`${l.priceLineId}:ours`) || undefined} value={qty[l.priceLineId] ?? ''} onChange={(e) => setQ(l.priceLineId, e.target.value)} />
                  ) : (
                    qtyText(l.qtyCumOurs)
                  )}
                </td>
                <td className="o-mp-num">
                  <Money centimes={l.htOurs} />
                </td>
                <td className="o-mp-num" dir="ltr">
                  {qtyText(l.qtyCumBuyer)}
                </td>
                <td className="o-mp-num">{l.htBuyer !== null && <Money centimes={l.htBuyer} />}</td>
                <td className="o-mp-end">
                  {l.gap && (
                    <span className="o-mp-chip" data-tone="orange">
                      {label(mk('decompte.gap'))}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <div className="o-mp-dec__edit">
          <Row labelKey={mk('decompte.penaltyDays')} info={label(mk('decompte.penaltyDaysHint'))}>
            {(id) => <input id={id} className="o-field__input o-mp-qty" inputMode="numeric" aria-invalid={bad.includes('days') || undefined} value={days} onChange={(e) => (setDays(e.target.value), setBad([]))} />}
          </Row>
          {bad.length > 0 && (
            <p className="o-field__error" role="alert">
              {label(mk('decompte.badQty'))}
            </p>
          )}
          <button type="button" className="o-btn o-btn--primary" disabled={w.busy} onClick={save}>
            {label(mk('decompte.saveQty'))}
          </button>
          <Refusal error={w.error} keys={CONTRACT_WINDOWS.decompte} />
        </div>
      )}
      {rec.adjustments.some((a) => a.basis === 'manual') && (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('decompte.adjustments'))}>
          <table className="o-mp-table" aria-label={label(mk('decompte.adjustments'))}>
            <thead>
              <tr>
                <th>{label(mk('decompte.adjustment'))}</th>
                <th className="o-mp-num">{label(mk('decompte.ours'))}</th>
                <th className="o-mp-num">{party}</th>
                <th className="o-mp-end" />
              </tr>
            </thead>
            <tbody>
              {rec.adjustments
                .filter((a) => a.basis === 'manual')
                .map((a, i) => (
                  <tr key={a.id ?? i} data-gap={a.gap || undefined} className={a.gap ? 'o-mp-dec__gap' : undefined}>
                    <td>
                      {mt('decompte.adjustmentText', { label: a.label, code: mt(`adjustment.${a.code}`), sign: a.sign > 0 ? '+' : '−' })}
                    </td>
                    <td className="o-mp-num">
                      <Money centimes={a.amountCumOurs} />
                    </td>
                    <td className="o-mp-num">{a.amountCumBuyer !== null && <Money centimes={a.amountCumBuyer} />}</td>
                    <td className="o-mp-end">
                      {a.gap && (
                        <span className="o-mp-chip" data-tone="orange">
                          {label(mk('decompte.gap'))}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('decompte.totalsTitle'))}>
        <table className="o-mp-table o-mp-dec__totals" aria-label={label(mk('decompte.totalsTitle'))}>
          <thead>
            <tr className="o-mp-dec__sides">
              <th />
              <th colSpan={2} className="o-mp-dec__side" data-side="ours">
                {label(mk('decompte.ours'))}
              </th>
              <th colSpan={2} className="o-mp-dec__side" data-side="buyer">
                {party}
              </th>
            </tr>
            <tr>
              <th />
              <th className="o-mp-num">{label(mk('decompte.cumulative'))}</th>
              <th className="o-mp-num">{label(mk('decompte.period'))}</th>
              <th className="o-mp-num">{label(mk('decompte.cumulative'))}</th>
              <th className="o-mp-num">{label(mk('decompte.period'))}</th>
            </tr>
          </thead>
          <tbody>
            {TOTAL_ROWS.filter(([k]) => !(k === 'revisionHt' || k === 'advance' || k === 'withholding' || k === 'other') || rec.ours.cumulative[k] !== 0 || (b !== null && b.cumulative[k] !== 0)).map(([k, key]) => (
              <tr key={k} className={k === 'net' ? 'o-mp-foot o-mp-foot--total' : k === 'ttc' || k === 'ht' ? 'o-mp-foot' : undefined}>
                <th scope="row">
                  {label(mk(key))}
                  {k === 'retenue' && rec.retenueCapReached && (
                    <span className="o-mp-chip" data-tone="orange">
                      {label(mk('decompte.capReached'))}
                    </span>
                  )}
                  {k === 'penalty' && rec.penaltyCapReached && (
                    <span className="o-mp-chip" data-tone="orange">
                      {label(mk('decompte.capReached'))}
                    </span>
                  )}
                </th>
                <td className="o-mp-num">
                  <Money centimes={rec.ours.cumulative[k]} />
                </td>
                <td className="o-mp-num">
                  <Money centimes={rec.ours.period[k]} />
                </td>
                <td className="o-mp-num">{b && <Money centimes={b.cumulative[k]} />}</td>
                <td className="o-mp-num">{b && <Money centimes={b.period[k]} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!b && <p className="o-mp-muted">{mt('decompte.noBuyer', { party })}</p>}
    </div>
  );
}

// ---- M-MP-31 form ------------------------------------------------------------------------------------------

type DF = FieldDef<Record<string, never>, Decompte>;
const shownD = (id: string, labelKey: string, value: (r: Decompte) => string | null): DF => ({ id, labelKey: mk(labelKey), widget: 'char', get: (_d, r) => (r ? value(r) : null), readOnly: () => true });
const da = (id: string, o: Partial<FormAction<Decompte>> = {}): FormAction<Decompte> => ({ id, labelKey: mk(`dActions.${id}`), ...o });

export function decompteActions(r: Decompte | null): FormAction<Decompte>[] {
  if (!r) return [];
  const which = decompteButtons(r);
  const out: FormAction<Decompte>[] = [];
  if (which.includes('propose'))
    out.push(da('propose', { primary: true, confirm: { titleKey: mk('dPropose.title'), bodyKey: mk('dPropose.body') }, run: (c, rec) => c.callOp(decomptesPropose, { decompteId: rec.id }), reloadOn: ['invalid_transition'], errorKeys: { terms_incomplete: mk('errors.terms_incomplete'), vat_rate_retired: mk('errors.decompteVatRetired') } }));
  if (which.includes('recordApproved')) out.push(da('recordApproved', { primary: true, dialog: RecordApprovedDialog }));
  if (which.includes('requestCheck')) out.push(da('requestCheck', { primary: true, run: (c, rec) => c.callOp(decomptesRequestCheck, { decompteId: rec.id }), doneKey: mk('check.asked'), reloadOnDecided: true }));
  if (which.includes('createInvoice')) out.push(da('createInvoice', { primary: true, needs: ['contracts.post', 'sales.manage'], dialog: InvoiceDialog }));
  if (which.includes('clock')) out.push(da('clock', { dialog: ClockDialog }));
  return out;
}

export const DECOMPTE_FORM: FormDef<Decompte, Record<string, never>> = {
  key: 'marches.decompte.form',
  editNeeds: ['contracts.manage'],
  useRecord(rid) {
    const q = useOp(decomptesGet, { decompteId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  titleLabelKey: (r) => mk(r?.clientKind === 'private' ? 'decompte.labelPrivate' : 'decompte.labelPublic'),
  title: (r) => (r ? `${mt(decompteNoKey(r.clientKind), { no: r.number })} — ${r.contractNumber}` : null),
  toDraft: () => ({}),
  validate: () => ({}),
  save: async (_c, _d, r) => r?.id ?? NO_ID,
  // the quantities are edited in the comparison tab (decomptes.save of the lines); the header is the server's
  canEdit: () => false,
  status: (r) => r?.status ?? 'brouillon',
  steps: DECOMPTE_STEPS.map((s) => ({ id: s, labelKey: decStatusKey(s) })),
  extraSteps: [],
  banner: (r) => {
    if (r.buyerNetMatches === false) return { tone: 'danger', labelKey: mk('dBanner.mismatch') };
    if (r.status === 'brouillon' && !r.termsComplete) return { tone: 'warning', labelKey: mk('dBanner.terms') };
    if (r.status === 'approuve' && r.checkState === 'waiting') return { tone: 'info', labelKey: mk('dBanner.waiting') };
    if (r.status === 'approuve' && r.checkState === 'rejected') return { tone: 'danger', labelKey: mk('dBanner.rejected') };
    if (r.status === 'approuve' && r.checkState === 'approved') return { tone: 'success', labelKey: mk('dBanner.approved') };
    if (r.status === 'approuve') return { tone: 'warning', labelKey: mk(r.checkRedo ? 'dBanner.redo' : 'dBanner.none') };
    return null;
  },
  smartButtons: (r) => [
    { id: 'contract', labelKey: mk('dSmart.contract'), count: null, icon: 'document' as const, to: `${C_BASE}/${r.contractId}` },
    ...(r.attachementId ? [{ id: 'attachement', labelKey: mk('dSmart.attachement'), count: null, icon: 'document' as const, to: `${A_BASE}/${r.attachementId}` }] : []),
    ...(r.invoiceId ? [{ id: 'invoice', labelKey: mk('dSmart.invoice'), count: 1, icon: 'invoice' as const, to: `/a/ventes/factures/${r.invoiceId}` }] : []),
  ],
  actions: (r) => decompteActions(r),
  left: [
    shownD('contract', 'pay.contract', (r) => r.contractNumber),
    shownD('kind', 'dec.kind', (r) => mt(`decompteKind.${r.kind}`)),
    shownD('periodTo', 'dec.periodTo', (r) => dateText(r.periodTo)),
    shownD('penaltyDays', 'decompte.penaltyDays', (r) => String(r.penaltyDaysOurs)),
  ],
  right: [
    shownD('approvedOn', 'decompte.approvedOn', (r) => (r.buyerApprovedOn ? `${dateText(r.buyerApprovedOn)} (${mt(partyKey(r.clientKind))})` : null)),
    { id: 'buyerNet', labelKey: mk('decompte.buyerNet'), widget: 'money', get: (_d, r) => r?.buyerNetCumCentimes ?? null, readOnly: () => true } satisfies DF,
    shownD('check', 'dec.check', (r) => mt(r.checkState === 'none' && r.checkRedo ? 'checkState.redo' : `checkState.${r.checkState}`)),
  ],
  tabs: [{ id: 'decompte', labelKey: mk('decompte.tab'), panel: DecomptePanel }],
};

/**
 * propose (or approuve, before the invoice) -> approuve: the buyer's cumulative quantities (pre-filled with the
 * recorded ones, else ours; empty = same as ours), the buyer's amount of each manual adjustment, the date and the
 * net printed on the buyer's paper, in ONE decomptes.record_approved. The server computes the buyer side from them
 * and refuses a net that differs (totals_mismatch, nothing kept).
 */
function RecordApprovedDialog({ rec, onClose }: { rec: Decompte; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const party = mt(partyKey(rec.clientKind));
  const manual = rec.adjustments.filter((a) => a.basis === 'manual');
  const [on, setOn] = useState(rec.buyerApprovedOn ? dateText(rec.buyerApprovedOn) : '');
  const [net, setNet] = useState('');
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(rec.lines.map((l) => [l.priceLineId, qtyText(l.qtyCumBuyer ?? l.qtyCumOurs)])));
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(manual.map((a) => [a.code, moneyInput(a.amountCumBuyer ?? a.amountCumOurs)])));
  const [bad, setBad] = useState<Partial<Record<'on' | 'net' | 'lines', true>>>({});
  const submit = () => {
    const d = parseDateText(on);
    const n = parseSignedMoney(net);
    const b: typeof bad = {};
    if (d === null || d === 'invalid') b.on = true;
    if (n === null) b.net = true;
    const lines = rec.lines.map((l) => {
      const v = parseLineQty(qty[l.priceLineId] ?? '', false);
      if (v === 'invalid') b.lines = true;
      return { priceLineId: l.priceLineId, qtyCumBuyer: typeof v === 'number' ? v : null };
    });
    const adjustments = manual.map((a) => {
      const t = (amounts[a.code] ?? '').trim();
      const v = t === '' ? null : parseMoney(t);
      if (t !== '' && v === null) b.lines = true;
      return { code: a.code, amountCumBuyerCentimes: v };
    });
    setBad(b);
    if (Object.keys(b).length > 0) return;
    void w.run(() => client.callOp(decomptesRecordApproved, { decompteId: rec.id, approvedOn: d as string, buyerNetCumCentimes: n as number, buyerDocumentId: null, lines, ...(adjustments.length > 0 ? { adjustments } : {}) }), onClose, mk('dApproved.done'));
  };
  return (
    <Dialog
      title={mt('dApproved.title', { party })}
      onClose={onClose}
      buttons={[
        { label: label(mk('dApproved.submit')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">
        {mt('dApproved.body', { party })}
        <InfoHint label={mt('dApproved.title', { party })}>{label(mk('dApproved.info'))}</InfoHint>
      </p>
      <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={mt('dApproved.linesTitle', { party })}>
        <table className="o-mp-table" aria-label={mt('dApproved.linesTitle', { party })}>
          <thead>
            <tr>
              <th>{label(mk('lines.designation'))}</th>
              <th className="o-mp-num">{label(mk('decompte.ours'))}</th>
              <th className="o-mp-num">{party}</th>
            </tr>
          </thead>
          <tbody>
            {rec.lines.map((l) => (
              <tr key={l.priceLineId}>
                <td>{l.designation}</td>
                <td className="o-mp-num" dir="ltr">
                  {qtyText(l.qtyCumOurs)}
                </td>
                <td className="o-mp-num">
                  <input className="o-field__input o-mp-qty" inputMode="decimal" aria-label={mt('decompte.qtyBuyerOf', { line: l.designation, party })} value={qty[l.priceLineId] ?? ''} onChange={(e) => (setQty((x) => ({ ...x, [l.priceLineId]: e.target.value })), setBad({}))} />
                </td>
              </tr>
            ))}
            {manual.map((a) => (
              <tr key={a.code}>
                <td>{a.label}</td>
                <td className="o-mp-num">
                  <Money centimes={a.amountCumOurs} />
                </td>
                <td className="o-mp-num">
                  <input className="o-field__input o-mp-qty" inputMode="decimal" aria-label={mt('dApproved.amountOf', { label: a.label, party })} value={amounts[a.code] ?? ''} onChange={(e) => (setAmounts((x) => ({ ...x, [a.code]: e.target.value })), setBad({}))} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {bad.lines && (
        <p className="o-field__error" role="alert">
          {label(mk('decompte.badQty'))}
        </p>
      )}
      <Row labelKey={mk('dApproved.on')}>
        {(id) => <input id={id} className="o-field__input" dir="ltr" inputMode="numeric" placeholder={label(mk('dates.placeholder'))} aria-invalid={bad.on || undefined} value={on} onChange={(e) => (setOn(e.target.value), setBad({}))} />}
      </Row>
      {bad.on && (
        <p className="o-field__error" role="alert">
          {label(mk('dates.invalid'))}
        </p>
      )}
      <Row labelKey={mk('dApproved.net')} hint={mk('dApproved.netHint')}>
        {(id) => <input id={id} className="o-field__input" inputMode="decimal" aria-invalid={bad.net || undefined} value={net} onChange={(e) => (setNet(e.target.value), setBad({}))} />}
      </Row>
      {bad.net && (
        <p className="o-field__error" role="alert">
          {label('views:form.invalidAmount')}
        </p>
      )}
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.approved} />
    </Dialog>
  );
}

/**
 * "Créer la facture": the buyer's figures of the period as the server computed them, the invoice date (empty =
 * today, the server's day), then decomptes.create_invoice. One clientEventId per dialog, kept after a failure whose
 * outcome is unknown (events.ts); the PIN is asked by the API client and the same request goes again.
 */
function InvoiceDialog({ rec, onClose }: { rec: Decompte; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [eventKey] = useState(() => `dec.invoice:${rec.id}:${crypto.randomUUID()}`);
  const [on, setOn] = useState('');
  const [bad, setBad] = useState(false);
  const p = (rec.buyer ?? rec.ours).period;
  const submit = () => {
    const d = parseDateText(on);
    if (d === 'invalid') {
      setBad(true);
      return;
    }
    void w.run(() => withTenderEvent(eventKey, (clientEventId) => client.callOp(decomptesCreateInvoice, { clientEventId, decompteId: rec.id, invoiceDate: d })), onClose, mk('dInvoice.done'));
  };
  const line = (key: string, centimes: number) => (
    <div>
      <dt>{label(mk(key))}</dt>
      <dd>
        <Money centimes={centimes} />
      </dd>
    </div>
  );
  return (
    <Dialog
      title={label(mk('dInvoice.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('dActions.createInvoice')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">{label(mk('dInvoice.body'))}</p>
      <dl className="o-mp-facts" aria-label={label(mk('dInvoice.figures'))}>
        {line('totals.ht', p.ht)}
        {line('totals.vat', p.vat)}
        {line('totals.ttc', p.ttc)}
        {line('totals.retenue', p.retenue)}
        {p.penalty !== 0 && line('totals.penalty', p.penalty)}
        {line('totals.net', p.net)}
      </dl>
      <p className="o-mp-hint" role="note">{label(mk('dInvoice.holdbackWarning'))}</p>
      <Row labelKey={mk('dInvoice.date')} hint={mk('dInvoice.dateHint')}>
        {(id) => <input id={id} className="o-field__input" dir="ltr" inputMode="numeric" placeholder={label(mk('dates.placeholder'))} aria-invalid={bad || undefined} value={on} onChange={(e) => (setOn(e.target.value), setBad(false))} />}
      </Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label(mk('dates.invalid'))}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

/** The payment clock of an invoiced public décompte: the day the buyer received it, the typed service fait. */
function ClockDialog({ rec, onClose }: { rec: Decompte; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [filed, setFiled] = useState('');
  const [sf, setSf] = useState('');
  const [bad, setBad] = useState<Partial<Record<'filed' | 'sf', true>>>({});
  const submit = () => {
    const f = parseDateText(filed);
    const s = parseDateText(sf);
    const b: typeof bad = {};
    if (f === null || f === 'invalid') b.filed = true;
    if (s === 'invalid') b.sf = true;
    setBad(b);
    if (Object.keys(b).length > 0) return;
    void w.run(() => client.callOp(paymentClocksSave, { decompteId: rec.id, filedOn: f as string, serviceFaitOn: (s as string | null) ?? null, suspensions: [] }), onClose);
  };
  return (
    <Dialog
      title={label(mk('dClock.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={mk('dClock.filedOn')}>
        {(id) => <input id={id} className="o-field__input" dir="ltr" inputMode="numeric" placeholder={label(mk('dates.placeholder'))} aria-invalid={bad.filed || undefined} value={filed} onChange={(e) => (setFiled(e.target.value), setBad({}))} />}
      </Row>
      <Row labelKey={mk('dClock.serviceFaitOn')} hint={mk('dClock.serviceFaitHint')} info={label(mk('dClock.body'))}>
        {(id) => <input id={id} className="o-field__input" dir="ltr" inputMode="numeric" placeholder={label(mk('dates.placeholder'))} aria-invalid={bad.sf || undefined} value={sf} onChange={(e) => (setSf(e.target.value), setBad({}))} />}
      </Row>
      {(bad.filed || bad.sf) && (
        <p className="o-field__error" role="alert">
          {label(mk('dates.invalid'))}
        </p>
      )}
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.clock} />
    </Dialog>
  );
}

// ---- M-MP-30 attachement -----------------------------------------------------------------------------------

/** The quantities of the period, line by line (editable while brouillon); the cumulative beside them. */
export function AttachementPanel({ rec }: { rec: Attachement }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(rec.lines.map((l) => [l.priceLineId, l.qtyPeriod === 0 ? '' : qtyText(l.qtyPeriod)])));
  const [bad, setBad] = useState<string[]>([]);
  const typed = (lid: string, fallback: number) => {
    const v = parseLineQty(qty[lid] ?? '');
    return typeof v === 'number' ? v : fallback;
  };
  const save = () => {
    const errors: string[] = [];
    const lines = rec.lines.map((l) => {
      const v = parseLineQty(qty[l.priceLineId] ?? '');
      if (v === 'invalid') errors.push(l.priceLineId);
      return { priceLineId: l.priceLineId, qtyPeriod: typeof v === 'number' ? v : 0 };
    });
    setBad(errors);
    if (errors.length > 0) return;
    void w.run(() => withTenderEvent(contentKey('attachement', rec.id, lines), (clientEventId) => client.callOp(attachementsSave, { clientEventId, attachementId: rec.id, contractId: rec.contractId, fields: {}, lines }), CONTENT_EVENT_MS), () => undefined, mk('saved'));
  };
  return (
    <div className="o-mp-tab">
      <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('att.linesTitle'))}>
        <table className="o-mp-table" aria-label={label(mk('att.linesTitle'))}>
          <thead>
            <tr>
              <th>{label(mk('lines.priceNo'))}</th>
              <th>{label(mk('lines.designation'))}</th>
              <th>{label(mk('lines.unit'))}</th>
              <th className="o-mp-num">{label(mk('cLines.planned'))}</th>
              <th className="o-mp-num">{label(mk('att.previous'))}</th>
              <th className="o-mp-num">{label(mk('att.qtyPeriod'))}</th>
              <th className="o-mp-num">{label(mk('att.cumulative'))}</th>
            </tr>
          </thead>
          <tbody>
            {rec.lines.map((l) => (
              <tr key={l.priceLineId}>
                <td dir="ltr">{l.priceNo ?? ''}</td>
                <td>{l.designation}</td>
                <td>{l.unit ?? ''}</td>
                <td className="o-mp-num" dir="ltr">
                  {qtyText(l.plannedQty)}
                </td>
                <td className="o-mp-num" dir="ltr">
                  {qtyText(l.qtyPreviousCum)}
                </td>
                <td className="o-mp-num" dir="ltr">
                  {rec.canEdit ? (
                    <input className="o-field__input o-mp-qty" inputMode="decimal" aria-label={mt('att.qtyOf', { line: l.designation })} aria-invalid={bad.includes(l.priceLineId) || undefined} value={qty[l.priceLineId] ?? ''} onChange={(e) => (setQty((x) => ({ ...x, [l.priceLineId]: e.target.value })), setBad([]))} />
                  ) : (
                    qtyText(l.qtyPeriod)
                  )}
                </td>
                <td className="o-mp-num" dir="ltr">
                  {qtyText(qtyCum(l.qtyPreviousCum, rec.canEdit ? typed(l.priceLineId, l.qtyPeriod) : l.qtyPeriod))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rec.canEdit && (
        <div className="o-mp-dec__edit">
          {bad.length > 0 && (
            <p className="o-field__error" role="alert">
              {label(mk('decompte.badQty'))}
            </p>
          )}
          <button type="button" className="o-btn o-btn--primary" disabled={w.busy} onClick={save}>
            {label(mk('att.saveQty'))}
          </button>
          <Refusal error={w.error} keys={CONTRACT_WINDOWS.attachement} />
        </div>
      )}
    </div>
  );
}

function DecompteFromAttachement({ rec, onClose }: { rec: Attachement; onClose: () => void }) {
  const c = useOp(contractsGet, { contractId: rec.contractId });
  if (c.isPending) return <Loading rows={1} />;
  return <NewDecompteDialog contractId={rec.contractId} clientKind={c.data?.clientKind ?? 'public'} attachementId={rec.id} onClose={onClose} />;
}

type AF = FieldDef<Record<string, never>, Attachement>;
const shownA = (id: string, labelKey: string, value: (r: Attachement) => string | null): AF => ({ id, labelKey: mk(labelKey), widget: 'char', get: (_d, r) => (r ? value(r) : null), readOnly: () => true });
const aa = (id: string, o: Partial<FormAction<Attachement>> = {}): FormAction<Attachement> => ({ id, labelKey: mk(`aActions.${id}`), needs: ['contracts.manage'], ...o });

export function attachementActions(r: Attachement | null): FormAction<Attachement>[] {
  if (!r) return [];
  const which = attachementButtons(r, true);
  const out: FormAction<Attachement>[] = [];
  if (which.includes('file')) out.push(aa('file', { primary: true, confirm: { titleKey: mk('aFile.title'), bodyKey: mk('aFile.body') }, run: (c, rec) => c.callOp(attachementsFile, { attachementId: rec.id, filedOn: null }), reloadOn: ['invalid_transition'] }));
  if (which.includes('accept')) out.push(aa('accept', { primary: true, confirm: { titleKey: mk('aAccept.title'), bodyKey: mk('aAccept.body') }, run: (c, rec) => c.callOp(attachementsAccept, { attachementId: rec.id, signedOn: null }), reloadOn: ['invalid_transition'] }));
  if (which.includes('decompte')) out.push(aa('decompte', { primary: true, dialog: DecompteFromAttachement }));
  return out;
}

export const ATTACHEMENT_FORM: FormDef<Attachement, Record<string, never>> = {
  key: 'marches.attachement.form',
  draftNotice: ({ rec }) => rec ? null : <div className="o-setup-panel">
    <p>{mt('startContract')}</p>
    <Link to={C_BASE} className="o-btn o-btn--primary">{mt('chooseContract')}</Link>
  </div>,
  editNeeds: ['contracts.manage'],
  useRecord(rid) {
    const q = useOp(attachementsGet, { attachementId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  titleLabelKey: mk('att.label'),
  title: (r) => (r ? mt('att.title', { no: r.number }) : null),
  toDraft: () => ({}),
  validate: () => ({}),
  save: async (_c, _d, r) => r?.id ?? NO_ID,
  canEdit: () => false,
  status: (r) => r?.status ?? 'brouillon',
  steps: ATTACHEMENT_STEPS.map((s) => ({ id: s, labelKey: mk(`attachementStatus.${s}`) })),
  extraSteps: [],
  smartButtons: (r) => [{ id: 'contract', labelKey: mk('dSmart.contract'), count: null, icon: 'document', to: `${C_BASE}/${r.contractId}` }],
  actions: (r) => attachementActions(r),
  left: [shownA('periodFrom', 'att.periodFrom', (r) => dateText(r.periodFrom)), shownA('periodTo', 'att.periodTo', (r) => dateText(r.periodTo))],
  right: [shownA('filedOn', 'att.filedOn', (r) => dateText(r.filedOn) || null), shownA('signedOn', 'att.signedOn', (r) => dateText(r.signedOn) || null)],
  tabs: [{ id: 'lines', labelKey: mk('att.linesTitle'), panel: AttachementPanel }],
};
