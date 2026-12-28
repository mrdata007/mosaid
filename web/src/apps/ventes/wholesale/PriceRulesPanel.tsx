// GW2 — a price list's tab "Règles" (V-42 / V-44): one row per live rule (Appliquer sur · Unité · Quantité
// min. · Validité · Prix) with today's price from price_lists.preview (the database's, never made here),
// a trash per row and "Ajouter une ligne" -> the rule dialog (V-43: Remise or Prix fixe only; Surcharge,
// category and country groups are gaps). Writes need pricelists.manage. A rule of a list typed in the
// other VAT mode whose preview is empty says "TVA de vente manquante" (Verdict G1/G2 ruling 3).
import { meCompany, priceListRulesDelete, priceListRulesSave, priceListsPreview, type OpInput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { refreshAfterWrite, useApiClient, useOp, type RefreshScope } from '../../../api/query';
import { itemPickSource } from '../../items-pick';
import { i18n } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { useLabel, usePermissions } from '../../../shell/context';
import { Dialog } from '../../../views/dialog/Dialog';
import { DateInput } from '../../../views/form/DateInput';
import { Many2One } from '../../../views/form/Many2One';
import { moneyInput, parseMoney, parseQty, qtyInput } from '../../../views/form/parse';
import type { Many2OneSource, Option } from '../../../views/form/types';
import { CloseIcon } from '../../../views/icons';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { wholesaleError } from './errors';
import { useItemPackaging } from './lines';
import { packagingName } from './packaging';
import { parsePercentBp, percentInput } from './pricing';
import type { PriceList } from './pricelists';
import { validityText } from './pricelists';
import './wholesale.css';
import { unitLabel } from '../../../i18n/seed-label';

const k = (s: string) => `ventes:wholesale.rules.${s}` as LabelKey;
type Rule = PriceList['rules'][number];
type Preview = { priceCentimes: number | null; itemPriceCentimes: number | null };

/** GA-04 / GA-05: the catalogue's live items, asked from the server as typed (items.pick: code or name, accents ignored). */
export const itemSource: Many2OneSource = itemPickSource();

/** GA-04: a rule saved or deleted changes the price list reads and the price proposals, not the whole cache. */
export const PRICE_RULE_REFRESH: RefreshScope = { only: ['price_lists.', 'customer_prices.', 'prices.'] };

/** "80,00 DH" or "10 % de remise sur prix de vente" (V-44). */
export function ruleText(r: Pick<Rule, 'fixedPriceCentimes' | 'discountBp'>): string {
  if (r.fixedPriceCentimes !== null) return formatMoney(r.fixedPriceCentimes);
  return i18n.t('wholesale.rules.discountText', { ns: 'ventes', pct: percentInput(r.discountBp) || '0' });
}

/** Today's price of a rule, or why there is none: every item, no sale price, or the VAT mode (skipped). */
export function previewText(rule: Pick<Rule, 'itemId'>, p: Preview | undefined, listOtherMode: boolean, t: (key: LabelKey) => string): { text: string; warn: boolean } {
  if (!rule.itemId) return { text: t(k('preview.everyItem')), warn: false };
  if (!p) return { text: '', warn: false };
  if (p.priceCentimes !== null) return { text: formatMoney(p.priceCentimes), warn: false };
  if (listOtherMode) return { text: t(k('preview.vatMissing')), warn: true };
  return { text: t(k('preview.noSalePrice')), warn: false };
}

export function PriceRulesPanel({ rec }: { rec: PriceList }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const canManage = usePermissions().has('pricelists.manage') && rec.active;
  const preview = useOp(priceListsPreview, { id: rec.id });
  const company = useOp(meCompany, {});
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const otherMode = company.data !== undefined && company.data.pricesIncludeVat !== rec.pricesIncludeVat;

  async function remove(r: Rule) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(priceListRulesDelete, { id: r.id });
      await refreshAfterWrite(queryClient, PRICE_RULE_REFRESH);
    } catch (e) {
      setError(wholesaleError(e));
    } finally {
      setBusy(false);
      setDeleting(null);
    }
  }

  return (
    <div className="o-wholesale-rules">
      {otherMode && (
        <p className="o-wholesale-warning" role="note">
          {label(k('otherMode'))}
        </p>
      )}
      <table className="o-wholesale-table">
        <thead>
          <tr>
            <th>{label(k('columns.item'))}</th>
            <th>{label(k('columns.unit'))}</th>
            <th data-num>{label(k('columns.minQty'))}</th>
            <th>{label(k('columns.validity'))}</th>
            <th data-num>{label(k('columns.price'))}</th>
            <th data-num>{label(k('columns.preview'))}</th>
            <th aria-label={label(k('delete'))} />
          </tr>
        </thead>
        <tbody>
          {rec.rules.length === 0 && (
            <tr>
              <td colSpan={7} className="o-wholesale-muted">
                {label(k('empty'))}
              </td>
            </tr>
          )}
          {rec.rules.map((r) => {
            const p = preview.data?.find((x) => x.ruleId === r.id);
            const shown = previewText(r, p, otherMode, label);
            return (
              <tr key={r.id} data-clickable={canManage || undefined} onClick={canManage ? () => setEditing(r) : undefined}>
                <td>
                  {canManage ? (
                    <button type="button" className="o-link" onClick={(e) => { e.stopPropagation(); setEditing(r); }}>
                      {r.itemName ?? label(k('everyItem'))}
                    </button>
                  ) : (
                    (r.itemName ?? label(k('everyItem')))
                  )}
                </td>
                <td>{unitLabel(r.unitCode ?? '')}</td>
                <td data-num>{qtyInput(r.minQty)}</td>
                <td>{validityText(r.validFrom, r.validTo)}</td>
                <td data-num>{ruleText(r)}</td>
                <td data-num className={shown.warn ? 'o-wholesale-warning' : undefined}>
                  {preview.isPending ? '…' : shown.text}
                </td>
                <td>
                  {canManage && (
                    <button
                      type="button"
                      className="o-lines__delete"
                      aria-label={`${label(k('delete'))} ${r.itemName ?? label(k('everyItem'))} ${qtyInput(r.minQty)}`}
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleting(r);
                      }}
                    >
                      <CloseIcon />
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {preview.isError && <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />}
      {canManage && (
        <div className="o-lines__add">
          <button type="button" className="o-link" onClick={() => setEditing('new')}>
            {label(k('add'))}
          </button>
        </div>
      )}
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
      {editing && <RuleDialog listId={rec.id} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <Dialog
          title={label(k('delete'))}
          onClose={() => setDeleting(null)}
          buttons={[
            { label: label(k('delete')), destructive: true, disabled: busy, onClick: () => void remove(deleting) },
            { label: label(k('dialog.ignore')), onClick: () => setDeleting(null) },
          ]}
        >
          <p>
            <strong>{deleting.itemName ?? label(k('everyItem'))}</strong>
          </p>
          <p>{label(k('confirmDelete'))}</p>
        </Dialog>
      )}
    </div>
  );
}

export interface RuleDraft {
  kind: 'fixed' | 'discount';
  item: Option | null;
  unitId: string;
  minQty: string;
  price: string;
  discount: string;
  validFrom: string | null;
  validTo: string | null;
}

export const emptyRule = (): RuleDraft => ({ kind: 'fixed', item: null, unitId: '', minQty: '0', price: '', discount: '', validFrom: null, validTo: null });

export function ruleDraft(r: Rule): RuleDraft {
  return {
    kind: r.fixedPriceCentimes !== null ? 'fixed' : 'discount',
    item: r.itemId ? { value: r.itemId, label: r.itemName ?? '' } : null,
    unitId: r.unitId ?? '',
    minQty: qtyInput(r.minQty),
    price: r.fixedPriceCentimes !== null ? moneyInput(r.fixedPriceCentimes) : '',
    discount: percentInput(r.discountBp),
    validFrom: r.validFrom,
    validTo: r.validTo,
  };
}

/** What is wrong before sending (the server checks again): a fixed price needs an item (F3). */
export function ruleProblem(d: RuleDraft): 'price' | 'discount' | 'item' | 'minQty' | 'dates' | null {
  const qty = parseQty(d.minQty);
  if (qty === null || qty < 0) return 'minQty';
  if (d.validFrom && d.validTo && d.validFrom > d.validTo) return 'dates';
  if (d.kind === 'fixed') {
    if (!d.item) return 'item';
    if (parseMoney(d.price) === null) return 'price';
  } else {
    const bp = parsePercentBp(d.discount);
    if (bp === null || bp === 'invalid') return 'discount';
  }
  return null;
}

/** price_list_rules.save input (exactly one of fixed / discount; the unit only with an item). */
export function ruleInput(d: RuleDraft, listId: string, id: string | null): OpInput<typeof priceListRulesSave> {
  const bp = parsePercentBp(d.discount);
  return {
    ...(id ? { id } : { priceListId: listId }),
    itemId: d.item?.value ?? null,
    unitId: d.item && d.unitId ? d.unitId : null,
    minQty: parseQty(d.minQty) ?? 0,
    fixedPriceCentimes: d.kind === 'fixed' ? parseMoney(d.price) : null,
    discountBp: d.kind === 'discount' && typeof bp === 'number' ? bp : null,
    validFrom: d.validFrom,
    validTo: d.validTo,
  };
}

/** V-43 "Créer Règles de liste de prix": Enregistrer & Fermer · Enregistrer & Créer · Ignorer. */
function RuleDialog({ listId, rule, onClose }: { listId: string; rule: Rule | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [d, setD] = useState<RuleDraft>(() => (rule ? ruleDraft(rule) : emptyRule()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const pack = useItemPackaging(d.item?.value ?? null);
  const problem = ruleProblem(d);
  const set = (patch: Partial<RuleDraft>) => setD((x) => ({ ...x, ...patch }));
  const unitName = d.unitId && pack ? (pack.packagings.find((p) => p.unitId === d.unitId) ? packagingName(pack.packagings.find((p) => p.unitId === d.unitId)!) : '') : unitLabel(pack?.baseUnitCode ?? '');

  async function save(then: 'close' | 'new') {
    setTried(true);
    if (problem || busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(priceListRulesSave, ruleInput(d, listId, rule?.id ?? null));
      await refreshAfterWrite(queryClient, PRICE_RULE_REFRESH);
      if (then === 'close') onClose();
      else {
        setD(emptyRule());
        setTried(false);
      }
    } catch (e) {
      setError(wholesaleError(e, 'rule_invalid'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k(rule ? 'dialog.editTitle' : 'dialog.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('dialog.saveClose')), primary: true, disabled: busy, onClick: () => void save('close') },
        ...(rule ? [] : [{ label: label(k('dialog.saveNew')), saves: true, disabled: busy, onClick: () => void save('new') }]),
        { label: label(k('dialog.ignore')), onClick: onClose },
      ]}
    >
      <div className="o-wholesale-form">
        <span className="o-field__label">{label(k('dialog.apply'))}</span>
        <span className="o-wholesale-actions" style={{ marginTop: 0 }} role="radiogroup" aria-label={label(k('dialog.apply'))}>
          <label>
            <input type="radio" name="rule-kind" checked={d.kind === 'discount'} onChange={() => set({ kind: 'discount' })} /> {label(k('dialog.discount'))}
          </label>
          <label>
            <input type="radio" name="rule-kind" checked={d.kind === 'fixed'} onChange={() => set({ kind: 'fixed' })} /> {label(k('dialog.fixed'))}
          </label>
        </span>
        {d.kind === 'fixed' ? (
          <>
            <label className="o-field__label" htmlFor="rule-price">
              {label(k('dialog.fixed'))}
            </label>
            <span className="o-wholesale-actions" style={{ marginTop: 0 }}>
              <input id="rule-price" className="o-field__input o-wholesale-limit-input" inputMode="decimal" value={d.price} aria-invalid={(tried && problem === 'price') || undefined} onChange={(e) => set({ price: e.target.value })} />
              {unitName && <span className="o-wholesale-muted">{i18n.t('wholesale.rules.dialog.per', { ns: 'ventes', unit: unitName })}</span>}
            </span>
          </>
        ) : (
          <>
            <label className="o-field__label" htmlFor="rule-discount">
              {label(k('dialog.discount'))}
            </label>
            <span className="o-wholesale-actions" style={{ marginTop: 0 }}>
              <input id="rule-discount" className="o-field__input o-wholesale-limit-input" inputMode="decimal" value={d.discount} aria-invalid={(tried && problem === 'discount') || undefined} onChange={(e) => set({ discount: e.target.value })} />
              <span>{label(k('dialog.onSalePrice'))}</span>
            </span>
          </>
        )}
        <label className="o-field__label" htmlFor="rule-item">
          {label(k('dialog.item'))}
        </label>
        <Many2One id="rule-item" label={label(k('dialog.item'))} value={d.item} placeholder={label(k('everyItem'))} invalid={tried && problem === 'item'} onChange={(item) => set({ item, unitId: '' })} source={itemSource} />
        <label className="o-field__label" htmlFor="rule-unit">
          {label(k('dialog.unit'))}
        </label>
        <select id="rule-unit" className="o-field__input" value={d.unitId} disabled={!d.item} onChange={(e) => set({ unitId: e.target.value })}>
          <option value="">{unitLabel(pack?.baseUnitCode ?? '')}</option>
          {(pack?.packagings ?? []).map((p) => (
            <option key={p.unitId} value={p.unitId}>
              {packagingName(p)}
            </option>
          ))}
        </select>
        <label className="o-field__label" htmlFor="rule-minqty">
          {label(k('dialog.minQty'))}
        </label>
        <input id="rule-minqty" className="o-field__input o-wholesale-limit-input" inputMode="decimal" value={d.minQty} aria-invalid={(tried && problem === 'minQty') || undefined} onChange={(e) => set({ minQty: e.target.value })} />
        <label className="o-field__label" htmlFor="rule-from">
          {label(k('dialog.validFrom'))}
        </label>
        <DateInput id="rule-from" value={d.validFrom} invalid={tried && problem === 'dates'} onChange={(validFrom) => set({ validFrom })} />
        <label className="o-field__label" htmlFor="rule-to">
          {label(k('dialog.validTo'))}
        </label>
        <DateInput id="rule-to" value={d.validTo} invalid={tried && problem === 'dates'} onChange={(validTo) => set({ validTo })} />
      </div>
      {tried && problem && (
        <p className="o-field__error" role="alert">
          {label(k(`problems.${problem}`))}
        </p>
      )}
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
      {busy && <Loading rows={1} />}
    </Dialog>
  );
}
