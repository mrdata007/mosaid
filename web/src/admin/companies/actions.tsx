// Company actions (plan slice A5, 0207): trial extension, active plan, suspend / lift (admin), construction
// pack, sector, AI switch, AI budget, storage quota. Each one opens the reason dialog with its own fields; the
// write carries a clientEventId and the reason (D1-bis: no code). Hidden for role lecture; suspend / lift, and a
// trial on an active (paying) company, are shown to admin only (QA STOP 2 F2: any move leaving 'active' is
// admin; the server refuses them to anyone else anyway). The page reloads after a write.
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PRICING_TERMS } from '@erp/contract';
import { useToast } from '../../views/states/states';
import { GIB } from '../format';
import { usePinGate } from '../security/PinGate';
import { SafeReasonDialog } from '../SafeReasonDialog';
import { useSafeWrite } from '../useSafeWrite';
import { useAdminSession } from '../session';
import type { Company } from './CompanyPage';
import { SECTORS, useSectorLabel } from './status';
import { normalizeNumberText } from '../../views/form/parse';

/** Models the database can price (app._ai_price): the only ones a Marchés document type accepts. */
export const PRICED_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const;
/** The days field of "Prolonger l'essai" starts at the normal trial (7, PRICING_TERMS.trialDays; the database default
 * since migration 1577). Any 1..365 can still be typed (30 for a pilot). */
export const TRIAL_DEFAULT_DAYS = String(PRICING_TERMS.trialDays);
const PACK_SECTORS = ['commun', ...SECTORS] as const;
const DOC_TYPE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const USD_RE = /^\d{1,6}([.,]\d{1,2})?$/;
const GO_RE = /^\d{1,4}([.,]\d)?$/;
/** The API's cap (AdminStorageQuotaBody) and the database's: 1 TB = 1024 Go. */
export const QUOTA_MAX_GO = 1024;

const PLAN_TIERS = ['atelier', 'pro', 'marches'] as const;
type PlanTier = (typeof PLAN_TIERS)[number];
type Kind = 'trial' | 'active' | 'locked' | 'lift' | 'tier' | 'aiPack' | 'pack' | 'sector' | 'ai' | 'budget' | 'quota';

/** '12,5' -> 12 500 000 micro-USD; null when not a valid amount. */
export function usdToMicro(raw: string): number | null {
  const v = normalizeNumberText(raw);
  if (!USD_RE.test(v)) return null;
  return Math.round(Number(v.replace(',', '.')) * 100) * 10_000;
}

/** '2' -> 2 GiB in bytes; null when not a valid size (0 to 1024 Go, one decimal). */
export function goToBytes(raw: string): number | null {
  const v = normalizeNumberText(raw);
  if (!GO_RE.test(v)) return null;
  const go = Number(v.replace(',', '.'));
  if (go > QUOTA_MAX_GO) return null;
  return Math.round(go * GIB);
}

function Field({ id, label, children, hint }: { id: string; label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="mo-auth__field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <p className="mo-adm-reason__help">{hint}</p>}
    </div>
  );
}

export function CompanyActions({ company, onDone }: { company: Company; onDone: () => void }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const { withPin } = usePinGate();
  const toast = useToast();
  const sectorLabel = useSectorLabel();
  const [open, setOpen] = useState<Kind | null>(null);
  // one clientEventId per opened dialog, one write at a time, the dialog stays open until it went through
  const safe = useSafeWrite(company, onDone, t('actions.checkFirst'));
  // the fields of the open dialog
  const [days, setDays] = useState(TRIAL_DEFAULT_DAYS);
  const [tier, setTier] = useState<PlanTier>(company.planTier);
  const [aiPacks, setAiPacks] = useState('1');
  const [sector, setSector] = useState('');
  const [docType, setDocType] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [model, setModel] = useState('');
  const [packVersion, setPackVersion] = useState('');
  const [docSector, setDocSector] = useState('');
  const [realCompany, setRealCompany] = useState(false);
  const [usd, setUsd] = useState('');
  const [toDefault, setToDefault] = useState(false);
  const [go, setGo] = useState('');

  if (!s.canWrite) return null;
  const c = company;
  const locked = c.planState === 'locked';
  const missingSectors = SECTORS.filter((x) => !c.sectors.includes(x));
  const path = (p: string) => `/companies/${encodeURIComponent(c.id)}/${p}`;

  function start(k: Kind) {
    if (safe.busy) return;
    safe.begin(k);
    setDays(TRIAL_DEFAULT_DAYS);
    setTier(c.planTier);
    setAiPacks('1');
    setSector(missingSectors[0] ?? '');
    setDocType('');
    setEnabled(true);
    setModel('');
    setPackVersion('');
    setDocSector('');
    setUsd(String(c.aiBudget.limitMicroUsd / 1_000_000));
    setToDefault(false);
    setGo(String(Math.round((c.quotaBytes / GIB) * 10) / 10));
    setOpen(k);
  }

  async function send(k: Kind, reason: string) {
    let route = '';
    let body: Record<string, unknown> = {};
    switch (k) {
      case 'trial':
        route = 'plan';
        body = { state: 'trial', trialDays: Number(normalizeNumberText(days)) };
        break;
      case 'active':
      case 'lift':
        route = 'plan';
        body = { state: 'active', trialDays: null };
        break;
      case 'locked':
        route = 'plan';
        body = { state: 'locked', trialDays: null };
        break;
      case 'tier':
        route = 'plan-tier';
        body = { tier };
        break;
      case 'aiPack':
        route = 'ai-doc-pack';
        body = { packs: Number(normalizeNumberText(aiPacks)) };
        break;
      case 'pack':
        route = 'pack';
        body = { on: !c.constructionPack };
        break;
      case 'sector':
        route = 'sector';
        body = { sector };
        break;
      case 'ai':
        route = 'ai-switch';
        body = { docType: docType.trim(), enabled, model: model.trim() || null, packVersion: packVersion.trim() || null, docSector: docSector || null, realCompany };
        break;
      case 'budget':
        route = 'ai-budget';
        body = { limitMicroUsd: toDefault ? null : usdToMicro(usd) };
        break;
      case 'quota':
        route = 'storage-quota';
        body = { quotaBytes: goToBytes(go) };
        break;
    }
    // suspending a company (and any write the server protects) asks the staff PIN, then sends the same call again (same id)
    const done = await safe.run(k, (clientEventId) => withPin(() => s.api.write(path(route), body, { reason, clientEventId })));
    if (!done) return;
    setOpen(null);
    toast.success(t('actions.done'));
    onDone();
  }

  const daysOk = /^\d{1,3}$/.test(normalizeNumberText(days)) && Number(normalizeNumberText(days)) >= 1 && Number(normalizeNumberText(days)) <= 365;
  const aiPacksOk = /^\d{1,3}$/.test(normalizeNumberText(aiPacks)) && Number(normalizeNumberText(aiPacks)) >= 1 && Number(normalizeNumberText(aiPacks)) <= 100;
  const marches = docType.trim().startsWith('marches_');
  const modelOk = model.trim() === '' ? true : model.trim().length <= 100 && (!marches || (PRICED_MODELS as readonly string[]).includes(model.trim()));
  const aiOk = DOC_TYPE_RE.test(docType.trim()) && modelOk && packVersion.trim().length <= 32;
  const budgetOk = toDefault || usdToMicro(usd) !== null;
  const quotaOk = goToBytes(go) !== null;

  const dialogs: Record<Kind, { title: string; ready: boolean; fields?: ReactNode }> = {
    trial: {
      title: t('actions.trialTitle'),
      ready: daysOk,
      fields: (
        <Field id="mo-adm-days" label={t('actions.days')} hint={t('actions.daysHelp')}>
          <input id="mo-adm-days" className="mo-adm-input" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
        </Field>
      ),
    },
    active: { title: t('actions.activeTitle'), ready: true },
    lift: { title: t('actions.liftTitle'), ready: true },
    locked: { title: t('actions.lockTitle'), ready: true, fields: <p className="mo-adm-reason__help">{t('actions.lockHelp')}</p> },
    tier: {
      title: t('actions.planTierTitle'),
      ready: true,
      fields: (
        <Field id="mo-adm-tier" label={t('actions.planTierLabel')} hint={t('actions.planTierHelp')}>
          <select id="mo-adm-tier" className="mo-adm-input" value={tier} onChange={(e) => setTier(e.target.value as PlanTier)}>
            {PLAN_TIERS.map((x) => (
              <option key={x} value={x}>
                {t(`tier.${x}`)}
              </option>
            ))}
          </select>
        </Field>
      ),
    },
    aiPack: {
      title: t('actions.aiPackTitle'),
      ready: aiPacksOk,
      fields: (
        <Field id="mo-adm-aipacks" label={t('actions.aiPackCount')} hint={t('actions.aiPackHelp')}>
          <input id="mo-adm-aipacks" className="mo-adm-input" inputMode="numeric" value={aiPacks} onChange={(e) => setAiPacks(e.target.value)} />
        </Field>
      ),
    },
    pack: {
      title: c.constructionPack ? t('actions.packOffTitle') : t('actions.packOnTitle'),
      ready: true,
      fields: <p className="mo-adm-reason__help">{c.constructionPack ? t('actions.packOffHelp') : t('actions.packOnHelp')}</p>,
    },
    sector: {
      title: t('actions.sectorTitle'),
      ready: sector !== '',
      fields: (
        <Field id="mo-adm-sector" label={t('actions.sector')}>
          <select id="mo-adm-sector" className="mo-adm-input" value={sector} onChange={(e) => setSector(e.target.value)}>
            {missingSectors.map((x) => (
              <option key={x} value={x}>
                {sectorLabel(x)}
              </option>
            ))}
          </select>
        </Field>
      ),
    },
    ai: {
      title: t('actions.aiTitle'),
      ready: aiOk,
      fields: (
        <>
          <Field id="mo-adm-doc" label={t('actions.docType')} hint={t('actions.docTypeHelp')}>
            <input id="mo-adm-doc" className="mo-adm-input" list="mo-adm-docs" value={docType} onChange={(e) => setDocType(e.target.value)} />
            <datalist id="mo-adm-docs">
              {c.aiSwitches.map((a) => (
                <option key={a.docType} value={a.docType} />
              ))}
            </datalist>
          </Field>
          <div className="mo-auth__field">
            <label className="mo-adm-check">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              {t('actions.enabled')}
            </label>
          </div>
          {/* 0697: the tender agent's doc types go to test companies first; a real company needs this tick + the reason */}
          <div className="mo-auth__field">
            <label className="mo-adm-check">
              <input type="checkbox" checked={realCompany} onChange={(e) => setRealCompany(e.target.checked)} />
              {t('actions.realCompany')}
            </label>
            <p className="mo-adm-reason__help">{t('actions.realCompanyHelp')}</p>
          </div>
          <Field id="mo-adm-model" label={t('actions.model')} hint={marches ? t('actions.modelMarches') : t('actions.modelHelp')}>
            <input id="mo-adm-model" className="mo-adm-input" list="mo-adm-models" aria-invalid={!modelOk || undefined} value={model} onChange={(e) => setModel(e.target.value)} />
            <datalist id="mo-adm-models">
              {PRICED_MODELS.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </Field>
          <Field id="mo-adm-pack" label={t('actions.packVersion')} hint={t('actions.packVersionHelp')}>
            <input id="mo-adm-pack" className="mo-adm-input" maxLength={32} value={packVersion} onChange={(e) => setPackVersion(e.target.value)} />
          </Field>
          <Field id="mo-adm-docsector" label={t('actions.docSector')}>
            <select id="mo-adm-docsector" className="mo-adm-input" value={docSector} onChange={(e) => setDocSector(e.target.value)}>
              <option value="">{t('actions.keep')}</option>
              {PACK_SECTORS.map((x) => (
                <option key={x} value={x}>
                  {x === 'commun' ? t('actions.commun') : sectorLabel(x)}
                </option>
              ))}
            </select>
          </Field>
        </>
      ),
    },
    budget: {
      title: t('actions.budgetTitle'),
      ready: budgetOk,
      fields: (
        <>
          <Field id="mo-adm-usd" label={t('actions.budgetUsd')}>
            <input id="mo-adm-usd" className="mo-adm-input" inputMode="decimal" disabled={toDefault} value={usd} onChange={(e) => setUsd(e.target.value)} />
          </Field>
          <div className="mo-auth__field">
            <label className="mo-adm-check">
              <input type="checkbox" checked={toDefault} onChange={(e) => setToDefault(e.target.checked)} />
              {t('actions.budgetDefault')}
            </label>
          </div>
        </>
      ),
    },
    quota: {
      title: t('actions.quotaTitle'),
      ready: quotaOk,
      fields: (
        <Field id="mo-adm-go" label={t('actions.quotaGo')} hint={t('actions.quotaHint', { max: QUOTA_MAX_GO })}>
          <input id="mo-adm-go" className="mo-adm-input" inputMode="decimal" value={go} onChange={(e) => setGo(e.target.value)} />
        </Field>
      ),
    },
  };

  const btn = (k: Kind, label: string) => (
    <button key={k} type="button" className="o-btn o-btn--secondary" onClick={() => start(k)}>
      {label}
    </button>
  );

  const d = open ? dialogs[open] : null;
  return (
    <>
      <div className="mo-adm-actions" role="toolbar" aria-label={t('actions.label')}>
        {(s.isAdmin || c.planState === 'trial') && btn('trial', t('actions.trial'))}
        {!locked && c.planState !== 'active' && btn('active', t('actions.active'))}
        {s.isAdmin && !locked && btn('locked', t('actions.lock'))}
        {s.isAdmin && locked && btn('lift', t('actions.lift'))}
        {btn('tier', t('actions.planTier'))}
        {btn('aiPack', t('actions.aiPack'))}
        {btn('pack', c.constructionPack ? t('actions.packOff') : t('actions.packOn'))}
        {missingSectors.length > 0 && btn('sector', t('actions.sectorAdd'))}
        {btn('ai', t('actions.ai'))}
        {btn('budget', t('actions.budget'))}
        {btn('quota', t('actions.quota'))}
      </div>
      {safe.error && !open && (
        <p className="mo-adm-alert" role="alert">
          {safe.error}
        </p>
      )}
      {open && d && (
        <SafeReasonDialog safe={safe} title={d.title} ready={d.ready} onClose={() => setOpen(null)} onConfirm={(reason) => void send(open, reason)}>
          {d.fields}
        </SafeReasonDialog>
      )}
    </>
  );
}
