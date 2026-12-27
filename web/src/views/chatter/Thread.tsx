// The message thread under a record (catalogue V-03-chatter): newest first, a centred day separator per
// day, each message with its drawn avatar, author, relative time, then the body as TEXT (never HTML: the
// chatter is where one person's typing is shown to another) or a tracking line "old -> new (Field)".
import type { chatterThread, OpOutput } from '@erp/contract';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { formatMoney, formatNumber } from '../../i18n/format';
import { formatDateValue } from '../list/widgets';
import { dayKey, dayLabel, initial, relativeTime } from './time';

export type ThreadItem = OpOutput<typeof chatterThread>['items'][number];

/** Status code -> label key, where a record's words differ from its type's (FormDef.chatterWords). */
export type ChatterWords = Partial<Record<string, string>>;

/** Tracked text columns a person types: their value is shown as it is, whatever it reads. */
const TYPED = new Set(['name', 'legal_name', 'ice', 'number', 'reference', 'title']);

/** Old / new value of a tracking line as text: status codes and field names go through the catalogue. */
function useValueText(recordType: string, words?: ChatterWords) {
  const { t, i18n } = useTranslation('views');
  return (kind: ThreadItem['valueKind'], v: string | null, field: string | null): string => {
    if (v === null || v === '') return '—';
    // a column that is not typed text is handed over as the database writes it (« true », « 12.000 »): never shown so
    if (kind === 'text' && !TYPED.has(field ?? '')) {
      if (field === 'active') return t(v === 'false' ? 'chatter.archived' : 'chatter.active');
      if (v === 'true' || v === 'false') return t(v === 'true' ? 'chatter.yes' : 'chatter.no');
      if (field === 'quantity' && /^-?\d+(\.\d+)?$/.test(v)) return formatNumber(Number(v));
    }
    switch (kind) {
      case 'status':
        if (words?.[v] && i18n.exists(words[v])) return i18n.t(words[v] as 'views:chatter.statuses.paidOut');
        // the history says each state with its badge's own word, which agrees with the record (« Annulée » for a
        // facture or a tâche, « Commande » for a confirmed purchase order, « Comptabilisée » and not « Validé »)
        {
          const own = `views:chatter.${recordType === 'supplier_invoice' ? 'billStatuses' : `recordStatus.${recordType}`}.${v}`;
          if (i18n.exists(own)) return i18n.t(own as 'views:chatter.statuses.draft');
        }
        return i18n.exists(`views:chatter.statuses.${v}`) ? t(`chatter.statuses.${v}` as 'chatter.statuses.draft') : v;
      case 'money':
        return /^-?\d+$/.test(v) ? formatMoney(Number(v)) : v;
      case 'date':
        return formatDateValue(v);
      default:
        return v;
    }
  };
}

function Avatar({ name }: { name: string | null }) {
  return (
    <span className="o-chatter__avatar" aria-hidden="true">
      {initial(name)}
    </span>
  );
}

/** onDelete: drawn on the notes the caller may delete (author within 24 hours, or an owner: the database decides). */
function Message({ item, now, recordType, words, onDelete }: { item: ThreadItem; now: Date; recordType: string; words?: ChatterWords; onDelete?: (item: ThreadItem) => void }) {
  const { t, i18n } = useTranslation('views');
  const value = useValueText(recordType, words);
  const field = item.labelKey && i18n.exists(`views:chatter.fields.${item.labelKey}`) ? t(`chatter.fields.${item.labelKey}` as 'chatter.fields.status') : (item.labelKey ?? '');
  return (
    <article className="o-chatter__msg" data-kind={item.kind}>
      <Avatar name={item.authorName} />
      <div className="o-chatter__msg-main">
        <div className="o-chatter__msg-head">
          <span className="o-chatter__author">{item.authorName ?? '—'}</span>
          <time className="o-chatter__when" dateTime={item.at}>
            {t('chatter.ago', { time: relativeTime(item.at, now) })}
          </time>
          {onDelete && (
            <button type="button" className="o-chatter__link o-chatter__msg-delete" onClick={() => onDelete(item)}>
              {t('chatter.deleteNote')}
            </button>
          )}
        </div>
        {item.kind === 'tracking' ? (
          <ul className="o-chatter__tracking">
            <li>
              <span className="o-chatter__tracking-row">
                <bdi>{value(item.valueKind, item.oldValue, item.labelKey)}</bdi>
                <span className="o-chatter__arrow" aria-hidden="true" />
                <bdi className="o-chatter__new">{value(item.valueKind, item.newValue, item.labelKey)}</bdi>
                <span className="o-chatter__field">{t('chatter.trackingField', { field })}</span>
              </span>
            </li>
          </ul>
        ) : item.kind === 'created' ? (
          <p className="o-chatter__body">{t('chatter.created')}</p>
        ) : (
          <p className="o-chatter__body">
            {item.kind === 'activity_done' && <span className="o-chatter__done">{t('chatter.activityDone')}</span>}
            {item.body}
          </p>
        )}
      </div>
    </article>
  );
}

/** Items newest first (as the op gives them), cut into days. */
export function Thread({ items, now, recordType, words, canDelete, onDelete }: { items: ThreadItem[]; now: Date; recordType: string; words?: ChatterWords; canDelete?: (item: ThreadItem) => boolean; onDelete?: (item: ThreadItem) => void }) {
  return (
    <div className="o-chatter__thread">
      {items.map((item, i) => {
        const day = dayKey(item.at);
        const first = i === 0 || dayKey(items[i - 1]!.at) !== day;
        return (
          <Fragment key={item.id}>
            {first && (
              <div className="o-chatter__day" role="separator">
                <span>{dayLabel(item.at)}</span>
              </div>
            )}
            <Message item={item} now={now} recordType={recordType} words={words} onDelete={onDelete && item.kind === 'note' && (canDelete?.(item) ?? false) ? onDelete : undefined} />
          </Fragment>
        );
      })}
    </div>
  );
}
