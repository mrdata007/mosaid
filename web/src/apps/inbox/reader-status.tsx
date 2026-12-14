// FW2 (UX audit 2026-12-01, MOS-UX-009): the automatic reader's state, said in words, never a silent "Reçu".
// The server's own flag: text_chat.status.inboxReaderAvailable (INBOX_READER is not 'off' on this server; any member may
// read it). With the reader off (live, by design) a document is kept in the box and never read: the screen says so and
// offers to type the bill by hand. With the reader on, the item's own status says the rest: waiting (received),
// reading, failed. No progress bar and no time promise: the server gives none.
import { textChatStatus } from '@erp/contract';
import { TEXT_STATUS_INPUT } from '../../assistant/usage';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { Shape } from '../../mosaid/Shape';
import { usePermissions } from '../../shell/context';
import { BILL_PATH } from '../ventes/links';
import type { Item } from './logic';

export type ReaderState = 'off' | 'on' | 'waiting' | 'reading' | 'failed' | 'unknown';

/** The reader's state for the upload screen (no item yet: on / off), or for one item (its status when the reader is on). Pure. */
export function readerStateOf(available: boolean | null, status?: string): ReaderState {
  if (status === 'failed' || status === 'not_read') return 'failed';
  if (available === null) return 'unknown';
  if (!available) return status === undefined || status === 'received' ? 'off' : 'on';
  if (status === 'received') return 'waiting';
  if (status === 'reading') return 'reading';
  return 'on';
}

/** Hook: the server's reader flag; null while unknown (loading, or the read failed). */
export function useReaderAvailable(): boolean | null {
  const q = useOp(textChatStatus, TEXT_STATUS_INPUT);
  return q.data ? q.data.inboxReaderAvailable : null;
}

/** The line of the upload dialog: what happens to the document once sent. */
export function UploadReaderStatus() {
  const { t } = useTranslation('inbox');
  const state = readerStateOf(useReaderAvailable());
  return (
    <p className="o-inbox-reader" role="status" data-reader={state}>
      <Shape s={state === 'on' ? 'info' : 'warn'} />
      <span>{t(`reader.upload.${state === 'on' || state === 'off' ? state : 'unknown'}`)}</span>
    </p>
  );
}

/** The toast after sending: "it will be read" only when the reader is on. */
export function sentKey(available: boolean | null): 'upload.sent' | 'reader.sentOff' | 'reader.sentUnknown' {
  return available === true ? 'upload.sent' : available === false ? 'reader.sentOff' : 'reader.sentUnknown';
}

/** The banner of one item still unread (received, reading, failed / not read): the reader's state and the next step. */
export function ItemReaderStatus({ item }: { item: Item }) {
  const { status, class: cls } = item;
  const { t } = useTranslation('inbox');
  const granted = usePermissions();
  const available = useReaderAvailable();
  if (!['received', 'reading', 'failed', 'not_read'].includes(status)) return null;
  const state = readerStateOf(available, status);
  const byHand = (state === 'off' || state === 'failed') && status !== 'reading'
    && (cls === null || cls === 'supplier_invoice' || cls === 'other' || cls === 'unreadable')
    && item.full && item.hrGate === 'clear' && (!item.external || item.acceptedAtLocal !== null)
    && !item.linkedId && !item.duplicateOf && item.files.length > 0
    && granted.has('inbox.process') && granted.has('purchases.view') && granted.has('purchases.draft');
  return (
    <div className="o-form-banner o-inbox-item__banner o-inbox-reader" role={state === 'failed' ? 'alert' : 'status'} data-tone={state === 'waiting' || state === 'reading' ? 'info' : 'warning'} data-reader={state}>
      <Shape s={state === 'waiting' || state === 'reading' ? 'info' : 'warn'} />
      <span>{t(`reader.item.${state}`)}</span>
      {byHand && (
        <Link className="o-btn o-btn--secondary" to={`${BILL_PATH}/new?inboxItem=${encodeURIComponent(item.id)}`}>
          {t('reader.byHand')}
        </Link>
      )}
    </div>
  );
}
