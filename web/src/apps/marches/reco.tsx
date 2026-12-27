// Marchés › Appels d'offres › Recommandés (plan 2026-11-19 marches-recommendations §3.5, reshaped by Ali the same day
// "like LinkedIn recommending jobs"; Odoo look, Mosaid brand, no LinkedIn asset): M-MP-07 the feed "Recommandés pour
// vous" — tabs Pour vous · Suivis · Masqués · Écartés, sort, filter chips, saved searches (Mes alertes), the profile
// completeness meter — and M-MP-08 the notice detail beside it on a desktop (on a phone a tapped card opens it):
// facts, quick actions, "Pourquoi cet avis vous est recommandé" and "Avis similaires". Also the notice sheet's tab
// "Recommandation" (NoticeRecoTab). Rules:
// - the score, the match counts, the order, isNew, J-n and every date are the server's (marches_reco.*); nothing is
//   computed from a clock here; each reason's sentence is built in reco-logic.ts from its code and data;
// - imported notice text stays plain text (React text nodes);
// - Suivre / Masquer / Créer l'appel d'offres only with canManage (the server's tenders.manage); "Créer" is the
//   existing tenders.create_from_notice (notices.tsx FollowButton); Masquer's reason is optional;
// - marches_reco.seen is called once when the screen opens (its error ignored: a read-only company);
// - no profile yet: the 4-step set-up card with the server's suggestions instead of the feed;
// - standing line: the indication is Mosaid's, the decision is the company's.
import {
  marchesRecoAlertDelete,
  marchesRecoAlertOpen,
  marchesRecoAlertSave,
  marchesRecoAlertsList,
  marchesRecoCapacity,
  marchesRecoGet,
  marchesRecoList,
  marchesRecoMark,
  marchesRecoPaperAlerts,
  marchesRecoProfileGet,
  marchesRecoSeen,
  marchesRecoSimilar,
  marchesRecoUnmark,
  RECO_REGIONS,
  RecoDismissReason,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useSearchParams } from 'react-router';
import { opKey, useApiClient, useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText } from '../../views/form/parse';
import { Pager } from '../../views/Pager';
import { InfoLabel } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { grants } from '../permissions';
import { CONTENT_EVENT_MS, contentKey, withTenderEvent } from './events';
import { buyerText, localText } from './logic';
import { FollowButton, ImportStatus, TENDERS_BASE } from './notices';
import { stripNoticeHtml } from './notice-text';
import {
  alertDraft,
  alertInput,
  cautionsPct,
  completenessText,
  daysText,
  docTypeText,
  feedOf,
  filtered,
  footText,
  listInput,
  matchLine,
  matchWord,
  NATURES,
  nextParams,
  pointsText,
  PROFILE_URL,
  reasonName,
  reasonSentence,
  recoButtons,
  SCOPES,
  setAsideShort,
  setupSteps,
  SORTS,
  tierTone,
  tradeLine,
  type Alert,
  type AlertDraft,
  type AlertError,
  type FeedState,
  type Nature,
  type Reason,
  type RecoDetail,
  type RecoRow,
  type Sort,
} from './reco-logic';
import { RowActions } from './row-actions';
import { DeadlineChip, mk, mt, Refusal, Row, useWrite } from './ui';

const rk = (s: string) => mk(`reco.${s}`);
const PAGE_SIZE = 50;
type DismissReason = (typeof RecoDismissReason.options)[number];
type AlertTender = OpOutput<typeof marchesRecoPaperAlerts>['papers'][number]['tenders'][number];
type NoticeLike = RecoRow;

const WIDE = '(min-width: 768px)';
const wideNow = () => typeof window.matchMedia !== 'function' || window.matchMedia(WIDE).matches;
/** Desktop = split view (list left, detail right); a phone shows one at a time. Follows the frame (rotation, resize). */
function useWide(): boolean {
  return useSyncExternalStore(
    (changed) => {
      if (typeof window.matchMedia !== 'function') return () => undefined;
      const m = window.matchMedia(WIDE);
      m.addEventListener?.('change', changed);
      return () => m.removeEventListener?.('change', changed);
    },
    wideNow,
    () => true,
  );
}

// ---- small pieces ---------------------------------------------------------------------------------------

/** "Très bon match" / "Bon match" / "Match faible" in the tier's colour; a notice not ranked shows its status. */
export function MatchBadge({ reco }: { reco: Pick<RecoDetail, 'tier' | 'status'> }) {
  const word = matchWord(reco.tier);
  return (
    <span className="o-mp-reco__match" data-tone={reco.tier ? tierTone(reco.tier) : 'grey'}>
      {word ?? mt(`reco.status.${reco.status === 'classe' ? 'profil_incomplet' : reco.status}`)}
    </span>
  );
}

/** "92 / 100" in the tier's colour (the detail and the notice sheet's tab). */
export function ScoreBadge({ reco }: { reco: Pick<RecoDetail, 'score' | 'tier' | 'status'> }) {
  if (reco.score === null || reco.tier === null) return null;
  return (
    <span className="o-mp-reco__score" data-tone={tierTone(reco.tier)} title={mt('reco.scoreTitle', { score: reco.score, tier: mt(`reco.tier.${reco.tier}`) })}>
      {mt('reco.score', { score: reco.score })}
    </span>
  );
}

function tenderList(ts: readonly AlertTender[]): string {
  return ts.map((t) => (t.daysLeft === null ? t.reference : mt('reco.watch.tender', { ref: t.reference, chip: daysText(t.daysLeft) }))).join(', ');
}

const amountTtc = (c: number | null) => (c === null ? mt('reco.missing') : mt('reco.amountTtc', { amount: formatMoney(c) }));

// ---- reasons (M-MP-08) ----------------------------------------------------------------------------------

/** One line per criterion (✓ / ✗ / ? / grey inconnu, name, "15 / 20", the sentence), set-aside rules, foot, standing line. */
export function RecoReasons({ detail, hasProfile, canManage }: { detail: RecoDetail; hasProfile: boolean; canManage: boolean }) {
  const label = useLabel();
  return (
    <div className="o-mp-reco__why">
      {!hasProfile && <p className="o-mp-muted">{label(rk('panel.noProfile'))}</p>}
      {detail.setAside.length > 0 && (
        <section className="o-mp-reco__aside-rules" aria-label={label(rk('panel.setAside'))}>
          <h4 className="o-mp-reco__subtitle">{label(rk('panel.setAside'))}</h4>
          <ul className="o-mp-reco__rows">
            {detail.setAside.map((r, i) => (
              <ReasonRow key={`${r.code}-${i}`} r={r} />
            ))}
          </ul>
        </section>
      )}
      {detail.reasons.length > 0 && (
        <ul className="o-mp-reco__rows" aria-label={label(rk('panel.title'))}>
          {detail.reasons.map((r, i) => (
            <ReasonRow key={`${r.code}-${i}`} r={r} />
          ))}
        </ul>
      )}
      <p className="o-mp-reco__foot" role="status">
        {footText(detail)}
      </p>
      {canManage && (
        <Link className="o-btn o-btn--secondary o-mp-reco__edit" to={PROFILE_URL}>
          {label(rk('panel.editProfile'))}
        </Link>
      )}
      <p className="o-mp-reco__standing">{label(rk('standing'))}</p>
    </div>
  );
}

function ReasonRow({ r }: { r: Reason }) {
  const points = pointsText(r);
  const weight = r.weight === 0 ? mt('reco.panel.ignored') : r.weight === 2 ? mt('reco.panel.important') : null;
  return (
    <li className="o-mp-reco__row" data-state={r.state} data-code={r.code}>
      {/* D42: one line per criterion, the sentence on tap; what counts against or is to check stays open. */}
      <details open={r.state === 'contre' || r.state === 'a_verifier'}>
        <summary>
          <span className="o-mp-reco__row-head">
            <span className="o-mp-reco__sign" aria-hidden="true">
              {mt(`reco.sign.${r.state}`)}
            </span>
            <span className="o-mp-reco__name">{reasonName(r)}</span>
            <span className="o-mp-reco__state">{mt(`reco.state.${r.state}`)}</span>
            {points && (
              <span className="o-mp-reco__points" dir="ltr">
                {points}
              </span>
            )}
          </span>
        </summary>
        <span className="o-mp-reco__sentence">{reasonSentence(r)}</span>
        {weight && <span className="o-mp-reco__weight">{weight}</span>}
      </details>
    </li>
  );
}

/** M-MP-06 tab "Recommandation": the same reasons for the notice opened. */
export function NoticeRecoTab({ rec }: { rec: { id: string } }) {
  const canManage = grants(usePermissions(), ['tenders.manage']);
  const q = useOp(marchesRecoGet, { noticeId: rec.id });
  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="o-mp-reco__tab">
      <div className="o-mp-reco__scoreline">
        <MatchBadge reco={q.data.reco} />
        <ScoreBadge reco={q.data.reco} />
        {q.data.reco.confidence && <span className="o-mp-muted">{mt(`reco.confidence.${q.data.reco.confidence}`)}</span>}
      </div>
      <RecoReasons detail={q.data.reco} hasProfile={q.data.hasProfile} canManage={canManage} />
    </div>
  );
}

// ---- quick actions --------------------------------------------------------------------------------------

/** Suivre / Ne plus suivre · Masquer / Afficher à nouveau · Créer (or Ouvrir) l'appel d'offres. */
function Actions({ row, canManage, onHide }: { row: NoticeLike; canManage: boolean; onHide: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const buttons = recoButtons(row, canManage);
  if (buttons.length === 0) return null;
  return (
    <>
      <div className="o-mp-reco__actions" role="group" aria-label={mt('reco.buttonsFor', { ref: row.reference ?? '' })}>
        {buttons.map((b) => {
          switch (b) {
            case 'follow':
              return (
                <button key={b} type="button" className="o-btn o-btn--secondary" disabled={w.busy} onClick={() => void w.run(() => client.callOp(marchesRecoMark, { noticeId: row.id, mark: 'suivi', reason: null, note: null }), () => undefined, rk('done.suivi'))}>
                  {label(rk('buttons.follow'))}
                </button>
              );
            case 'unfollow':
              return (
                <button key={b} type="button" className="o-btn o-btn--secondary o-mp-reco__following" disabled={w.busy} onClick={() => void w.run(() => client.callOp(marchesRecoUnmark, { noticeId: row.id }), () => undefined, rk('done.unmark'))}>
                  {label(rk('buttons.unfollow'))}
                </button>
              );
            case 'hide':
              return (
                <button key={b} type="button" className="o-btn o-btn--secondary" onClick={onHide}>
                  {label(rk('buttons.hide'))}
                </button>
              );
            case 'unhide':
              return (
                <button key={b} type="button" className="o-btn o-btn--secondary" disabled={w.busy} onClick={() => void w.run(() => client.callOp(marchesRecoUnmark, { noticeId: row.id }), () => undefined, rk('done.unmark'))}>
                  {label(rk('buttons.unhide'))}
                </button>
              );
            case 'create':
              return <FollowButton key={b} n={row} labelKey={rk('buttons.create')} />;
            case 'openTender':
              return (
                <Link key={b} className="o-btn o-btn--secondary" to={`${TENDERS_BASE}/${row.followedTenderId}`}>
                  {label(rk('buttons.openTender'))}
                </Link>
              );
          }
        })}
      </div>
      <Refusal error={w.error} />
    </>
  );
}

function HideDialog({ row, onClose }: { row: NoticeLike; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [reason, setReason] = useState<DismissReason | ''>('');
  const [note, setNote] = useState('');
  const submit = () => void w.run(() => client.callOp(marchesRecoMark, { noticeId: row.id, mark: 'masque', reason: reason || null, note: note.trim() || null }), onClose, rk('done.masque'));
  return (
    <Dialog
      title={label(rk('hide.title'))}
      onClose={onClose}
      buttons={[
        { label: label(rk('hide.confirm')), primary: true, disabled: w.busy, onClick: submit },
        { label: label('views:dialog.cancel' as LabelKey), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text o-mp-reco__dialog-notice">
        <strong>{row.reference}</strong>
        <span>{row.object ? stripNoticeHtml(row.object) : ''}</span>
      </p>
      <p className="o-mp-muted">{label(rk('hide.body'))}</p>
      <Row labelKey={rk('hide.reason')} info={label(rk('hide.reasonInfo'))}>
        {(id) => (
          <select id={id} className="o-field__input" value={reason} onChange={(e) => setReason(e.target.value as DismissReason)}>
            <option value="">{label(rk('hide.none'))}</option>
            {RecoDismissReason.options.map((r) => (
              <option key={r} value={r}>
                {label(rk(`dismissReason.${r}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={rk('hide.note')}>{(id) => <textarea id={id} className="o-field__input" maxLength={300} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Row>
      <Refusal error={w.error} />
    </Dialog>
  );
}

// ---- M-MP-07 card ---------------------------------------------------------------------------------------

function RecoCard({ row, selected, canManage, onOpen, onHide }: { row: RecoRow; selected: boolean; canManage: boolean; onOpen: () => void; onHide: () => void }) {
  const label = useLabel();
  const r = row.reco;
  const line = matchLine(r);
  const trade = tradeLine(r);
  const cleanObject = row.object ? stripNoticeHtml(row.object) : null;
  const ref = row.reference ?? cleanObject ?? '';
  return (
    <article className="o-mp-reco__card" aria-label={ref} aria-current={selected || undefined} data-selected={selected || undefined}>
      <div className="o-mp-reco__card-top">
        <MatchBadge reco={r} />
        {r.isNew && <span className="o-mp-reco__new">{label(rk('isNew'))}</span>}
        {r.aiRead?.ia && (
          <span className="o-mp-reco__ia" title={label(rk('iaChipTitle'))}>
            {label(rk('iaChip'))}
          </span>
        )}
        <DeadlineChip daysLeft={row.daysLeft} chip={row.deadlineChip} local={row.submissionDeadlineLocal} />
      </div>
      <button type="button" className="o-mp-reco__card-open" aria-label={mt('reco.buttons.open', { ref })} onClick={onOpen}>
        <span className="o-mp-reco__card-buyer">{buyerText(row) ?? label(rk('missing'))}</span>
        <span className="o-mp-reco__card-object">{cleanObject ?? label(rk('missing'))}</span>
      </button>
      <p className="o-mp-reco__card-facts">
        <span>{row.reference}</span>
        {row.place && <span>{row.place}</span>}
        <span>{mt('reco.estimate')}</span>
        <strong>{amountTtc(row.estimateCentimes)}</strong>
        <span>{mt('reco.caution')}</span>
        <strong>{amountTtc(row.cautionCentimes)}</strong>
      </p>
      {line && (
        <p className="o-mp-reco__card-line">
          {line}
        </p>
      )}
      {trade && (
        <p className="o-mp-reco__card-trade" title={mt('reco.tradeTitle')}>
          {trade}
        </p>
      )}
      {r.status === 'ecarte_auto' && r.setAside.length > 0 && (
        <p className="o-mp-reco__card-aside" title={r.setAside.map(reasonSentence).join(' ')}>
          {r.setAside.map((x) => `${mt('reco.sign.contre')} ${setAsideShort(x)}`).join(' · ')}
        </p>
      )}
      {r.mark && (
        <p className="o-mp-muted o-mp-reco__mark">
          {[mt(`reco.marked.${r.mark.mark}`, { at: localText(r.mark.markedAtLocal) }), r.mark.reason ? mt(`reco.dismissReason.${r.mark.reason}`) : null, r.mark.note].filter(Boolean).join(' · ')}
        </p>
      )}
      <Actions row={row} canManage={canManage} onHide={onHide} />
    </article>
  );
}

// ---- M-MP-08 detail -------------------------------------------------------------------------------------

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <div className="o-mp-reco__fact">
      <dt>{name}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Detail({ noticeId, canManage, wide, onBack, onOpen, onHide }: { noticeId: string; canManage: boolean; wide: boolean; onBack: () => void; onOpen: (id: string) => void; onHide: (row: NoticeLike) => void }) {
  const label = useLabel();
  const q = useOp(marchesRecoGet, { noticeId });
  const back = !wide && (
    <button type="button" className="o-btn o-btn--link o-mp-reco__back" onClick={onBack}>
      {label(rk('buttons.back'))}
    </button>
  );
  if (q.isPending)
    return (
      <section className="o-mp-reco__detail">
        {back}
        <Loading rows={6} />
      </section>
    );
  if (q.isError)
    return (
      <section className="o-mp-reco__detail">
        {back}
        <ErrorState error={q.error} onRetry={() => void q.refetch()} message={label(rk('detail.error'))} />
      </section>
    );
  const n = q.data.notice;
  const d = q.data.reco;
  // the summary fields the actions read (mark, status) come from the detail; the rest is the notice
  const row = { ...n, reco: { ...d, topReasons: [], matchedWords: [] } } as NoticeLike;
  const line = matchLine(d);
  const cleanObject = n.object ? stripNoticeHtml(n.object) : null;
  return (
    <section className="o-mp-reco__detail" aria-label={n.reference ?? cleanObject ?? label(rk('title'))}>
      {back}
      <header className="o-mp-reco__detail-head">
        <div className="o-mp-reco__scoreline">
          <MatchBadge reco={d} />
          {d.isNew && <span className="o-mp-reco__new">{label(rk('isNew'))}</span>}
          <ScoreBadge reco={d} />
          {d.confidence && <span className="o-mp-muted">{mt(`reco.confidence.${d.confidence}`)}</span>}
          <DeadlineChip daysLeft={n.daysLeft} chip={n.deadlineChip} local={n.submissionDeadlineLocal} />
        </div>
        {line && <p className="o-mp-reco__card-line">{line}</p>}
        <h2 className="o-mp-reco__detail-title">{cleanObject ?? label(rk('missing'))}</h2>
        <p className="o-mp-reco__detail-buyer">{[buyerText(n), n.reference].filter(Boolean).join(' · ')}</p>
      </header>
      <dl className="o-mp-reco__facts">
        <Fact name={mt('reco.place')} value={n.place ?? mt('reco.missing')} />
        <Fact name={mt('reco.deadline')} value={n.submissionDeadlineLocal ? localText(n.submissionDeadlineLocal) : mt('reco.missing')} />
        <Fact name={mt('reco.estimate')} value={amountTtc(n.estimateCentimes)} />
        <Fact name={mt('reco.caution')} value={amountTtc(n.cautionCentimes)} />
        <Fact name={mt('reco.qualification')} value={n.qualificationText ?? mt('reco.missing')} />
      </dl>
      <div className="o-mp-reco__detail-actions">
        <Actions row={row} canManage={canManage} onHide={() => onHide(row)} />
        <a className="o-btn o-btn--link" href={n.portalUrl} target="_blank" rel="noopener noreferrer">
          {label(rk('buttons.portal'))}
        </a>
      </div>
      <section className="o-mp-reco__block" aria-label={label(rk('detail.why'))}>
        <h3 className="o-mp-reco__block-title">{label(rk('detail.why'))}</h3>
        <RecoReasons detail={d} hasProfile={q.data.hasProfile} canManage={canManage} />
      </section>
      <Similar noticeId={noticeId} onOpen={onOpen} />
    </section>
  );
}

function Similar({ noticeId, onOpen }: { noticeId: string; onOpen: (id: string) => void }) {
  const label = useLabel();
  const q = useOp(marchesRecoSimilar, { noticeId });
  let body;
  if (q.isPending) body = <Loading rows={2} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.rows.length === 0) body = <p className="o-mp-muted">{label(rk('detail.similarNone'))}</p>;
  else
    body = (
      <ul className="o-mp-reco__similar">
        {q.data.rows.map((s) => {
          const cleanObj = s.object ? stripNoticeHtml(s.object) : '';
          return (
            <li key={s.id}>
              <button type="button" className="o-mp-reco__similar-item" aria-label={mt('reco.buttons.open', { ref: s.reference ?? cleanObj })} onClick={() => onOpen(s.id)}>
                <span className="o-mp-reco__card-top">
                  <MatchBadge reco={s.reco} />
                  <DeadlineChip daysLeft={s.daysLeft} chip={s.deadlineChip} />
                </span>
                <span className="o-mp-reco__card-object">{cleanObj}</span>
                <span className="o-mp-muted">{[buyerText(s), s.place].filter(Boolean).join(' · ')}</span>
                <span className="o-mp-muted">{mt('reco.detail.shared', { words: s.sharedWords.join(', ') })}</span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  return (
    <section className="o-mp-reco__block" aria-label={label(rk('detail.similar'))}>
      <h3 className="o-mp-reco__block-title">{label(rk('detail.similar'))}</h3>
      {body}
    </section>
  );
}

// ---- "À surveiller" -------------------------------------------------------------------------------------

function WatchStrip() {
  const label = useLabel();
  const papers = useOp(marchesRecoPaperAlerts, {});
  const cap = useOp(marchesRecoCapacity, {});
  if (papers.isPending || cap.isPending) return null;
  if (papers.isError || cap.isError)
    return (
      <p className="o-mp-reco__watch o-mp-muted" role="status">
        {label(rk('watch.error'))}
      </p>
    );
  const lines = [
    ...papers.data.papers.map((p) => ({ key: `p-${p.docType}`, tone: 'red', text: mt('reco.watch.paper', { doc: docTypeText(p.docType), state: mt(`reco.watch.paperState.${p.state}`), tenders: tenderList(p.tenders) }) })),
    ...papers.data.certificates.map((c) => ({
      key: `c-${c.qualificationId}`,
      tone: 'orange',
      text: mt('reco.watch.certificate', { code: [c.sectorCode, c.qualificationCode].filter(Boolean).join(' '), date: dateText(c.expiresOn), tenders: tenderList(c.tenders) }),
    })),
    ...cap.data.busyWeeks.map((b) => ({ key: `w-${b.from}`, tone: 'orange', text: mt('reco.watch.busyWeek', { count: b.count, from: dateText(b.from), to: dateText(b.to), tenders: tenderList(b.tenders) }) })),
  ];
  const c = cap.data.cautions;
  const pct = cautionsPct(c);
  const showCautions = c.blockedCentimes > 0 || c.toSetUpCentimes > 0 || c.ceilingCentimes !== null;
  if (lines.length === 0 && !showCautions) return null;
  const cautionsText = [
    c.ceilingCentimes !== null ? mt('reco.watch.cautionsLine', { blocked: formatMoney(c.blockedCentimes), ceiling: formatMoney(c.ceilingCentimes) }) : mt('reco.watch.cautionsNoCeiling', { blocked: formatMoney(c.blockedCentimes) }),
    c.toSetUpCentimes > 0 ? mt('reco.watch.toSetUp', { amount: formatMoney(c.toSetUpCentimes) }) : null,
    c.headroomCentimes !== null ? mt('reco.watch.headroom', { amount: formatMoney(c.headroomCentimes) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section className="o-mp-reco__watch" aria-label={label(rk('watch.title'))}>
      <h2 className="o-mp-reco__subtitle">{label(rk('watch.title'))}</h2>
      {lines.length > 0 && (
        <ul className="o-mp-reco__watch-list">
          {lines.map((l) => (
            <li key={l.key} className="o-mp-reco__watch-line" data-tone={l.tone}>
              {l.text}
            </li>
          ))}
        </ul>
      )}
      {showCautions && (
        <div className="o-mp-reco__cautions">
          <span className="o-mp-reco__cautions-name">{label(rk('watch.cautions'))}</span>
          {pct !== null && (
            <span className="o-mp-reco__bar" data-full={pct >= 100 || undefined} aria-hidden="true">
              <span className="o-mp-reco__bar-fill" style={{ inlineSize: `${pct}%` }} />
            </span>
          )}
          <span className="o-mp-reco__cautions-text">{cautionsText}</span>
        </div>
      )}
    </section>
  );
}

// ---- set-up card, completeness ------------------------------------------------------------------------------

function SetupCard({ pg }: { pg: OpOutput<typeof marchesRecoProfileGet> }) {
  const label = useLabel();
  return (
    <section className="o-mp-reco__setup" aria-label={label(rk('setup.title'))}>
      <h2 className="o-mp-reco__setup-title">
        <InfoLabel text={label(rk('setup.title'))} info={label(rk('setup.help'))} />
      </h2>
      <ol className="o-mp-reco__steps">
        {setupSteps(pg.suggestions).map((s) => (
          <li key={s.n} className="o-mp-reco__step">
            <span className="o-mp-reco__step-n" aria-hidden="true">
              {s.n}
            </span>
            <span className="o-mp-reco__step-text">
              <strong>{s.title}</strong>
              <span className="o-mp-muted">{s.hint}</span>
            </span>
          </li>
        ))}
      </ol>
      {pg.canManage ? (
        <Link className="o-btn o-btn--primary" to={PROFILE_URL}>
          {label(rk('setup.start'))}
        </Link>
      ) : (
        <p className="o-mp-muted">{label(rk('setup.askManager'))}</p>
      )}
    </section>
  );
}

function Completeness({ pg }: { pg: OpOutput<typeof marchesRecoProfileGet> }) {
  const label = useLabel();
  if (pg.profile === null || pg.completenessPct >= 100) return null;
  const t = completenessText(pg);
  return (
    <section className="o-mp-reco__complete" aria-label={t.label}>
      <span className="o-mp-reco__complete-label">{t.label}</span>
      <span className="o-mp-reco__bar o-mp-reco__bar--wide" role="progressbar" aria-label={t.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pg.completenessPct}>
        <span className="o-mp-reco__bar-fill" style={{ inlineSize: `${pg.completenessPct}%` }} />
      </span>
      {t.next &&
        (pg.canManage ? (
          <Link className="o-mp-reco__complete-next" to={PROFILE_URL}>
            {t.next}
          </Link>
        ) : (
          <span className="o-mp-muted">{t.next}</span>
        ))}
      {pg.canManage && !t.next && (
        <Link className="o-mp-reco__complete-next" to={PROFILE_URL}>
          {label(rk('completeness.edit'))}
        </Link>
      )}
    </section>
  );
}

// ---- Alertes --------------------------------------------------------------------------------------------

function AlertDialog({ alert, onClose }: { alert: Alert | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [d, setD] = useState<AlertDraft>(() => alertDraft(alert));
  const [errors, setErrors] = useState<AlertError[]>([]);
  const [refused, setRefused] = useState<string[]>([]);
  const set = <K extends keyof AlertDraft>(k: K, v: AlertDraft[K]) => (setD((x) => ({ ...x, [k]: v })), setErrors([]));
  const submit = () => {
    const r = alertInput(d);
    setRefused(r.refused);
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    const alertId = alert?.id ?? null;
    void w.run(() => withTenderEvent(contentKey('reco.alert', alertId ?? 'new', r.fields), (clientEventId) => client.callOp(marchesRecoAlertSave, { clientEventId, alertId, fields: r.fields }), CONTENT_EVENT_MS), onClose, rk('alerts.saved'));
  };
  return (
    <Dialog
      title={label(rk(alert ? 'alerts.dialogEdit' : 'alerts.dialogNew'))}
      onClose={onClose}
      buttons={[
        { label: label(rk('alerts.save')), primary: true, disabled: w.busy, onClick: submit },
        { label: label('views:dialog.cancel' as LabelKey), onClick: onClose },
      ]}
    >
      <Row labelKey={rk('alerts.label')}>{(id) => <input id={id} className="o-field__input" maxLength={80} value={d.label} onChange={(e) => set('label', e.target.value)} />}</Row>
      <Row labelKey={rk('alerts.words')}>{(id) => <input id={id} className="o-field__input" value={d.words} onChange={(e) => set('words', e.target.value)} />}</Row>
      <Row labelKey={rk('alerts.region')}>
        {(id) => (
          <select id={id} className="o-field__input" value={d.regionCode} onChange={(e) => set('regionCode', e.target.value)}>
            <option value="">{label(rk('alerts.anyRegion'))}</option>
            {RECO_REGIONS.map((r) => (
              <option key={r.code} value={r.code}>
                {mt(`configRegion.${r.code}`, { defaultValue: r.name })}
              </option>
            ))}
          </select>
        )}
      </Row>
      <div className="o-field">
        <span className="o-field__label">{label(rk('alerts.natures'))}</span>
        <div className="o-field__value o-mp-profile__natures" role="group" aria-label={label(rk('alerts.natures'))}>
          {NATURES.map((n) => (
            <label key={n} className="o-mp-profile__check">
              <input type="checkbox" checked={d.natures.includes(n)} onChange={(e) => set('natures', e.target.checked ? [...d.natures, n] : d.natures.filter((x) => x !== n))} />
              {mt(`nature.${n}`)}
            </label>
          ))}
        </div>
      </div>
      <Row labelKey={rk('alerts.min')}>{(id) => <input id={id} className="o-field__input" dir="ltr" inputMode="decimal" value={d.min} onChange={(e) => set('min', e.target.value)} />}</Row>
      <Row labelKey={rk('alerts.max')}>{(id) => <input id={id} className="o-field__input" dir="ltr" inputMode="decimal" value={d.max} onChange={(e) => set('max', e.target.value)} />}</Row>
      {errors.length > 0 && (
        <ul className="o-field__error o-mp-profile__errors" role="alert">
          {errors.map((e) => (
            <li key={e}>{mt(`reco.alerts.error.${e}`, { words: refused.join(', ') })}</li>
          ))}
        </ul>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

function Alerts({ active, onOpen }: { active: string | null; onOpen: (a: Alert) => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const q = useOp(marchesRecoAlertsList, {});
  const [editing, setEditing] = useState<Alert | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Alert | null>(null);
  let body;
  if (q.isPending) body = <Loading rows={1} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.alerts.length === 0) body = <p className="o-mp-muted">{label(rk('alerts.none'))}</p>;
  else
    body = (
      <ul className="o-mp-reco__alerts">
        {q.data.alerts.map((a) => (
          <li key={a.id} className="o-mp-reco__alert" data-active={a.id === active || undefined}>
            <button type="button" className="o-mp-reco__alert-open" aria-label={mt('reco.alerts.open', { name: a.label })} aria-pressed={a.id === active} onClick={() => onOpen(a)}>
              <span className="o-mp-reco__alert-name">{a.label}</span>
              <span className="o-mp-muted">{mt('reco.alerts.matchCount', { count: a.matchCount })}</span>
              {a.newCount > 0 && <span className="o-mp-reco__new">{mt('reco.alerts.newCount', { count: a.newCount })}</span>}
            </button>
            <button type="button" className="o-btn o-btn--link" aria-label={mt('reco.alerts.edit', { name: a.label })} onClick={() => setEditing(a)}>
              {label(mk('edit'))}
            </button>
            <RowActions name={a.label} actions={[{ label: mt('reco.alerts.delete', { name: a.label }), onSelect: () => setDeleting(a) }]} />
          </li>
        ))}
      </ul>
    );
  return (
    <section className="o-mp-reco__alerts-block" aria-label={label(rk('alerts.title'))}>
      <div className="o-mp-reco__alerts-head">
        <h2 className="o-mp-reco__subtitle">{label(rk('alerts.title'))}</h2>
        <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing('new')}>
          {label(rk('alerts.add'))}
        </button>
      </div>
      {body}
      {editing && <AlertDialog alert={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <Dialog
          title={label(rk('alerts.deleteTitle'))}
          onClose={() => setDeleting(null)}
          buttons={[
            { label: label(mk('delete')), destructive: true, disabled: w.busy, onClick: () => void w.run(() => client.callOp(marchesRecoAlertDelete, { alertId: deleting.id }), () => setDeleting(null), rk('alerts.deleted')) },
            { label: label('views:dialog.cancel' as LabelKey), onClick: () => setDeleting(null) },
          ]}
        >
          <p className="o-mp-dialog__text">{mt('reco.alerts.deleteBody', { name: deleting.label })}</p>
          <Refusal error={w.error} />
        </Dialog>
      )}
    </section>
  );
}

// ---- M-MP-07 page ---------------------------------------------------------------------------------------

export function RecoPage() {
  const label = useLabel();
  const a = useAction();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const wide = useWide();
  const [params, setParams] = useSearchParams();
  const s = feedOf(params);
  const page = Math.max(1, Number(params.get('p')) || 1);
  const [hiding, setHiding] = useState<NoticeLike | null>(null);
  const sortId = useId();
  const seen = useRef(false);
  useEffect(() => {
    // the visit moves the "Nouveau" cursor; a read-only company cannot write it: nothing to say
    if (seen.current) return;
    seen.current = true;
    client.callOp(marchesRecoSeen, {}).catch(() => undefined);
  }, [client]);
  const pg = useOp(marchesRecoProfileGet, {});
  const list = useOp(marchesRecoList, listInput(s, (page - 1) * PAGE_SIZE, PAGE_SIZE), { keepPrevious: true });
  const alerts = useOp(marchesRecoAlertsList, {});
  const canManage = pg.data?.canManage ?? false;
  const go = (patch: Partial<FeedState>, push = false) => setParams(nextParams(s, page, patch), { replace: !push });
  const rows = list.data?.rows ?? [];
  const selected = s.noticeId ?? (wide ? (rows[0]?.id ?? null) : null);
  const activeAlert = s.alertId ? (alerts.data?.alerts.find((x) => x.id === s.alertId) ?? null) : null;
  const openAlert = (x: Alert) => {
    go({ alertId: x.id, noticeId: null, scope: 'pour_vous' });
    // its new count drops to 0 (read again after); a refusal changes nothing on screen
    client
      .callOp(marchesRecoAlertOpen, { alertId: x.id })
      .then(() => queryClient.invalidateQueries({ queryKey: opKey(marchesRecoAlertsList, {}) }))
      .catch(() => undefined);
  };
  const toggle = (patch: Partial<FeedState>) => go({ ...patch, noticeId: null });

  let body;
  if (pg.isPending || list.isPending) body = <Loading rows={4} />;
  else if (pg.isError) body = <ErrorState error={pg.error} onRetry={() => void pg.refetch()} />;
  else if (list.isError) body = <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  else if (s.scope === 'pour_vous' && (!list.data.hasProfile || pg.data.profile === null)) body = <SetupCard pg={pg.data} />;
  else if (list.data.total === 0) body = <Empty title={label(rk(filtered(s) ? 'empty.filtered' : `empty.${s.scope}`))} help={s.scope === 'pour_vous' ? label(rk('empty.help')) : undefined} />;
  else
    body = (
      <div className="o-mp-reco__cards" aria-busy={list.isPlaceholderData || undefined}>
        {rows.map((row) => (
          <RecoCard key={row.id} row={row} selected={wide && row.id === selected} canManage={canManage} onOpen={() => go({ noticeId: row.id }, true)} onHide={() => setHiding(row)} />
        ))}
      </div>
    );

  const detail = selected ? (
    <Detail noticeId={selected} canManage={canManage} wide={wide} onBack={() => go({ noticeId: null })} onOpen={(id) => go({ noticeId: id }, true)} onHide={setHiding} />
  ) : (
    <p className="o-mp-muted o-mp-reco__pick">{label(rk('detail.pick'))}</p>
  );
  const listColumn = (
    <div className="o-mp-reco__list-col">
      <details className="o-mp-reco-options">
        <summary>{mt('profileAlerts', { n: pg.data?.completenessPct ?? 0 })}</summary>
        {pg.data && <Completeness pg={pg.data} />}
        <Alerts active={s.alertId} onOpen={openAlert} />
      </details>
      {activeAlert && (
        <p className="o-mp-reco__alert-filter" role="status">
          <span>{mt('reco.alerts.filtering', { name: activeAlert.label })}</span>
          <button type="button" className="o-btn o-btn--link" onClick={() => toggle({ alertId: null })}>
            {label(rk('alerts.clear'))}
          </button>
        </p>
      )}
      {list.data && list.data.total > 0 && <p className="o-mp-muted o-mp-reco__count">{mt('reco.count', { count: list.data.total })}</p>}
      {body}
      <WatchStrip />
      <ImportStatus />
      <p className="o-mp-reco__standing">{label(rk('standing'))}</p>
    </div>
  );

  return (
    <div className="o-list-view o-mp-page o-mp-reco" data-layout={wide ? 'split' : 'single'} data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel
        start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />}
        end={list.data && list.data.total > PAGE_SIZE ? <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={(p) => setParams((x) => (x.set('p', String(p)), x), { replace: true })} /> : null}
      />
      {(wide || !selected) && (
        <div className="o-mp-reco__toolbar">
          <div className="o-mp-reco__tabs" role="group" aria-label={label(rk('scopes'))}>
            {SCOPES.map((x) => (
              <button key={x} type="button" className="o-mp-reco__tab-btn" aria-pressed={x === s.scope} onClick={() => toggle({ scope: x })}>
                {label(rk(`scope.${x}`))}
              </button>
            ))}
          </div>
          <div className="o-mp-reco__filters" role="group" aria-label={label(rk('filters.label'))}>
            {NATURES.map((n) => (
              <button key={n} type="button" className="o-mp-reco__chip-btn" aria-pressed={s.natures.includes(n)} onClick={() => toggle({ natures: s.natures.includes(n) ? s.natures.filter((x) => x !== n) : [...s.natures, n as Nature] })}>
                {mt(`nature.${n}`)}
              </button>
            ))}
            <button type="button" className="o-mp-reco__chip-btn" aria-pressed={s.newOnly} onClick={() => toggle({ newOnly: !s.newOnly })}>
              {label(rk('filters.nouveaux'))}
            </button>
            <button type="button" className="o-mp-reco__chip-btn" aria-pressed={s.dueWeek} title={label(rk('filters.semaineTitle'))} onClick={() => toggle({ dueWeek: !s.dueWeek })}>
              {label(rk('filters.semaine'))}
            </button>
            {/* tender agent V1: only while the company's switch is on (the rows then carry aiRead) */}
            {(s.aiOnly || rows.some((x) => x.reco.aiRead !== undefined)) && (
              <button type="button" className="o-mp-reco__chip-btn" aria-pressed={s.aiOnly} onClick={() => toggle({ aiOnly: !s.aiOnly })}>
                {label(rk('filters.ia'))}
              </button>
            )}
          </div>
          <label className="o-mp-reco__sort" htmlFor={sortId}>
            <span className="o-mp-muted">{label(rk('sort.label'))}</span>
            <select id={sortId} className="o-field__input" value={s.sort} onChange={(e) => toggle({ sort: e.target.value as Sort })}>
              {SORTS.map((x) => (
                <option key={x} value={x}>
                  {label(rk(`sort.${x}`))}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <div className="o-content o-mp-reco__content">
        {wide ? (
          <div className="o-mp-reco__split">
            {listColumn}
            <div className="o-mp-reco__detail-col">{detail}</div>
          </div>
        ) : selected ? (
          detail
        ) : (
          listColumn
        )}
      </div>
      {hiding && <HideDialog row={hiding} onClose={() => setHiding(null)} />}
    </div>
  );
}
