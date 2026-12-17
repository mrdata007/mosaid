// Comptabilité › Configuration › Taxes (C-67): the two short dialogs of the VAT rates list, company.edit only.
// "Nouveau": a rate in % ("20", "10": converted to basis points, 0..100, 2 decimals at most) and an optional
// name, sent with create: true (0653): a rate already in the list is said and refused (vat_rate_exists, nothing
// renamed: "Modifier" changes a name); from 2026 a rate outside 0 / 10 / 20 % is refused before sending and by
// the server (vat_rate_retired). "Modifier" (one selected rate): its name and its Active box; turning it off asks
// a confirmation first (the rate stays on documents already made, it can no longer be chosen on new lines); a
// retired rate cannot be saved active from 2026. Both call vat.save_rate (stepUp: the API client asks the PIN on
// pin_required and sends again), then read vat.rates again. No delete, on purpose.
import { vatRates, vatSaveRate, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatNumber } from '../../i18n/format';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import type { SelectionDialogProps } from '../../views/list/types';
import type { LabelKey } from '../registry';
import { ALLOWED_RATES_2026, isRetiredRate, todayMorocco, VAT_2026_START } from '../vat-rates-2026';
import { normalizeNumberText } from '../../views/form/parse';

type Rate = OpOutput<typeof vatRates>[number];
const k = (s: string) => `compta:parametres.taxes.${s}` as LabelKey;
export const LABEL_MAX = 60;

/** 2000 -> "20 %", 550 -> "5,5 %", wrapped in LRI under RTL so digits and % stay in reading order. */
export const pct = (bp: number) => {
  const value = `${formatNumber(bp / 100, { maximumFractionDigits: 2 })} %`;
  return i18n.dir() === 'rtl' ? `\u2066${value}\u2069` : value;
};

/** "20", "5,5", "5.50", "7 %" -> basis points (2000, 550, 550, 700); null when not a rate 0..100 with 2 decimals at most. */
export function parseRatePercent(text: string): number | null {
  const s = normalizeNumberText(text).replace(/%$/, '');
  const m = /^(\d{1,3})(?:[,.](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bp <= 10000 ? bp : null;
}

/** A typed name: trimmed, blank = none (null); undefined when too long. */
export function cleanLabel(text: string): string | null | undefined {
  const t = text.trim();
  if (t === '') return null;
  return t.length > LABEL_MAX ? undefined : t;
}

export type TaxRefusal = 'rate' | 'retired' | 'exists' | 'label' | 'amount' | 'forbidden' | 'pin' | 'network' | 'other';

/** A refusal of vat.save_rate in the words of the screen (compta:parametres.taxes.refusal.*). */
export function taxRefusalOf(e: unknown): TaxRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'pin_required') return 'pin';
  if (e.code === 'invalid_amount') return 'amount';
  if (e.code === 'vat_rate_retired') return 'retired';
  if (e.code === 'vat_rate_exists') return 'exists';
  if (e.code === 'invalid_event' || e.code === 'invalid_input') return 'label';
  if (e.code === 'forbidden_role' || e.status === 403) return 'forbidden';
  return 'other';
}

/** One vat.save_rate: busy guard, the refusal kept for the dialog, vat.rates read again, closed after a success. */
function useSaveRate(onClose: () => void) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<TaxRefusal | null>(null);
  const save = async (input: { rateBp: number; label: string | null; active: boolean; create: boolean }) => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      await client.callOp(vatSaveRate, input);
      await queryClient.invalidateQueries({ queryKey: [vatRates.name] });
      onClose();
    } catch (e) {
      setRefusal(taxRefusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, refusal, setRefusal, save };
}

function Field({ labelKey, children }: { labelKey: LabelKey; children: (id: string) => ReactNode }) {
  const label = useLabel();
  const id = useId();
  return (
    <div className="o-field">
      <label className="o-field__label" htmlFor={id}>
        {label(labelKey)}
      </label>
      <div className="o-field__value">{children(id)}</div>
    </div>
  );
}

function RefusalLine({ refusal }: { refusal: TaxRefusal | null }) {
  const label = useLabel();
  if (!refusal) return null;
  return (
    <p className="o-dialog__text" role="alert">
      {label(k(`refusal.${refusal}`))}
    </p>
  );
}

/** "Nouveau" of the Taxes list (ListViewDef.createDialog). */
export function NewTaxDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const rates = useOp(vatRates, {});
  const w = useSaveRate(onClose);
  const [rateText, setRateText] = useState('');
  const [labelText, setLabelText] = useState('');
  const typed = parseRatePercent(rateText);
  const existing = typed === null ? undefined : (rates.data ?? []).find((r) => r.rateBp === typed);
  // review of PR #61 (N3): from 2026 only 0 / 10 / 20 % can be created; when all three are in the list, Nouveau can only
  // answer "exists" or "retired": say so and offer nothing to save
  const nothingToCreate = todayMorocco() >= VAT_2026_START && rates.data !== undefined && ALLOWED_RATES_2026.every((bp) => rates.data!.some((r) => r.rateBp === bp));

  function submit() {
    const rateBp = parseRatePercent(rateText);
    if (rateBp === null) return w.setRefusal('rate');
    const name = cleanLabel(labelText);
    if (name === undefined) return w.setRefusal('label');
    // a missing date = today: from 2026 only 0 / 10 / 20 % (the server says the same: vat_rate_retired)
    if (isRetiredRate(rateBp, null)) return w.setRefusal('retired');
    if (existing) return w.setRefusal('exists');
    void w.save({ rateBp, label: name, active: true, create: true });
  }

  return (
    <Dialog
      title={label(k('dialog.newTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(k('dialog.save')), primary: true, disabled: w.busy || nothingToCreate, onClick: submit },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {nothingToCreate && (
        <p className="o-dialog__text" role="status">
          {label(k('dialog.allPresent'))}
        </p>
      )}
      <Field labelKey={k('dialog.rate')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={rateText} onChange={(e) => setRateText(e.target.value)} />}</Field>
      <p className="o-dialog__text">{label(k('dialog.rateHelp'))}</p>
      <Field labelKey={k('dialog.label')}>{(id) => <input id={id} className="o-field__input" maxLength={LABEL_MAX} value={labelText} onChange={(e) => setLabelText(e.target.value)} />}</Field>
      {existing && <p className="o-dialog__text">{i18n.t('parametres.taxes.dialog.exists', { ns: 'compta', rate: pct(existing.rateBp) })}</p>}
      <RefusalLine refusal={w.refusal} />
    </Dialog>
  );
}

/** "Modifier" on the selected rate (one at a time): its name and Active; off asks a confirmation first. */
export function EditTaxDialog({ ids, onClose }: SelectionDialogProps) {
  const label = useLabel();
  const rates = useOp(vatRates, {});
  const rate: Rate | undefined = ids.length === 1 ? (rates.data ?? []).find((r) => String(r.rateBp) === ids[0]) : undefined;
  if (ids.length !== 1 || (!rate && !rates.isPending)) {
    return (
      <Dialog title={label(k('actions.edit'))} onClose={onClose} buttons={[{ label: label('views:dialog.close'), primary: true, onClick: onClose }]}>
        <p className="o-dialog__text">{label(k(ids.length === 1 ? 'dialog.gone' : 'dialog.oneOnly'))}</p>
      </Dialog>
    );
  }
  if (!rate) return null;
  return <EditTaxForm rate={rate} onClose={onClose} />;
}

function EditTaxForm({ rate, onClose }: { rate: Rate; onClose: () => void }) {
  const label = useLabel();
  const w = useSaveRate(onClose);
  const [labelText, setLabelText] = useState(rate.label ?? '');
  const [active, setActive] = useState(rate.active);
  const [confirming, setConfirming] = useState(false);
  const title = i18n.t('parametres.taxes.dialog.editTitle', { ns: 'compta', rate: pct(rate.rateBp) });

  function input() {
    const name = cleanLabel(labelText);
    if (name === undefined) {
      w.setRefusal('label');
      return null;
    }
    return { rateBp: rate.rateBp, label: name, active, create: false };
  }
  function submit() {
    const i = input();
    if (!i) return;
    if (rate.active && !active) return setConfirming(true);
    if (active && isRetiredRate(rate.rateBp, null)) return w.setRefusal('retired');
    void w.save(i);
  }
  function confirm() {
    const i = input();
    if (i) void w.save(i);
  }

  if (confirming) {
    return (
      <Dialog
        title={label(k('dialog.confirmTitle'))}
        onClose={onClose}
        buttons={[
          { label: label(k('dialog.confirm')), primary: true, disabled: w.busy, onClick: confirm },
          { label: label('views:dialog.cancel'), onClick: onClose },
        ]}
      >
        <p className="o-dialog__text">{i18n.t('parametres.taxes.dialog.confirmText', { ns: 'compta', rate: pct(rate.rateBp) })}</p>
        {/* review of PR #61 (N4): a rate outside 2026 cannot come back once off */}
        {isRetiredRate(rate.rateBp, null) && <p className="o-dialog__text">{label(k('dialog.confirmNoReturn'))}</p>}
        <RefusalLine refusal={w.refusal} />
      </Dialog>
    );
  }
  return (
    <Dialog
      title={title}
      onClose={onClose}
      buttons={[
        { label: label(k('dialog.save')), primary: true, disabled: w.busy, onClick: submit },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Field labelKey={k('dialog.label')}>{(id) => <input id={id} className="o-field__input" maxLength={LABEL_MAX} value={labelText} onChange={(e) => setLabelText(e.target.value)} />}</Field>
      <Field labelKey={k('active')}>{(id) => <input id={id} type="checkbox" className="o-check" checked={active} onChange={(e) => setActive(e.target.checked)} />}</Field>
      <RefusalLine refusal={w.refusal} />
    </Dialog>
  );
}
