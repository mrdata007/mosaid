// Marchés › Configuration › Acheteurs publics (audit C1a): the customers marked as public buyers are the choices of
// the buyer picker on a new tender (public_buyers.list, partners.view). "Ajouter un acheteur public" picks an existing
// customer by name (never a new one) and its type; "Modifier" changes the type; "Retirer" takes the mark off (the
// customer stays). Every write is public_buyers.set (partners.edit); the server decides, refusals said in plain words.
// One mark per customer: the same set sent again after a lost answer writes the same thing (no event id needed).
import { BuyerType, publicBuyersList, publicBuyersSet, type OpInput, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useOp, useApiClient } from '../../api/query';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { InfoLabel } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { PartnerPicker, type Partner } from '../partner-pick';
import { grants } from '../permissions';
import { mk, mt, Refusal, Row, useWrite } from './ui';

export type PublicBuyer = OpOutput<typeof publicBuyersList>[number];
export type BuyerTypeValue = (typeof BuyerType.options)[number];
export const BUYER_TYPES = BuyerType.options;

/** public_buyers.set marking a customer (type '' = not said). */
export function markBuyerInput(customerId: string, type: string): OpInput<typeof publicBuyersSet> {
  return { customerId, isPublicBuyer: true, buyerType: (BUYER_TYPES as readonly string[]).includes(type) ? (type as BuyerTypeValue) : null };
}

/** public_buyers.set taking the mark off (the server wants the type null then). */
export function unmarkBuyerInput(customerId: string): OpInput<typeof publicBuyersSet> {
  return { customerId, isPublicBuyer: false, buyerType: null };
}

const typeWord = (t: string | null) => mt(`analyse.key.buyerType.${t ?? 'inconnu'}`);

function BuyerDialog({ buyer, onClose }: { buyer: PublicBuyer | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<Partner | null>(buyer ? { id: buyer.id, name: buyer.name } : null);
  const [type, setType] = useState<string>(buyer?.buyerType ?? '');
  const [missing, setMissing] = useState(false);
  const submit = () => {
    if (!picked) {
      setMissing(true);
      return;
    }
    void w.run(() => client.callOp(publicBuyersSet, markBuyerInput(picked.id, type)), onClose, mk('buyers.saved'));
  };
  return (
    <Dialog
      title={label(mk(buyer ? 'buyers.edit' : 'buyers.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('qualifications.save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {picked ? (
        <div className="o-field">
          <span className="o-field__label">{label(mk('buyers.customer'))}</span>
          <div className="o-field__value">
            <strong>{picked.name}</strong>
            {!buyer && (
              <button type="button" className="o-btn o-btn--link" onClick={() => setPicked(null)}>
                {label(mk('buyers.otherCustomer'))}
              </button>
            )}
          </div>
        </div>
      ) : (
        <PartnerPicker
          side="customer"
          text={text}
          onText={(v) => (setText(v), setMissing(false))}
          onPick={(p) => (setPicked(p), setMissing(false))}
          labels={{ field: label(mk('buyers.customer')), placeholder: label(mk('buyers.customerPlaceholder')), loading: label(mk('buyers.searching')), none: label(mk('buyers.none')), failed: label(mk('buyers.failed')) }}
        />
      )}
      {missing && (
        <p className="o-field__error" role="alert">
          {label(mk('buyers.pickFirst'))}
        </p>
      )}
      <Row labelKey={mk('buyers.type')}>
        {(id) => (
          <select id={id} className="o-field__input" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">{typeWord(null)}</option>
            {BUYER_TYPES.map((t) => (
              <option key={t} value={t}>
                {typeWord(t)}
              </option>
            ))}
          </select>
        )}
      </Row>
      <p className="o-mp-muted">{label(mk('buyers.dialogHelp'))}</p>
      <Refusal error={w.error} />
    </Dialog>
  );
}

/** The Configuration block: the public buyers (partners.view), changed with partners.edit. */
export function PublicBuyers() {
  const label = useLabel();
  const client = useApiClient();
  const granted = usePermissions();
  const canRead = grants(granted, ['partners.view']);
  const canWrite = grants(granted, ['partners.edit']);
  const q = useOp(publicBuyersList, {}, { enabled: canRead });
  const w = useWrite();
  const [editing, setEditing] = useState<PublicBuyer | 'new' | null>(null);
  const [removing, setRemoving] = useState<PublicBuyer | null>(null);
  if (!canRead) return null;
  let body;
  if (q.isPending) body = <Loading rows={2} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(mk('buyers.empty'))} help={label(mk(canWrite ? 'buyers.emptyHelp' : 'buyers.emptyReadOnly'))} />;
  else
    body = (
      <div className="o-list__scroll">
        <table className="o-list" aria-label={label(mk('buyers.title'))}>
          <thead>
            <tr>
              <th className="o-list__head">{label(mk('buyers.customer'))}</th>
              <th className="o-list__head">{label(mk('buyers.type'))}</th>
              <th className="o-list__head">{label(mk('buyers.ice'))}</th>
              {canWrite && <th className="o-list__head" aria-label={label(mk('qualifications.actions'))} />}
            </tr>
          </thead>
          <tbody>
            {q.data.map((b) => (
              <tr key={b.id} className="o-list__row">
                <td className="o-list__cell">{b.name}</td>
                <td className="o-list__cell">{typeWord(b.buyerType)}</td>
                <td className="o-list__cell" dir="ltr">
                  {b.ice ?? ''}
                </td>
                {canWrite && (
                  <td className="o-list__cell o-mp-rowbtns">
                    <button type="button" className="o-btn o-btn--link" aria-label={mt('buyers.editOne', { name: b.name })} onClick={() => setEditing(b)}>
                      {label(mk('edit'))}
                    </button>
                    <button type="button" className="o-btn o-btn--link" aria-label={mt('buyers.removeOne', { name: b.name })} onClick={() => (w.setError(null), setRemoving(b))}>
                      {label(mk('buyers.remove'))}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <section className="o-mp-config__block" aria-label={label(mk('buyers.title'))}>
      <header className="o-mp-config__head">
        <h2 className="o-mp-config__title">
          <InfoLabel text={label(mk('buyers.title'))} info={label(mk('buyers.help'))} />
        </h2>
        {canWrite && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing('new')}>
            {label(mk('buyers.add'))}
          </button>
        )}
      </header>
      {body}
      {editing && <BuyerDialog buyer={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {removing && (
        <Dialog
          title={label(mk('buyers.removeTitle'))}
          onClose={() => setRemoving(null)}
          buttons={[
            { label: label(mk('buyers.remove')), primary: true, destructive: true, disabled: w.busy, onClick: () => void w.run(() => client.callOp(publicBuyersSet, unmarkBuyerInput(removing.id)), () => setRemoving(null), mk('buyers.removed')) },
            { label: label('views:dialog.cancel'), onClick: () => setRemoving(null) },
          ]}
        >
          <p className="o-mp-dialog__text">{mt('buyers.removeBody', { name: removing.name })}</p>
          <Refusal error={w.error} />
        </Dialog>
      )}
    </section>
  );
}
