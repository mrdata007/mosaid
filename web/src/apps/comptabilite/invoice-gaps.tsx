import { accountingInvoiceGaps } from '@erp/contract';
import { useState } from 'react';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';

const PAGE = 30;

export function InvoiceGaps({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const [offset, setOffset] = useState(0);
  const q = useOp(accountingInvoiceGaps, { offset }, { retry: false });
  const more = (q.data?.length ?? 0) > PAGE;
  return (
    <Dialog title={label('compta:dashboard.sequenceGaps')} onClose={onClose} buttons={[
      { label: label('views:dialog.close'), onClick: onClose },
      ...(offset || more ? [
        { label: label('views:pager.previous'), disabled: !offset, onClick: () => setOffset(offset - PAGE) },
        { label: label('views:pager.next'), disabled: !more, onClick: () => setOffset(offset + PAGE) },
      ] : []),
    ]}>
      <p>
        {label('compta:dashboard.gapHelp')}
        <InfoHint label={label('compta:dashboard.sequenceGaps')}>{label('compta:dashboard.gapInfo')}</InfoHint>
      </p>
      {q.isPending ? <Loading rows={2} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        : !q.data.length ? <p>{label('compta:dashboard.gapEmpty')}</p>
        : q.data.slice(0, PAGE).map(g => {
          const credit = g.kind === 'credit_note';
          const path = '/a/comptabilite/' + (credit ? 'avoirs' : 'factures');
          return (
            <section key={g.afterId}>
              <strong>{label(credit ? 'compta:dashboard.gapCredit' : 'compta:dashboard.gapInvoice')} {g.year}</strong>
              <p>{label('compta:dashboard.gapNumbers')} <bdi dir="ltr">{g.first === g.last ? g.first : `${g.first}–${g.last}`}</bdi></p>
              <div className="o-gap-docs">
                <Link className="o-btn o-btn--secondary" to={`${path}/${g.beforeId}`}><bdi dir="ltr">{g.beforeRef}</bdi></Link>
                <Link className="o-btn o-btn--secondary" to={`${path}/${g.afterId}`}><bdi dir="ltr">{g.afterRef}</bdi></Link>
              </div>
            </section>
          );
        })}
    </Dialog>
  );
}
