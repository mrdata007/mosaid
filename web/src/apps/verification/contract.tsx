// The two Marchés MP3 subjects of the Checker (0130 / 0132; real-tenders test 2026-11-20: without them the
// owner's list crashed, then showed "Type non pris en charge" and could not be approved).
// contract_terms = the contract's conditions (contracts.get terms) against the CPS; the revision asked
// (checks.get subjectRev) against termsRev. decompte_approved = the buyer's approved décompte as typed
// (decomptes.get: the buyer's cumulative figures and the paper's net) against the paper; the revision asked
// against the décompte's rev. Every figure is the server's (centimes, basis points, millionths): the page only
// writes them out.
import { contractsGet, decomptesGet, type OpOutput } from '@erp/contract';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Shape } from '../../mosaid/Shape';
import { formatDateValue } from '../../views/list/widgets';
import { bpText, perMilleText } from '../marches/contract-logic';
import { mt } from '../marches/ui';
import { revisionChanged, type CheckDetail } from './logic';

const NO_ID = '00000000-0000-4000-8000-000000000000';
type Contract = NonNullable<OpOutput<typeof contractsGet>>;
type Decompte = NonNullable<OpOutput<typeof decomptesGet>>;

export interface ContractSubject {
  active: boolean;
  ready: boolean;
  changed: boolean;
  title: string | null;
  body: ReactNode;
  /** The décompte's net as typed from the paper (the contract's terms have no amount). */
  amount: { label: string; centimes: number } | null;
  /** The record behind the check (the Checker holds contracts.view). */
  path: string | null;
  /** The read failed or found nothing (shown instead of the body). */
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown; missing: boolean };
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="o-field" data-readonly="">
      <span className="o-field__label">{label}</span>
      <div className="o-field__value">{typeof children === 'string' ? <bdi>{children}</bdi> : children}</div>
    </div>
  );
}

function Revision({ asked, now }: { asked: number; now: number }) {
  const { t } = useTranslation('verification');
  const changed = revisionChanged(asked, now);
  return (
    <p className="o-verif__rev" data-changed={changed || undefined}>
      <Shape s={changed ? 'warn' : 'ok'} />
      {changed ? t('marches.revChanged', { asked, now }) : t('marches.revSame', { asked })}
    </p>
  );
}

function TermsBody({ k, askedRev }: { k: Contract; askedRev: number }) {
  const { t } = useTranslation('verification');
  const empty = <span className="o-verif__muted">{t('partner.empty')}</span>;
  const x = k.terms;
  const yesNo = (v: boolean | null) => (v === null ? empty : t(v ? 'contract.yes' : 'contract.no'));
  const bp = (v: number | null) => (v === null ? empty : <span dir="ltr">{bpText(v)}</span>);
  const days = (v: number | null) => (v === null ? empty : t('contract.days', { count: v }));
  const text = (v: string | null) => (v === null || v === '' ? empty : v);
  return (
    <>
      <Revision asked={askedRev} now={k.termsRev} />
      <p className="o-verif__muted">{t('contract.termsHelp')}</p>
      <div className="o-sheet__groups">
        <div className="o-sheet__group">
          <Fact label={t('contract.contract')}>
            <span dir="ltr">{k.number}</span>
            {t('contract.sep')}
            {k.customerName}
          </Fact>
          <Fact label={mt('contract.termSet')}>{x.termSet ? mt(`termSet.${x.termSet}`) : empty}</Fact>
          <Fact label={mt('terms.cautionDefinitiveBp')}>{bp(x.cautionDefinitiveBp)}</Fact>
          <Fact label={mt('terms.cautionDefinitiveDays')}>{days(x.cautionDefinitiveDays)}</Fact>
          <Fact label={mt('terms.retenueBp')}>{bp(x.retenueBp)}</Fact>
          <Fact label={mt('terms.retenueCapBp')}>{bp(x.retenueCapBp)}</Fact>
          <Fact label={mt('terms.retenueBasis')}>{x.retenueBasis ? t(`contract.basis.${x.retenueBasis}`) : empty}</Fact>
          <Fact label={mt('terms.retenueReplacedByCaution')}>{yesNo(x.retenueReplacedByCaution)}</Fact>
        </div>
        <div className="o-sheet__group">
          <Fact label={mt('terms.penaltyPerDay')}>
            {x.penaltyPerDayMillionths === null ? empty : <span dir="ltr">{t('contract.perDay', { value: perMilleText(x.penaltyPerDayMillionths) })}</span>}
          </Fact>
          <Fact label={mt('terms.penaltyCapBp')}>{bp(x.penaltyCapBp)}</Fact>
          <Fact label={mt('terms.paymentDays')}>{days(x.paymentDays)}</Fact>
          <Fact label={mt('terms.paymentDecree')}>{yesNo(x.paymentDecree)}</Fact>
          <Fact label={mt('terms.guaranteeMonths')}>{x.guaranteeMonths === null ? empty : t('contract.months', { count: x.guaranteeMonths })}</Fact>
          <Fact label={mt('terms.revisable')}>{yesNo(x.revisable)}</Fact>
          <Fact label={mt('terms.revisionFormula')}>{text(x.revisionFormula)}</Fact>
          <Fact label={mt('terms.revisionVatRateBp')}>{bp(x.revisionVatRateBp)}</Fact>
          <Fact label={mt('terms.advanceTerms')}>{text(x.advanceTerms)}</Fact>
        </div>
      </div>
    </>
  );
}

function DecompteBody({ d, askedRev }: { d: Decompte; askedRev: number }) {
  const { t } = useTranslation('verification');
  const empty = <span className="o-verif__muted">{t('partner.empty')}</span>;
  const cum = d.buyer?.cumulative ?? null;
  const per = d.buyer?.period ?? null;
  const money = (v: number | null | undefined) => (v === null || v === undefined ? empty : <Money centimes={v} />);
  return (
    <>
      <Revision asked={askedRev} now={d.rev} />
      <p className="o-verif__muted">{t('contract.decompteHelp')}</p>
      <div className="o-sheet__groups">
        <div className="o-sheet__group">
          <Fact label={t('contract.contract')}>
            <span dir="ltr">{d.contractNumber}</span>
          </Fact>
          <Fact label={t('contract.decompte')}>{t('contract.decompteNo', { no: d.number })}</Fact>
          <Fact label={t('contract.periodTo')}>
            <span dir="ltr">{formatDateValue(d.periodTo)}</span>
          </Fact>
          <Fact label={t('contract.approvedOn')}>{d.buyerApprovedOn ? <span dir="ltr">{formatDateValue(d.buyerApprovedOn)}</span> : empty}</Fact>
          <Fact label={t('contract.paperNet')}>{money(d.buyerNetCumCentimes)}</Fact>
          <Fact label={t('contract.matches')}>
            {d.buyerNetMatches === null ? (
              empty
            ) : (
              <span className="o-verif__asked">
                <Shape s={d.buyerNetMatches ? 'ok' : 'danger'} />
                {t(d.buyerNetMatches ? 'contract.matchYes' : 'contract.matchNo')}
              </span>
            )}
          </Fact>
        </div>
        <div className="o-sheet__group">
          <Fact label={t('contract.cumHt')}>{money(cum?.ht)}</Fact>
          <Fact label={t('contract.cumTtc')}>{money(cum?.ttc)}</Fact>
          <Fact label={t('contract.cumRetenue')}>{money(cum?.retenue)}</Fact>
          <Fact label={t('contract.cumPenalty')}>{money(cum?.penalty)}</Fact>
          <Fact label={t('contract.cumNet')}>{money(cum?.net)}</Fact>
          <Fact label={t('contract.periodNet')}>{money(per?.net)}</Fact>
        </div>
      </div>
    </>
  );
}

/** The reads and the body of a contract_terms / decompte_approved check (hooks always called; only the subject's enabled). */
export function useContractSubject(c: CheckDetail | null | undefined): ContractSubject {
  const { t } = useTranslation('verification');
  const s = c?.subjectType ?? null;
  const id = c?.subjectId ?? NO_ID;
  const kq = useOp(contractsGet, { contractId: id }, { enabled: s === 'contract_terms' });
  const dq = useOp(decomptesGet, { decompteId: id }, { enabled: s === 'decompte_approved' });
  const none = { isPending: false, isError: false, error: null, refetch: () => undefined, missing: false };
  if (!c || (s !== 'contract_terms' && s !== 'decompte_approved')) return { active: false, ready: false, changed: false, title: null, body: null, amount: null, path: null, query: none };
  if (s === 'contract_terms') {
    const k = kq.data ?? null;
    return {
      active: true,
      ready: Boolean(k),
      amount: null,
      changed: k ? revisionChanged(c.subjectRev, k.termsRev) : false,
      title: k ? `${k.number} — ${k.customerName}` : null,
      body: k ? <TermsBody k={k} askedRev={c.subjectRev} /> : null,
      path: `/a/marches/contrats/${encodeURIComponent(c.subjectId)}`,
      query: { isPending: kq.isPending, isError: kq.isError, error: kq.error, refetch: () => void kq.refetch(), missing: kq.data === null },
    };
  }
  const d = dq.data ?? null;
  return {
    active: true,
    ready: Boolean(d),
    amount: d && d.buyerNetCumCentimes !== null ? { label: t('contract.paperNet'), centimes: d.buyerNetCumCentimes } : null,
    changed: d ? revisionChanged(c.subjectRev, d.rev) : false,
    title: d ? `${d.contractNumber} — ${t('contract.decompteNo', { no: d.number })}` : null,
    body: d ? <DecompteBody d={d} askedRev={c.subjectRev} /> : null,
    path: `/a/marches/decomptes/${encodeURIComponent(c.subjectId)}`,
    query: { isPending: dq.isPending, isError: dq.isError, error: dq.error, refetch: () => void dq.refetch(), missing: dq.data === null },
  };
}
