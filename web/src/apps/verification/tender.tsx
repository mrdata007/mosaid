// The three Marchés subjects of the Checker (W10b; Verdict MP1 F3 / F4; M-MP-12): what the Checker reads before
// deciding. tender_bid = the bid (tenders.get header, tender_requirements.list papers on the left, tender_lines.list
// lines and the server's per-lot HT / TVA per rate / TTC on the right; never a cost: the Checker holds no costs.view
// and no cost column is drawn). guarantee = the caution against the bank's paper (guarantees.get). company_qualification
// = the certificate row (company_qualifications.list, with its rev since 0103). The snapshot the server keeps is not sent: the revision asked
// (checks.get subjectRev) is compared with the current one (bidRev / rev); a change blocks Approuver, and the
// decision carries it as expectedRev (0103: the server answers 409 stale if it moved meanwhile). Every figure and
// time is the server's (amounts in centimes, Casablanca wall-clock text re-written only).
import { companyQualificationsList, contractsGet, decomptesGet, guaranteesGet, tenderLinesList, tenderRequirementsList, tendersGet, type OpOutput } from '@erp/contract';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Shape } from '../../mosaid/Shape';
import { formatDateValue, formatQty } from '../../views/list/widgets';
import { bpText, decompteNoKey, partyKey, perMilleText, qtyText } from '../marches/contract-logic';
import { localText, rateText } from '../marches/logic';
import { mt } from '../marches/ui';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { revisionChanged, subjectOf, type CheckDetail } from './logic';

const NO_ID = '00000000-0000-4000-8000-000000000000';
type Tender = NonNullable<OpOutput<typeof tendersGet>>;
type Lines = OpOutput<typeof tenderLinesList>;
type Papers = OpOutput<typeof tenderRequirementsList>;
type Guarantee = NonNullable<OpOutput<typeof guaranteesGet>>;
type Qualification = OpOutput<typeof companyQualificationsList>[number];
type Contract = NonNullable<OpOutput<typeof contractsGet>>;
type Decompte = NonNullable<OpOutput<typeof decomptesGet>>;

export interface MarchesSubject {
  /** One of the five Marchés subjects. */
  active: boolean;
  /** Everything the Checker must see is loaded (Approuver waits for it). */
  ready: boolean;
  /** The revision asked is no longer the current one. */
  changed: boolean;
  title: string | null;
  body: ReactNode;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="o-field" data-readonly="">
      <span className="o-field__label">{label}</span>
      <div className="o-field__value">{children}</div>
    </div>
  );
}

const orEmpty = (v: ReactNode, empty: string) => (v === null || v === undefined || v === '' ? <span className="o-verif__muted">{empty}</span> : v);

function Revision({ asked, now }: { asked: number; now: number | null }) {
  const { t } = useTranslation('verification');
  if (now === null) return null;
  const changed = revisionChanged(asked, now);
  return (
    <p className="o-verif__rev" data-changed={changed || undefined}>
      <Shape s={changed ? 'warn' : 'ok'} />
      {changed ? t('marches.revChanged', { asked, now }) : t('marches.revSame', { asked })}
    </p>
  );
}

// ---- tender_bid ----------------------------------------------------------------------------------------

function PapersList({ papers }: { papers: Papers }) {
  const { t } = useTranslation('verification');
  if (papers.rows.length === 0) return <p className="o-verif__muted">{mt('papers.none')}</p>;
  return (
    <table className="o-list o-verif__papers">
      <caption className="o-verif__caption">{t('marches.papers', { ready: papers.ready, total: papers.total })}</caption>
      <thead>
        <tr>
          <th className="o-list__head">{mt('papers.label')}</th>
          <th className="o-list__head">{mt('papers.envelope')}</th>
          <th className="o-list__head">{mt('papers.state')}</th>
        </tr>
      </thead>
      <tbody>
        {papers.rows.map((p) => (
          <tr key={p.id} className="o-list__row">
            <td className="o-list__cell">
              {p.label}
              {p.lotNo !== null && <span className="o-verif__muted">{t('marches.lotNo', { no: p.lotNo })}</span>}
              {p.documentName && <div className="o-verif__muted">{p.documentName}</div>}
            </td>
            <td className="o-list__cell">{mt(`envelope.${p.envelope}`)}</td>
            <td className="o-list__cell">
              <span className="o-verif__paper" data-state={p.state}>
                <Shape s={p.state === 'pret' || p.state === 'sans_objet' ? 'ok' : p.state === 'expire' ? 'warn' : 'danger'} />
                {mt(`paperState.${p.state}`)}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LinesTable({ tender, lines }: { tender: Tender; lines: Lines }) {
  const { t } = useTranslation('verification');
  const groups: { lotId: string | null; title: string }[] = [...tender.lots.map((l) => ({ lotId: l.id as string | null, title: mt('lines.lot', { no: l.lotNo, object: l.object }) })), { lotId: null, title: mt('lines.noLot') }];
  const shown = groups.filter((g) => lines.lines.some((l) => l.lotId === g.lotId));
  const total = lines.totals.find((x) => x.isTotal);
  if (lines.lines.length === 0) return <p className="o-verif__muted">{t('marches.noLines')}</p>;
  return (
    <table className="o-list o-verif__bpu" aria-label={mt('tabs.lines')}>
      <thead>
        <tr>
          <th className="o-list__head">{mt('lines.priceNo')}</th>
          <th className="o-list__head">{mt('lines.designation')}</th>
          <th className="o-list__head">{mt('lines.unit')}</th>
          <th className="o-list__head" data-num="">
            {mt('lines.quantity')}
          </th>
          <th className="o-list__head" data-num="">
            {mt('lines.unitPrice')}
          </th>
          <th className="o-list__head" data-num="">
            {mt('lines.totalHt')}
          </th>
        </tr>
      </thead>
      {shown.map((g) => {
        const foot = lines.totals.find((x) => !x.isTotal && x.lotId === g.lotId);
        return (
          <tbody key={g.lotId ?? 'none'}>
            {(tender.lots.length > 0 || g.lotId === null) && shown.length > 1 && (
              <tr className="o-verif__lot">
                <th className="o-list__cell" colSpan={6} scope="rowgroup">
                  {g.title}
                </th>
              </tr>
            )}
            {lines.lines
              .filter((l) => l.lotId === g.lotId)
              .map((l) =>
                l.kind === 'section' ? (
                  <tr key={l.id} className="o-verif__section">
                    <td className="o-list__cell" colSpan={6}>
                      {l.designation}
                    </td>
                  </tr>
                ) : (
                  <tr key={l.id} className="o-list__row" data-unpriced={l.htCentimes === null || undefined}>
                    <td className="o-list__cell">{l.priceNo}</td>
                    <td className="o-list__cell">{l.designation}</td>
                    <td className="o-list__cell">{l.unit}</td>
                    <td className="o-list__cell" data-num="">
                      {l.quantity === null ? '' : formatQty(l.quantity)}
                    </td>
                    <td className="o-list__cell" data-num="">
                      {l.unitPriceCentimes === null ? mt('lines.unpriced') : <Money centimes={l.unitPriceCentimes} />}
                    </td>
                    <td className="o-list__cell" data-num="">
                      {l.htCentimes === null ? '' : <Money centimes={l.htCentimes} />}
                    </td>
                  </tr>
                ),
              )}
            {foot && <FootRows foot={foot} />}
          </tbody>
        );
      })}
      {total && shown.length > 1 && (
        <tbody>
          <tr className="o-verif__lot">
            <th className="o-list__cell" colSpan={6} scope="rowgroup">
              {mt('lines.tenderTotal')}
            </th>
          </tr>
          <FootRows foot={total} />
        </tbody>
      )}
    </table>
  );
}

function FootRows({ foot }: { foot: Lines['totals'][number] }) {
  const row = (label: string, c: number, strong = false) => (
    <tr className="o-verif__foot" data-strong={strong || undefined}>
      <td className="o-list__cell" colSpan={5} data-num="">
        {label}
      </td>
      <td className="o-list__cell" data-num="">
        <Money centimes={c} />
      </td>
    </tr>
  );
  return (
    <>
      {row(mt('lines.totalHt'), foot.htCentimes)}
      {foot.vatByRate.map((r) => (
        <tr key={r.rateBp} className="o-verif__foot">
          <td className="o-list__cell" colSpan={5} data-num="">
            {mt('lines.vatRate', { rate: rateText(r.rateBp) })}
          </td>
          <td className="o-list__cell" data-num="">
            <Money centimes={r.vatCentimes} />
          </td>
        </tr>
      ))}
      {row(mt('lines.totalTtc'), foot.ttcCentimes, true)}
    </>
  );
}

function TenderBody({ tender, lines, papers, askedRev }: { tender: Tender; lines: Lines; papers: Papers; askedRev: number }) {
  const { t } = useTranslation('verification');
  const empty = t('partner.empty');
  return (
    <>
      <Revision asked={askedRev} now={tender.bidRev} />
      <p className="o-verif__muted">{t('marches.tenderHelp')}</p>
      <div className="o-verif__tender">
        <section className="o-verif__dossier" aria-label={t('marches.file')}>
          <Fact label={mt('fields.reference')}>{tender.reference}</Fact>
          <Fact label={mt('fields.buyer')}>{tender.buyerName}</Fact>
          <Fact label={mt('fields.object')}>{tender.object}</Fact>
          <Fact label={mt('fields.deadline')}>{orEmpty(tender.submissionDeadlineLocal && <span dir="ltr">{localText(tender.submissionDeadlineLocal)}</span>, empty)}</Fact>
          <Fact label={mt('fields.caution')}>{orEmpty(tender.cautionCentimes !== null && <Money centimes={tender.cautionCentimes} />, empty)}</Fact>
          <Fact label={mt('fields.qualification')}>{orEmpty(tender.qualificationText, empty)}</Fact>
          <PapersList papers={papers} />
        </section>
        <section className="o-verif__prices" aria-label={mt('tabs.lines')}>
          <p className="o-verif__muted">{mt('lines.htOnly')}</p>
          <LinesTable tender={tender} lines={lines} />
        </section>
      </div>
    </>
  );
}

// ---- guarantee -----------------------------------------------------------------------------------------

function GuaranteeBody({ g, askedRev }: { g: Guarantee; askedRev: number }) {
  const { t } = useTranslation('verification');
  const empty = t('partner.empty');
  const date = (d: string | null) => orEmpty(d && <span dir="ltr">{formatDateValue(d)}</span>, empty);
  const differs = g.ruleCentimes !== null && g.ruleCentimes !== g.amountCentimes;
  return (
    <>
      <Revision asked={askedRev} now={g.rev} />
      <p className="o-verif__muted">{t('marches.guaranteeHelp')}</p>
      <div className="o-sheet__groups">
        <div className="o-sheet__group">
          <Fact label={t('marches.tender')}>
            {orEmpty(g.tenderReference, empty)}
            {g.lotNo !== null && <span className="o-verif__muted">{t('marches.lotNo', { no: g.lotNo })}</span>}
          </Fact>
          <Fact label={mt('fields.buyer')}>{orEmpty(g.buyerName, empty)}</Fact>
          <Fact label={mt('guarantees.kind')}>{mt(`guaranteeKind.${g.kind}`)}</Fact>
          <Fact label={mt('guarantees.form')}>{mt(`guaranteeForm.${g.form}`)}</Fact>
          <Fact label={mt('guarantees.status')}>{mt(`guaranteeStatus.${g.status}`)}</Fact>
        </div>
        <div className="o-sheet__group">
          <Fact label={mt('guarantees.bank')}>{orEmpty(g.bank, empty)}</Fact>
          <Fact label={mt('guarantees.reference')}>{orEmpty(g.reference && <span dir="ltr">{g.reference}</span>, empty)}</Fact>
          <Fact label={mt('guarantees.amount')}>
            <Money centimes={g.amountCentimes} />
            {differs && (
              <div className="o-field__hint o-verif__asked">
                <Shape s="warn" />
                {t('marches.ruleDiffers')}
                <Money centimes={g.ruleCentimes!} />
                {g.amountReason ? ` — ${g.amountReason}` : ''}
              </div>
            )}
          </Fact>
          <Fact label={mt('guarantees.issuedOn')}>{date(g.issuedOn)}</Fact>
          <Fact label={t('marches.bankPaper')}>
            {g.documentId ? (
              <Link to={`/a/documents/documents?doc=${g.documentId}`}>{t('marches.openPaper')}</Link>
            ) : (
              <span className="o-verif__file">
                <Shape s="warn" />
                {t('marches.noPaper')}
              </span>
            )}
          </Fact>
        </div>
      </div>
    </>
  );
}

// ---- company_qualification -----------------------------------------------------------------------------

function QualificationBody({ q, askedRev }: { q: Qualification; askedRev: number }) {
  const { t } = useTranslation('verification');
  const empty = t('partner.empty');
  return (
    <>
      <Revision asked={askedRev} now={q.rev} />
      <p className="o-verif__muted">{t('marches.qualificationHelp')}</p>
      <div className="o-sheet__groups">
        <div className="o-sheet__group">
          <Fact label={mt('qualifications.sector')}>{[q.sectorCode, q.sectorLabel].filter(Boolean).join(' — ')}</Fact>
          <Fact label={mt('qualifications.qualification')}>{orEmpty([q.qualificationCode, q.qualificationLabel].filter(Boolean).join(' — '), empty)}</Fact>
          <Fact label={mt('qualifications.class')}>{orEmpty(q.class, empty)}</Fact>
        </div>
        <div className="o-sheet__group">
          <Fact label={mt('qualifications.certificateNo')}>{orEmpty(q.certificateNo && <span dir="ltr">{q.certificateNo}</span>, empty)}</Fact>
          <Fact label={mt('qualifications.issuedOn')}>{orEmpty(q.issuedOn && <span dir="ltr">{formatDateValue(q.issuedOn)}</span>, empty)}</Fact>
          <Fact label={mt('qualifications.expiresOn')}>
            {orEmpty(q.expiresOn && <span dir="ltr">{formatDateValue(q.expiresOn)}</span>, empty)}
            {q.expired && (
              <div className="o-field__hint o-verif__asked">
                <Shape s="warn" />
                {mt('qualifications.expired')}
              </div>
            )}
          </Fact>
          <Fact label={t('marches.certificate')}>
            {q.driveDocumentId ? (
              <Link to={`/a/documents/documents?doc=${q.driveDocumentId}`}>{t('marches.openPaper')}</Link>
            ) : (
              <span className="o-verif__file">
                <Shape s="warn" />
                {t('marches.noPaper')}
              </span>
            )}
          </Fact>
        </div>
      </div>
    </>
  );
}

// ---- contract_terms ------------------------------------------------------------------------------------

function ContractTermsBody({ c, askedRev }: { c: Contract; askedRev: number }) {
  const { t } = useTranslation('verification');
  const empty = t('partner.empty');
  const boolText = (b: boolean | null) => (b === null ? empty : t(b ? 'marches.yes' : 'marches.no'));
  const terms = c.terms;
  return (
    <>
      <Revision asked={askedRev} now={c.termsRev} />
      <p className="o-verif__muted">{t('marches.contractTermsHelp')}</p>
      <div className="o-sheet__groups">
        <div className="o-sheet__group">
          <Fact label={mt('contract.number')}>{c.number}</Fact>
          <Fact label={mt(partyKey(c.clientKind))}>{c.customerName}</Fact>
          <Fact label={mt('fields.object')}>{c.object}</Fact>
          <Fact label={mt('contract.approvalNotifiedOn')}>
            <span dir="ltr">{formatDateValue(c.approvalNotifiedOn)}</span>
          </Fact>
          <Fact label={mt('contract.executionDays')}>{mt('cDeadline.days', { count: c.executionDays })}</Fact>
          <Fact label={mt('contract.initialTtc')}>
            <Money centimes={c.amounts.initialTtcCentimes} />
          </Fact>
        </div>
        <div className="o-sheet__group">
          <Fact label={mt('contract.termSet')}>{orEmpty(terms.termSet ? mt(`termSet.${terms.termSet}`) : null, empty)}</Fact>
          <Fact label={mt('terms.cautionDefinitiveBp')}>
            {orEmpty(
              terms.cautionDefinitiveBp !== null
                ? [bpText(terms.cautionDefinitiveBp), terms.cautionDefinitiveDays !== null ? mt('cDeadline.days', { count: terms.cautionDefinitiveDays }) : null].filter(Boolean).join(' · ')
                : null,
              empty,
            )}
          </Fact>
          <Fact label={mt('terms.retenueBp')}>
            {orEmpty(
              terms.retenueBp !== null
                ? [bpText(terms.retenueBp), terms.retenueCapBp !== null ? `${mt('terms.retenueCapBp')} : ${bpText(terms.retenueCapBp)}` : null, terms.retenueBasis ? mt(`retenueBasis.${terms.retenueBasis}`) : null]
                    .filter(Boolean)
                    .join(' · ')
                : null,
              empty,
            )}
          </Fact>
          <Fact label={mt('terms.retenueReplacedByCaution')}>{boolText(terms.retenueReplacedByCaution)}</Fact>
          <Fact label={mt('terms.penaltyPerDay')}>
            {orEmpty(
              terms.penaltyPerDayMillionths !== null
                ? [perMilleText(terms.penaltyPerDayMillionths), terms.penaltyCapBp !== null ? `${mt('terms.penaltyCapBp')} : ${bpText(terms.penaltyCapBp)}` : null].filter(Boolean).join(' · ')
                : null,
              empty,
            )}
          </Fact>
          <Fact label={mt('terms.paymentDays')}>{orEmpty(terms.paymentDays !== null ? mt('cDeadline.days', { count: terms.paymentDays }) : null, empty)}</Fact>
          <Fact label={mt('terms.guaranteeMonths')}>{orEmpty(terms.guaranteeMonths !== null ? `${terms.guaranteeMonths} ${mt('terms.months')}` : null, empty)}</Fact>
          <Fact label={mt('terms.revisable')}>
            {boolText(terms.revisable)}
            {terms.revisionFormula && <div className="o-verif__muted">{terms.revisionFormula}</div>}
          </Fact>
          {terms.advanceTerms && <Fact label={mt('terms.advanceTerms')}>{terms.advanceTerms}</Fact>}
          <Fact label={mt('terms.paymentDecree')}>{boolText(terms.paymentDecree)}</Fact>
        </div>
      </div>
    </>
  );
}

// ---- decompte_approved ---------------------------------------------------------------------------------

const DECOMPTE_TOTAL_ROWS = [
  { key: 'worksHt', always: true },
  { key: 'revisionHt', always: false },
  { key: 'ht', always: true },
  { key: 'vat', always: true },
  { key: 'ttc', always: true },
  { key: 'retenue', always: true },
  { key: 'penalty', always: false },
  { key: 'advance', always: false },
  { key: 'withholding', always: false },
  { key: 'other', always: false },
  { key: 'net', always: true, strong: true },
] as const;

function DecompteBody({ d, askedRev }: { d: Decompte; askedRev: number }) {
  const { t } = useTranslation('verification');
  const empty = t('partner.empty');
  const party = mt(partyKey(d.clientKind));
  const totalRows = DECOMPTE_TOTAL_ROWS.filter(
    (r) =>
      r.always ||
      d.ours.cumulative[r.key] !== 0 ||
      d.ours.period[r.key] !== 0 ||
      (d.buyer?.cumulative[r.key] ?? 0) !== 0 ||
      (d.buyer?.period[r.key] ?? 0) !== 0,
  );
  return (
    <>
      <Revision asked={askedRev} now={d.rev} />
      <p className="o-verif__muted">{t(d.clientKind === 'private' ? 'marches.decompteHelpPrivate' : 'marches.decompteHelp')}</p>
      <div className="o-sheet__groups">
        <div className="o-sheet__group">
          <Fact label={mt('dSmart.contract')}>{d.contractNumber}</Fact>
          <Fact label={mt('dec.kind')}>{mt(`decompteKind.${d.kind}`)}</Fact>
          <Fact label={mt('dec.periodTo')}>
            <span dir="ltr">{formatDateValue(d.periodTo)}</span>
          </Fact>
        </div>
        <div className="o-sheet__group">
          <Fact label={mt('decompte.approvedOn')}>{orEmpty(d.buyerApprovedOn && <span dir="ltr">{formatDateValue(d.buyerApprovedOn)}</span>, empty)}</Fact>
          <Fact label={mt('decompte.buyerNet')}>
            {orEmpty(d.buyerNetCumCentimes !== null && <Money centimes={d.buyerNetCumCentimes} />, empty)}
            {d.buyerNetMatches === false && (
              <div className="o-field__hint o-verif__asked">
                <Shape s="warn" />
                {t('marches.buyerNetMismatch')}
              </div>
            )}
          </Fact>
          <Fact label={t('marches.buyerPaper')}>
            {d.buyerDocumentId ? (
              <Link to={`/a/documents/documents?doc=${d.buyerDocumentId}`}>{t('marches.openPaper')}</Link>
            ) : (
              <span className="o-verif__file">
                <Shape s="warn" />
                {t('marches.noPaper')}
              </span>
            )}
          </Fact>
        </div>
      </div>
      {d.lines.length > 0 && (
        <table className="o-list o-verif__lines" aria-label={mt('decompte.linesTitle')}>
          <caption className="o-verif__caption">{mt('decompte.linesTitle')}</caption>
          <thead>
            <tr>
              <th className="o-list__head">{mt('lines.priceNo')}</th>
              <th className="o-list__head">{mt('lines.designation')}</th>
              <th className="o-list__head">{mt('lines.unit')}</th>
              <th className="o-list__head" data-num="">
                {mt('lines.unitPrice')}
              </th>
              <th className="o-list__head" data-num="">
                {mt('decompte.ours')}
              </th>
              <th className="o-list__head" data-num="">
                {party}
              </th>
              <th className="o-list__head" data-num="">
                {mt('lines.totalHt')}
              </th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.priceLineId} className="o-list__row" data-changed={l.gap || undefined}>
                <td className="o-list__cell">{l.priceNo}</td>
                <td className="o-list__cell">{l.designation}</td>
                <td className="o-list__cell">{l.unit}</td>
                <td className="o-list__cell" data-num="">
                  <Money centimes={l.unitPriceCentimes} />
                </td>
                <td className="o-list__cell" data-num="">
                  {qtyText(l.qtyCumOurs)}
                </td>
                <td className="o-list__cell" data-num="">
                  {l.qtyCumBuyer === null ? qtyText(l.qtyCumOurs) : qtyText(l.qtyCumBuyer)}
                  {l.gap && (
                    <span className="o-verif__differs">
                      <Shape s="warn" />
                      {mt('decompte.gap')}
                    </span>
                  )}
                </td>
                <td className="o-list__cell" data-num="">
                  <Money centimes={l.htBuyer ?? l.htOurs} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <table className="o-list o-verif__lines" aria-label={mt('decompte.totalsTitle')}>
        <caption className="o-verif__caption">{mt('decompte.totalsTitle')}</caption>
        <thead>
          <tr>
            <th className="o-list__head" />
            <th className="o-list__head" data-num="">
              {t('marches.colWithScope', { who: mt('decompte.ours'), scope: mt('decompte.cumulative') })}
            </th>
            {d.buyer && (
              <>
                <th className="o-list__head" data-num="">
                  {t('marches.colWithScope', { who: party, scope: mt('decompte.cumulative') })}
                </th>
                <th className="o-list__head" data-num="">
                  {t('marches.colWithScope', { who: party, scope: mt('decompte.period') })}
                </th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {totalRows.map((r) => (
            <tr key={r.key} className="o-verif__foot" data-strong={('strong' in r && r.strong) || undefined}>
              <td className="o-list__cell">{mt(`totals.${r.key}`)}</td>
              <td className="o-list__cell" data-num="">
                <Money centimes={d.ours.cumulative[r.key]} />
              </td>
              {d.buyer && (
                <>
                  <td className="o-list__cell" data-num="">
                    <Money centimes={d.buyer.cumulative[r.key]} />
                  </td>
                  <td className="o-list__cell" data-num="">
                    <Money centimes={d.buyer.period[r.key]} />
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

// ---- the hook used by CheckReview ----------------------------------------------------------------------

type Q<T> = { isPending: boolean; isError: boolean; error: unknown; data: T | undefined; refetch: () => unknown };

function state(qs: Q<unknown>[], ok: () => ReactNode, missing: boolean, notFound: string): ReactNode {
  const failed = qs.find((q) => q.isError);
  if (failed) return <ErrorState error={failed.error} onRetry={() => qs.forEach((q) => void q.refetch())} />;
  if (qs.some((q) => q.isPending)) return <Loading rows={4} />;
  if (missing) return <Empty title={notFound} />;
  return ok();
}

/** The reads and the body of a Marchés check (all hooks always called; only the subject's are enabled). */
export function useMarchesSubject(c: CheckDetail | null | undefined): MarchesSubject {
  const { t } = useTranslation('verification');
  const s = c ? subjectOf(c.subjectType) : null;
  const id = c?.subjectId ?? NO_ID;
  const isTender = s === 'tender_bid';
  const tq = useOp(tendersGet, { tenderId: id }, { enabled: isTender });
  const lq = useOp(tenderLinesList, { tenderId: id }, { enabled: isTender });
  const pq = useOp(tenderRequirementsList, { tenderId: id }, { enabled: isTender });
  const gq = useOp(guaranteesGet, { guaranteeId: id }, { enabled: s === 'guarantee' });
  const qq = useOp(companyQualificationsList, {}, { enabled: s === 'company_qualification' });
  const kq = useOp(contractsGet, { contractId: id }, { enabled: s === 'contract_terms' });
  const dq = useOp(decomptesGet, { decompteId: id }, { enabled: s === 'decompte_approved' });
  const notFound = t('review.notFound');
  if (!c || (s !== 'tender_bid' && s !== 'guarantee' && s !== 'company_qualification' && s !== 'contract_terms' && s !== 'decompte_approved')) {
    return { active: false, ready: false, changed: false, title: null, body: null };
  }
  if (s === 'tender_bid') {
    const tender = tq.data ?? null;
    const ready = Boolean(tender && lq.data && pq.data);
    return {
      active: true,
      ready,
      changed: revisionChanged(c.subjectRev, tender?.bidRev),
      title: tender ? `${tender.reference} — ${tender.buyerName}` : null,
      body: state([tq, lq, pq], () => <TenderBody tender={tender!} lines={lq.data!} papers={pq.data!} askedRev={c.subjectRev} />, tq.data === null, notFound),
    };
  }
  if (s === 'guarantee') {
    const g = gq.data ?? null;
    return {
      active: true,
      ready: Boolean(g),
      changed: revisionChanged(c.subjectRev, g?.rev),
      title: g ? [g.tenderReference, g.bank].filter(Boolean).join(' — ') || null : null,
      body: state([gq], () => <GuaranteeBody g={g!} askedRev={c.subjectRev} />, gq.data === null, notFound),
    };
  }
  if (s === 'contract_terms') {
    const k = kq.data ?? null;
    return {
      active: true,
      ready: Boolean(k),
      changed: revisionChanged(c.subjectRev, k?.termsRev),
      title: k ? `${k.number} — ${k.customerName}` : null,
      body: state([kq], () => <ContractTermsBody c={k!} askedRev={c.subjectRev} />, kq.data === null, notFound),
    };
  }
  if (s === 'decompte_approved') {
    const d = dq.data ?? null;
    return {
      active: true,
      ready: Boolean(d),
      changed: revisionChanged(c.subjectRev, d?.rev),
      title: d ? `${d.contractNumber} — ${mt(decompteNoKey(d.clientKind), { no: d.number })}` : null,
      body: state([dq], () => <DecompteBody d={d!} askedRev={c.subjectRev} />, dq.data === null, notFound),
    };
  }
  const row = qq.data?.find((x) => x.id === c.subjectId) ?? null;
  return {
    active: true,
    ready: Boolean(row),
    changed: revisionChanged(c.subjectRev, row?.rev),
    title: row ? [row.sectorCode, row.class].filter(Boolean).join(' · ') : null,
    body: state([qq], () => <QualificationBody q={row!} askedRev={c.subjectRev} />, qq.data !== undefined && row === null, notFound),
  };
}
