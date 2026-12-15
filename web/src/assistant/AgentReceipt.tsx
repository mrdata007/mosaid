import '../i18n/ns/assistant';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { grantedRecordPath } from '../apps/record-links';
import { APPS } from '../apps/registry';
import { usePermissions } from '../shell/context';
import { Mascot } from '../mosaid/Mascot';
import type { AssistantPage } from './page-context';
import type { AgentTurn } from './types';

const paths = {
  customerId: 'customer',
  quoteId: 'quote',
  orderId: 'sales_order',
  invoiceId: 'invoice',
};

const SP = ' ';
const progress = (current: number, count: number) => `${current}/${count}`;
const reasons = {
  done: [],
  clarify: ['customer', 'item', 'record', 'quantity', 'instruction'],
  blocked: [
    'denied', 'limit', 'unavailable', 'delivery_required', 'no_remaining', 'credit_hold', 'not_live', 'pin_required',
    'missing_mentions', 'price_required', 'invalid_transition',
  ],
  handoff: ['invoice_post', 'approval'],
} as const;

/** Use local labels and fixed app routes only. Preserve receipts even when a later step failed. */
export function AgentReceipt({ turn, retry, undo, onNavigate }: {
  turn: AgentTurn;
  retry?: () => void;
  undo?: (message: string, page: AssistantPage) => void;
  onNavigate: () => void;
}) {
  const { t } = useTranslation('assistant');
  const granted = usePermissions();
  const { answer, error } = turn;
  const links = new Map<string, string>();
  for (const { refs } of answer?.steps ?? []) {
    for (const key of Object.keys(paths) as (keyof typeof paths)[]) {
      const id = refs[key];
      if (!id) continue;
      const handoff = key === 'invoiceId' && answer?.state === 'handoff' && answer.code === 'invoice_post';
      const to = grantedRecordPath(APPS, granted, paths[key], id);
      if (to) links.set(to, handoff ? t('agent.reviewInvoice') : t(`agent.${key}`));
    }
  }
  const reason = answer && reasons[answer.state].find(code => code === answer.code);
  const last = answer?.steps.at(-1);
  const cancel = last?.kind === 'createQuote' && last.refs.quoteId
    ? { message: t('agent.undoQuote'), page: { app: 'ventes', action: 'devis', recordId: last.refs.quoteId } }
    : last?.kind === 'draftInvoice' && last.refs.invoiceId
      ? { message: t('agent.undoInvoice'), page: { app: 'comptabilite', action: 'factures', recordId: last.refs.invoiceId } }
      : null;
  return (
    <>
      <div className="mo-asst-msg mo-asst-msg--user">
        <p className="mo-asst-msg__text" dir="auto">{turn.request.message}</p>
      </div>
      <div className="mo-asst-msg mo-asst-msg--assistant">
        <span className="mo-asst-msg__mark">
          <Mascot s={error ? 'confused' : answer ? 'idle' : 'working'} size={26} />
        </span>
        <div className="mo-asst-msg__body">
          {answer ? (
            <>
              {answer.steps.map((step, index) => (
                <p key={index} className="mo-asst-msg__text">
                  <bdi dir="ltr">{progress(index + 1, answer.steps.length)}</bdi>{SP}
                  {t(`agent.${step.kind}`)}
                </p>
              ))}
              <p className="mo-asst-msg__text">
                {t(`agent.${reason ?? answer.state}`)}
              </p>
              {links.size > 0 && (
                <div className="mo-asst-msg__links">
                  {[...links].map(([to, label]) => (
                    <Link key={to} className="mo-asst-link" to={to} onClick={onNavigate}>{label}</Link>
                  ))}
                </div>
              )}
              {cancel && undo && granted.has('sales.manage') && (
                <button type="button" className="mo-asst-link" onClick={() => undo(cancel.message, cancel.page)}>
                  {last?.kind === 'createQuote' ? t('agent.cancelQuoteLabel') : t('agent.cancelInvoiceLabel')}
                </button>
              )}
            </>
          ) : error ? (
            <>
              <p className="mo-asst-msg__text" role="alert">{error}</p>
              {retry && <button type="button" className="mo-asst-link" onClick={retry}>{t('agent.retry')}</button>}
            </>
          ) : <p role="status" className="mo-asst-msg__text">{t('agent.running')}</p>}
        </div>
      </div>
    </>
  );
}
