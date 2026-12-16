// One company (GET /admin/v1/companies/:id): plan and its history, sectors, construction pack, active users,
// last activity day, storage, AI switches, budget and this month's spend; the owner and the set-up employee by
// NAME with a masked phone. "Afficher" shows the full phone: role admin + a written reason, journaled (D5,
// D1-bis: no code). Metadata only: never an invoice, a customer, an employee or a document. The actions bar
// (actions.tsx, slice A5) changes plan, pack, sectors, AI and quota, each with a written reason. "Nouvelle fiche"
// (slice A8, admin + PIN_PEPPER): a new access sheet for a person; for the owner, staff first call him back on his
// known number (a box to tick, and the reason says so).
import type { AdminCompanyAnswer, AdminRevealPhoneAnswer, z } from '@erp/contract';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatBytes, formatCount, formatDay, formatUsd, percentUsed } from '../format';
import { formatDateTime } from '../i18n';
import { CompanyFlags } from '../flags/CompanyFlags';
import { usePinGate } from '../security/PinGate';
import { SafeReasonDialog } from '../SafeReasonDialog';
import { useAdminSession } from '../session';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';
import { useSafeWrite } from '../useSafeWrite';
import { CompanyActions } from './actions';
import { ActivationCell, useActivation } from './Activation';
import { SheetDialog, type AccessSheet } from './SheetDialog';
import { SubscriptionSection } from './SubscriptionSection';
import { StatusBadge, useSectorLabel } from './status';

export type Company = z.output<typeof AdminCompanyAnswer>;
type Person = Company['people'][number];

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="o-field">
      <span className="o-field__label">{label}</span>
      <span className="o-field__value o-field__text">{children}</span>
    </div>
  );
}

function People({ company }: { company: Company }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const { withPin } = usePinGate();
  const [asking, setAsking] = useState<Person | null>(null);
  const [shown, setShown] = useState<Record<string, string | null>>({});
  const sheetSafe = useSafeWrite(null, () => {}, t('company.checkFirst'));
  const revealSafe = useSafeWrite(null, () => {}, t('company.checkFirst'));
  const [sheetFor, setSheetFor] = useState<Person | null>(null);
  const [called, setCalled] = useState(false);
  const [made, setMade] = useState<{ name: string; sheet: AccessSheet | null } | null>(null);
  // 1380: the activation link of each seat (Envoyé / Ouvert / Activé / Expiré) and « Renvoyer le lien »
  const activation = useActivation([company.id]);

  async function issue(p: Person, reason: string) {
    let sheet: AccessSheet | null = null;
    const done = await sheetSafe.run(p.userId, async (clientEventId) => {
      const r = await withPin(() => s.api.write<{ data: { sheet: AccessSheet | null } }>(`/companies/${encodeURIComponent(company.id)}/sheet`, { userId: p.userId }, { reason, clientEventId }));
      sheet = r.data.sheet;
    });
    if (!done) return;
    setSheetFor(null);
    setMade({ name: p.name, sheet });
  }

  async function reveal(p: Person, reason: string) {
    let phone: string | null = null;
    const done = await revealSafe.run(p.userId, async (clientEventId) => {
      const r = await s.api.write<z.output<typeof AdminRevealPhoneAnswer>>(`/companies/${encodeURIComponent(company.id)}/reveal-phone`, { userId: p.userId }, { reason, clientEventId });
      phone = r.phone;
    });
    if (!done) return;
    setAsking(null);
    setShown((m) => ({ ...m, [p.userId]: phone }));
  }

  return (
    <section className="mo-adm-section" aria-labelledby="mo-adm-people">
      <h2 id="mo-adm-people" className="mo-adm-h2">
        {t('company.people')}
      </h2>
      {((sheetSafe.error && !sheetFor) || (revealSafe.error && !asking)) && (
        <p className="mo-adm-alert" role="alert">
          {sheetSafe.error && !sheetFor ? sheetSafe.error : revealSafe.error}
        </p>
      )}
      {company.people.length === 0 ? (
        <Empty title={t('company.noPeople')} />
      ) : (
        <table className="o-list">
          <thead>
            <tr>
              <th>{t('company.kind')}</th>
              <th className="mo-adm-grow">{t('company.personName')}</th>
              <th>{t('company.phone')}</th>
              {s.isAdmin && <th aria-hidden="true" />}
            </tr>
          </thead>
          <tbody>
            {company.people.map((p) => {
              const full = Object.prototype.hasOwnProperty.call(shown, p.userId);
              return (
                <tr key={p.userId} className="mo-adm-row">
                  <td>{t(`company.kind_${p.kind}`)}</td>
                  <td data-strong>{p.name}</td>
                  <td dir="ltr">{full ? (shown[p.userId] ?? t('company.noPhone')) : (p.phoneMasked ?? t('company.noPhone'))}</td>
                  {s.isAdmin && (
                    <td data-num>
                      {!full && p.phoneMasked && (
                        <button type="button" className="o-btn o-btn--secondary" onClick={() => {
                          revealSafe.begin(p.userId);
                          setAsking(p);
                        }}>
                          {t('company.reveal')}
                        </button>
                      )}
                      {s.canOnboard && p.phoneMasked && (
                        <button
                          type="button"
                          className="o-btn o-btn--secondary"
                          aria-label={t('onboarding.newSheetFor', { name: p.name })}
                          onClick={() => {
                            setCalled(false);
                            sheetSafe.begin(p.userId);
                            setSheetFor(p);
                          }}
                        >
                          {t('onboarding.newSheet')}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {activation.rows.length > 0 && (
        <div className="mo-adm-section" data-testid="activation-section">
          <h3 className="mo-adm-h2">{t('activation.title')}</h3>
          <ActivationCell rows={activation.rows} onChanged={() => { activation.reload(); }} />
        </div>
      )}
      {sheetFor && (
        <SafeReasonDialog
          safe={sheetSafe}
          title={t('onboarding.sheetTitle', { name: sheetFor.name })}
          ready={sheetFor.kind !== 'owner' || called}
          onClose={() => setSheetFor(null)}
          onConfirm={(reason) => void issue(sheetFor, reason)}
        >
          <p className="mo-adm-reason__help">{t('onboarding.sheetHelp')}</p>
          {sheetFor.kind === 'owner' && (
            <>
              <p className="mo-adm-alert" role="note">
                {t('onboarding.ownerWarn')}
              </p>
              <label className="mo-auth__field">
                <span>
                  <input type="checkbox" checked={called} onChange={(e) => setCalled(e.target.checked)} /> {t('onboarding.ownerCalled')}
                </span>
              </label>
            </>
          )}
        </SafeReasonDialog>
      )}
      {made && <SheetDialog name={made.name} sheet={made.sheet} onClose={() => setMade(null)} />}
      {asking && <SafeReasonDialog safe={revealSafe} title={t('company.revealTitle', { name: asking.name })} onClose={() => setAsking(null)} onConfirm={(reason) => void reveal(asking, reason)} />}
    </section>
  );
}

export function CompanyView({ company, actions, onChanged }: { company: Company; actions?: ReactNode; onChanged?: () => void }) {
  const { t } = useTranslation('admin');
  const sectorLabel = useSectorLabel();
  const c = company;
  const used = percentUsed(c.bytesUsed, c.quotaBytes);
  const spent = percentUsed(c.aiBudget.monthSpentMicroUsd, c.aiBudget.limitMicroUsd);
  return (
    <div className="o-form-bg">
      {actions}
      <div className="o-sheet">
        <h1 className="o-sheet__title">{c.name}</h1>
        <div className="o-sheet__groups">
          <div>
            <Field label={t('company.status')}>
              <StatusBadge status={c.status} />
            </Field>
            <Field label={t('company.planState')}>{t(`plan.${c.planState}`)}</Field>
            <Field label={t('company.planTier')}>{t(`tier.${c.planTier}`)}</Field>
            <Field label={t('company.trialEnd')}>{formatDay(c.trialEndsOn) || '—'}</Field>
            {c.paidUntil && <Field label={t('subscription.paidUntil')}>{formatDay(c.paidUntil)}</Field>}
            <Field label={t('company.createdAt')}>{formatDateTime(c.createdAt)}</Field>
            <Field label={t('company.sectors')}>{c.sectors.length ? c.sectors.map(sectorLabel).join(', ') : t('company.noSector')}</Field>
            <Field label={t('company.industries')}>{c.industries.length ? c.industries.map((i) => t(`industry.${i.industry}`) + (i.primary && c.industries.length > 1 ? ' ★' : '')).join(', ') : t('company.noIndustry')}</Field>
            <Field label={t('company.pack')}>{c.constructionPack ? t('company.packOn') : t('company.packOff')}</Field>
          </div>
          <div>
            <Field label={t('company.users')}>{formatCount(c.activeUsers)}</Field>
            <Field label={t('company.logins')}>{t('company.loginsValue', { used: formatCount(c.activeLogins), max: c.maxLogins === null ? '∞' : formatCount(c.maxLogins) })}</Field>
            <Field label={t('company.aiDocs')}>
              {c.extraAiDocs > 0
                ? t('company.aiDocsValueExtra', {
                    used: formatCount(c.usedAiDocs),
                    quota: formatCount(c.monthlyAiDocs + c.extraAiDocs),
                    extra: formatCount(c.extraAiDocs),
                  })
                : t('company.aiDocsValue', { used: formatCount(c.usedAiDocs), quota: formatCount(c.monthlyAiDocs) })}
            </Field>
            <Field label={t('company.lastActivity')}>{c.lastActivityDay ? formatDay(c.lastActivityDay) : t('companies.never')}</Field>
            <Field label={t('company.storage')}>{t('company.storageValue', { used: formatBytes(c.bytesUsed), quota: formatBytes(c.quotaBytes), pct: used })}</Field>
            <Field label={t('company.aiBudget')}>{t('company.aiBudgetValue', { spent: formatUsd(c.aiBudget.monthSpentMicroUsd), limit: formatUsd(c.aiBudget.limitMicroUsd), pct: spent })}</Field>
          </div>
        </div>

        <SubscriptionSection companyId={c.id} currentTier={c.planTier} onChanged={onChanged} />

        <People company={c} />

        <CompanyFlags companyId={c.id} companyName={c.name} />

        <section className="mo-adm-section" aria-labelledby="mo-adm-ai">
          <h2 id="mo-adm-ai" className="mo-adm-h2">
            {t('company.aiSwitches')}
          </h2>
          {c.aiSwitches.length === 0 ? (
            <Empty title={t('company.noSwitch')} />
          ) : (
            <table className="o-list">
              <thead>
                <tr>
                  <th className="mo-adm-grow">{t('company.docType')}</th>
                  <th>{t('company.switch')}</th>
                  <th>{t('company.model')}</th>
                  <th>{t('company.packVersion')}</th>
                  <th>{t('company.docSector')}</th>
                  <th>{t('company.setAt')}</th>
                </tr>
              </thead>
              <tbody>
                {c.aiSwitches.map((a) => (
                  <tr key={a.docType} className="mo-adm-row">
                    <td data-strong>{a.docType}</td>
                    <td>
                      <span className="o-badge" data-tone={a.enabled ? 'success' : 'neutral'}>
                        {a.enabled ? t('company.on') : t('company.off')}
                      </span>
                    </td>
                    <td>{a.model ?? ''}</td>
                    <td dir="ltr">{a.packVersion ?? ''}</td>
                    <td>{a.sector ?? ''}</td>
                    <td>{formatDateTime(a.setAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="mo-adm-section" aria-labelledby="mo-adm-history">
          <h2 id="mo-adm-history" className="mo-adm-h2">
            {t('company.history')}
          </h2>
          {c.planEvents.length === 0 ? (
            <Empty title={t('company.noHistory')} />
          ) : (
            <table className="o-list">
              <thead>
                <tr>
                  <th>{t('company.at')}</th>
                  <th>{t('company.change')}</th>
                  <th>{t('company.trialEnd')}</th>
                  <th className="mo-adm-grow">{t('company.note')}</th>
                </tr>
              </thead>
              <tbody>
                {c.planEvents.map((e, i) => (
                  <tr key={`${e.at}-${i}`} className="mo-adm-row">
                    <td>{formatDateTime(e.at)}</td>
                    <td>{t('company.changeValue', { from: t(`plan.${e.fromState}`), to: t(`plan.${e.toState}`) })}</td>
                    <td>{e.toState === 'trial' ? formatDay(e.trialEndsOn) : ''}</td>
                    <td>{e.note ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}

/** The company page; the actions bar (A5) shows for roles exploitation and admin only. */
export function CompanyPage() {
  const { t } = useTranslation('admin');
  const { id = '' } = useParams();
  const q = useAdminGet<Company>(`/companies/${encodeURIComponent(id)}`);
  const parent = { label: t('menu.companies'), to: '/entreprises' };
  return (
    <AdminPage title={q.data?.name ?? t('company.loading')} plainTitle={!!q.data} parent={parent}>
      {q.loading && !q.data ? (
        <Loading />
      ) : q.error && !q.data ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : q.data ? (
        <div aria-busy={q.loading || undefined}>
          <CompanyView company={q.data} actions={<CompanyActions company={q.data} onDone={q.reload} />} onChanged={q.reload} />
        </div>
      ) : null}
    </AdminPage>
  );
}
