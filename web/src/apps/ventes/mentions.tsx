// Trade swarm 2026-11-26 (EPI-002): "Confirmer" refused with missing_mentions used to say "your company's legal
// mentions are missing" even when the missing field was the CUSTOMER's. The refusal's dialog now reads which
// mentions are missing (invoices.missing_mentions: rule keys seller.* / buyer.* / document.*, from the database)
// and names each field with whose it is: our company (Paramètres › Société), the customer (its card), or the
// invoice itself. A private customer (Particulier) needs no raison sociale nor ICE (0654), so only a business
// customer is ever asked for them.
// FW2 (MOS-UX-011): each party's line ends with its next step, a link to the card to complete (the customer's card,
// our company's card), only when this person may open it; the dialog closes as the card opens.
import { invoicesMissingMentions, meCompany } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { useOpenable } from '../links';

const SP = ' ';

export type MentionOwner = 'seller' | 'buyer' | 'document';

/** Rule keys grouped by whose field it is, in a fixed order (seller, buyer, document); unknown prefixes are dropped. */
export function groupMentions(keys: readonly string[]): { owner: MentionOwner; fields: string[] }[] {
  const order: MentionOwner[] = ['seller', 'buyer', 'document'];
  return order
    .map((owner) => ({ owner, fields: keys.filter((key) => key.startsWith(`${owner}.`)).map((key) => key.slice(owner.length + 1)) }))
    .filter((g) => g.fields.length > 0);
}

/** ErrorDialog.detail of missing_mentions on an invoice / credit note: one line per party, in plain words. */
export function MissingMentionsDetail({ rec, onClose }: { rec: { id: string; customerName: string; customerId?: string }; onClose?: () => void }) {
  const { t, i18n } = useTranslation('ventes');
  const q = useOp(invoicesMissingMentions, { invoiceId: rec.id });
  const company = useOp(meCompany, {});
  const open = useOpenable();
  const links: Partial<Record<MentionOwner, string | null>> = {
    buyer: rec.customerId ? open(`/a/ventes/clients/${encodeURIComponent(rec.customerId)}`) : null,
    seller: company.data ? open(`/a/parametres/societes/${encodeURIComponent(company.data.id)}`) : null,
  };
  const field = (name: string) =>
    i18n.exists(`ventes:mentions.fields.${name}`) ? t(`mentions.fields.${name}` as 'mentions.fields.ice') : name.replace(/_/g, ' ');
  if (q.isPending) return <p className="o-dialog__text">{t('mentions.loading')}</p>;
  if (q.isError || !q.data) return <p className="o-dialog__text">{t('mentions.failed')}</p>;
  const groups = groupMentions(q.data.missing);
  if (groups.length === 0) return <p className="o-dialog__text">{t('mentions.none')}</p>;
  return (
    <ul className="o-dialog__text" data-testid="missing-mentions">
      {groups.map((g) => (
        <li key={g.owner}>
          {t(`mentions.${g.owner}` as 'mentions.seller', { fields: g.fields.map(field).join(', '), name: rec.customerName })}
          {links[g.owner] && (
            <>
              {SP}
              <Link className="o-link" to={links[g.owner]!} onClick={() => onClose?.()} data-testid={`mentions-open-${g.owner}`}>
                {t(g.owner === 'seller' ? 'mentions.openCompany' : g.fields.length === 1 && g.fields[0] === 'address' ? 'mentions.openCustomerAddress' : 'mentions.openCustomer')}
              </Link>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
