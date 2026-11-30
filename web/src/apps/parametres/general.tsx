// Paramètres › Paramètres généraux (catalogue P-01): the settings page look (app sidebar, section bands, boxes in
// two columns), with what Mosaid has: Utilisateurs (active people, → Gérer les utilisateurs, → Ajouter une
// personne: never an e-mail invitation), Appareils, Sociétés (the company card, → Mise à jour de l'information),
// and the AI assistants (connectors: switches come with the MCP web step, drawn disabled with a plain note). The
// sidebar links to the app settings that already exist (Ventes V-20, Comptabilité C-60): no second copy of them.
// Every other P-01 section (langues, discussion, intégrations …) has nothing behind it: not drawn.
import '../../i18n/ns/parametres';
import '../../i18n/ns/onboarding';
import '../../i18n/ns/accueil';
import '../../i18n/ns/views';
import './parametres.css';
import { companySetConstructionPack, companySetPayrollEnabled, devicesList, meCompany, mePermissions, peopleList, planSummary } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { ArrowRightIcon, GearIcon, InvoiceIcon, SalesIcon, SearchIcon, StubAppIcon } from '../../views/icons';
import { showStubs } from '../../views/replica';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import '../../views/settings/settings.css';
import { ActivityTypesBox } from './activity-types';
import { MailSection } from './notifications';
import { RecoveryBox } from './recovery';
import { VoiceSection } from './voice';
import { LanguageButtons } from '../../i18n/LanguageSwitch';

/** The other apps' settings pages this page links to, with the code that opens them (their action's needs). */
export const SETTINGS_LINKS = [
  { id: 'ventes', to: '/a/ventes/parametres', needs: 'sales.manage' },
  { id: 'comptabilite', to: '/a/comptabilite/parametres', needs: 'sales.view' },
] as const;

function Box({ title, desc, children }: { title: string; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="o-settings__box">
      <div className="o-settings__left" />
      <div className="o-settings__right">
        <div className="o-settings__title">{title}</div>
        {desc !== undefined && <div className="o-settings__desc">{desc}</div>}
        {children}
      </div>
    </div>
  );
}

function Go({ to, children, primary = false }: { to: string; children: ReactNode; primary?: boolean }) {
  return (
    <Link className={primary ? 'o-btn o-btn--primary' : 'o-settings__link mo-admin__go'} to={to}>
      <ArrowRightIcon className="o-settings__link-icon" />
      {children}
    </Link>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="o-settings__section" aria-labelledby={`settings-${id}`}>
      <h2 className="o-settings__h2" id={`settings-${id}`}>
        {title}
      </h2>
      <div className="o-settings__boxes">{children}</div>
    </section>
  );
}

function UsersSection() {
  const { t } = useTranslation('parametres');
  const people = useOp(peopleList, {});
  const devices = useOp(devicesList, {});
  const active = people.data?.filter((p) => p.active && !p.isShopAccount).length;
  const liveDevices = devices.data?.filter((d) => d.revokedAt === null).length;
  return (
    <>
      <Section id="users" title={t('general.users')}>
        <Box title={t('general.addPerson')} desc={t('general.addPersonHelp')}>
          <Go to="/a/parametres/nouvel-utilisateur" primary={!showStubs()}>{t('general.addPersonLink')}</Go>
        </Box>
        <Box title={active === undefined ? t('general.users') : t('general.activeUsers', { count: active })}>
          {people.error && <ErrorState error={people.error} onRetry={() => void people.refetch()} />}
          <Go to="/a/parametres/utilisateurs">{t('general.manageUsers')}</Go>
        </Box>
      </Section>
      <Section id="devices" title={t('general.devices')}>
        <Box title={liveDevices === undefined ? t('general.devices') : t('general.activeDevices', { count: liveDevices })} desc={t('general.devicesHelp')}>
          {devices.error && <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />}
          <Go to="/a/parametres/appareils">{t('general.manageDevices')}</Go>
        </Box>
        <Box title={t('general.roles')} desc={t('general.rolesHelp')}>
          <Go to="/a/parametres/roles">{t('general.manageRoles')}</Go>
        </Box>
      </Section>
    </>
  );
}

function CompanySection({ canEdit, manage }: { canEdit: boolean; manage: boolean }) {
  const { t } = useTranslation('parametres');
  const { t: guide } = useTranslation('onboarding');
  const company = useOp(meCompany, {});
  if (company.isPending) return <Loading rows={2} />;
  if (company.error) return <ErrorState error={company.error} onRetry={() => void company.refetch()} />;
  return (
    <>
      {(company.data.isOwner || manage) && (
        <Section id="onboarding" title={guide('title')}>
          <Box title={guide('description')}>
            <Go to="/premiers-pas">{guide('reopen')}</Go>
          </Box>
        </Section>
      )}
      <Section id="companies" title={t('general.companies')}>
        <Box title={company.data.name} desc={t('general.companyHelp')}>
          {canEdit && <Go to={`/a/parametres/societes/${encodeURIComponent(company.data.id)}`}>{t('general.updateInfo')}</Go>}
        </Box>
        <Box title={t('general.oneCompany')}>{canEdit && <Go to="/a/parametres/societes">{t('general.manageCompanies')}</Go>}</Box>
      </Section>
      {/* 0156: the owner's own recovery code (phone or e-mail), no other admin needed */}
      {company.data.isOwner && (
        <Section id="recovery" title={t('recovery.section')}>
          <RecoveryBox wrap={(title, desc, body) => <Box title={title} desc={desc}>{body}</Box>} />
        </Section>
      )}
      {/* Automatic e-mails (2026-11-20): the company's switches for the owner, everyone's own digests */}
      <Section id="mail" title={t('mail.section')}>
        <MailSection isOwner={company.data.isOwner} />
      </Section>
    </>
  );
}

/**
 * Métiers (0175): the construction pack switch. Owner only (the database refuses anyone else) with the PIN asked
 * by the client's step-up dialog. Off hides Chantiers, Pointage, the site stores and Marchés (me.permissions then
 * leaves their codes out, so tiles and menus go); nothing is deleted. Others see the state, the box disabled.
 */
export function PackSection() {
  const { t } = useTranslation('parametres');
  const { t: tv } = useTranslation('views');
  const toast = useToast();
  const company = useOp(meCompany, {});
  const set = useOpMutation(companySetConstructionPack);
  const payroll = useOpMutation(companySetPayrollEnabled);
  const qc = useQueryClient();
  if (company.isPending) return <Loading rows={1} />;
  if (company.error) return <ErrorState error={company.error} onRetry={() => void company.refetch()} />;
  const owner = company.data.isOwner;
  const on = company.data.constructionPack;
  const onSuccess = () => {
    void qc.invalidateQueries({ queryKey: opKey(meCompany, {}) });
    void qc.invalidateQueries({ queryKey: opKey(mePermissions, {}) });
    toast.success(tv('form.saved'));
  };
  return (
    <Section id="packs" title={t('general.packs')}>
      <div className="o-settings__box">
        <div className="o-settings__left">
          <input
            type="checkbox"
            className="o-check o-settings__check"
            id="pack-construction"
            checked={on}
            disabled={!owner}
            aria-disabled={set.isPending || undefined}
            onChange={() => {
              // Keep keyboard focus on the initiating control while the PIN request is pending.
              if (!set.isPending) set.mutate({ on: !on }, { onSuccess });
            }}
          />
        </div>
        <div className="o-settings__right">
          <label className="o-settings__title" htmlFor="pack-construction">
            {t('general.constructionPack')}
          </label>
          <div className="o-settings__desc">{t('general.constructionPackHelp')}</div>
          <div className="o-settings__desc o-settings__note">{t(owner ? 'general.constructionPackOffNote' : 'general.constructionPackOwner')}</div>
          {set.isError && set.error.code !== 'pin_required' && (
            <div className="o-field__error" role="alert">
              {t('general.constructionPackError')}
            </div>
          )}
        </div>
      </div>
      {owner && (
        <div className="o-settings__box">
          <div className="o-settings__left">
            <input
              id="payroll-enabled"
              type="checkbox"
              className="o-check o-settings__check"
              checked={company.data.payrollEnabled ?? false}
              disabled={payroll.isPending}
              aria-describedby="payroll-ledger-note"
              onChange={(e) => payroll.mutate({ on: e.currentTarget.checked }, { onSuccess })}
            />
          </div>
          <div className="o-settings__right">
            <label className="o-settings__title" htmlFor="payroll-enabled">{t('general.payrollEnabled')}</label>
            <div className="o-settings__desc" id="payroll-ledger-note">{t('general.payrollLedgerNote')}</div>
            {payroll.isError && <div className="o-field__error" role="alert">{t('general.payrollError')}</div>}
          </div>
        </div>
      )}
    </Section>
  );
}

/** Types d'activités (company.edit, the code activity_types.save asks): the list, add, rename, switch off. */
function ActivityTypesSection() {
  const { t } = useTranslation('parametres');
  return (
    <Section id="activity-types" title={t('activityTypes.section')}>
      <Box title={t('activityTypes.title')} desc={t('activityTypes.help')}>
        <ActivityTypesBox />
      </Box>
    </Section>
  );
}

/** AI assistants (connectors): the switches arrive with the MCP web step; drawn disabled, said plainly. */
function ConnectorsSection() {
  const { t } = useTranslation('parametres');
  return (
    <Section id="connectors" title={t('general.connectors')}>
      {(['claude', 'chatgpt'] as const).map((x) => (
        <div key={x} className="o-settings__box">
          <div className="o-settings__left">
            <input type="checkbox" className="o-check o-settings__check" id={`connector-${x}`} disabled checked={false} readOnly />
          </div>
          <div className="o-settings__right">
            <label className="o-settings__title" htmlFor={`connector-${x}`}>
              {t(`general.connector.${x}`)}
            </label>
            <div className="o-settings__desc">{t('general.connectorHelp')}</div>
            <div className="o-settings__desc o-settings__note">{t('general.connectorLater')}</div>
          </div>
        </div>
      ))}
    </Section>
  );
}

/** Read-only pricing plan summary (0420): current tier, logins used/max, AI docs this month, and mailto link. */
export function PlanSection() {
  const { t } = useTranslation('parametres');
  const q = useOp(planSummary, {});
  if (q.isPending) return <Loading rows={1} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const { planTier, maxLogins, activeLogins, monthlyAiDocs, extraAiDocs, usedAiDocs } = q.data;
  const totalQuota = monthlyAiDocs + extraAiDocs;
  return (
    <Section id="plan" title={t('general.planSection')}>
      <Box title={t('general.planCurrent', { tier: t(`general.planTier.${planTier}`) })} desc={t('general.planHelp')}>
        <div className="o-settings__desc">{t('general.planLogins', { used: activeLogins, max: maxLogins })}</div>
        <div className="o-settings__desc">
          {t('general.planAiDocs', { used: usedAiDocs, quota: totalQuota })}
          {extraAiDocs > 0 ? ` (${t('general.planAiDocsExtra', { extra: extraAiDocs })})` : ''}
        </div>
        <a
          className="o-settings__link mo-admin__go"
          href={`mailto:contact@mosaid.ma?subject=${encodeURIComponent('Changement de formule Mosaid')}`}
        >
          <ArrowRightIcon className="o-settings__link-icon" />
          {t('general.planChange')}
        </a>
      </Box>
    </Section>
  );
}

export function GeneralSettingsPage() {
  const { t } = useTranslation('parametres');
  const tv = useTranslation('views').t;
  const stubs = showStubs();
  const a = useAction();
  const granted = usePermissions();
  const manage = granted.has('users.manage');
  const companyEdit = granted.has('company.edit');
  return (
    <div className="o-settings mo-general">
      <ControlPanel
        start={
          <>
            {/* P-01 always shows Enregistrer / Ignorer: nothing here is saved by them (every change has its own
                screen), so they are drawn inert in the replica build only */}
            {stubs && (
              <>
                <button type="button" className="o-btn o-btn--primary o-settings__save" aria-disabled="true" data-stub>
                  {tv('settings.save')}
                </button>
                <button type="button" className="o-btn o-btn--secondary o-settings__discard" aria-disabled="true" data-stub>
                  {tv('settings.discard')}
                </button>
              </>
            )}
            <Breadcrumbs crumbs={a.crumbs} />
          </>
        }
        middle={
          stubs ? (
            <div className="o-settings__search" aria-disabled="true">
              <SearchIcon className="o-settings__search-icon" />
              <span className="o-settings__search-text">{tv('settings.search')}</span>
            </div>
          ) : undefined
        }
      />
      <div className="o-settings__body">
        <nav className="o-settings__apps" aria-label={t('general.apps')}>
          <div className="o-settings__app" aria-current="page">
            {stubs ? <StubAppIcon className="o-settings__app-icon" /> : <GearIcon className="o-settings__app-icon" />}
            {t('menu.general')}
          </div>
          {SETTINGS_LINKS.filter((l) => granted.has(l.needs)).map((l) => (
            <Link key={l.id} className="o-settings__app mo-admin__app-link" to={l.to}>
              {stubs ? <StubAppIcon className="o-settings__app-icon" /> : l.id === 'ventes' ? <SalesIcon className="o-settings__app-icon" /> : <InvoiceIcon className="o-settings__app-icon" />}
              {t(`general.app.${l.id}`)}
            </Link>
          ))}
        </nav>
        <div className="o-settings__main">
          <PlanSection />
          <Section id="language" title={t('voice.languageTitle')}>
            <Box title={t('voice.languageTitle')} desc={t('voice.languageHelp')}>
              <LanguageButtons />
            </Box>
          </Section>
          {manage && <UsersSection />}
          <CompanySection canEdit={companyEdit} manage={manage} />
          <PackSection />
          {companyEdit && <ActivityTypesSection />}
          <VoiceSection />
          {manage && <ConnectorsSection />}
        </div>
      </div>
    </div>
  );
}
