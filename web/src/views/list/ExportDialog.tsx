import '../../i18n/ns/views';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../dialog/Dialog';
import { useExport } from '../export/download';
import '../export/export.css';

export interface ExportDialogProps {
  op: string;
  query: object;
  columns: string[];
  total: number;
  onClose: () => void;
}
export function ExportDialog({ op, query, columns, total, onClose }: ExportDialogProps) {
  const { t } = useTranslation('views');
  const [format, setFormat] = useState('xlsx'),
    [all, setAll] = useState(false);
  const { start, busy, message } = useExport();
  async function submit() {
    if (await start('list', { op, query, format, ...(all ? {} : { columns }) })) onClose();
  }
  return (
    <Dialog
      title={t('actionsMenu.export')}
      centered
      onClose={() => {
        if (!busy) onClose();
      }}
      buttons={[
        {
          label: t('actionsMenu.export'),
          primary: true,
          disabled: busy || total > 50_000,
          onClick: () => void submit(),
        },
        { label: t('dialog.cancel'), disabled: busy, onClick: onClose },
      ]}
    >
      <div className="o-export-options">
        <p>{t('exportFile.rowCount', { total })}</p>
        <fieldset disabled={busy}>
          <legend>{t('exportFile.format')}</legend>
          {(['xlsx', 'csv'] as const).map((f) => (
            <label key={f}>
              <input type="radio" name="export-format" checked={format === f} onChange={() => setFormat(f)} />
              {f === 'xlsx' ? 'Excel' : 'CSV'}
            </label>
          ))}
        </fieldset>
        <fieldset disabled={busy}>
          <legend>{t('exportFile.columns')}</legend>
          <label>
            <input type="radio" name="export-columns" checked={!all} onChange={() => setAll(false)} />
            {t('exportFile.shown')}
          </label>
          <label>
            <input type="radio" name="export-columns" checked={all} onChange={() => setAll(true)} />
            {t('exportFile.all')}
          </label>
        </fieldset>
        {busy && (
          <p role="status">
            <progress /> {t('exportFile.preparing')}
          </p>
        )}
        {total > 50_000 && <p role="alert">{t('errors.export_too_large', { ns: 'common' })}</p>}
        {message && <p role="alert">{message}</p>}
      </div>
    </Dialog>
  );
}
