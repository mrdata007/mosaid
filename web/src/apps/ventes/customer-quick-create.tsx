// FW2 (UX audit 2026-12-01, MOS-UX-005 / MOS-UX-011): a customer created from the document being typed. The quote's
// client field offers "Créer « Nom »" (partners.edit) when the name is new; it opens a short client card, pre-filled with
// the typed name (Société / Particulier, name, ICE, address, city, payment delay), saved by the same op and the same
// input as Ventes › Clients › Nouveau (customers.create, clients.form createInput: a new customer goes to the Checker
// as from the full card). The new customer is then picked in the document: nothing typed there is lost.
// MOS-UX-011: an invoice cannot be confirmed without the customer's address (invoice_mention_rules buyer.address, every
// customer) nor, for a company, its ICE (buyer.ice): both are marked "needed for invoicing" here, never required to
// save (a quote can wait for them), and the full card says the same (clients.form).
import { customersCreate } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { Dialog } from '../../views/dialog/Dialog';
import type { Many2OneSource, Option } from '../../views/form/types';
import { useToast } from '../../views/states/states';
import { BuildingIcon, PersonIcon } from '../../views/icons-nav';
import { createInput, invoiceNeedText, legalIdErrors, legalIdFieldHint, type CustomerDraft } from './clients.form';
import { normalizeNumberText } from '../../views/form/parse';
import './customer-quick-create.css';

const blank = (name: string): CustomerDraft => ({
  isNew: true,
  kind: 'company',
  name,
  legalName: '',
  ice: '',
  taxId: '',
  tradeRegister: '',
  tradeRegisterCity: '',
  professionalTax: '',
  address: '',
  city: '',
  phone: '',
  paymentTermsDays: '',
});

/** What the short card refuses before sending (the full card's rules): the name, a legal id, the payment delay. Pure. */
export function quickCreateProblems(d: CustomerDraft): string[] {
  const out: string[] = [];
  if (!d.name.trim()) out.push('name');
  if (d.kind === 'company') for (const k of Object.keys(legalIdErrors(d))) out.push(k);
  const n = normalizeNumberText(d.paymentTermsDays);
  if (n !== '' && !/^\d{1,4}$/.test(n)) out.push('paymentTermsDays');
  return out;
}

function Row({ id, label, hint, children }: { id: string; label: string; hint?: string | null; children: ReactNode }) {
  return (
    <div className="o-field">
      <label className="o-field__label" htmlFor={id}>
        {label}
      </label>
      <div className="o-field__value">
        {children}
        {hint && <div className="o-field__hint">{hint}</div>}
      </div>
    </div>
  );
}

/** Hook: the short client card (openCreate(name) opens it pre-filled; `dialog` is drawn by the field). */
export function useCustomerQuickCreate(onCreated: (option: Option) => void): { openCreate: (name: string) => void; dialog: ReactNode } {
  const { t } = useTranslation('ventes');
  const client = useApiClient();
  const cache = useQueryClient();
  const toast = useToast();
  const ids = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<CustomerDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState(0);
  const [refusal, setRefusal] = useState<'duplicate_partner' | 'forbidden_role' | 'network' | 'other' | null>(null);
  const set = (patch: Partial<CustomerDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  useEffect(() => {
    if (refused > 0) rootRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);

  function openCreate(name: string) {
    setDraft(blank(name));
    setTried(false);
    setRefused(0);
    setRefusal(null);
  }

  async function save() {
    if (!draft || busy) return;
    setTried(true);
    if (quickCreateProblems(draft).length > 0) {
      setRefused((n) => n + 1);
      return;
    }
    setBusy(true);
    setRefusal(null);
    try {
      const { id } = await client.callOp(customersCreate, createInput(draft));
      await cache.invalidateQueries({ queryKey: ['customers.list'] });
      toast.success(t('clientForm.createdToChecker'));
      onCreated({ value: id, label: draft.name.trim() });
      setDraft(null);
    } catch (e) {
      const code = e instanceof ApiFailure ? e.code : 'network';
      setRefusal(code === 'duplicate_partner' || code === 'forbidden_role' || code === 'network' ? code : 'other');
    } finally {
      setBusy(false);
    }
  }

  if (draft === null) return { openCreate, dialog: null };
  const problems = tried ? quickCreateProblems(draft) : [];
  const needHint = (k: 'address' | 'ice') => invoiceNeedText(draft, k);
  const dialog = createPortal(
    <Dialog
      title={t('quickClient.title')}
      onClose={() => {
        if (!busy) setDraft(null);
      }}
      buttons={[
        { label: t('quickClient.save'), primary: true, disabled: busy, onClick: () => void save() },
        { label: t('quickClient.cancel'), disabled: busy, onClick: () => setDraft(null) },
      ]}
    >
      <div className="o-quick-client" ref={rootRef} data-testid="quick-client">
        <p className="o-dialog__text">{t('quickClient.intro')}</p>
        <fieldset className="o-quick-client__kind">
          <legend className="o-field__label">{t('clientForm.kind')}</legend>
          {(['company', 'individual'] as const).map((k) => (
            <label key={k} className="o-quick-client__tile">
              <input type="radio" name={`${ids}-kind`} checked={draft.kind === k} disabled={busy} onChange={() => set(k === 'individual' ? { kind: k, ice: '' } : { kind: k })} />
              {k === 'company' ? <BuildingIcon /> : <PersonIcon />}
              {t(`clientForm.${k}`)}
            </label>
          ))}
        </fieldset>
        <Row id={`${ids}-name`} label={t('clientForm.name')} hint={problems.includes('name') ? t('quickClient.nameRequired') : null}>
          <input id={`${ids}-name`} className="o-field__input" value={draft.name} maxLength={120} disabled={busy} aria-invalid={problems.includes('name') || undefined} onChange={(e) => set({ name: e.target.value })} />
        </Row>
        {draft.kind === 'company' && (
          <Row id={`${ids}-ice`} label={t('clientForm.ice')} hint={legalIdFieldHint(draft, 'ice') ?? needHint('ice')}>
            <input id={`${ids}-ice`} className="o-field__input" inputMode="numeric" value={draft.ice} maxLength={20} disabled={busy} aria-invalid={problems.includes('ice') || undefined} onChange={(e) => set({ ice: e.target.value })} />
          </Row>
        )}
        <Row id={`${ids}-address`} label={t('clientForm.address')} hint={needHint('address')}>
          <input id={`${ids}-address`} className="o-field__input" value={draft.address} maxLength={300} disabled={busy} onChange={(e) => set({ address: e.target.value })} />
        </Row>
        <Row id={`${ids}-city`} label={t('clientForm.city')}>
          <input id={`${ids}-city`} className="o-field__input" value={draft.city} maxLength={120} disabled={busy} onChange={(e) => set({ city: e.target.value })} />
        </Row>
        <Row id={`${ids}-terms`} label={t('clientForm.paymentTerms')} hint={problems.includes('paymentTermsDays') ? t('quickClient.termsInvalid') : null}>
          <input id={`${ids}-terms`} className="o-field__input" inputMode="numeric" value={draft.paymentTermsDays} maxLength={4} disabled={busy} aria-invalid={problems.includes('paymentTermsDays') || undefined} onChange={(e) => set({ paymentTermsDays: e.target.value })} />
        </Row>
        {busy && (
          <p className="o-dialog__text" role="status">
            {t('quickClient.saving')}
          </p>
        )}
        {refusal && (
          <p className="o-dialog__text" role="alert">
            {t(`quickClient.refusal.${refusal}`)}
          </p>
        )}
      </div>
    </Dialog>,
    document.body,
  );
  return { openCreate, dialog };
}

/** A customer Many2One source that also offers "Créer « Nom »" (partners.edit) and picks the new customer. */
export function withCustomerCreate(source: Many2OneSource): Many2OneSource {
  return {
    create: { permission: 'partners.edit', label: 'ventes:quickClient.create', labelNamed: 'ventes:quickClient.createNamed', help: 'ventes:quickClient.ask' },
    useOptions(text, onCreated, open) {
      const choices = source.useOptions(text, onCreated, open);
      return { ...choices, ...useCustomerQuickCreate(onCreated) };
    },
  };
}
