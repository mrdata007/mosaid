// Small shared pieces of the CRM screens: a refusal sentence, the labelled row of a dialog, the priority stars, the
// salesperson's initial, the tag chips, and the pickers (tags, salespeople from members.pick, customers).
import { crmTagsList, customersList, membersPick } from '@erp/contract';
import { useId, type ReactNode } from 'react';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import type { Many2OneSource, Option } from '../../views/form/types';
import { StarIcon } from '../../views/icons';
import { crmCode } from './events';
import { ck, initial } from './logic';

/** A refusal said in plain words (crm:errors.*). */
export function Refusal({ error }: { error: unknown }) {
  const label = useLabel();
  if (error === null || error === undefined) return null;
  return (
    <p className="o-crm-refusal" role="alert">
      {label(ck(`errors.${crmCode(error)}`))}
    </p>
  );
}

/** One labelled row of a CRM dialog. */
export function Row({ labelKey, children }: { labelKey: ReturnType<typeof ck>; children: (id: string) => ReactNode }) {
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

/** Priority 0..3 as three stars (the filled ones = the priority); read only on cards. */
export function Stars({ value }: { value: number }) {
  const label = useLabel();
  const text = i18n.t('board.stars', { ns: 'crm', label: label(ck(`priority.${value}`)) });
  return (
    <span className="o-crm-stars" role="img" aria-label={text} title={text}>
      {[1, 2, 3].map((n) => (
        <span key={n} className="o-crm-star" data-on={n <= value || undefined}>
          <StarIcon />
        </span>
      ))}
    </span>
  );
}

/** The salesperson's initial on the avatar colour (no photo in members). */
export function Avatar({ name }: { name: string }) {
  return (
    <span className="o-avatar o-crm-avatar" title={name} role="img" aria-label={name}>
      {initial(name)}
    </span>
  );
}

export function useTags() {
  return useOp(crmTagsList, {});
}

export function useTagOptions(): Option[] {
  const q = useTags();
  return (q.data ?? []).map((t) => ({ value: t.id, label: t.name }));
}

/** The card's tags as chips (colour from the tag). */
export function TagChips({ ids }: { ids: readonly string[] }) {
  const q = useTags();
  if (ids.length === 0) return null;
  const all = q.data ?? [];
  return (
    <span className="o-crm-tags">
      {ids.map((tid) => {
        const t = all.find((x) => x.id === tid);
        return t ? (
          <span key={tid} className="o-crm-tag" data-color={t.color}>
            {t.name}
          </span>
        ) : null;
      })}
    </span>
  );
}

export const memberSource: Many2OneSource = {
  useOptions(text) {
    const q = useOp(membersPick, { q: text.trim() || null });
    return { options: (q.data ?? []).map((m) => ({ value: m.userId, label: m.displayName })), loading: q.isPending };
  },
};

export const customerSource: Many2OneSource = {
  useOptions(text) {
    const t = text.trim();
    const q = useOp(customersList, { filters: ['active'], groupBy: null, search: t ? { field: 'name', text: t } : null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 8, groupKey: null });
    return { options: (q.data?.rows ?? []).map((c) => ({ value: c.id, label: c.name })), loading: q.isPending };
  },
};
