// Cell widgets of the list (plan W7): text, date, money, number, badge, avatar, activity, handle, star.
// Numbers and dates go through Intl (fr-MA); amounts are the database's centimes, shown as they are.
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useOpenable } from '../../apps/links';
import { grantedRecordPath } from '../../apps/record-links';
import { formatPhone } from '../../i18n/format';
import { formatMoney } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { LOCALE } from '../../i18n';
import { Shape } from '../../mosaid/Shape';
import { useLabel, usePermissions, useShellConfig } from '../../shell/context';
import { StarIcon } from '../icons';
import { ActivityClock } from './ActivityClock';
import type { LabelKey } from '../../apps/registry';
import type { CellLink, ColumnDef } from './types';

const TZ = 'Africa/Casablanca';
const qtyFmt = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 3 });

/** A quantity the server sends as a decimal string ("12.500") -> "12,50" (2 to 3 decimals, as the reference's 0,00). */
export function formatQty(v: string | number): string {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? qtyFmt.formatToParts(n).map((part) => part.type === 'group' ? ' ' : part.value).join('') : String(v);
}
const dateFmt = new Intl.DateTimeFormat(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: TZ });
const dateTimeFmt = new Intl.DateTimeFormat(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TZ });

/** "2026-11-16" -> 16/11/2026; an ISO timestamp -> 16/11/2026 16:31 (Casablanca time). */
export function formatDateValue(v: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split('-').map(Number) as [number, number, number];
    return dateFmt.format(new Date(Date.UTC(y, m - 1, d, 12)));
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : dateTimeFmt.format(d);
}

function BadgeLink({ to, children }: { to: string; children: ReactNode }) {
  const path = useOpenable()(to);
  return path ? <Link className="o-cell__link" to={path} onClick={e => e.stopPropagation()}>{children}</Link> : children;
}

const LINK_SEP = ', ';

/** The records a cell names (ColumnDef.links, audit L5): a link only to a screen the person may open, else plain text. */
function CellLinks({ links }: { links: readonly CellLink[] }) {
  const { apps } = useShellConfig();
  const granted = usePermissions();
  return (
    <span className="o-cell__links">
      {links.map((l, i) => {
        const to = grantedRecordPath(apps, granted, l.kind, l.id);
        return (
          <Fragment key={`${l.kind}-${l.id}`}>
            {i > 0 && LINK_SEP}
            {to ? (
              <Link className="o-cell__link" to={to} onClick={(e) => e.stopPropagation()}>
                {l.text}
              </Link>
            ) : (
              <span>{l.text}</span>
            )}
          </Fragment>
        );
      })}
    </span>
  );
}

/** G1: the words a cell shows, as plain text (the fit of the columns measures them; the title of a wrapped cell). */
export function cellText<Row>(col: ColumnDef<Row>, row: Row, label: (key: LabelKey) => string): string {
  if (col.links) return col.links(row).map((l) => l.text).join(LINK_SEP);
  const v = col.value(row);
  switch (col.widget) {
    case 'money':
      return typeof v === 'number' ? formatMoney(v) : '';
    case 'number':
      return v === null ? '' : formatQty(v);
    case 'date':
      return typeof v === 'string' ? formatDateValue(v) : '';
    case 'phone':
      return typeof v === 'string' ? formatPhone(v) : '';
    case 'badge': {
      const b = col.badge?.(row);
      return b ? (b.text ?? label(b.labelKey)) : '';
    }
    case 'text':
    case 'avatar':
      return v === null ? '' : String(v);
    default:
      return '';
  }
}

export function isReferenceColumn<Row>(col: ColumnDef<Row>) {
  return col.widget === 'text' && (col.id === 'number' || col.id === 'reference');
}

export function Cell<Row>({ col, row }: { col: ColumnDef<Row>; row: Row }) {
  const label = useLabel();
  if (col.links) return <CellLinks links={col.links(row)} />;
  const v = col.value(row);
  switch (col.widget) {
    case 'phone':
      return typeof v === 'string' ? <bdi dir="ltr">{formatPhone(v)}</bdi> : null;
    case 'money':
      return typeof v === 'number' ? <Money centimes={v} /> : null;
    case 'number':
      return v === null ? null : <span dir="ltr">{formatQty(v)}</span>;
    case 'star':
      // the reference's favourite star (no favourites in the database: drawn inert, replica build only)
      return <StarIcon className="o-cell__star" />;
    case 'date': {
      if (typeof v !== 'string') return null;
      // G1: a date with its time may put the time under the date on a narrow screen, each part whole
      const parts = formatDateValue(v).split(' ');
      return (
        <span className="o-cell__date" dir="ltr">
          {parts.map((part, i) => (
            <Fragment key={i}>
              {i > 0 && ' '}
              <span className="o-cell__part">{part}</span>
            </Fragment>
          ))}
        </span>
      );
    }
    case 'badge': {
      const b = col.badge?.(row);
      const badge = b ? (
        <span className="o-badge" data-tone={b.tone} data-s={b.s}>
          {b.s && <Shape s={b.s} />}
          {b.text ?? label(b.labelKey)}
        </span>
      ) : null;
      return b?.to ? <BadgeLink to={b.to}>{badge}</BadgeLink> : badge;
    }
    case 'avatar':
      return typeof v === 'string' ? (
        <span className="o-cell__avatar">
          <span className="o-avatar" aria-hidden="true">
            {col.monogram
              ? v.trim().split(/\s+/, 2).map(part => part.charAt(0)).join('').toUpperCase()
              : v.trim().charAt(0).toUpperCase()}
          </span>
          {v}
        </span>
      ) : null;
    case 'activity':
      return <ActivityClock written={col.phoneLabel} state={v} />;
    case 'handle':
      return <span className="o-cell__handle" aria-hidden="true" />;
    case 'text': {
      if (v === null) return null;
      if (col.id === 'phone') return <bdi dir="ltr">{String(v)}</bdi>;
      // Keep numeric references in reading order. A translated draft label still sets its own direction.
      const reference = isReferenceColumn(col) && /[0-9]/.test(String(v));
      return <span><bdi dir={reference ? 'ltr' : undefined}>{String(v)}</bdi></span>;
    }
  }
}
