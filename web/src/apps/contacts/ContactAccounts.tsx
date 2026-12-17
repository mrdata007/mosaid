import { meCompany } from '@erp/contract';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { useLabel, usePermissions } from '../../shell/context';
import { BankAccounts } from '../comptabilite/bank-accounts';
import { COMPTABILITE, grantsAction, grantsApp } from '../registry';
import '../comptabilite/money.css';
import '../comptabilite/portfolio.css';
import '../../views/bureau/bureau.css';
import '../comptabilite/journals.css';
import './accounts.css';

// The company owns these accounts. Keep the order, mask, default and PIN challenges of Comptabilité.
// Transfer letters are instructions for the bank. This link cannot initiate or settle a payment.
function AccountHolder() {
  const label = useLabel();
  const granted = usePermissions();
  const company = useOp(meCompany, {}, { retry: false });
  const canOrder = grantsApp(granted, COMPTABILITE)
    && grantsAction(granted, COMPTABILITE.actions['lettres-banque']!)
    && granted.has('supplier_payments.record');
  return (
    <div className="o-contact-accounts">
      {company.data?.name && (
        <dl>
          <dt>{label('contacts:config.comptes.holder')}</dt>
          <dd><bdi>{company.data.name}</bdi></dd>
        </dl>
      )}
      {canOrder && (
        <div>
          <Link to="/a/comptabilite/lettres-banque" className="o-btn o-btn--secondary">{label('contacts:config.comptes.prepare')}</Link>
          <p>{label('contacts:config.comptes.explain')}</p>
        </div>
      )}
    </div>
  );
}

export function ContactAccounts() {
  return <BankAccounts summary={<AccountHolder />} />;
}
