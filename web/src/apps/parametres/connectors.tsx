// Paramètres › Assistants IA: the company switch "Connecteurs IA autorisés" (MCP plan M1, migration 0098; the
// state is read by the owner only since 0402). The owner reads a short consent text, ticks the assistants
// (Claude, ChatGPT), ticks "J'ai lu", and turns the switch on: company.set_ai_connectors with the vendors and the
// consent text's version (the server stores who and when), the PIN asked by the client's step-up dialog. Off cuts
// every connection at its next call (asked in a dialog first). The drafts switch (company.set_ai_drafts) is NOT
// drawn: the connectors are read only today. Anyone else sees the consent text and why the switch is not theirs.
// Once on, each assistant it is on for shows how to connect it: "Connecter à Claude / ChatGPT" (the provider's
// connectors page, new tab), the connector address with "Copier", three steps and the provider's plan limits.
import { aiConnectorsSettings, companySetAiConnectors, meCompany, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { formatLongDate } from '../../i18n/format';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading, useToast } from '../../views/states/states';

/**
 * The version of the consent text below (FR and AR say the same thing). Stored with the owner and the time when
 * the switch is turned on. Change it whenever the meaning of general.aiSwitch.consent changes.
 */
export const AI_CONSENT_VERSION = 'connecteurs-lecture-2026-12-19';

export type AiVendorCode = 'claude' | 'chatgpt';
export const AI_VENDORS: readonly AiVendorCode[] = ['claude', 'chatgpt'];
export type AiSettings = OpOutput<typeof aiConnectorsSettings>;

/** The consent text's paragraphs (keys under parametres:general.aiSwitch.consent). */
export const CONSENT_KEYS = ['what', 'readOnly', 'rights', 'payroll', 'leaves', 'pin', 'off'] as const;

/** The input of company.set_ai_connectors to turn on (null: not ready; at least one assistant and the text read). */
export function turnOnInput(vendors: readonly AiVendorCode[], read: boolean): { allowed: true; vendors: AiVendorCode[]; consentVersion: string } | null {
  const picked = AI_VENDORS.filter((v) => vendors.includes(v));
  if (picked.length === 0 || !read) return null;
  return { allowed: true, vendors: picked, consentVersion: AI_CONSENT_VERSION };
}

/** The connector address each person pastes in their assistant (the API's MCP resource: MCP_PUBLIC_URL + /mcp). */
export const MCP_ADDRESS = 'https://mcp.mosaid.ma/mcp';

/**
 * Where "Connecter à …" takes the person: the provider's own page for adding a connector, from the official help
 * (checked 2026-12-19). Claude: support.claude.com/en/articles/11175166 ("Go to the connectors page",
 * claude.ai/customize/connectors). ChatGPT: help.openai.com/en/articles/12584461 and
 * developers.openai.com/api/docs/guides/developer-mode ("Open Plugins", chatgpt.com/plugins). Neither documents a
 * link that pre-fills the address, so the steps say where to click and the address is copied by hand.
 */
export const VENDOR_CONNECT_URL: Record<AiVendorCode, string> = {
  claude: 'https://claude.ai/customize/connectors',
  chatgpt: 'https://chatgpt.com/plugins',
};

/** The three steps under each assistant (keys under parametres:general.aiSwitch.connect.<vendor>). */
export const CONNECT_STEPS = ['step1', 'step2', 'step3'] as const;

/** Same set of assistants (order does not matter). */
export const sameVendors = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v) => b.includes(v));

function Shell({ children }: { children: ReactNode }) {
  const { t } = useTranslation('parametres');
  return (
    <section className="o-settings__section" data-section="connectors" aria-labelledby="settings-connectors">
      <h2 className="o-settings__h2" id="settings-connectors">
        {t('general.connectors')}
      </h2>
      <div className="o-settings__boxes">{children}</div>
    </section>
  );
}

function ConsentText() {
  const { t } = useTranslation('parametres');
  return (
    <div className="o-settings__box">
      <div className="o-settings__left" />
      <div className="o-settings__right" id="ai-consent-text">
        <div className="o-settings__title">{t('general.aiSwitch.consentTitle')}</div>
        <ul className="o-settings__desc">
          {CONSENT_KEYS.map((key) => (
            <li key={key}>{t(`general.aiSwitch.consent.${key}`)}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The section: owner = the switch; anyone else = the text and the reason (no state: the server reads it for the owner only). */
export function ConnectorsSection() {
  const company = useOp(meCompany, {});
  if (company.isPending) return <Loading rows={1} />;
  if (company.error) return <ErrorState error={company.error} onRetry={() => void company.refetch()} />;
  return company.data.isOwner ? <OwnerSwitch /> : <NotOwner />;
}

function NotOwner() {
  const { t } = useTranslation('parametres');
  return (
    <Shell>
      <div className="o-settings__box">
        <div className="o-settings__left" />
        <div className="o-settings__right">
          <div className="o-settings__title">{t('general.aiSwitch.title')}</div>
          <div className="o-settings__desc o-settings__note" role="note">
            {t('general.aiSwitch.ownerOnly')}
          </div>
        </div>
      </div>
      <ConsentText />
    </Shell>
  );
}

function StateLines({ s }: { s: AiSettings }) {
  const { t, i18n } = useTranslation('parametres');
  const names = s.vendors.map((v) => t(`general.connector.${v}`)).join(', ');
  const when = s.consentAt ? formatLongDate(new Date(s.consentAt), i18n.language) : null;
  return (
    <>
      <div className="o-settings__desc" data-testid="ai-switch-state">
        {s.connectorsAllowed ? t('general.aiSwitch.stateOn', { names }) : t('general.aiSwitch.stateOff')}
      </div>
      {when && s.consentVersion && (
        <div className="o-settings__desc o-settings__note">
          {t(s.connectorsAllowed ? 'general.aiSwitch.consentBy' : 'general.aiSwitch.lastConsentBy', {
            name: s.consentByName ?? t('general.aiSwitch.someone'),
            date: when,
            version: s.consentVersion,
          })}
        </div>
      )}
    </>
  );
}

/**
 * Shown for each assistant the switch is on for (the server's state, not the ticks being edited): a button that
 * opens the provider's connectors page in a new tab, the connector address with "Copier", three steps and what the
 * provider's help says about plans.
 */
export function ConnectGuide({ vendor }: { vendor: AiVendorCode }) {
  const { t } = useTranslation('parametres');
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const name = t(`general.connector.${vendor}`);
  const open = t(`general.aiSwitch.connect.${vendor}.open`);
  const titleId = `ai-connect-${vendor}`;
  const addressId = `ai-connect-${vendor}-address`;
  const copyAddress = async () => {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(MCP_ADDRESS);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };
  return (
    <div className="o-settings__box" role="group" aria-labelledby={titleId} data-testid={`ai-connect-${vendor}`}>
      <div className="o-settings__left" />
      <div className="o-settings__right">
        <div className="o-settings__title" id={titleId}>
          {t('general.aiSwitch.connect.title', { name })}
        </div>
        <div className="o-settings__desc">{t('general.aiSwitch.connect.intro', { name })}</div>
        <div className="mo-setnav__links">
          <a
            className="o-btn o-btn--primary"
            href={VENDOR_CONNECT_URL[vendor]}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${open} ${t('general.aiSwitch.connect.newTab')}`}
          >
            {open}
          </a>
        </div>
        <ol className="o-settings__desc o-settings__steps">
          {CONNECT_STEPS.map((k) => (
            <li key={k}>{t(`general.aiSwitch.connect.${vendor}.${k}`)}</li>
          ))}
        </ol>
        <div className="o-settings__desc" id={addressId}>
          {t('general.aiSwitch.connect.address')}
        </div>
        <div className="o-settings__address">
          <code className="o-settings__code" aria-labelledby={addressId} dir="ltr">
            {MCP_ADDRESS}
          </code>
          <button type="button" className="o-btn o-btn--secondary" onClick={() => void copyAddress()}>
            {t('general.aiSwitch.connect.copy')}
          </button>
        </div>
        <div className="o-settings__desc" role="status">
          {copy === 'copied' ? t('general.aiSwitch.connect.copied') : copy === 'failed' ? t('general.aiSwitch.connect.copyFailed') : ''}
        </div>
        <div className="o-settings__desc o-settings__note">{t(`general.aiSwitch.connect.${vendor}.plan`)}</div>
      </div>
    </div>
  );
}

function OwnerSwitch() {
  const q = useOp(aiConnectorsSettings, {});
  return (
    <Shell>
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        // keyed by the server's state: after a change the ticks start again from what is stored
        <OwnerForm key={`${String(q.data.connectorsAllowed)}:${q.data.vendors.join(',')}:${q.data.consentAt ?? ''}`} s={q.data} />
      )}
    </Shell>
  );
}

function OwnerForm({ s }: { s: AiSettings }) {
  const { t } = useTranslation('parametres');
  const { t: tv } = useTranslation('views');
  const toast = useToast();
  const qc = useQueryClient();
  const set = useOpMutation(companySetAiConnectors);
  const [vendors, setVendors] = useState<AiVendorCode[]>(s.connectorsAllowed ? [...s.vendors] : []);
  const [read, setRead] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const on = s.connectorsAllowed;
  const input = turnOnInput(vendors, read);
  const changed = !on || !sameVendors(vendors, s.vendors);
  const busy = set.isPending;

  const onSuccess = () => {
    setConfirmOff(false);
    void qc.invalidateQueries({ queryKey: opKey(aiConnectorsSettings, {}) });
    toast.success(tv('form.saved'));
  };
  const toggle = (v: AiVendorCode, checked: boolean) => setVendors((cur) => (checked ? [...cur.filter((x) => x !== v), v] : cur.filter((x) => x !== v)));
  const send = () => {
    if (input && !busy) set.mutate(input, { onSuccess });
  };
  const turnOff = () => {
    if (!busy) set.mutate({ allowed: false }, { onSuccess, onError: () => setConfirmOff(false) });
  };

  const errorCode = set.isError ? set.error.code : null;
  const errorText =
    errorCode === null
      ? null
      : errorCode === 'pin_required'
        ? t('general.aiSwitch.pinCancelled')
        : errorCode === 'forbidden_role'
          ? t('general.aiSwitch.ownerOnly')
          : t('general.aiSwitch.error');

  return (
    <>
      <div className="o-settings__box">
        <div className="o-settings__left" />
        <div className="o-settings__right">
          <div className="o-settings__title">{t('general.aiSwitch.title')}</div>
          <StateLines s={s} />
        </div>
      </div>
      {on && s.vendors.filter((v): v is AiVendorCode => (AI_VENDORS as readonly string[]).includes(v)).map((v) => <ConnectGuide key={v} vendor={v} />)}
      <ConsentText />
      <div className="o-settings__box">
        <div className="o-settings__left" />
        <div className="o-settings__right">
          <fieldset className="o-settings__fieldset" disabled={busy}>
            <legend className="o-settings__title">{t('general.aiSwitch.vendorsTitle')}</legend>
            {AI_VENDORS.map((v) => (
              <label key={v} className="o-settings__desc">
                <input type="checkbox" className="o-check" checked={vendors.includes(v)} onChange={(e) => toggle(v, e.currentTarget.checked)} />
                {t(`general.connector.${v}`)}
              </label>
            ))}
            {changed && (
              <label className="o-settings__desc">
                <input type="checkbox" className="o-check" checked={read} aria-describedby="ai-consent-text" onChange={(e) => setRead(e.currentTarget.checked)} />
                {t('general.aiSwitch.read')}
              </label>
            )}
          </fieldset>
          {changed && vendors.length === 0 && <div className="o-settings__desc o-settings__note">{t('general.aiSwitch.pickOne')}</div>}
          <div className="mo-setnav__links">
            {changed && (
              <button type="button" className="o-btn o-btn--primary" disabled={input === null || busy} onClick={send}>
                {t(on ? 'general.aiSwitch.update' : 'general.aiSwitch.turnOn')}
              </button>
            )}
            {on && (
              <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => setConfirmOff(true)}>
                {t('general.aiSwitch.turnOff')}
              </button>
            )}
          </div>
          <div className="o-settings__desc o-settings__note">{t('general.aiSwitch.pinNote')}</div>
          {errorText && (
            <div className="o-field__error" role="alert">
              {errorText}
            </div>
          )}
        </div>
      </div>
      {confirmOff && (
        <Dialog
          title={t('general.aiSwitch.offTitle')}
          onClose={() => setConfirmOff(false)}
          buttons={[
            { label: t('general.aiSwitch.turnOff'), primary: true, destructive: true, disabled: busy, onClick: turnOff },
            { label: t('general.aiSwitch.back'), onClick: () => setConfirmOff(false) },
          ]}
        >
          <p>{t('general.aiSwitch.offBody')}</p>
        </Dialog>
      )}
    </>
  );
}
