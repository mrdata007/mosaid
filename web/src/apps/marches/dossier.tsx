// Marchés › Dossier du marché (M-MP-22, 0185 contracts.dossier): one page per contract, opened from the contract's
// "Dossier" smart button (/a/marches/dossier?contract=<id>, no menu entry). Amount (initial + approved avenants),
// billed / paid / still to collect, money blocked (retenue held, cautions at the bank), costs and margin (only when
// the server sends them: costs.view), the next dates, and links into the source lists narrowed to this contract.
// 0188 (Ali 2026-11-20): work done from the attachements, "Travaux réalisés non facturés" or "Facturé en avance"
// (whichever the server sends above 0), and the margin today on work done, or on billed with a clear label when no
// attachement is entered yet (the server's marginBase decides the words, the page never picks a figure itself).
// Every figure, percentage and "late" flag is the server's; the page only formats them (rule 2).
import { contractsDossier, type OpOutput } from '@erp/contract';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { dateText } from '../../views/form/parse';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { bpText } from './contract-logic';
import { C_BASE, contractStatusKey } from './contracts';
import { mk, mt } from './ui';

export type Dossier = OpOutput<typeof contractsDossier>;
type DossierEvent = Dossier['events'][number];
const NO_ID = '00000000-0000-0000-0000-000000000000';
export const DOSSIER_BASE = '/a/marches/dossier';

/** Where a dated line leads: its décompte, its caution, or the contract itself (pure). */
export function eventLink(e: DossierEvent, contractId: string): string {
  if (e.refId === null) return `${C_BASE}/${contractId}`;
  if (e.kind === 'caution_setup' || e.kind === 'caution_release') return `/a/marches/cautions/${e.refId}`;
  return `/a/marches/decomptes/${e.refId}`;
}

/** Words for the base of the margin today (the server's marginBase). */
export function marginWords(base: 'work_done' | 'billed'): { baseKey: string; marginKey: string } {
  return base === 'work_done'
    ? { baseKey: 'dossier.costs.baseWorkDone', marginKey: 'dossier.costs.marginWorkDone' }
    : { baseKey: 'dossier.costs.baseBilled', marginKey: 'dossier.costs.marginBilled' };
}

/** Which work-vs-billing line to show: billed ahead when the server says so, else work not billed; none without an attachement. */
export function workLine(b: Dossier['billing']): { key: string; centimes: number } | null {
  if (b.workDoneHtCentimes === null || b.workNotBilledHtCentimes === null || b.billedAheadHtCentimes === null) return null;
  if (b.billedAheadHtCentimes > 0) return { key: 'dossier.billing.billedAhead', centimes: b.billedAheadHtCentimes };
  return { key: 'dossier.billing.workNotBilled', centimes: b.workNotBilledHtCentimes };
}

/** The source lists narrowed to the contract (and its project for the costs). */
export function dossierLinks(d: Dossier): { id: string; to: string }[] {
  const id = d.contract.id;
  return [
    { id: 'contract', to: `${C_BASE}/${id}` },
    { id: 'decomptes', to: `/a/marches/decomptes?contract=${id}` },
    { id: 'payments', to: `/a/marches/paiements?contract=${id}` },
    ...(d.costs ? [{ id: 'costs', to: `/a/projet/projets/${d.contract.projectId}` }] : []),
  ];
}

function Card({ id, title, value, sub }: { id: string; title: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <section className="o-mp-dossier__card" aria-label={title} data-card={id}>
      <span className="o-mp-dossier__card-label">{title}</span>
      <span className="o-mp-dossier__card-value" data-testid={`dossier-${id}`}>
        {value}
      </span>
      {sub && <span className="o-mp-muted">{sub}</span>}
    </section>
  );
}

function Line({ labelKey, children, strong = false, testId }: { labelKey: string; children: ReactNode; strong?: boolean; testId?: string }) {
  const label = useLabel();
  return (
    <tr className={strong ? 'o-mp-dossier__total' : undefined}>
      <th scope="row">{label(mk(labelKey))}</th>
      <td className="o-mp-num" data-testid={testId}>
        {children}
      </td>
    </tr>
  );
}

function Section({ titleKey, children, links }: { titleKey: string; children: ReactNode; links?: { id: string; to: string }[] }) {
  const label = useLabel();
  return (
    <section className="o-mp-dossier__section" aria-label={label(mk(titleKey))}>
      <h2 className="o-mp-h3">{label(mk(titleKey))}</h2>
      {children}
      {links && links.length > 0 && (
        <p className="o-mp-dossier__links">
          {links.map((l) => (
            <Link key={l.id} to={l.to}>
              {label(mk(`dossier.links.${l.id}`))}
            </Link>
          ))}
        </p>
      )}
    </section>
  );
}

const M = ({ c }: { c: number | null }) => (c === null ? <span className="o-mp-muted">{mt('dossier.none')}</span> : <Money centimes={c} />);
/** "(94,89 %)" next to a margin, from the server's bp. */
const Bp = ({ bp }: { bp: number | null }) => (bp === null ? null : <span className="o-mp-muted">{mt('dossier.bpParen', { pct: bpText(bp) })}</span>);

function DossierBody({ d }: { d: Dossier }) {
  const label = useLabel();
  const links = dossierLinks(d);
  const pick = (ids: string[]) => links.filter((l) => ids.includes(l.id));
  const k = d.contract;
  const work = workLine(d.billing);
  const mw = d.costs ? marginWords(d.costs.marginBase) : null;
  return (
    <div className="o-mp-dossier">
      <header className="o-mp-dossier__head">
        <h1 className="o-mp-dossier__title">{mt('dossier.heading', { number: k.number })}</h1>
        <span className="o-mp-chip">{label(contractStatusKey(k.status))}</span>
        {k.daysLate > 0 && (
          <span className="o-mp-chip" data-tone="red">
            {mt('dossier.daysLate', { count: k.daysLate })}
          </span>
        )}
        <p className="o-mp-dossier__object" dir="auto">
          {mt('dossier.customerObject', { customer: k.customerName, object: k.object })}
        </p>
      </header>

      <div className="o-mp-dossier__cards">
        <Card id="amount" title={label(mk('dossier.cards.amount'))} value={<Money centimes={d.amount.currentTtcCentimes} />} sub={mt('dossier.cards.amountSub')} />
        <Card id="billed" title={label(mk('dossier.cards.billed'))} value={<Money centimes={d.billing.billedTtcCentimes} />} sub={d.billing.billedBp === null ? undefined : mt('dossier.cards.billedSub', { pct: bpText(d.billing.billedBp) })} />
        <Card id="paid" title={label(mk('dossier.cards.paid'))} value={<Money centimes={d.billing.paidCentimes} />} />
        <Card id="balance" title={label(mk('dossier.cards.outstanding'))} value={<Money centimes={d.billing.outstandingCentimes} />} />
        <Card id="blocked" title={label(mk('dossier.cards.blocked'))} value={<Money centimes={d.blocked.totalCentimes} />} />
        {d.costs && (
          <Card id="margin" title={label(mk(mw!.marginKey))} value={<Money centimes={d.costs.marginTodayCentimes} />} sub={d.costs.marginTodayBp === null ? undefined : bpText(d.costs.marginTodayBp)} />
        )}
      </div>

      <div className="o-mp-dossier__grid">
        <Section titleKey="dossier.amount.title" links={pick(['contract'])}>
          <div className="o-mp-table-wrap" tabIndex={0}>
            <table className="o-mp-table o-mp-dossier__table">
              <tbody>
                <Line labelKey="dossier.amount.initialHt">
                  <Money centimes={d.amount.initialHtCentimes} />
                </Line>
                <Line labelKey="dossier.amount.initialTtc">
                  <Money centimes={d.amount.initialTtcCentimes} />
                </Line>
                <Line labelKey="dossier.amount.avenants">
                  <Money centimes={d.amount.avenantsTtcCentimes} />
                </Line>
                <Line labelKey="dossier.amount.currentHt">
                  <Money centimes={d.amount.currentHtCentimes} />
                </Line>
                <Line labelKey="dossier.amount.currentTtc" strong testId="dossier-current-ttc">
                  <Money centimes={d.amount.currentTtcCentimes} />
                </Line>
              </tbody>
            </table>
          </div>
        </Section>

        <Section titleKey="dossier.billing.title" links={pick(['decomptes', 'payments'])}>
          <div className="o-mp-table-wrap" tabIndex={0}>
            <table className="o-mp-table o-mp-dossier__table">
              <tbody>
                {d.billing.workDoneHtCentimes !== null ? (
                  <Line labelKey="dossier.billing.workDone" testId="dossier-work-done">
                    <Money centimes={d.billing.workDoneHtCentimes} />
                  </Line>
                ) : (
                  <Line labelKey="dossier.billing.workDone" testId="dossier-work-done-none">
                    <span className="o-mp-muted">{label(mk('dossier.billing.noAttachement'))}</span>
                  </Line>
                )}
                {d.billing.workDoneRevisionHtCentimes !== null && d.billing.workDoneRevisionHtCentimes !== 0 && (
                  <Line labelKey="dossier.billing.workDoneRevision" testId="dossier-work-revision">
                    <Money centimes={d.billing.workDoneRevisionHtCentimes} />
                  </Line>
                )}
                <Line labelKey="dossier.billing.billedHt">
                  <Money centimes={d.billing.billedHtCentimes} />
                </Line>
                {work && (
                  <Line labelKey={work.key} strong testId="dossier-work-line">
                    <Money centimes={work.centimes} />
                  </Line>
                )}
                <Line labelKey="dossier.billing.billedTtc">
                  <Money centimes={d.billing.billedTtcCentimes} />
                </Line>
                {d.billing.draftTtcCentimes !== 0 && (
                  <Line labelKey="dossier.billing.draft">
                    <Money centimes={d.billing.draftTtcCentimes} />
                  </Line>
                )}
                <Line labelKey="dossier.billing.paid">
                  <Money centimes={d.billing.paidCentimes} />
                </Line>
                <Line labelKey="dossier.billing.outstanding" strong testId="dossier-outstanding">
                  <Money centimes={d.billing.outstandingCentimes} />
                </Line>
              </tbody>
            </table>
          </div>
        </Section>

        <Section titleKey="dossier.blocked.title">
          <div className="o-mp-table-wrap" tabIndex={0}>
            <table className="o-mp-table o-mp-dossier__table">
              <tbody>
                <Line labelKey="dossier.blocked.retenue">
                  <Money centimes={d.blocked.retenueHeldCentimes} />
                </Line>
                <Line labelKey="dossier.blocked.cautions">
                  <Money centimes={d.blocked.cautionsCentimes} />
                </Line>
                <Line labelKey="dossier.blocked.total" strong>
                  <Money centimes={d.blocked.totalCentimes} />
                </Line>
              </tbody>
            </table>
          </div>
          {d.blocked.cautions.length > 0 && (
            <ul className="o-mp-dossier__list">
              {d.blocked.cautions.map((g) => (
                <li key={g.id}>
                  <Link to={`/a/marches/cautions/${g.id}`}>{mt(`dossier.cautionKind.${g.kind}`)}</Link>
                  <span className="o-mp-muted">{[g.bank, g.reference].filter(Boolean).join(mt('dossier.sep'))}</span>
                  <Money centimes={g.amountCentimes} />
                  {g.expectedReleaseOn && <span className="o-mp-muted">{mt('dossier.blocked.releaseOn', { date: dateText(g.expectedReleaseOn) })}</span>}
                </li>
              ))}
            </ul>
          )}
        </Section>

        {d.costs && (
          <Section titleKey="dossier.costs.title" links={pick(['costs'])}>
            <div className="o-mp-table-wrap" tabIndex={0}>
              <table className="o-mp-table o-mp-dossier__table" data-testid="dossier-costs">
                <tbody>
                  <Line labelKey="dossier.costs.labour">
                    <Money centimes={d.costs.labourCentimes} />
                  </Line>
                  <Line labelKey="dossier.costs.materials">
                    <Money centimes={d.costs.materialsCentimes} />
                  </Line>
                  <Line labelKey="dossier.costs.supplierBills">
                    <Money centimes={d.costs.supplierBillsCentimes} />
                  </Line>
                  <Line labelKey="dossier.costs.subcontracting">
                    <Money centimes={d.costs.subcontractingCentimes} />
                  </Line>
                  <Line labelKey="dossier.costs.total" strong>
                    <Money centimes={d.costs.totalCentimes} />
                  </Line>
                  <Line labelKey={mw!.baseKey} testId="dossier-margin-base">
                    <Money centimes={d.costs.marginBaseHtCentimes} />
                  </Line>
                  <Line labelKey={mw!.marginKey} strong testId="dossier-margin-today">
                    <Money centimes={d.costs.marginTodayCentimes} /> <Bp bp={d.costs.marginTodayBp} />
                  </Line>
                  <Line labelKey="dossier.costs.contractHt">
                    <Money centimes={d.costs.contractHtCentimes} />
                  </Line>
                  <Line labelKey="dossier.costs.plannedCost">
                    <M c={d.costs.plannedCostCentimes} />
                  </Line>
                  <Line labelKey="dossier.costs.expectedMargin" strong testId="dossier-expected-margin">
                    <M c={d.costs.expectedMarginCentimes} /> <Bp bp={d.costs.expectedMarginBp} />
                  </Line>
                </tbody>
              </table>
            </div>
            <p className="o-mp-muted">{mt(`dossier.costs.basis.${d.costs.costBasis}`)}</p>
            {d.costs.plannedCostCentimes === null && <p className="o-mp-muted">{label(mk('dossier.costs.noBudget'))}</p>}
          </Section>
        )}

        <Section titleKey="dossier.events.title">
          {d.events.length === 0 ? (
            <p className="o-mp-muted">{label(mk('dossier.events.none'))}</p>
          ) : (
            <ul className="o-mp-dossier__list" aria-label={label(mk('dossier.events.title'))}>
              {d.events.map((e) => (
                <li key={`${e.kind}-${e.refId ?? ''}-${e.on}`} data-kind={e.kind} data-late={e.late || undefined}>
                  <span dir="ltr">{dateText(e.on)}</span> <Link to={eventLink(e, k.id)}>{mt(`dossier.events.${e.kind}`, { no: e.decompteNumber ?? '' })}</Link>
                  {e.amountCentimes !== null && <Money centimes={e.amountCentimes} />}
                  {e.late && (
                    <span className="o-mp-chip" data-tone="red">
                      {label(mk('dossier.events.late'))}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}

/** /a/marches/dossier?contract=<id> */
export function DossierPage() {
  const label = useLabel();
  const a = useAction();
  const [params] = useSearchParams();
  const id = params.get('contract');
  const q = useOp(contractsDossier, { contractId: id ?? NO_ID }, { enabled: id !== null });
  const title = label(a.action.titleKey);
  const crumbs = [
    { label: label(mk('menu.contrats')), to: C_BASE },
    ...(q.data ? [{ label: q.data.contract.number, to: `${C_BASE}/${q.data.contract.id}` }] : []),
    { label: title },
  ];
  let body;
  if (id === null) body = <Empty help={label(mk('dossier.notFound'))} />;
  else if (q.isPending) body = <Loading rows={6} />;
  else if (q.isError) body = <ErrorState back={C_BASE} error={q.error} onRetry={() => void q.refetch()} />;
  else body = <DossierBody d={q.data} />;
  return (
    <div className="o-list-view o-mp-page" data-bureau={showStubs() ? undefined : 'page'} data-back-beside="">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} heading={!q.data} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}
