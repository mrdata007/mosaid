import { withArabic } from '../../i18n';
import { lazy, Suspense, useState } from 'react';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { Loading } from '../../views/states/states';
import type { Invoice } from './factures.form';

const RecordDocuments = lazy(() => withArabic(import('../documents/RecordDocuments')).then(m => ({ default: m.RecordDocuments })));

export function InvoiceScan({ rec, onClose }: { rec: Invoice; onClose: () => void }) {
  const label = useLabel();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={label('ventes:factureForm.actions.scan')} onClose={() => { if (!busy) onClose(); }}
      buttons={[{ label: label('views:scan.done'), disabled: busy, onClick: onClose }]}>
      <Suspense fallback={<Loading />}>
        <RecordDocuments record={{ recordType: 'invoice', recordId: rec.id }} scan={{ setBusy }} />
      </Suspense>
    </Dialog>
  );
}
