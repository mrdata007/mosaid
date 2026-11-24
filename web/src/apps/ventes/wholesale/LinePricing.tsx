// GW2 under the quote lines (LinesDef.extra): when the customer, an item, a unit or a quantity changes, ONE
// prices.for_line call for the changed lines fills Prix unitaire (the list price), Rem.% and the rule
// (V-47). Manual prices and discounts stay on their line across proposals. The person's limit
// is said under the lines; the Remise button (V-49) puts one % on every line ("Sur toutes les lignes de
// commande" only: Remise globale and Montant fixe are gaps). Loading, error and empty states drawn.
import { pricesForLine } from '@erp/contract';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../../api/query';
import { useLabel } from '../../../shell/context';
import { Dialog } from '../../../views/dialog/Dialog';
import { parseQty } from '../../../views/form/parse';
import type { Option } from '../../../views/form/types';
import type { LabelKey } from '../../registry';
import { useCanSeePrices } from './lines';
import { applyProposal, discountAllLines, linesToPrice, NO_LIMIT_BP, parsePercentBp, percentText, pricingKey, type PricedLine } from './pricing';
import './wholesale.css';

const k = (s: string) => `ventes:wholesale.${s}` as LabelKey;

export interface PricedDraft<L extends PricedLine> {
  customer: Option | null;
  lines: L[];
}

type State = { kind: 'idle' } | { kind: 'loading' } | { kind: 'error' };

export function LinePricing<L extends PricedLine & { key: string }, D extends PricedDraft<L>>({ draft, editable, onChange }: { draft: D; editable: boolean; onChange: (d: D) => void }) {
  const label = useLabel();
  const { t } = useTranslation('ventes');
  const client = useApiClient();
  const canSee = useCanSeePrices();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [maxBp, setMaxBp] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  // the answer lands on the draft as it is then (the person may have typed meanwhile)
  const latest = useRef(draft);
  latest.current = draft;
  const customerId = draft.customer?.value ?? null;
  const todo = editable && canSee ? linesToPrice(customerId, draft.lines) : [];
  const wanted = todo.map((i) => `${draft.lines[i]!.key}:${pricingKey(customerId, draft.lines[i]!)}`).join(';');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (wanted === '') return;
    let gone = false;
    const asked = todo.map((i) => {
      const l = draft.lines[i]!;
      return { lineId: l.key, key: pricingKey(customerId, l)!, input: { itemId: l.item!.value, unitId: l.unitId, qty: parseQty(l.qty)! } };
    });
    setState({ kind: 'loading' });
    // a short pause: typing a quantity "12" asks once, not for "1" then "12"
    const timer = setTimeout(() => {
      client
        .callOp(pricesForLine, { customerId, date: null, lines: asked.map((a) => a.input) })
        .then((r) => {
          if (gone) return;
          setMaxBp(r.maxDiscountBp);
          setState({ kind: 'idle' });
          const now = latest.current;
          const byLine = new Map(asked.map((a, i) => [a.lineId, { key: a.key, proposal: r.lines[i] }]));
          const lines = now.lines.map((l) => {
            const answer = byLine.get(l.key);
            return answer?.proposal && pricingKey(now.customer?.value ?? null, l) === answer.key
              ? applyProposal(l, answer.key, answer.proposal) : l;
          });
          onChange({ ...now, lines });
        })
        .catch(() => !gone && setState({ kind: 'error' }));
    }, 250);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
    // asked again only when the set of (customer, item, unit, qty) to price changes, or on Réessayer
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, retry]);

  if (!canSee) return null;
  const hasLines = draft.lines.some((l) => l.item);
  return (
    <div className="o-wholesale-pricing">
      {editable && hasLines && (
        <button type="button" className="o-btn o-btn--secondary o-wholesale-pricing__remise" onClick={() => setAsking(true)}>
          {label(k('remise.button'))}
        </button>
      )}
      <span className="o-wholesale-pricing__state" role="status" aria-live="polite">
        {state.kind === 'loading' ? label(k('pricing.loading')) : maxBp !== null && maxBp < NO_LIMIT_BP ? t('wholesale.pricing.limit', { max: percentText(maxBp) }) : ''}
      </span>
      {state.kind === 'error' && (
        <span className="o-wholesale-pricing__error" role="alert">
          {label(k('pricing.failed'))}
          <button type="button" className="o-link" onClick={() => setRetry((n) => n + 1)}>
            {label(k('pricing.retry'))}
          </button>
        </span>
      )}
      {asking && (
        <RemiseDialog
          onClose={() => setAsking(false)}
          onApply={(bp) => {
            onChange({ ...latest.current, lines: discountAllLines(latest.current.lines, bp) });
            setAsking(false);
          }}
        />
      )}
    </div>
  );
}

/** V-49 "Remise": Remise [ ] % · ● Sur toutes les lignes de commande; Appliquer · Ignorer. */
export function RemiseDialog({ onApply, onClose }: { onApply: (bp: number) => void; onClose: () => void }) {
  const label = useLabel();
  const [text, setText] = useState('');
  const bp = parsePercentBp(text);
  const bad = text.trim() !== '' && bp === 'invalid';
  return (
    <Dialog
      title={label(k('remise.title'))}
      onClose={onClose}
      centered
      buttons={[
        { label: label(k('remise.apply')), primary: true, disabled: bp === null || bp === 'invalid', onClick: () => typeof bp === 'number' && onApply(bp) },
        { label: label(k('remise.ignore')), onClick: onClose },
      ]}
    >
      <div className="o-wholesale-remise">
        <label className="o-wholesale-remise__row">
          <span className="o-field__label">{label(k('remise.percent'))}</span>
          <input className="o-field__input o-wholesale-remise__input" inputMode="decimal" aria-invalid={bad || undefined} value={text} onChange={(e) => setText(e.target.value)} />
          <span>{label(k('percentSign'))}</span>
        </label>
        <label className="o-wholesale-remise__row">
          <input type="radio" checked readOnly name="remise-kind" />
          <span>{label(k('remise.allLines'))}</span>
        </label>
        {bad && (
          <p className="o-field__error" role="alert">
            {label(k('remise.invalid'))}
          </p>
        )}
      </div>
    </Dialog>
  );
}
