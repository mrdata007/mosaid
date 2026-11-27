// Tender agent V1 (spec agent-tenders-2026-11-27.md §5 "Notice sheet"): the block "Ce que l'IA a lu" on a public
// notice. Shown only while the company's switch marches_veille is on (notice_ai.get answers null otherwise: nothing
// at all is drawn). Rules:
// - each item = an icon + a short catalogue sentence (FR / AR, readable aloud, <= 12 words) + the notice's OWN words
//   (the source span, never the model's) in grey inside <bdi> (bidi-isolated; React text: escaped);
// - "Pas encore lu par l'IA", "Lecture IA écartée", "Lu par l'IA le … — à vérifier";
// - "Signaler une erreur": a fixed list of reasons (codes, no free text) -> notice_ai.report.
import { noticeAiGet, noticeAiReport, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { useLabel } from '../../shell/context';
import { localText } from './logic';
import { mk, mt, Refusal, useWrite } from './ui';

type Reading = NonNullable<OpOutput<typeof noticeAiGet>['reading']>;
type Item = Reading['items'][number];
const REASONS = ['mauvais_metier', 'exigence_fausse', 'mauvais_lot', 'autre'] as const;
const ak = (s: string) => mk(`noticeAi.${s}`);

/** The catalogue sentence of one item ("Métier : Voirie", "Lot 2 : Visite des lieux obligatoire"). Exported for tests. */
export function itemSentence(i: Pick<Item, 'kind' | 'code' | 'lotNo'>): string {
  const text = i.kind === 'trade' ? mt('noticeAi.tradeItem', { trade: mt(`noticeAi.trade.${i.code}`) }) : mt(`noticeAi.req.${i.code}`);
  return i.lotNo === null ? text : mt('noticeAi.lotItem', { lot: i.lotNo, text });
}

function ItemRow({ noticeId, item, reported }: { noticeId: string; item: Item; reported: string | null }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [asking, setAsking] = useState(false);
  const send = (reason: (typeof REASONS)[number]) =>
    void w.run(
      () => client.callOp(noticeAiReport, { noticeId, itemKey: item.key, reason }),
      () => setAsking(false),
      ak('reported'),
    );
  return (
    <li className="o-mp-ai__item" data-kind={item.kind} data-key={item.key}>
      <span className="o-mp-ai__icon" aria-hidden="true" data-kind={item.kind} />
      <div className="o-mp-ai__body">
        <p className="o-mp-ai__sentence" dir="auto">
          {itemSentence(item)}
        </p>
        <p className="o-mp-ai__source">
          <span className="o-mp-muted">{label(ak('source'))}</span>
          <bdi className="o-mp-ai__span">{item.span}</bdi>
        </p>
        {reported ? (
          <p className="o-mp-muted o-mp-ai__reported">
            <span>{label(ak('reported'))}</span>
            <span>{mt(`noticeAi.reportReason.${reported}`)}</span>
          </p>
        ) : asking ? (
          <div className="o-mp-ai__reasons" role="group" aria-label={label(ak('reportTitle'))}>
            {REASONS.map((r) => (
              <button key={r} type="button" className="o-btn o-btn--secondary" disabled={w.busy} onClick={() => send(r)}>
                {mt(`noticeAi.reportReason.${r}`)}
              </button>
            ))}
            <button type="button" className="o-btn o-btn--link" onClick={() => setAsking(false)}>
              {label(ak('cancel'))}
            </button>
          </div>
        ) : (
          <button type="button" className="o-btn o-btn--link o-mp-ai__report" onClick={() => setAsking(true)}>
            {label(ak('report'))}
          </button>
        )}
        <Refusal error={w.error} />
      </div>
    </li>
  );
}

/** The block itself: nothing while the switch is off (reading null) or while loading. */
export function NoticeAiBlock({ noticeId }: { noticeId: string }) {
  const label = useLabel();
  const q = useOp(noticeAiGet, { noticeId });
  if (q.isPending) return null;
  if (q.isError) return <p className="o-mp-muted o-mp-ai__error">{label(ak('error'))}</p>;
  const r = q.data.reading;
  if (r === null) return null;
  const reported = new Map(r.myReports.map((x) => [x.key, x.reason]));
  return (
    <section className="o-mp-ai" aria-label={label(ak('title'))} data-status={r.status}>
      <h3 className="o-mp-ai__title">{label(ak('title'))}</h3>
      {r.status === 'pas_lu' && <p className="o-mp-muted o-mp-ai__state">{label(ak('pasLu'))}</p>}
      {r.status === 'ecarte' && <p className="o-mp-ai__state o-mp-ai__state--ecarte">{label(ak('ecarte'))}</p>}
      {(r.status === 'lu' || r.status === 'tronque') && (
        <>
          <p className="o-mp-muted o-mp-ai__state" dir="auto">
            {mt('noticeAi.readAt', { at: localText(r.readAtLocal ?? '') || r.readAtLocal })}
          </p>
          {r.status === 'tronque' && <p className="o-mp-muted o-mp-ai__state">{label(ak('tronque'))}</p>}
          <ul className="o-mp-ai__items">
            {r.items.map((i) => (
              <ItemRow key={i.key} noticeId={noticeId} item={i} reported={reported.get(i.key) ?? null} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
