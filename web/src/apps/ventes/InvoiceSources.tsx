import { Link } from 'react-router';
import { useLabel } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import { reportUrl } from '../comptabilite/ledger/model';
import { useOpenable } from '../links';
import { DELIVERY_PATH } from './links';
import type { Invoice } from './factures.form';

export function InvoiceEntries({ rec }: { rec: Invoice }) {
  const label = useLabel();
  if (!rec.ledgerEntries?.length) return <p>{label('compta:books.noInvoiceEntries')}</p>;
  return <ul>{rec.ledgerEntries.map(entry => {
    const to = reportUrl('journal-cgnc', { from: entry.date, to: entry.date }, { entry: entry.id });
    return <li key={entry.id}>
      <Link to={to} className="o-btn o-btn--secondary">
        {label('compta:books.detail')}
        <bdi dir="ltr">{entry.journal} {entry.number ?? '#' + entry.seq}</bdi>
        <bdi dir="ltr">{formatDateValue(entry.date)}</bdi>
      </Link>
    </li>;
  })}</ul>;
}

export function InvoiceInformation({ rec }: { rec: Invoice }) {
  const label = useLabel();
  const openable = useOpenable();
  return (
    <dl>
      <dt>{label('compta:books.invoiceCreated')}</dt>
      <dd><bdi dir="ltr">{formatDateValue(rec.createdAt)}</bdi></dd>
      {rec.kind !== 'opening' && <>
        <dt>{label('compta:books.invoiceBasis')}</dt>
        <dd>{label(rec.pricesIncludeVat ? 'compta:books.invoiceTtc' : 'compta:books.invoiceHt')}</dd>
      </>}
      {rec.paymentTermsText && <>
        <dt>{label('compta:books.invoiceTerms')}</dt>
        <dd><bdi>{rec.paymentTermsText}</bdi></dd>
      </>}
      {!!rec.deliveryNotes?.length && <>
        <dt>{label('compta:books.invoiceDeliveries')}</dt>
        {rec.deliveryNotes.map(note => {
          const to = openable(DELIVERY_PATH + '/' + note.id);
          const text = <bdi dir="ltr">{note.displayNumber}</bdi>;
          return <dd key={note.id}>{to ? <Link to={to} className="o-btn o-btn--secondary">{text}</Link> : text}</dd>;
        })}
      </>}
    </dl>
  );
}
