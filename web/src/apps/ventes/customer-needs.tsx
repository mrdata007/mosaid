// First invoice in fewer steps (live test 2026-12-15): an invoice cannot be confirmed without the customer's address
// (invoice_mention_rules buyer.address, every customer) nor, for a company, its ICE (buyer.ice, scope buyer_company:
// app._missing_mentions 0654). Those used to come back only as a missing_mentions refusal at "Confirmer", then a trip
// to the customer's card and back. Now, as soon as the customer is chosen on a quote or an invoice, the missing ones
// are asked right here, under the customer, and saved on its card (customers.update, partners.edit, the same op as
// the full card: a legal change opens a Checker check as before). Without partners.edit the line only says what is
// missing. Nothing here relaxes the posting rule: the database still refuses an invoice without them.
import { customersUpdate, legalIdProblem } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { refreshAfterWrite, useApiClient } from '../../api/query';
import { legalIdHintText } from '../../i18n/legal-id-text';
import { usePermissions } from '../../shell/context';
import type { Option } from '../../views/form/types';
import { useToast } from '../../views/states/states';
import { useCustomerRow } from './customer-address';
import { grants } from '../permissions';
import './customer-needs.css';

export type InvoiceNeed = 'address' | 'ice';

/**
 * The customer fields an invoice needs that are still empty, mirroring app._missing_mentions (0654) for the buyer:
 * the address for every customer, the ICE for a company (a Particulier needs none). The legal name is never missing
 * (app._buyer_legal falls back on the name). Pure.
 */
export function invoiceNeeds(c: { address: string | null; ice: string | null; isCompany: boolean }): InvoiceNeed[] {
  const out: InvoiceNeed[] = [];
  if ((c.address ?? '').trim() === '') out.push('address');
  if (c.isCompany && (c.ice ?? '').trim() === '') out.push('ice');
  return out;
}

/** The fields to send: only the needed ones that were typed. Pure. */
export function needsInput(needs: readonly InvoiceNeed[], typed: Record<InvoiceNeed, string>): { address?: string; ice?: string } {
  const out: { address?: string; ice?: string } = {};
  for (const k of needs) {
    const v = typed[k].trim();
    if (v !== '') out[k] = v;
  }
  return out;
}

/**
 * Under the customer of a quote / invoice being prepared: what the invoice will need from the customer's card, asked
 * now. Nothing drawn while no customer is chosen, while its row loads, when nothing is missing, or when the caller
 * cannot read customers (partners.view). Read from the same customers.list query as the address block under the
 * customer (useCustomerRow): no extra call on the quote and invoice screens (GA-04 call counts).
 */
export function CustomerInvoiceNeeds({ customer }: { customer: Option | null }) {
  const { t } = useTranslation('ventes');
  const granted = usePermissions();
  const client = useApiClient();
  const cache = useQueryClient();
  const toast = useToast();
  const ids = useId();
  const row = useCustomerRow(customer);
  const customerId = customer?.value ?? null;
  const [typed, setTyped] = useState<Record<InvoiceNeed, string>>({ address: '', ice: '' });
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!customerId || !row || !grants(granted, ['partners.view'])) return null;
  const c = row;
  const needs = invoiceNeeds(c);
  if (needs.length === 0) return null;
  const canEdit = grants(granted, ['partners.edit']);
  const fieldList = needs.map((n) => t(`invoiceNeeds.field.${n}`)).join(', ');

  if (!canEdit) {
    return (
      <p className="o-form-banner o-invoice-needs" role="status" data-tone="warning" data-testid="invoice-needs">
        {t('invoiceNeeds.askManager', { fields: fieldList, name: c.name })}
      </p>
    );
  }

  const iceProblem = needs.includes('ice') && typed.ice.trim() !== '' && legalIdProblem('ice', typed.ice) !== null;
  const empty = needs.some((n) => typed[n].trim() === '');

  async function save() {
    if (busy || !customerId) return;
    setTried(true);
    if (empty || iceProblem) return;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(customersUpdate, { customerId, fields: needsInput(needs, typed) });
      // the customer's card, the lists and the invoice's mention / check reads (a legal change opens a new check)
      await refreshAfterWrite(cache, 'document');
      toast.success(t('invoiceNeeds.saved'));
      setTyped({ address: '', ice: '' });
      setTried(false);
    } catch (e) {
      const code = e instanceof ApiFailure ? e.code : 'network';
      setError(t(code === 'duplicate_partner' ? 'invoiceNeeds.duplicate' : code === 'forbidden_role' ? 'invoiceNeeds.forbidden' : 'invoiceNeeds.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="o-form-banner o-invoice-needs" role="group" data-tone="warning" data-testid="invoice-needs" aria-labelledby={`${ids}-t`}>
      <p className="o-invoice-needs__title" id={`${ids}-t`}>
        {t('invoiceNeeds.intro', { fields: fieldList, name: c.name })}
      </p>
      {needs.map((n) => {
        const missing = tried && typed[n].trim() === '';
        const hint = n === 'ice' && typed.ice.trim() !== '' ? legalIdHintText('ice', typed.ice) : null;
        const invalid = missing || (n === 'ice' && iceProblem && tried);
        return (
          <div className="o-field" key={n}>
            <label className="o-field__label" htmlFor={`${ids}-${n}`}>
              {t(`invoiceNeeds.field.${n}`)}
            </label>
            <div className="o-field__value">
              <input
                id={`${ids}-${n}`}
                className="o-field__input"
                value={typed[n]}
                maxLength={n === 'ice' ? 20 : 300}
                inputMode={n === 'ice' ? 'numeric' : undefined}
                disabled={busy}
                aria-invalid={invalid || undefined}
                onChange={(e) => setTyped((x) => ({ ...x, [n]: e.target.value }))}
                data-testid={`invoice-needs-${n}`}
              />
              {missing ? <div className="o-field__error">{t('invoiceNeeds.required')}</div> : hint ? <div className="o-field__hint">{hint}</div> : null}
            </div>
          </div>
        );
      })}
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
      <p className="o-invoice-needs__actions">
        {/* secondary, and never worded "Enregistrer": the form's own save stays the one primary button of the screen */}
        <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void save()} data-testid="invoice-needs-save">
          {busy ? t('invoiceNeeds.saving') : t('invoiceNeeds.save')}
        </button>
      </p>
    </div>
  );
}

/** On a quote still open (new, draft or sent): the customer chosen in the draft. */
export function QuoteInvoiceNeeds({ draft, rec }: { draft: { customer: Option | null }; rec: { status: string } | null }) {
  const open = rec === null || rec.status === 'draft' || rec.status === 'sent';
  return open ? <CustomerInvoiceNeeds customer={draft.customer} /> : null;
}

/** On a draft invoice (not a credit note: its mentions come from the invoice it corrects). */
export function InvoiceDraftNeeds({ rec }: { rec: { customerId: string; customerName: string; status: string; kind?: string } }) {
  return rec.status === 'draft' && rec.kind === 'invoice' ? <CustomerInvoiceNeeds customer={{ value: rec.customerId, label: rec.customerName }} /> : null;
}
