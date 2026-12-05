// The whole file of a demo request (1360), read-only: the detail dialog of the list and the top of the convert
// (review) screen. Personal data of a prospect (law 09-08): shown to staff only, never stored by the browser.
// Older answers may lack the 1360 fields: every one is read with ?? null and shown as "—".
import type { AdminDemoAnswer, z } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../../views/dialog/Dialog';
import { formatDateTime } from '../i18n';

type Row = z.output<typeof AdminDemoAnswer>['rows'][number];

export function DemoCompleteBadge({ row }: { row: Row }) {
  const { t } = useTranslation('admin');
  const done = row.complete === true;
  return (
    <span className="o-badge" data-tone={done ? 'success' : 'warning'}>
      {done ? t('demo.complete') : t('demo.incomplete')}
    </span>
  );
}

export function DemoFile({ row, compact = false }: { row: Row; compact?: boolean }) {
  const { t } = useTranslation('admin');
  const dash = '—';
  const yesNo = (v: boolean | null | undefined) => (v === true ? t('common.yes') : v === false ? t('common.no') : dash);
  const setupSelf = row.setupSelf ?? null;
  const setup =
    setupSelf === false
      ? t('demo.setupOther', { name: row.setupName ?? dash, phone: row.setupPhone ?? dash })
      : setupSelf === true
        ? t('demo.setupSelfYes')
        : t('demo.setupNotAsked');
  const start = row.startMode === 'import' ? t('demo.startImport', { from: row.importFrom ?? dash }) : row.startMode === 'zero' ? t('demo.startZero') : dash;
  const items: [string, string][] = [
    [t('demo.receivedAt'), formatDateTime(row.createdAt)],
    [t('demo.name'), `${row.firstName} ${row.lastName}`],
    [t('demo.isOwner'), yesNo(row.requesterIsOwner)],
    [t('demo.role'), row.jobRole ?? dash],
    [t('demo.phone'), row.phone ?? dash],
    [t('demo.email'), row.email],
    [t('demo.lang'), row.lang ? t(`demo.lang_${row.lang}`) : dash],
    [t('demo.company'), row.companyName],
    [t('demo.ice'), row.ice],
    [t('demo.city'), row.city ?? dash],
    [t('demo.trade'), row.trade ? t(`demo.trade_${row.trade}`) : dash],
    [t('demo.size'), row.companySize],
    [t('demo.chargesVat'), yesNo(row.chargesVat)],
    [t('demo.start'), start],
    [t('demo.setup'), setup],
    [t('demo.source'), row.heardFrom ?? dash],
  ];
  return (
    <dl className={compact ? 'mo-adm-file mo-adm-file--compact' : 'mo-adm-file'} data-testid="demo-file">
      {items.map(([k, v]) => (
        <div key={k} className="mo-adm-file__row">
          <dt>{k}</dt>
          <dd dir="auto">{v}</dd>
        </div>
      ))}
      <div className="mo-adm-file__row">
        <dt>{t('demo.fileState')}</dt>
        <dd>
          <DemoCompleteBadge row={row} />
        </dd>
      </div>
    </dl>
  );
}

export function DemoFileDialog({ row, onClose }: { row: Row; onClose: () => void }) {
  const { t } = useTranslation('admin');
  return (
    <Dialog title={t('demo.fileTitle', { name: `${row.firstName} ${row.lastName}` })} onClose={onClose} centered buttons={[{ label: t('sheet.close'), primary: true, onClick: onClose }]}>
      <DemoFile row={row} />
    </Dialog>
  );
}
