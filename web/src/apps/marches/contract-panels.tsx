// The tabs of the contract form (M-MP-21): Bordereau (planned / done / % from contract_lines.list, the initial
// amounts from contracts.get), Ordres de service (with the server's deadline), Attachements, Décomptes, Avenants,
// Cautions, Réceptions, Paiements. Each tab reads its own op only while it is open; each write goes through
// useWrite (busy guard, the refusal said in plain words, everything read again) with a clientEventId when it
// creates a record (events.ts). No figure is computed here.
import { isolated, isolatedLabel } from '../../i18n/format';
import {
  amendmentsApprove,
  amendmentsList,
  amendmentsSave,
  attachementsList,
  attachementsSave,
  contractGuaranteesSave,
  contractLinesList,
  decomptesCreate,
  decomptesList,
  guaranteesList,
  receptionsList,
  receptionsSave,
  serviceOrdersSave,
  serviceOrdersList,
  vatRates,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText, normalizeNumberText, parseDateText, parseMoney } from '../../views/form/parse';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { CONTRACT_GUARANTEE_KINDS, DECOMPTE_KINDS, decompteNoKey, hasPaymentClock, parseDays, qtyText, SERVICE_ORDER_KINDS, type ClientKind, type Contract } from './contract-logic';
import { withTenderEvent } from './events';
import { HoldbacksTable, PaymentsTable } from './payments';
import { grants } from '../permissions';
import { ALLOWED_RATES_2026, isRetiredRate } from '../vat-rates-2026';
import { rateText } from './logic';
import { mk, mt, Refusal, Row, useWrite } from './ui';
import { CONTRACT_WINDOWS } from './refusals';

const canWrite = (r: Contract) => r.canManage && r.status !== 'solde' && r.status !== 'resilie';
export const D_BASE = '/a/marches/decomptes';
export const A_BASE = '/a/marches/attachements';

/** A date typed as text ("15/03/2026"): ISO, null when empty, 'invalid' otherwise. */
const dateOf = (text: string) => parseDateText(text);
function DateField({ id, value, onChange, invalid }: { id: string; value: string; onChange: (v: string) => void; invalid?: boolean }) {
  const label = useLabel();
  return <input id={id} className="o-field__input" dir="ltr" inputMode="numeric" placeholder={label(mk('dates.placeholder'))} aria-invalid={invalid || undefined} value={value} onChange={(e) => onChange(e.target.value)} />;
}
function FieldError({ show, k }: { show: boolean | undefined; k: string }) {
  const label = useLabel();
  if (!show) return null;
  return (
    <p className="o-field__error" role="alert">
      {label(k as never)}
    </p>
  );
}

/** "-12 000,50" -> -1200050; null when not an amount (an avenant may lower the amount). */
export function parseSignedMoney(text: string): number | null {
  const s = text.trim();
  const neg = s.startsWith('-') || s.startsWith('−');
  const v = parseMoney(neg ? s.slice(1) : s);
  return v === null ? null : neg ? -v : v;
}

function Head({ titleKey, children }: { titleKey: string; children?: ReactNode }) {
  const label = useLabel();
  return (
    <div className="o-mp-tab__head">
      <h3 className="o-mp-h3">{label(mk(titleKey))}</h3>
      {children}
    </div>
  );
}

// ---- Bordereau -----------------------------------------------------------------------------------------

export function ContractLinesPanel({ rec }: { rec: Contract }) {
  const label = useLabel();
  const q = useOp(contractLinesList, { contractId: rec.id });
  if (q.isPending) return <Loading rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <Empty help={label(mk('cLines.none'))} />;
  return (
    <div className="o-mp-tab">
      <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('cTabs.lines'))}>
        <table className="o-mp-table o-mp-bpu" aria-label={label(mk('cTabs.lines'))}>
          <thead>
            <tr>
              <th>{label(mk('lines.priceNo'))}</th>
              <th>{label(mk('lines.designation'))}</th>
              <th>{label(mk('lines.unit'))}</th>
              <th className="o-mp-num">{label(mk('cLines.planned'))}</th>
              <th className="o-mp-num">{label(mk('lines.unitPrice'))}</th>
              <th className="o-mp-num">{label(mk('lines.totalHt'))}</th>
              <th className="o-mp-num">{label(mk('cLines.done'))}</th>
              <th className="o-mp-num">{label(mk('cLines.percent'))}</th>
            </tr>
          </thead>
          <tbody>
            {q.data.map((l) =>
              l.kind === 'section' ? (
                <tr key={l.id} className="o-mp-bpu__section">
                  <td dir="ltr">{l.priceNo ?? ''}</td>
                  <td colSpan={7}>{l.designation}</td>
                </tr>
              ) : (
                <tr key={l.id}>
                  <td dir="ltr">{l.priceNo ?? ''}</td>
                  <td>{l.designation}</td>
                  <td>{l.unit ?? ''}</td>
                  <td className="o-mp-num" dir="ltr">
                    {qtyText(l.quantity)}
                  </td>
                  <td className="o-mp-num">{l.unitPriceCentimes !== null && <Money centimes={l.unitPriceCentimes} />}</td>
                  <td className="o-mp-num">{l.htCentimes !== null && <Money centimes={l.htCentimes} />}</td>
                  <td className="o-mp-num" dir="ltr">
                    {qtyText(l.qtyDoneCum)}
                  </td>
                  <td className="o-mp-num" dir="ltr">
                    {l.donePercent === null ? '' : isolated(`${qtyText(l.donePercent)} %`)}
                  </td>
                </tr>
              ),
            )}
          </tbody>
          <tbody aria-label={label(mk('cLines.amounts'))}>
            <tr className="o-mp-foot">
              <th colSpan={5}>{label(mk('cLines.initialHt'))}</th>
              <td className="o-mp-num">
                <Money centimes={rec.amounts.initialHtCentimes} />
              </td>
              <td colSpan={2} />
            </tr>
            <tr className="o-mp-foot">
              <th colSpan={5}>{label(mk('cLines.initialVat'))}</th>
              <td className="o-mp-num">
                <Money centimes={rec.amounts.initialVatCentimes} />
              </td>
              <td colSpan={2} />
            </tr>
            <tr className="o-mp-foot o-mp-foot--total">
              <th colSpan={5}>{label(mk('cLines.initialTtc'))}</th>
              <td className="o-mp-num">
                <Money centimes={rec.amounts.initialTtcCentimes} />
              </td>
              <td colSpan={2} />
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---- Ordres de service -----------------------------------------------------------------------------------

export function ServiceOrdersPanel({ rec }: { rec: Contract }) {
  const label = useLabel();
  const q = useOp(serviceOrdersList, { contractId: rec.id });
  const [adding, setAdding] = useState(false);
  const dl = rec.deadline;
  return (
    <div className="o-mp-tab">
      <dl className="o-mp-facts" aria-label={label(mk('cDeadline.title'))}>
        <div>
          <dt>{label(mk('cDeadline.start'))}</dt>
          <dd dir="ltr">{dl.startOn ? dateText(dl.startOn) : label(mk('contract.noStart'))}</dd>
        </div>
        <div>
          <dt>{label(mk('contract.plannedEndOn'))}</dt>
          <dd dir="ltr">{dl.plannedEndOn ? dateText(dl.plannedEndOn) : ''}</dd>
        </div>
        <div>
          <dt>{label(mk('cDeadline.stopped'))}</dt>
          <dd>{mt('cDeadline.days', { count: dl.stoppedDays })}</dd>
        </div>
        <div>
          <dt>{label(mk('cDeadline.extension'))}</dt>
          <dd>{mt('cDeadline.days', { count: dl.extensionDays })}</dd>
        </div>
        <div>
          <dt>{label(mk('contract.daysLate'))}</dt>
          <dd data-tone={dl.daysLate > 0 ? 'red' : undefined}>{mt('cDeadline.days', { count: dl.daysLate })}</dd>
        </div>
      </dl>
      <Head titleKey="cTabs.serviceOrders">
        {canWrite(rec) && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding(true)}>
            {label(mk('so.add'))}
          </button>
        )}
      </Head>
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <Empty help={label(mk('so.none'))} />
      ) : (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('cTabs.serviceOrders'))}>
          <table className="o-mp-table" aria-label={label(mk('cTabs.serviceOrders'))}>
            <thead>
              <tr>
                <th>{label(mk('so.number'))}</th>
                <th>{label(mk('so.kind'))}</th>
                <th>{label(mk('so.notifiedOn'))}</th>
                <th>{label(mk('so.effectiveOn'))}</th>
                <th className="o-mp-num">{label(mk('so.days'))}</th>
                <th>{label(mk('so.note'))}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((o) => (
                <tr key={o.id}>
                  <td dir="ltr">{o.number}</td>
                  <td>{mt(`soKind.${o.kind}`)}</td>
                  <td dir="ltr">{dateText(o.notifiedOn)}</td>
                  <td dir="ltr">{dateText(o.effectiveOn)}</td>
                  <td className="o-mp-num">{o.days ?? ''}</td>
                  <td>{o.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <ServiceOrderDialog rec={rec} onClose={() => setAdding(false)} />}
    </div>
  );
}

function ServiceOrderDialog({ rec, onClose }: { rec: Contract; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [eventKey] = useState(() => `so.new:${crypto.randomUUID()}`);
  const [f, setF] = useState({ kind: 'commencement', notified: '', effective: '', days: '', note: '' });
  const [bad, setBad] = useState<Partial<Record<'notified' | 'effective' | 'days', true>>>({});
  const set = (k: keyof typeof f) => (v: string) => (setF((x) => ({ ...x, [k]: v })), setBad({}));
  const submit = () => {
    const notified = dateOf(f.notified);
    const effective = dateOf(f.effective);
    const days = parseDays(f.days);
    const b: typeof bad = {};
    if (notified === null || notified === 'invalid') b.notified = true;
    if (effective === 'invalid') b.effective = true;
    if (f.kind === 'prolongation' && (days === null || days === 'invalid' || days < 1)) b.days = true;
    setBad(b);
    if (Object.keys(b).length > 0) return;
    const fields = { kind: f.kind as (typeof SERVICE_ORDER_KINDS)[number], notifiedOn: notified as string, effectiveOn: (effective as string | null) ?? null, days: f.kind === 'prolongation' ? (days as number) : null, note: f.note.trim() || null };
    void w.run(() => withTenderEvent(eventKey, (clientEventId) => client.callOp(serviceOrdersSave, { clientEventId, contractId: rec.id, fields })), onClose);
  };
  return (
    <Dialog
      title={label(mk('so.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={mk('so.kind')}>
        {(id) => (
          <select id={id} className="o-field__input" value={f.kind} onChange={(e) => set('kind')(e.target.value)}>
            {SERVICE_ORDER_KINDS.map((k) => (
              <option key={k} value={k}>
                {label(mk(`soKind.${k}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={mk('so.notifiedOn')}>{(id) => <DateField id={id} value={f.notified} invalid={bad.notified} onChange={set('notified')} />}</Row>
      <FieldError show={bad.notified} k={mk('dates.invalid')} />
      <Row labelKey={mk('so.effectiveOn')} hint={mk('so.effectiveHint')}>
        {(id) => <DateField id={id} value={f.effective} invalid={bad.effective} onChange={set('effective')} />}
      </Row>
      <FieldError show={bad.effective} k={mk('dates.invalid')} />
      {f.kind === 'prolongation' && (
        <>
          <Row labelKey={mk('so.days')}>{(id) => <input id={id} className="o-field__input" inputMode="numeric" aria-invalid={bad.days || undefined} value={f.days} onChange={(e) => set('days')(e.target.value)} />}</Row>
          <FieldError show={bad.days} k="views:form.invalidNumber" />
        </>
      )}
      <Row labelKey={mk('so.note')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={2000} value={f.note} onChange={(e) => set('note')(e.target.value)} />}</Row>
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.serviceOrder} />
    </Dialog>
  );
}

// ---- Attachements ----------------------------------------------------------------------------------------

export function AttachementsPanel({ rec }: { rec: Contract }) {
  const label = useLabel();
  const q = useOp(attachementsList, { contractId: rec.id });
  const [adding, setAdding] = useState(false);
  return (
    <div className="o-mp-tab">
      <Head titleKey="cTabs.attachements">
        {canWrite(rec) && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding(true)}>
            {label(mk('att.add'))}
          </button>
        )}
      </Head>
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <Empty help={label(mk('att.none'))} />
      ) : (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('cTabs.attachements'))}>
          <table className="o-mp-table" aria-label={label(mk('cTabs.attachements'))}>
            <thead>
              <tr>
                <th>{label(mk('att.number'))}</th>
                <th>{label(mk('att.period'))}</th>
                <th>{label(mk('att.status'))}</th>
                <th>{label(mk('att.filedOn'))}</th>
                <th>{label(mk('att.signedOn'))}</th>
                <th className="o-mp-num">{label(mk('att.lineCount'))}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link to={`${A_BASE}/${a.id}`}>{mt('att.title', { no: a.number })}</Link>
                  </td>
                  <td dir="ltr">{mt('att.periodText', { from: dateText(a.periodFrom), to: dateText(a.periodTo) })}</td>
                  <td>{mt(`attachementStatus.${a.status}`)}</td>
                  <td dir="ltr">{dateText(a.filedOn)}</td>
                  <td dir="ltr">{dateText(a.signedOn)}</td>
                  <td className="o-mp-num">{a.lineCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <NewAttachementDialog contractId={rec.id} onClose={() => setAdding(false)} />}
    </div>
  );
}

/** A new attachement (period), then its form to type the quantities (attachements.save, one event per dialog). */
export function NewAttachementDialog({ contractId, onClose }: { contractId: string; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const navigate = useNavigate();
  const w = useWrite();
  const [eventKey] = useState(() => `att.new:${crypto.randomUUID()}`);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [bad, setBad] = useState<Partial<Record<'from' | 'to', true>>>({});
  const made = useRef<string | null>(null);
  const submit = () => {
    const a = dateOf(from);
    const b = dateOf(to);
    const x: typeof bad = {};
    if (a === null || a === 'invalid') x.from = true;
    if (b === null || b === 'invalid') x.to = true;
    setBad(x);
    if (Object.keys(x).length > 0) return;
    void w.run(
      async () => {
        const out = await withTenderEvent(eventKey, (clientEventId) => client.callOp(attachementsSave, { clientEventId, contractId, fields: { periodFrom: a as string, periodTo: b as string } }));
        made.current = out.id;
      },
      () => {
        onClose();
        if (made.current) void navigate(`${A_BASE}/${made.current}`);
      },
    );
  };
  return (
    <Dialog
      title={label(mk('att.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('att.create')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={mk('att.periodFrom')}>{(id) => <DateField id={id} value={from} invalid={bad.from} onChange={(v) => (setFrom(v), setBad({}))} />}</Row>
      <FieldError show={bad.from} k={mk('dates.invalid')} />
      <Row labelKey={mk('att.periodTo')}>{(id) => <DateField id={id} value={to} invalid={bad.to} onChange={(v) => (setTo(v), setBad({}))} />}</Row>
      <FieldError show={bad.to} k={mk('dates.invalid')} />
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.newAttachement} />
    </Dialog>
  );
}

// ---- Décomptes -------------------------------------------------------------------------------------------

export function ContractDecomptesPanel({ rec }: { rec: Contract }) {
  const label = useLabel();
  const q = useOp(decomptesList, { contractId: rec.id, filters: [], groupBy: null, search: null, sort: { field: 'number', dir: 'asc' }, offset: 0, limit: 80, groupKey: null });
  const [adding, setAdding] = useState(false);
  const can = rec.canManage && (rec.status === 'en_cours' || rec.status === 'recu_provisoire' || rec.status === 'recu_definitif');
  return (
    <div className="o-mp-tab">
      <Head titleKey={rec.clientKind === 'private' ? 'cTabs.situations' : 'cTabs.decomptes'}>
        {can && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding(true)}>
            {label(mk(rec.clientKind === 'private' ? 'dec.addPrivate' : 'dec.add'))}
          </button>
        )}
      </Head>
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.rows.length === 0 ? (
        <Empty help={label(mk('dec.none'))} />
      ) : (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk(rec.clientKind === 'private' ? 'cTabs.situations' : 'cTabs.decomptes'))}>
          <table className="o-mp-table" aria-label={label(mk(rec.clientKind === 'private' ? 'cTabs.situations' : 'cTabs.decomptes'))}>
            <thead>
              <tr>
                <th>{label(mk('dec.number'))}</th>
                <th>{label(mk('dec.kind'))}</th>
                <th>{label(mk('dec.periodTo'))}</th>
                <th className="o-mp-num">{label(mk('dec.netCum'))}</th>
                <th className="o-mp-num">{label(mk('dec.netPeriod'))}</th>
                <th>{label(mk('dec.status'))}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((d) => (
                <tr key={d.id}>
                  <td>
                    <Link to={`${D_BASE}/${d.id}`}>{mt(decompteNoKey(d.clientKind), { no: d.number })}</Link>
                  </td>
                  <td>{mt(`decompteKind.${d.kind}`)}</td>
                  <td dir="ltr">{dateText(d.periodTo)}</td>
                  <td className="o-mp-num">
                    <Money centimes={d.netCumCentimes} />
                  </td>
                  <td className="o-mp-num">
                    <Money centimes={d.netPeriodCentimes} />
                  </td>
                  <td>{mt(`decompteStatus.${d.status}`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <NewDecompteDialog contractId={rec.id} clientKind={rec.clientKind} onClose={() => setAdding(false)} />}
    </div>
  );
}

/** decomptes.create: kind, period end, the accepted attachement it starts from (one event per dialog). */
export function NewDecompteDialog({ contractId, clientKind, attachementId = null, onClose }: { contractId: string; clientKind: ClientKind; attachementId?: string | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const navigate = useNavigate();
  const w = useWrite();
  const atts = useOp(attachementsList, { contractId });
  // BTP-001: one décompte at a time (n+1 needs n facture, 409 invalid_transition): the open one is named before
  // anything is sent, with a link to finish it
  const others = useOp(decomptesList, { contractId, filters: [], groupBy: null, search: null, sort: { field: 'number', dir: 'asc' }, offset: 0, limit: 80, groupKey: null });
  const open = (others.data?.rows ?? []).find((d) => d.status !== 'facture') ?? null;
  const [eventKey] = useState(() => `dec.new:${crypto.randomUUID()}`);
  const [kind, setKind] = useState<(typeof DECOMPTE_KINDS)[number]>('provisoire');
  const [period, setPeriod] = useState('');
  const [att, setAtt] = useState<string>(attachementId ?? '');
  const [bad, setBad] = useState(false);
  const made = useRef<string | null>(null);
  const accepted = (atts.data ?? []).filter((a) => a.status === 'accepte');
  const chosen = accepted.find((a) => a.id === att);
  const submit = () => {
    const typed = dateOf(period);
    const p = typed === null && chosen ? chosen.periodTo : typed;
    if (p === null || p === 'invalid') {
      setBad(true);
      return;
    }
    void w.run(
      async () => {
        const out = await withTenderEvent(eventKey, (clientEventId) => client.callOp(decomptesCreate, { clientEventId, contractId, kind, attachementId: att || null, periodTo: p }));
        made.current = out.id;
      },
      () => {
        onClose();
        if (made.current) void navigate(`${D_BASE}/${made.current}`);
      },
    );
  };
  return (
    <Dialog
      title={label(mk(clientKind === 'private' ? 'dec.addPrivate' : 'dec.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('dec.create')), primary: true, onClick: submit, disabled: w.busy || open !== null },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {open && (
        <p className="o-mp-refusal" role="alert">
          {mt(clientKind === 'private' ? 'dec.openFirstPrivate' : 'dec.openFirst', { no: open.number })}
          <Link to={`${D_BASE}/${open.id}`} onClick={onClose} style={{ marginInlineStart: '0.3em' }}>
            {label(mk('dec.openIt'))}
          </Link>
        </p>
      )}
      <Row labelKey={mk('dec.kind')}>
        {(id) => (
          <select id={id} className="o-field__input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {DECOMPTE_KINDS.map((k) => (
              <option key={k} value={k}>
                {label(mk(`decompteKind.${k}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={mk('dec.attachement')} hint={mk('dec.attachementHint')}>
        {(id) =>
          atts.isPending ? (
            <Loading rows={1} />
          ) : (
            <select id={id} className="o-field__input" value={att} onChange={(e) => setAtt(e.target.value)}>
              <option value="">{label(mk('dec.noAttachement'))}</option>
              {accepted.map((a) => (
                <option key={a.id} value={a.id}>
                  {mt('att.option', { no: a.number, from: dateText(a.periodFrom), to: dateText(a.periodTo) })}
                </option>
              ))}
            </select>
          )
        }
      </Row>
      <Row labelKey={mk('dec.periodTo')} hint={mk(chosen ? 'dec.periodFromAttachement' : 'dates.hint')}>
        {(id) => <DateField id={id} value={period} invalid={bad} onChange={(v) => (setPeriod(v), setBad(false))} />}
      </Row>
      <FieldError show={bad} k={mk('dates.invalid')} />
      {/* review of PR #61 (S2): a marché carrying a rate outside 2026 says what to do */}
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.newDecompte} />
    </Dialog>
  );
}

// ---- Avenants --------------------------------------------------------------------------------------------

export function AmendmentsPanel({ rec }: { rec: Contract }) {
  const label = useLabel();
  const client = useApiClient();
  const q = useOp(amendmentsList, { contractId: rec.id });
  const w = useWrite();
  const [adding, setAdding] = useState(false);
  return (
    <div className="o-mp-tab">
      <Head titleKey="cTabs.amendments">
        {canWrite(rec) && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding(true)}>
            {label(mk('amd.add'))}
          </button>
        )}
      </Head>
      <p className="o-mp-muted">{label(mk('amd.help'))}</p>
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.amendment} />
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <Empty help={label(mk('amd.none'))} />
      ) : (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('cTabs.amendments'))}>
          <table className="o-mp-table" aria-label={label(mk('cTabs.amendments'))}>
            <thead>
              <tr>
                <th>{label(mk('amd.number'))}</th>
                <th>{label(mk('amd.reason'))}</th>
                <th className="o-mp-num">{label(mk('amd.ht'))}</th>
                <th className="o-mp-num">{label(mk('amd.ttc'))}</th>
                <th className="o-mp-num">{label(mk('amd.days'))}</th>
                <th>{label(mk('amd.status'))}</th>
                <th className="o-mp-end" />
              </tr>
            </thead>
            <tbody>
              {q.data.map((a) => (
                <tr key={a.id}>
                  <td dir="ltr">{a.number}</td>
                  <td>{a.reason}</td>
                  <td className="o-mp-num">
                    <Money centimes={a.amountChangeHtCentimes} />
                  </td>
                  <td className="o-mp-num">
                    <Money centimes={a.amountChangeTtcCentimes} />
                  </td>
                  <td className="o-mp-num">{a.daysChange}</td>
                  <td>{a.status === 'approuve' && a.approvedOn ? mt('amd.approvedOn', { date: dateText(a.approvedOn) }) : mt(`amendmentStatus.${a.status}`)}</td>
                  <td className="o-mp-end">
                    {a.status === 'signe' && canWrite(rec) && (
                      <button type="button" className="o-btn o-btn--link" disabled={w.busy} onClick={() => void w.run(() => client.callOp(amendmentsApprove, { amendmentId: a.id, approvedOn: null }), () => undefined)}>
                        {label(mk('amd.approve'))}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <AmendmentDialog rec={rec} onClose={() => setAdding(false)} />}
    </div>
  );
}

function AmendmentDialog({ rec, onClose }: { rec: Contract; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const vatQ = useOp(vatRates, {});
  const rateOptions = vatQ.data
    ? vatQ.data.filter((r) => r.active && !isRetiredRate(r.rateBp, null)).map((r) => ({ value: r.rateBp, label: r.label ? isolatedLabel(r.label) : isolated(rateText(r.rateBp)) }))
    : [...ALLOWED_RATES_2026].reverse().map((bp) => ({ value: bp, label: isolated(rateText(bp)) }));
  const [eventKey] = useState(() => `amd.new:${crypto.randomUUID()}`);
  const [f, setF] = useState({ reason: '', ht: '', rate: '', days: '0', status: 'projet' });
  const [bad, setBad] = useState<Partial<Record<'reason' | 'ht' | 'rate' | 'days', true>>>({});
  const set = (k: keyof typeof f) => (v: string) => (setF((x) => ({ ...x, [k]: v })), setBad({}));
  const submit = () => {
    const parsedHt = f.ht.trim() ? parseSignedMoney(f.ht) : 0;
    const ht = parsedHt === 0 ? 0 : parsedHt;
    const rate = f.rate === '' ? null : Number(f.rate);
    const daysText = normalizeNumberText(f.days);
    const dm = /^-?\d{1,5}$/.test(daysText) ? Number(daysText) : null;
    const b: typeof bad = {};
    if (!f.reason.trim()) b.reason = true;
    if (ht === null) b.ht = true;
    if (ht !== null && ht !== 0 && rec.terms.revisionVatRateBp === null && rate === null) b.rate = true;
    if (dm === null) b.days = true;
    setBad(b);
    if (Object.keys(b).length > 0) return;
    const fields = {
      reason: f.reason.trim(),
      amountChangeHtCentimes: ht as number,
      ...(rate !== null ? { vatRateBp: rate } : {}),
      daysChange: dm as number,
      status: f.status as 'projet' | 'signe',
    };
    void w.run(() => withTenderEvent(eventKey, (clientEventId) => client.callOp(amendmentsSave, { clientEventId, contractId: rec.id, fields })), onClose);
  };
  return (
    <Dialog
      title={label(mk('amd.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={mk('amd.reason')}>{(id) => <input id={id} className="o-field__input" maxLength={500} aria-invalid={bad.reason || undefined} value={f.reason} onChange={(e) => set('reason')(e.target.value)} />}</Row>
      <FieldError show={bad.reason} k="views:form.required" />
      <Row labelKey={mk('amd.ht')} hint={mk('amd.htHint')}>
        {(id) => <input id={id} className="o-field__input" inputMode="decimal" aria-invalid={bad.ht || undefined} value={f.ht} onChange={(e) => set('ht')(e.target.value)} />}
      </Row>
      <FieldError show={bad.ht} k="views:form.invalidAmount" />
      <Row labelKey={mk('amd.vatRate')}>
        {(id) => (
          <select id={id} className="o-field__input" aria-invalid={bad.rate || undefined} value={f.rate} onChange={(e) => set('rate')(e.target.value)}>
            <option value="">
              {rec.terms.revisionVatRateBp === null ? label(mk('amd.vatNone')) : mt('amd.vatDefault', { rate: rateText(rec.terms.revisionVatRateBp) })}
            </option>
            {rateOptions.map((r) => (
              <option key={r.value} value={String(r.value)}>
                {r.label}
              </option>
            ))}
          </select>
        )}
      </Row>
      <FieldError show={bad.rate} k={mk('amd.vatRequired')} />
      <Row labelKey={mk('amd.days')}>{(id) => <input id={id} className="o-field__input" inputMode="numeric" aria-invalid={bad.days || undefined} value={f.days} onChange={(e) => set('days')(e.target.value)} />}</Row>
      <FieldError show={bad.days} k="views:form.invalidNumber" />
      <Row labelKey={mk('amd.status')}>
        {(id) => (
          <select id={id} className="o-field__input" value={f.status} onChange={(e) => set('status')(e.target.value)}>
            <option value="projet">{label(mk('amendmentStatus.projet'))}</option>
            <option value="signe">{label(mk('amendmentStatus.signe'))}</option>
          </select>
        )}
      </Row>
      {rec.terms.revisionVatRateBp === null ? (
        <p className="o-mp-hint">{label(mk('amd.vatHintNoRevision'))}</p>
      ) : (
        f.rate === '' && <p className="o-mp-hint">{mt('amd.vatHint', { rate: rateText(rec.terms.revisionVatRateBp) })}</p>
      )}
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.amendment} />
    </Dialog>
  );
}

// ---- Cautions --------------------------------------------------------------------------------------------

export function ContractGuaranteesPanel({ rec }: { rec: Contract }) {
  const label = useLabel();
  // BTP-014: the contract's own guarantees (contract_id; their tender_id is NULL), so the list and the count agree.
  // guarantees.list needs tenders.view: without it nothing is asked (no 403 panel), a plain line says so.
  const mayRead = grants(usePermissions(), ['tenders.view']);
  const q = useOp(guaranteesList, { tenderId: null, contractId: rec.id, filters: [], groupBy: null, search: null, sort: { field: 'created', dir: 'desc' }, offset: 0, limit: 80, groupKey: null }, { enabled: mayRead });
  const [adding, setAdding] = useState(false);
  return (
    <div className="o-mp-tab">
      <Head titleKey="cTabs.guarantees">
        {canWrite(rec) && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding(true)}>
            {label(mk('cg.add'))}
          </button>
        )}
      </Head>
      {/* without tenders.view the count is 0 by row security: not said (the line below says why) */}
      {mayRead && (
        <p className="o-mp-muted">
          {mt('cg.count', { count: rec.guaranteeCount })} <Link to="/a/marches/cautions">{label(mk('cg.all'))}</Link>
        </p>
      )}
      {!mayRead ? (
        <p className="o-mp-muted" role="note">
          {label(mk('cg.notAllowed'))}
        </p>
      ) : q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.rows.length === 0 ? (
        <Empty help={label(mk('cg.none'))} />
      ) : (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('cTabs.guarantees'))}>
          <table className="o-mp-table" aria-label={label(mk('cTabs.guarantees'))}>
            <thead>
              <tr>
                <th>{label(mk('guarantees.kind'))}</th>
                <th>{label(mk('guarantees.bank'))}</th>
                <th className="o-mp-num">{label(mk('guarantees.amount'))}</th>
                <th>{label(mk('guarantees.expectedReleaseOn'))}</th>
                <th>{label(mk('guarantees.status'))}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((g) => (
                <tr key={g.id}>
                  <td>
                    <Link to={`/a/marches/cautions/${g.id}`}>{mt(`guaranteeKind.${g.kind}`)}</Link>
                  </td>
                  <td>{g.bank ?? ''}</td>
                  <td className="o-mp-num">
                    <Money centimes={g.amountCentimes} />
                  </td>
                  <td dir="ltr">{dateText(g.expectedReleaseOn)}</td>
                  <td>{mt(`guaranteeStatus.${g.status}`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <ContractGuaranteeDialog rec={rec} onClose={() => setAdding(false)} />}
    </div>
  );
}

function ContractGuaranteeDialog({ rec, onClose }: { rec: Contract; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [eventKey] = useState(() => `cg.new:${crypto.randomUUID()}`);
  const [f, setF] = useState({ kind: 'retenue', amount: '', bank: '', reference: '', reason: '' });
  const [bad, setBad] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => (setF((x) => ({ ...x, [k]: v })), setBad(false));
  const submit = () => {
    const amount = parseMoney(f.amount);
    if (amount === null || amount === 0) {
      setBad(true);
      return;
    }
    const fields = { amountCentimes: amount, bank: f.bank.trim() || null, reference: f.reference.trim() || null, amountReason: f.reason.trim() || null };
    void w.run(() => withTenderEvent(eventKey, (clientEventId) => client.callOp(contractGuaranteesSave, { clientEventId, contractId: rec.id, kind: f.kind as (typeof CONTRACT_GUARANTEE_KINDS)[number], fields })), onClose);
  };
  return (
    <Dialog
      title={label(mk('cg.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={mk('guarantees.kind')}>
        {(id) => (
          <select id={id} className="o-field__input" value={f.kind} onChange={(e) => set('kind')(e.target.value)}>
            {CONTRACT_GUARANTEE_KINDS.map((k) => (
              <option key={k} value={k}>
                {label(mk(`guaranteeKind.${k}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={mk('guarantees.amount')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" aria-invalid={bad || undefined} value={f.amount} onChange={(e) => set('amount')(e.target.value)} />}</Row>
      <FieldError show={bad} k="views:form.invalidAmount" />
      <Row labelKey={mk('guarantees.bank')}>{(id) => <input id={id} className="o-field__input" maxLength={120} value={f.bank} onChange={(e) => set('bank')(e.target.value)} />}</Row>
      <Row labelKey={mk('guarantees.reference')}>{(id) => <input id={id} className="o-field__input" maxLength={120} value={f.reference} onChange={(e) => set('reference')(e.target.value)} />}</Row>
      <Row labelKey={mk('guarantees.amountReason')}>{(id) => <input id={id} className="o-field__input" maxLength={500} value={f.reason} onChange={(e) => set('reason')(e.target.value)} />}</Row>
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.guarantee} />
    </Dialog>
  );
}

// ---- Réceptions ------------------------------------------------------------------------------------------

export function ReceptionsPanel({ rec }: { rec: Contract }) {
  const label = useLabel();
  const q = useOp(receptionsList, { contractId: rec.id });
  const [adding, setAdding] = useState<'provisoire' | 'definitive' | null>(null);
  const has = (k: string) => (q.data ?? []).some((r) => r.kind === k);
  return (
    <div className="o-mp-tab">
      <Head titleKey="cTabs.receptions">
        {canWrite(rec) && q.data && !has('provisoire') && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding('provisoire')}>
            {label(mk('rec.addProvisoire'))}
          </button>
        )}
        {canWrite(rec) && q.data && has('provisoire') && !has('definitive') && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding('definitive')}>
            {label(mk('rec.addDefinitive'))}
          </button>
        )}
      </Head>
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <Empty help={label(mk('rec.none'))} />
      ) : (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('cTabs.receptions'))}>
          <table className="o-mp-table" aria-label={label(mk('cTabs.receptions'))}>
            <thead>
              <tr>
                <th>{label(mk('rec.kind'))}</th>
                <th>{label(mk('rec.receivedOn'))}</th>
                <th>{label(mk('rec.reservations'))}</th>
                <th>{label(mk('rec.deadline'))}</th>
                <th>{label(mk('rec.liftedOn'))}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((r) => (
                <tr key={r.id}>
                  <td>{mt(`receptionKind.${r.kind}`)}</td>
                  <td dir="ltr">{dateText(r.receivedOn)}</td>
                  <td>{r.reservations ?? ''}</td>
                  <td dir="ltr">{dateText(r.reservationsDeadline)}</td>
                  <td dir="ltr">{dateText(r.liftedOn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <ReceptionDialog rec={rec} kind={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}

function ReceptionDialog({ rec, kind, onClose }: { rec: Contract; kind: 'provisoire' | 'definitive'; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const queryClient = useQueryClient();
  const [eventKey] = useState(() => `rec.new:${crypto.randomUUID()}`);
  const [on, setOn] = useState('');
  const [reservations, setReservations] = useState('');
  const [bad, setBad] = useState(false);
  const submit = () => {
    const d = dateOf(on);
    if (d === null || d === 'invalid') {
      setBad(true);
      return;
    }
    void w.run(() => withTenderEvent(eventKey, (clientEventId) => client.callOp(receptionsSave, { clientEventId, contractId: rec.id, kind, fields: { receivedOn: d, reservations: reservations.trim() || null } })), () => (onClose(), void queryClient.invalidateQueries()));
  };
  return (
    <Dialog
      title={label(mk(kind === 'provisoire' ? 'rec.addProvisoire' : 'rec.addDefinitive'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {kind === 'definitive' && <p className="o-mp-dialog__text">{label(mk('rec.definitiveBody'))}</p>}
      <Row labelKey={mk('rec.receivedOn')}>{(id) => <DateField id={id} value={on} invalid={bad} onChange={(v) => (setOn(v), setBad(false))} />}</Row>
      <FieldError show={bad} k={mk('dates.invalid')} />
      <Row labelKey={mk('rec.reservations')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={2000} value={reservations} onChange={(e) => setReservations(e.target.value)} />}</Row>
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.reception} />
    </Dialog>
  );
}

// ---- Paiements -------------------------------------------------------------------------------------------

export function ContractPaymentsPanel({ rec }: { rec: Contract }) {
  const label = useLabel();
  return (
    <div className="o-mp-tab">
      {hasPaymentClock(rec.clientKind) ? (
        <>
          <Head titleKey="pay.clockTitle" />
          <PaymentsTable contractId={rec.id} state="all" />
        </>
      ) : (
        <p className="o-mp-muted">{label(mk('pay.privateNote'))}</p>
      )}
      <Head titleKey="hb.title" />
      <HoldbacksTable contractId={rec.id} />
    </div>
  );
}

