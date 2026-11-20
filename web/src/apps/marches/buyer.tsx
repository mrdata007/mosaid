// The buyer customer of a tender (S1-2, 0214): the maître d'ouvrage the contract will be made with. One picker for
// the "Nouveau" dialog, the sheet's "Acheteur (client)" block and "Créer le marché": the public buyers first, then the
// other active customers (customers.list), and "Créer le client « … »" (customers.create, partners.edit) when the
// name is not a customer yet. The link is written by tenders.set_buyer (tenders.manage) at any stage until a
// contract exists; the server marks the customer a public buyer.
import { customersCreate, customersList, publicBuyersList, tendersSetBuyer } from '@erp/contract';
import { useRef, useState, type MutableRefObject } from 'react';
import type { ApiClient } from '../../api/client';
import { useApiClient, useOp } from '../../api/query';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState } from '../../views/states/states';
import { grants } from '../permissions';
import { buyerOptions, canSetBuyer, offerCreate, type Tender } from './logic';
import { mk, mt, Refusal, Row, useWrite } from './ui';

export type BuyerChoice = { kind: 'none' } | { kind: 'customer'; id: string; name: string } | { kind: 'create'; name: string };

const CREATE = '__create';
export const NO_BUYER: BuyerChoice = { kind: 'none' };
export const buyerOf = (t: Pick<Tender, 'buyerCustomerId' | 'buyerCustomerName'>): BuyerChoice => (t.buyerCustomerId ? { kind: 'customer', id: t.buyerCustomerId, name: t.buyerCustomerName ?? '' } : NO_BUYER);

/**
 * The customer id a choice stands for: "Créer le client" makes the customer first (once: `made` keeps its id for a
 * retry after a later refusal, so a second click never makes a second customer).
 */
export async function buyerId(client: ApiClient, choice: BuyerChoice, made: MutableRefObject<string | null>): Promise<string | null> {
  if (choice.kind === 'none') return null;
  if (choice.kind === 'customer') return choice.id;
  if (!made.current) made.current = (await client.callOp(customersCreate, { name: choice.name.trim().slice(0, 200), legal: { isCompany: true } })).id;
  return made.current;
}

/**
 * The picker. suggestName: the tender's buyer as typed (offered as "Créer le client « … »" when no customer has that
 * name). required: no "aucun" choice is offered as valid (the dialog says so).
 */
export function BuyerPicker({ value, onChange, suggestName, invalid }: { value: BuyerChoice; onChange: (c: BuyerChoice) => void; suggestName: string; invalid?: boolean }) {
  const label = useLabel();
  const granted = usePermissions();
  const [text, setText] = useState('');
  const canView = grants(granted, ['partners.view']);
  const canCreate = grants(granted, ['partners.edit']);
  const t = text.trim();
  const buyers = useOp(publicBuyersList, {}, { enabled: canView });
  const customers = useOp(customersList, { filters: ['active'], groupBy: null, search: t ? { field: 'name', text: t } : null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 50, groupKey: null }, { enabled: canView, keepPrevious: true });
  const options = buyerOptions(buyers.data ?? [], customers.data?.rows ?? [], t);
  const createName = (t || suggestName).trim();
  const offer = canCreate && offerCreate(createName, options);
  // the linked customer stays in the list even when the search hides it
  const kept = value.kind === 'customer' && !options.some((o) => o.id === value.id) ? [{ id: value.id, name: value.name, publicBuyer: false }] : [];
  const pub = options.filter((o) => o.publicBuyer);
  const others = [...kept, ...options.filter((o) => !o.publicBuyer)];
  const selected = value.kind === 'none' ? '' : value.kind === 'create' ? CREATE : value.id;
  const pick = (v: string) => {
    if (v === '') return onChange(NO_BUYER);
    if (v === CREATE) return onChange({ kind: 'create', name: createName });
    const o = [...kept, ...options].find((x) => x.id === v);
    if (o) onChange({ kind: 'customer', id: o.id, name: o.name });
  };
  if (!canView) return <p className="o-mp-warn">{label(mk('buyer.noRight'))}</p>;
  return (
    <>
      <Row labelKey={mk('buyer.search')}>{(id) => <input id={id} className="o-field__input" value={text} placeholder={label(mk('buyer.searchHint'))} onChange={(e) => setText(e.target.value)} />}</Row>
      <Row labelKey={mk('fields.buyerCustomer')} hint={mk('buyer.hint')}>
        {(id) => (
          <select id={id} className="o-field__input" value={selected} aria-invalid={invalid || undefined} aria-busy={buyers.isPending || customers.isPending || undefined} onChange={(e) => pick(e.target.value)}>
            <option value="">{label(mk('buyer.none'))}</option>
            {pub.length > 0 && (
              <optgroup label={label(mk('buyer.public'))}>
                {pub.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </optgroup>
            )}
            {others.length > 0 && (
              <optgroup label={label(mk('buyer.others'))}>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </optgroup>
            )}
            {(offer || value.kind === 'create') && <option value={CREATE}>{mt('buyer.create', { name: value.kind === 'create' && !offer ? value.name : createName })}</option>}
          </select>
        )}
      </Row>
      {(buyers.isError || customers.isError) && <ErrorState error={buyers.error ?? customers.error} onRetry={() => (void buyers.refetch(), void customers.refetch())} />}
    </>
  );
}

/** The sheet's "Acheteur (client)" block (FormDef.notice): the linked customer and Lier / Changer while allowed. */
export function BuyerNotice({ rec }: { rec: Tender }) {
  const label = useLabel();
  const [open, setOpen] = useState(false);
  const can = canSetBuyer(rec);
  return (
    <div className="o-mp-buyer" role="group" aria-label={label(mk('fields.buyerCustomer'))}>
      <span className="o-mp-muted">{label(mk('fields.buyerCustomer'))}</span>
      <strong>{rec.buyerCustomerId ? (rec.buyerCustomerName ?? '') : label(mk('buyer.unlinked'))}</strong>
      {can && (
        <button type="button" className="o-btn o-btn--link" onClick={() => setOpen(true)}>
          {label(mk(rec.buyerCustomerId ? 'buyer.change' : 'buyer.link'))}
        </button>
      )}
      {!rec.buyerCustomerId && rec.stage === 'gagne' && <span className="o-mp-warn">{label(mk('buyer.neededForContract'))}</span>}
      {open && <BuyerDialog rec={rec} onClose={() => setOpen(false)} />}
    </div>
  );
}

function BuyerDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [choice, setChoice] = useState<BuyerChoice>(buyerOf(rec));
  const made = useRef<string | null>(null);
  const submit = () =>
    void w.run(
      async () => {
        const customerId = await buyerId(client, choice, made);
        await client.callOp(tendersSetBuyer, { tenderId: rec.id, customerId });
      },
      onClose,
      mk('buyer.saved'),
    );
  return (
    <Dialog
      title={label(mk('buyer.title'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text o-mp-muted">{mt('buyer.body', { name: rec.buyerName })}</p>
      <BuyerPicker value={choice} onChange={setChoice} suggestName={rec.buyerName} />
      <Refusal error={w.error} keys={{ already_decided: mk('errors.buyer_decided'), not_found: mk('errors.buyer_not_found') }} />
    </Dialog>
  );
}
