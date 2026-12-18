// W5-4 Tender bid price help UI:
//   - BidPriceCard: horizontal legal-band + past-awards bar, always labelled "Indicatif", never auto-fills bid price.
//     Placed on TENDER_FORM (Summary, Lots, Bordereau) and NOTICE_FORM.
//   - AddPublicResultButton / AddPublicResultDialog: manual public award result entry (tender_history.add_public).
//   - BidPriceHelpSwitch: owner switch in Marchés > Configuration (company.set_bid_price_help, no PIN).
import {
  companyBidPriceHelpStatus,
  companySetBidPriceHelp,
  marchesRecoHistoryList,
  tenderHistoryAddPublic,
  tendersBidPriceHelp,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText } from '../../views/form/parse';
import { CheckIcon } from '../../views/icons';
import { InfoHint, InfoLabel } from '../../views/info/InfoHint';
import { ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import {
  barScale,
  bidZone,
  publicResultDraft,
  publicResultInput,
  ratioPctText,
  signedPctText,
  type PublicResultDraft,
  type PublicResultError,
  type PublicResultPrefill,
  type TenderNature,
} from './bid-price-logic';
import { CONTENT_EVENT_MS, contentKey, withTenderEvent } from './events';
import { mk, mt, Refusal, Row, useWrite } from './ui';
import './bid-price.css';

const pk = (s: string) => mk(`bidPrice.${s}`);
const NATURES: readonly TenderNature[] = ['travaux', 'fournitures', 'services'];

function WarnIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2L14.5 13.5H1.5L8 2Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M8 6.5V9.5M8 11.5V12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export interface TenderLotOption {
  readonly id: string;
  readonly lotNo: number;
  readonly object: string;
  readonly estimateCentimes: number | null;
}

export interface NoticeLotOption {
  readonly lotNo: number;
  readonly object: string | null;
  readonly estimateCentimes: number | null;
}

export interface BidPriceCardProps {
  tenderId?: string;
  lotId?: string | null;
  lots?: readonly TenderLotOption[];
  preferLot?: boolean;
  noticeId?: string;
  noticeLotNo?: number | null;
  noticeLots?: readonly NoticeLotOption[];
}

export function BidPriceCard({
  tenderId,
  lotId: fixedLotId = null,
  lots = [],
  preferLot = false,
  noticeId,
  noticeLotNo: fixedNoticeLotNo = null,
  noticeLots = [],
}: BidPriceCardProps) {
  const label = useLabel();
  const selectId = useId();
  const defaultTenderLot =
    fixedLotId ?? (preferLot ? (lots.find((l) => l.estimateCentimes !== null)?.id ?? lots[0]?.id ?? '') : '');
  const defaultNoticeLot =
    fixedNoticeLotNo !== null
      ? String(fixedNoticeLotNo)
      : preferLot && noticeLots.length > 0
        ? String(noticeLots[0]!.lotNo)
        : '';

  const [pickedTenderLot, setPickedTenderLot] = useState<string>(defaultTenderLot);
  const [pickedNoticeLot, setPickedNoticeLot] = useState<string>(defaultNoticeLot);

  const effectiveLotId = tenderId ? (fixedLotId ?? (pickedTenderLot || null)) : null;
  const effectiveNoticeLotNo = noticeId
    ? (fixedNoticeLotNo ?? (pickedNoticeLot ? Number(pickedNoticeLot) : null))
    : null;

  const q = useOp(
    tendersBidPriceHelp,
    {
      tenderId: tenderId ?? null,
      lotId: effectiveLotId,
      noticeId: noticeId ?? null,
      noticeLotNo: effectiveNoticeLotNo,
    },
    { enabled: Boolean(tenderId || noticeId) },
  );

  if (q.isPending) {
    return (
      <section className="o-mp-price" aria-label={label(pk('title'))}>
        <Loading rows={2} />
      </section>
    );
  }
  if (q.isError) {
    return (
      <section className="o-mp-price" aria-label={label(pk('title'))}>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </section>
    );
  }
  const data = q.data;
  if (!data || !data.enabled) return null;

  const band = data.band;
  const comp = data.comparables;
  const scale = barScale(data);
  const zone = bidZone(data);
  const showTenderLotPicker = Boolean(tenderId && fixedLotId === null && lots.length > 0);
  const showNoticeLotPicker = Boolean(noticeId && fixedNoticeLotNo === null && noticeLots.length > 0);

  return (
    <section className="o-mp-price" aria-label={label(pk('title'))} data-indicative="true">
      <header className="o-mp-price__head">
        <h3 className="o-mp-price__title">{label(pk('title'))}</h3>
        <span className="o-mp-price__indicative" data-testid="bid-price-indicative">
          {label(pk('indicative'))}
        </span>
        {showTenderLotPicker && (
          <label className="o-mp-price__lot-pick" htmlFor={selectId}>
            <span>{label(pk('scope'))}</span>
            <select
              id={selectId}
              className="o-field__input"
              value={pickedTenderLot}
              onChange={(e) => setPickedTenderLot(e.target.value)}
            >
              <option value="">{label(pk('wholeTender'))}</option>
              {lots.map((l) => (
                <option key={l.id} value={l.id}>
                  {mt('lines.lot', { no: l.lotNo, object: l.object })}
                </option>
              ))}
            </select>
          </label>
        )}
        {showNoticeLotPicker && (
          <label className="o-mp-price__lot-pick" htmlFor={selectId}>
            <span>{label(pk('scope'))}</span>
            <select
              id={selectId}
              className="o-field__input"
              value={pickedNoticeLot}
              onChange={(e) => setPickedNoticeLot(e.target.value)}
            >
              <option value="">{label(pk('wholeNotice'))}</option>
              {noticeLots.map((l) => (
                <option key={l.lotNo} value={String(l.lotNo)}>
                  {mt('lines.lot', { no: l.lotNo, object: l.object ?? String(l.lotNo) })}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>

      {band && band.status === 'ok' && band.lowCentimes !== null && band.highCentimes !== null && band.estimateCentimes !== null ? (
        <>
          <p className="o-mp-price__summary">
            {mt('bidPrice.bandSentence', {
              nature: band.nature ? mt(`nature.${band.nature}`) : '',
              lowPct: signedPctText(band.lowPct ?? 0),
              highPct: signedPctText(band.highPct ?? 0),
            })}
            <InfoHint label={label(pk('bandLabel'))}>{label(pk('bandInfo'))}</InfoHint>
          </p>

          <div className="o-mp-price__numbers">
            <div className="o-mp-price__metric">
              <span className="o-mp-price__metric-label">{label(pk('minLegal'))}</span>
              <strong className="o-mp-price__metric-val">
                <Money centimes={band.lowCentimes} />
              </strong>
              <span className="o-mp-price__metric-sub">
                <bdi dir="ltr">{signedPctText(band.lowPct ?? 0)}</bdi>
              </span>
            </div>
            <div className="o-mp-price__metric">
              <span className="o-mp-price__metric-label">{label(pk('estimate'))}</span>
              <strong className="o-mp-price__metric-val">
                <Money centimes={band.estimateCentimes} />
              </strong>
            </div>
            <div className="o-mp-price__metric">
              <span className="o-mp-price__metric-label">{label(pk('maxLegal'))}</span>
              <strong className="o-mp-price__metric-val">
                <Money centimes={band.highCentimes} />
              </strong>
              <span className="o-mp-price__metric-sub">
                <bdi dir="ltr">{signedPctText(band.highPct ?? 0)}</bdi>
              </span>
            </div>
            {data.ourBidCentimes !== null && (
              <div className="o-mp-price__metric">
                <span className="o-mp-price__metric-label">{label(pk('ourBid'))}</span>
                <strong className="o-mp-price__metric-val">
                  <Money centimes={data.ourBidCentimes} />
                </strong>
                {zone && (
                  <span
                    className="o-mp-chip"
                    data-tone={zone === 'safe' ? 'green' : 'red'}
                  >
                    {label(pk(`zone.${zone}`))}
                  </span>
                )}
              </div>
            )}
          </div>

          {scale && (
            <div className="o-mp-price__bar-wrap">
              <div className="o-mp-price__bar" role="img" aria-label={label(pk('barLabel'))}>
                <span
                  className="o-mp-price__zone o-mp-price__zone--low"
                  style={{ inlineSize: `${scale.pos(band.lowCentimes)}%` }}
                />
                <span
                  className="o-mp-price__zone o-mp-price__zone--safe"
                  style={{
                    insetInlineStart: `${scale.pos(band.lowCentimes)}%`,
                    inlineSize: `${Math.max(0, scale.pos(band.highCentimes) - scale.pos(band.lowCentimes))}%`,
                  }}
                />
                <span
                  className="o-mp-price__zone o-mp-price__zone--high"
                  style={{
                    insetInlineStart: `${scale.pos(band.highCentimes)}%`,
                    inlineSize: `${Math.max(0, 100 - scale.pos(band.highCentimes))}%`,
                  }}
                />
                {comp && comp.hasRange && comp.p25Centimes !== null && comp.p75Centimes !== null && (
                  <span
                    className="o-mp-price__past"
                    data-testid="bid-price-past-range"
                    style={{
                      insetInlineStart: `${scale.pos(comp.p25Centimes)}%`,
                      inlineSize: `${Math.max(2, scale.pos(comp.p75Centimes) - scale.pos(comp.p25Centimes))}%`,
                    }}
                  />
                )}
                {comp && comp.hasRange && comp.medianCentimes !== null && (
                  <span
                    className="o-mp-price__marker o-mp-price__marker--median"
                    style={{ insetInlineStart: `${scale.pos(comp.medianCentimes)}%` }}
                  />
                )}
                <span
                  className="o-mp-price__marker o-mp-price__marker--estimate"
                  style={{ insetInlineStart: `${scale.pos(band.estimateCentimes)}%` }}
                />
                {data.ourBidCentimes !== null && (
                  <span
                    className="o-mp-price__marker o-mp-price__marker--bid"
                    data-testid="bid-price-our-bid-marker"
                    style={{ insetInlineStart: `${scale.pos(data.ourBidCentimes)}%` }}
                  />
                )}
                {data.canSeeCosts && data.costFloorCentimes !== null && (
                  <span
                    className="o-mp-price__marker o-mp-price__marker--cost"
                    data-testid="bid-price-cost-marker"
                    style={{ insetInlineStart: `${scale.pos(data.costFloorCentimes)}%` }}
                  />
                )}
              </div>

              <div className="o-mp-price__legend">
                <span className="o-mp-price__legend-item">
                  <span className="o-mp-price__swatch o-mp-price__swatch--red" aria-hidden="true"><WarnIcon /></span>
                  <span>{label(pk('tooLow'))}</span>
                </span>
                <span className="o-mp-price__legend-item">
                  <span className="o-mp-price__swatch o-mp-price__swatch--green" aria-hidden="true"><CheckIcon /></span>
                  <span>{label(pk('safeBand'))}</span>
                </span>
                <span className="o-mp-price__legend-item">
                  <span className="o-mp-price__swatch o-mp-price__swatch--red" aria-hidden="true"><WarnIcon /></span>
                  <span>{label(pk('tooHigh'))}</span>
                </span>
                <span className="o-mp-price__legend-item">
                  <span className="o-mp-price__swatch o-mp-price__swatch--estimate" aria-hidden="true" />
                  <span>{label(pk('estimate'))}</span>
                </span>
                {comp && comp.hasRange && (
                  <span className="o-mp-price__legend-item">
                    <span className="o-mp-price__swatch o-mp-price__swatch--past" aria-hidden="true" />
                    <span>{label(pk('pastRange'))}</span>
                  </span>
                )}
                {data.ourBidCentimes !== null && (
                  <span className="o-mp-price__legend-item">
                    <span className="o-mp-price__swatch o-mp-price__swatch--bid" aria-hidden="true" />
                    <span>{label(pk('ourBid'))}</span>
                  </span>
                )}
              </div>
            </div>
          )}

          {data.canSeeCosts && data.belowCost && data.costFloorCentimes !== null && (
            <div className="o-mp-price__alert" role="alert" data-testid="bid-price-below-cost">
              <WarnIcon />
              <span>{label(pk('belowCost'))}</span>
              <Money centimes={data.costFloorCentimes} />
            </div>
          )}
        </>
      ) : (
        <p className="o-mp-price__notice" role="status">
          {label(pk(band?.status === 'no_nature' ? 'noNature' : 'noEstimate'))}
        </p>
      )}

      {comp && (
        <>
          <div className="o-mp-price__comp-head">
            <h4 className="o-mp-price__comp-title">
              {mt('bidPrice.comparablesCount', { count: comp.n })}
            </h4>
            {comp.confidence === 'faible' && (
              <span className="o-mp-chip" data-tone="orange" data-testid="bid-price-weak-badge">
                {label(pk('confidence.faible'))}
              </span>
            )}
            {comp.confidence === 'ok' && (
              <span className="o-mp-chip" data-tone="green">
                {label(pk('confidence.ok'))}
              </span>
            )}
          </div>

          {!comp.hasRange ? (
            <p className="o-mp-price__notice" role="status" data-testid="bid-price-insufficient">
              {label(pk('insufficient'))}
            </p>
          ) : (
            <>
              <div className="o-mp-price__numbers">
                {comp.p25Centimes !== null && (
                  <div className="o-mp-price__metric">
                    <span className="o-mp-price__metric-label">{label(pk('p25'))}</span>
                    <strong className="o-mp-price__metric-val">
                      <Money centimes={comp.p25Centimes} />
                    </strong>
                    {comp.p25Pct !== null && (
                      <span className="o-mp-price__metric-sub">
                        <bdi dir="ltr">{signedPctText(comp.p25Pct)}</bdi>
                      </span>
                    )}
                  </div>
                )}
                {comp.medianCentimes !== null && (
                  <div className="o-mp-price__metric">
                    <span className="o-mp-price__metric-label">{label(pk('median'))}</span>
                    <strong className="o-mp-price__metric-val">
                      <Money centimes={comp.medianCentimes} />
                    </strong>
                    {comp.medianPct !== null && (
                      <span className="o-mp-price__metric-sub">
                        <bdi dir="ltr">{signedPctText(comp.medianPct)}</bdi>
                      </span>
                    )}
                  </div>
                )}
                {comp.p75Centimes !== null && (
                  <div className="o-mp-price__metric">
                    <span className="o-mp-price__metric-label">{label(pk('p75'))}</span>
                    <strong className="o-mp-price__metric-val">
                      <Money centimes={comp.p75Centimes} />
                    </strong>
                    {comp.p75Pct !== null && (
                      <span className="o-mp-price__metric-sub">
                        <bdi dir="ltr">{signedPctText(comp.p75Pct)}</bdi>
                      </span>
                    )}
                  </div>
                )}
              </div>
              {comp.clipped && <p className="o-mp-price__source">{label(pk('clippedNote'))}</p>}
            </>
          )}

          {comp.lots.length > 0 && (
            <div className="o-mp-price__table-scroll">
              <table className="o-mp-price__table" aria-label={label(pk('listLabel'))}>
                <thead>
                  <tr>
                    <th scope="col">{label(pk('col.lot'))}</th>
                    <th scope="col">{label(pk('col.buyer'))}</th>
                    <th scope="col">{label(pk('col.date'))}</th>
                    <th scope="col" className="o-mp-num">{label(pk('col.estimate'))}</th>
                    <th scope="col" className="o-mp-num">{label(pk('col.winningPct'))}</th>
                  </tr>
                </thead>
                <tbody>
                  {comp.lots.map((item) => (
                    <tr key={`${item.source}-${item.id}`}>
                      <td>
                        <span>
                          {item.winnerName
                            ? mt('bidPrice.lotWithWinner', { lot: item.lotLabel, winner: item.winnerName })
                            : item.lotLabel}
                        </span>
                      </td>
                      <td>{item.buyerName}</td>
                      <td>
                        <bdi dir="ltr">{dateText(item.awardDate)}</bdi>
                      </td>
                      <td className="o-mp-num">
                        <Money centimes={item.estimateCentimes} />
                      </td>
                      <td className="o-mp-num">
                        <bdi dir="ltr">{ratioPctText(item.winningPctOfEstimate)}</bdi>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {band?.sourceText && (
        <p className="o-mp-price__source">{band.sourceText}</p>
      )}
    </section>
  );
}

// ---- Manual public result dialog ("Ajouter un résultat") ----

export function AddPublicResultButton({
  prefill,
  onSaved,
}: {
  prefill?: PublicResultPrefill;
  onSaved?: () => void;
}) {
  const label = useLabel();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen(true)}>
        {label(pk('addResult.button'))}
      </button>
      {open && (
        <AddPublicResultDialog
          prefill={prefill}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            onSaved?.();
          }}
        />
      )}
    </>
  );
}

export function AddPublicResultDialog({
  prefill,
  onClose,
  onSaved,
}: {
  prefill?: PublicResultPrefill;
  onClose: () => void;
  onSaved: () => void;
}) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const w = useWrite();
  const [d, setD] = useState<PublicResultDraft>(() => publicResultDraft(prefill));
  const [errors, setErrors] = useState<PublicResultError[]>([]);
  const set = <K extends keyof PublicResultDraft>(k: K, v: PublicResultDraft[K]) => (
    setD((x) => ({ ...x, [k]: v })),
    setErrors([])
  );

  const submit = () => {
    const parsed = publicResultInput(d);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    void w.run(
      async () => {
        await withTenderEvent(
          contentKey('tender.public_result', 'new', parsed.input),
          (clientEventId) => client.callOp(tenderHistoryAddPublic, { clientEventId, ...parsed.input }),
          CONTENT_EVENT_MS,
        );
        await queryClient.invalidateQueries({ queryKey: [tendersBidPriceHelp.name] });
        await queryClient.invalidateQueries({ queryKey: [marchesRecoHistoryList.name] });
      },
      onSaved,
      pk('addResult.saved'),
    );
  };

  return (
    <Dialog
      title={label(pk('addResult.title'))}
      onClose={onClose}
      buttons={[
        { label: label(pk('addResult.submit')), primary: true, disabled: w.busy, onClick: submit },
        { label: label('views:dialog.cancel' as LabelKey), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text o-mp-muted">{label(pk('addResult.help'))}</p>
      <Row labelKey={pk('addResult.decidedOn')} hint={mk('dates.hint')}>
        {(id) => (
          <input
            id={id}
            className="o-field__input"
            dir="ltr"
            placeholder={label(mk('dates.placeholder'))}
            aria-invalid={errors.includes('decidedOn') || undefined}
            value={d.decidedOn}
            onChange={(e) => set('decidedOn', e.target.value)}
          />
        )}
      </Row>
      <Row labelKey={mk('fields.nature')}>
        {(id) => (
          <select id={id} className="o-field__input" value={d.nature} onChange={(e) => set('nature', e.target.value as TenderNature)}>
            {NATURES.map((n) => (
              <option key={n} value={n}>
                {label(mk(`nature.${n}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={mk('fields.buyer')}>
        {(id) => (
          <input
            id={id}
            className="o-field__input"
            aria-invalid={errors.includes('buyerName') || undefined}
            value={d.buyerName}
            onChange={(e) => set('buyerName', e.target.value)}
          />
        )}
      </Row>
      <Row labelKey={mk('fields.object')}>
        {(id) => (
          <input
            id={id}
            className="o-field__input"
            aria-invalid={errors.includes('object') || undefined}
            value={d.object}
            onChange={(e) => set('object', e.target.value)}
          />
        )}
      </Row>
      <Row labelKey={mk('fields.estimate')}>
        {(id) => (
          <input
            id={id}
            className="o-field__input"
            dir="ltr"
            inputMode="decimal"
            aria-invalid={errors.includes('estimate') || undefined}
            value={d.estimate}
            onChange={(e) => set('estimate', e.target.value)}
          />
        )}
      </Row>
      <Row labelKey={pk('addResult.winningAmount')}>
        {(id) => (
          <input
            id={id}
            className="o-field__input"
            dir="ltr"
            inputMode="decimal"
            aria-invalid={errors.includes('winning') || undefined}
            value={d.winning}
            onChange={(e) => set('winning', e.target.value)}
          />
        )}
      </Row>
      <Row labelKey={mk('fields.reference')}>
        {(id) => (
          <input
            id={id}
            className="o-field__input"
            dir="ltr"
            value={d.reference}
            onChange={(e) => set('reference', e.target.value)}
          />
        )}
      </Row>
      <Row labelKey={mk('fields.place')}>
        {(id) => (
          <input
            id={id}
            className="o-field__input"
            value={d.place}
            onChange={(e) => set('place', e.target.value)}
          />
        )}
      </Row>
      <Row labelKey={mk('lots.no')}>
        {(id) => (
          <input
            id={id}
            className="o-field__input"
            dir="ltr"
            inputMode="numeric"
            aria-invalid={errors.includes('lotNo') || undefined}
            value={d.lotNo}
            onChange={(e) => set('lotNo', e.target.value)}
          />
        )}
      </Row>
      <Row labelKey={mk('analyse.history.field.basis')}>
        {(id) => (
          <select id={id} className="o-field__input" value={d.basis} onChange={(e) => set('basis', e.target.value as 'ttc' | 'ht')}>
            <option value="ttc">{label(mk('analyse.price.basis.ttc'))}</option>
            <option value="ht">{label(mk('analyse.price.basis.ht'))}</option>
          </select>
        )}
      </Row>
      {errors.length > 0 && (
        <ul className="o-field__error o-mp-profile__errors" role="alert">
          {errors.map((e) => (
            <li key={e}>{label(pk(`addResult.error.${e}`))}</li>
          ))}
        </ul>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

// ---- Owner switch for Marchés > Configuration ----

export function BidPriceHelpSwitch() {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const w = useWrite();
  const q = useOp(companyBidPriceHelpStatus, {});

  if (q.isPending || q.isError || !q.data || !q.data.inPlan || !q.data.isOwner) return null;
  const on = q.data.on;

  const toggle = () => {
    void w.run(
      async () => {
        await client.callOp(companySetBidPriceHelp, { on: !on });
        await queryClient.invalidateQueries({ queryKey: [companyBidPriceHelpStatus.name] });
        await queryClient.invalidateQueries({ queryKey: [tendersBidPriceHelp.name] });
      },
      () => undefined,
      pk(on ? 'switch.disabled' : 'switch.enabled'),
    );
  };

  return (
    <section className="o-mp-config__block" aria-label={label(pk('switch.title'))}>
      <header className="o-mp-config__head">
        <h2 className="o-mp-config__title">
          <InfoLabel text={label(pk('switch.title'))} info={label(pk('switch.help'))} />
        </h2>
      </header>
      <div className="o-mp-price__switch">
        <button
          type="button"
          className={on ? 'o-btn o-btn--secondary' : 'o-btn o-btn--primary'}
          disabled={w.busy}
          aria-pressed={on}
          onClick={toggle}
        >
          {label(pk(on ? 'switch.turnOff' : 'switch.turnOn'))}
        </button>
      </div>
      <Refusal error={w.error} />
    </section>
  );
}
