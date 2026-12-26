import '../../i18n/ns/accueil';
import { moneyReceivables, moneyReceivableCheck, moneyRecordContact, type ReceivableRow } from '@erp/contract';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { EmailReminder } from './EmailReminder';
import { formatBigIntMoney, formatNumber0 } from '../../i18n/format';
import { normalizeDigits } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import { telHref, whatsappHref, whatsappNumber } from '../comptabilite/relances-quick';
import './receivables.css';

const DOT = ' · ';
const SP = ' ';
type Notice = 'saved' | 'unconfirmed' | 'changed' | 'error' | 'sent' | 'unknown' | 'failed';

// Imported contacts can contain free text. Never extract a number from that text or
// infer a foreign dialling code from ambiguous digits.
function destination(phone: string | null) {
  if (!phone || phone.length > 40) return null;
  const compact = normalizeDigits(phone).replace(/[\s().-]/g, '');
  if (!/^(?:(?:\+|00)[1-9]\d{7,14}|(?:0|212)?[5-8]\d{8})$/.test(compact)) return null;
  const digits = whatsappNumber(compact);
  if (!digits || (digits.startsWith('212') && !/^212[5-8]\d{8}$/.test(digits))) return null;
  return '+' + digits;
}

function Contact({ row, today, reload, email }: { row: ReceivableRow; today: string; reload: (notice: Notice) => void; email: boolean }) {
  const { t } = useTranslation('accueil');
  const client = useApiClient();
  const phone = destination(row.phone);
  const owner = usePermissions().has('finance:owner');
  const [channel, setChannel] = useState<'call' | 'whatsapp' | 'email'>(email && owner ? 'email' : 'call');
  const [text, setText] = useState(() => t('moneyReceivables.script', {
    // the message is sent: an opening balance keeps the words customers already receive (i18n/GLOSSARY.md, printed words)
    reference: '\u2068' + (row.reference || t(`moneyReceivables.${row.kind === 'opening' ? 'sentOpening' : row.kind}`)) + '\u2069',
    amount: '\u2066' + formatBigIntMoney(row.openCentimes) + '\u2069',
  }));
  const date = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<'copied' | 'copyError' | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function act(action: 'open' | 'copy' | 'record') {
    if (channel === 'email') return;
    if (pending.current || (action === 'record' && !date.current?.reportValidity())) return;
    const check = new AbortController();
    pending.current = check;
    setBusy(true);
    setFeedback(null);
    const input = { invoiceId: row.invoiceId, revision: row.revision };
    try {
      if (action === 'record') {
        // The write verifies this same revision atomically. Never log a draft or an opened link.
        const result = await client.callOp(moneyRecordContact, {
          ...input, channel, promiseOn: date.current?.value || null, eventId: crypto.randomUUID(),
        });
        reload(result.recorded ? 'saved' : 'changed');
        return;
      }
      const { valid } = await client.callOp(moneyReceivableCheck, input, check.signal);
      if (check.signal.aborted) return;
      if (!valid) return reload('changed');
      if (action === 'copy') {
        try {
          await navigator.clipboard.writeText(text);
          setFeedback('copied');
        } catch {
          setFeedback('copyError');
        }
      } else if (phone) {
        const href = channel === 'call' ? telHref(phone) : whatsappHref(phone, text);
        if (href) window.open(href, '_self', 'noreferrer');
      }
    } catch {
      if (!check.signal.aborted) reload(action === 'record' ? 'unconfirmed' : 'error');
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  return (
    <fieldset disabled={busy} className="o-receivables__contact" aria-busy={busy}>
      <label>{t('moneyReceivables.method')}
        <select value={channel} onChange={e => setChannel(e.currentTarget.value === 'email' ? 'email' : e.currentTarget.value === 'call' ? 'call' : 'whatsapp')}>
          <option value="call">{t('moneyReceivables.channel.call')}</option>
          <option value="whatsapp">{t('moneyReceivables.channel.whatsapp')}</option>
          {owner && <option value="email">{t('moneyReceivables.channel.email')}</option>}
        </select>
      </label>
      {channel === 'email' ? owner && <EmailReminder row={row} reload={reload} /> : <>
      <label>{t('moneyReceivables.draft')}
        <textarea dir="auto" rows={4} value={text} onChange={e => { setText(e.currentTarget.value); setFeedback(null); }} />
      </label>
      {phone ? <bdi dir="ltr">{phone}</bdi> : <span>{t('moneyReceivables.noPhone')}</span>}
      <div className="o-receivables__bar">
        {phone && <button type="button" className="o-btn o-btn--primary" disabled={channel === 'whatsapp' && !text.trim()}
          onClick={() => void act('open')}>{t(`moneyReceivables.${channel}`)}</button>}
        <button type="button" className="o-btn o-btn--secondary" disabled={!text.trim()} onClick={() => void act('copy')}>{t('moneyReceivables.copy')}</button>
      </div>
      {feedback && <span role="status">{t(`moneyReceivables.${feedback}`)}</span>}
      <p>{t('moneyReceivables.manual')}</p>
      <label>{t('moneyReceivables.date')}<input type="date" dir="ltr" min={today} max="9999-12-31" ref={date} /></label>
      <button type="button" className="o-btn o-btn--secondary" onClick={() => void act('record')}>
        {t(channel === 'call' ? 'moneyReceivables.recordCall' : 'moneyReceivables.recordMessage')}
      </button>
      </>}
    </fieldset>
  );
}

export function Receivables() {
  const { t, i18n } = useTranslation('accueil');
  // A proposal can select an existing visible row. It cannot request or confirm a send.
  const [proposal] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const token = (key: string) => {
      const value = params.get(key);
      return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
    };
    return { revision: token('reminder'), after: token('after') };
  });
  const [pages, setPages] = useState<(string | null)[]>(proposal.revision && proposal.after ? [null, proposal.after] : [null]);
  const [expanded, setExpanded] = useState(!!proposal.revision);
  const [editing, setEditing] = useState<string | null>(proposal.revision);
  const [notice, setNotice] = useState<Notice | null>(null);
  const after = pages.at(-1) ?? null;
  const { data, isFetching, isPaused, error, refetch } = useOp(moneyReceivables, { after }, { retry: false });

  const restart = after !== null && data?.state === 'stale' && !isFetching && !error && !isPaused;
  useEffect(() => {
    if (!restart) return;
    // Cancel the reset if the cursor changes or the query recovers before the next task.
    const reset = window.setTimeout(() => {
      setPages([null]);
      setEditing(null);
      setNotice('changed');
    }, 0);
    return () => window.clearTimeout(reset);
  }, [after, restart]);

  function page(next: (string | null)[]) {
    setEditing(null);
    setNotice(null);
    setPages(next);
  }
  function reload(message: Notice | null) {
    page([null]);
    setNotice(message);
    if (!after) void refetch();
  }
  if (error?.status === 403 || data?.state === 'off') return <p role="status">{t('finance.pageUnavailable')}</p>;
  if (isFetching || restart) return <Loading rows={1} />;
  if (!data || error || isPaused || data.state === 'stale') return (
    <div role="alert" className="o-receivables">
      {t('moneyReceivables.error')}
      <button className="o-btn o-btn--secondary" type="button" onClick={() => reload(null)}>{t('retry')}</button>
    </div>
  );
  return (
    <section className="o-receivables" aria-label={t('moneyReceivables.title')}>
      <header className="o-receivables__bar">
        <button className="o-btn o-btn--secondary" type="button" onClick={() => reload(null)}>{t('weekly.refresh')}</button>
      </header>
      {notice && <p role={notice === 'saved' || notice === 'sent' ? 'status' : 'alert'}>{t(`moneyReceivables.${notice}`)}</p>}
      {data.state === 'empty' || data.totalCentimes === null ? <p>{t('moneyReceivables.empty')}</p> : <>
        <div className="o-receivables__bar">
          <div>
            <div>{t('moneyReceivables.total')}</div>
            <strong className="o-receivables__total"><bdi dir="ltr">{formatBigIntMoney(data.totalCentimes)}</bdi></strong>
            <div>{t('moneyReceivables.count')}{DOT}{formatNumber0(data.count)}</div>
          </div>
          <button className="o-btn o-btn--secondary" type="button" aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setEditing(null); }}>
            {t(expanded ? 'moneyReceivables.hide' : 'moneyReceivables.show')}
          </button>
        </div>
        {expanded && <>
          <ul>
            {data.rows.map(row => {
              const { lastContact, pause, promiseOn, action } = row;
              const active = editing === row.revision;
              return (
                <li key={row.invoiceId}>
                  <div className="o-receivables__bar">
                    <strong><bdi>{row.customer}</bdi></strong>
                    <strong><bdi dir="ltr">{formatBigIntMoney(row.openCentimes)}</bdi></strong>
                  </div>
                  <div>{t(`moneyReceivables.${row.kind}`)}{SP}<bdi>{row.reference}</bdi></div>
                  <div>{row.dueDate ? <>{t('weekly.due')}{SP}<bdi dir="ltr">{formatDateValue(row.dueDate)}</bdi></> : t('moneyReceivables.undated')}
                    {!!row.daysLate && <strong>{DOT}{t('moneyReceivables.late')}{SP}{formatNumber0(row.daysLate)}</strong>}
                  </div>
                  <div>{lastContact ? <>{t('moneyReceivables.last')}{DOT}{t(`moneyReceivables.channel.${lastContact.channel}`)}{SP}<bdi dir="ltr">{formatDateValue(lastContact.date)}</bdi></> : t('moneyReceivables.none')}</div>
                  {promiseOn && <div>{t('moneyReceivables.promise')}{SP}<bdi dir="ltr">{formatDateValue(promiseOn)}</bdi></div>}
                  {pause && <div>{t(pause.scope === 'invoice' ? 'moneyReceivables.pauseInvoice' : 'moneyReceivables.pauseCustomer')}
                    {pause.until && <>{SP}{t('moneyReceivables.until')}{SP}<bdi dir="ltr">{formatDateValue(pause.until)}</bdi></>}
                    {DOT}<bdi>{pause.reason}</bdi></div>}
                  {(action === 'view' || action === 'disabled') && <div>{t(`moneyReceivables.${action}`)}</div>}
                  {action === 'allowed' && <>
                    <button type="button" className="o-btn o-btn--secondary" aria-expanded={active} onClick={() => setEditing(active ? null : row.revision)}>
                      {t(active ? 'moneyReceivables.close' : 'moneyReceivables.prepare')}
                    </button>
                    {active && <Contact key={row.revision + i18n.language} row={row} today={data.today} reload={reload} email={row.revision === proposal.revision} />}
                  </>}
                </li>
              );
            })}
          </ul>
          <div className="o-receivables__bar">
            {after && <button type="button" className="o-btn o-btn--secondary" onClick={() => page(pages.slice(0, -1))}>{t('weekly.previous')}</button>}
            {data.next && <button type="button" className="o-btn o-btn--secondary" onClick={() => page([...pages, data.next])}>{t('weekly.next')}</button>}
          </div>
        </>}
      </>}
    </section>
  );
}
