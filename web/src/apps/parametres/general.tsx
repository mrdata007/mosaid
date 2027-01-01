// Paramètres › Paramètres généraux (catalogue P-01): the settings page look (app sidebar, section bands, boxes in
// two columns), with what Mosaid has: Utilisateurs (active people, → Gérer les utilisateurs, → Ajouter une
// personne: never an e-mail invitation), Appareils, Sociétés (the company card, → Mise à jour de l'information),
// and the AI assistants (the owner's "Connecteurs IA autorisés" switch with its consent text: connectors.tsx). The
// sidebar links to the app settings that already exist (Ventes V-20, Comptabilité C-60): no second copy of them.
// Every other P-01 section (langues, discussion, intégrations …) has nothing behind it: not drawn.
// Navigation (2026-11-30, owner test "the names on the left are crammed"): one section at a time, chosen in a
// sidebar that lists every section with its own icon (a computer), or in a list that opens one section with a
// back link (a phone). Each section has its deep link (?section=…, sections.ts); who sees what is unchanged.
import '../../i18n/ns/parametres';
import '../../i18n/ns/capture';
import '../../i18n/ns/onboarding';
import '../../i18n/ns/accueil';
import '../../i18n/ns/views';
import { withArabic } from '../../i18n';
import '../../views/bureau/bureau.css';
import './parametres.css';
import { companySetCashForecast, companySetConstructionPack, companySetCustomerPortal, companySetInstallApp, companySetPayrollEnabled, companySetTeamChat, companyTeamChat, devicesList, installAppStatus, meCompany, mePermissions, peopleList, planSummary, textChatStatus, type OpOutput } from '@erp/contract';
import { OwnerTransferBox } from './owner-transfer';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { useSession } from '../../auth/session';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { cashForecastSold } from '../registry';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { ControlPanel } from '../../views/ControlPanel';
import {
  ArrowRightIcon,
  BuildingIcon,
  CalendarViewIcon,
  ChatIcon,
  ChevronIcon,
  InvoiceIcon,
  LayersIcon,
  LockIcon,
  PersonIcon,
  PlusIcon,
  PhoneIcon,
  SalesIcon,
  SearchIcon,
  StarIcon,
  StubAppIcon,
} from '../../views/icons';
import { BellIcon } from '../../views/icons-shell';
import { showStubs } from '../../views/replica';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import '../../views/settings/settings.css';
import { ActivityTypesBox } from './activity-types';
import { ConnectorsSection } from './connectors';
import { GlobeIcon, KeyIcon, MicIcon } from './icons';
import { MailSection } from './notifications';
import { RecoveryBox } from './recovery';
import { pickSection, sectionHref, visibleSections, type SettingsSectionId } from './sections';
import { VoiceSection } from './voice';
import { LanguageButtons } from '../../i18n/LanguageSwitch';
import { UsageMeter } from '../../assistant/UsageMeter';
import { formatResetDay, nextMonthStart, TEXT_STATUS_INPUT, usageLevelOf, usagePercent } from '../../assistant/usage';

const CaptureSettingsCard = lazy(() => withArabic(import('../capture/SettingsCard')).then((m) => ({ default: m.CaptureSettingsCard })));

/** The other apps' settings pages this page links to, with the code that opens them (their action's needs). */
export const SETTINGS_LINKS = [
  { id: 'ventes', to: '/a/ventes/parametres', needs: 'sales.manage' },
  { id: 'comptabilite', to: '/a/comptabilite/parametres', needs: 'sales.view' },
] as const;

/**
 * `desc` stays written under the title (a consequence, a limit, an instruction); `info`, a pure explanation, opens
 * from the "i" after the title (views/info/InfoHint, 2026-12-17).
 */
function Box({ title, desc, info, children }: { title: string; desc?: ReactNode; info?: ReactNode; children?: ReactNode }) {
  return (
    <div className="o-settings__box">
      <div className="o-settings__left" />
      <div className="o-settings__right">
        {info === undefined ? (
          <div className="o-settings__title">{title}</div>
        ) : (
          <div className="o-settings__head">
            <div className="o-settings__title">{title}</div>
            <InfoHint label={title}>{info}</InfoHint>
          </div>
        )}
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
    <section className="o-settings__section" data-section={id} aria-labelledby={`settings-${id}`}>
      <h2 className="o-settings__h2" id={`settings-${id}`}>
        {title}
      </h2>
      <div className="o-settings__boxes">{children}</div>
    </section>
  );
}

function UsersBand() {
  const { t } = useTranslation('parametres');
  const people = useOp(peopleList, {});
  const active = people.data?.filter((p) => p.active && !p.isShopAccount).length;
  return (
    <Section id="users" title={t('general.users')}>
      <Box title={t('general.addPerson')} info={t('general.addPersonHelp')}>
        <Go to="/a/parametres/nouvel-utilisateur" primary={!showStubs()}>{t('general.addPersonLink')}</Go>
      </Box>
      <Box title={active === undefined ? t('general.users') : t('general.activeUsers', { count: active })}>
        {people.error && <ErrorState error={people.error} onRetry={() => void people.refetch()} />}
        <Go to="/a/parametres/utilisateurs">{t('general.manageUsers')}</Go>
      </Box>
      <OwnerTransferBox />
    </Section>
  );
}

function DevicesBand() {
  const { t } = useTranslation('parametres');
  const devices = useOp(devicesList, {});
  const liveDevices = devices.data?.filter((d) => d.revokedAt === null).length;
  return (
    <Section id="devices" title={t('menu.appareils')}>
      <Box title={liveDevices === undefined ? t('general.devices') : t('general.activeDevices', { count: liveDevices })} info={t('general.devicesHelp')}>
        {devices.error && <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />}
        <Go to="/a/parametres/appareils">{t('general.manageDevices')}</Go>
      </Box>
      <Box title={t('menu.inscriptions')} desc={t('general.inscriptionsHelp')}>
        <Go to="/a/parametres/inscriptions">{t('general.manageInscriptions')}</Go>
      </Box>
    </Section>
  );
}

function RolesBand() {
  const { t } = useTranslation('parametres');
  return (
    <Section id="roles" title={t('general.roles')}>
      <Box title={t('general.roles')} desc={t('general.rolesHelp')} info={t('general.rolesInfo')}>
        <Go to="/a/parametres/roles">{t('general.manageRoles')}</Go>
      </Box>
    </Section>
  );
}

/** me.company read once for the bands that need it (the company card, the owner's e-mails and recovery). */
function WithCompany({ children }: { children: (company: OpOutput<typeof meCompany>) => ReactNode }) {
  const company = useOp(meCompany, {});
  if (company.isPending) return <Loading rows={2} />;
  if (company.error) return <ErrorState error={company.error} onRetry={() => void company.refetch()} />;
  return <>{children(company.data)}</>;
}

function CompanyBands({ canEdit, manage }: { canEdit: boolean; manage: boolean }) {
  const { t } = useTranslation('parametres');
  const { t: guide } = useTranslation('onboarding');
  return (
    <WithCompany>
      {(company) => (
        <>
          {(company.isOwner || manage) && (
            <Section id="onboarding" title={guide('title')}>
              <Box title={guide('description')}>
                <Go to="/premiers-pas">{guide('reopen')}</Go>
                {company.isOwner && <Go to="/premiers-pas/activer">{guide('setup.name')}</Go>}
              </Box>
            </Section>
          )}
          <Section id="companies" title={t('general.companies')}>
            <Box title={company.name} info={t('general.companyHelp')}>
              {canEdit && <Go to={`/a/parametres/societes/${encodeURIComponent(company.id)}`}>{t('general.updateInfo')}</Go>}
            </Box>
            <Box title={t('general.oneCompany')}>{canEdit && <Go to="/a/parametres/societes">{t('general.manageCompanies')}</Go>}</Box>
          </Section>
        </>
      )}
    </WithCompany>
  );
}

/** 0156: the owner's own recovery code (phone or e-mail), no other admin needed */
function RecoveryBand() {
  const { t } = useTranslation('parametres');
  return (
    <Section id="recovery" title={t('recovery.section')}>
      <RecoveryBox wrap={(title, desc, body) => <Box title={title} desc={desc}>{body}</Box>} />
    </Section>
  );
}

/** Automatic e-mails (2026-11-20): the company's switches for the owner, everyone's own digests */
function MailBand() {
  const { t } = useTranslation('parametres');
  return (
    <WithCompany>
      {(company) => (
        <Section id="mail" title={t('mail.section')}>
          <MailSection isOwner={company.isOwner} />
        </Section>
      )}
    </WithCompany>
  );
}

/** Work without internet (docs/offline.md): the company's switch, the owner's; shown once the server offers it. */
export function OfflineBox() {
  const { t } = useTranslation('parametres');
  const toast = useToast();
  const { refresh } = useSession();
  const status = useOp(installAppStatus, {});
  const set = useOpMutation(companySetInstallApp);
  if (!status.data?.available) return null;
  const { on, isOwner } = status.data;
  const change = (next: boolean) =>
    set.mutate({ on: next }, {
      onSuccess: () => {
        toast.success(t(next ? 'offline.onDone' : 'offline.offDone'));
        // this browser follows at once (session.tsx), the others at their next opening
        void refresh();
      },
    });
  return (
    <div className="o-settings__box">
      <div className="o-settings__left">
        <input
          id="offline-enabled"
          type="checkbox"
          className="o-check o-settings__check"
          checked={on}
          disabled={!isOwner || set.isPending}
          aria-describedby="offline-note"
          onChange={(e) => change(e.currentTarget.checked)}
        />
      </div>
      <div className="o-settings__right">
        <label className="o-settings__title" htmlFor="offline-enabled">{t('offline.title')}</label>
        <div className="o-settings__desc" id="offline-note">{t('offline.desc')}</div>
        {!isOwner && <div className="o-settings__desc o-settings__note">{t('offline.ownerOnly')}</div>}
        {set.isError && <div className="o-field__error" role="alert">{t('offline.error')}</div>}
        {on && <Go to="/hors-ligne">{t('offline.open')}</Go>}
      </div>
    </div>
  );
}

/** Help area: "Installer Mosaid sur le téléphone" (pwa/InstallGuidePage). */
function InstallBand() {
  const { t } = useTranslation('onboarding');
  return (
    <Section id="install" title={t('install.settings.section')}>
      <Box title={t('install.title')} info={t('install.settings.help')}>
        <Go to="/installer">{t('install.card.open')}</Go>
      </Box>
      <OfflineBox />
    </Section>
  );
}

function LanguageBand() {
  const { t } = useTranslation('parametres');
  return (
    <Section id="language" title={t('voice.languageTitle')}>
      <Box title={t('voice.languageTitle')} info={t('voice.languageHelp')}>
        <LanguageButtons />
      </Box>
    </Section>
  );
}

/** 1628: Messages (chat between colleagues). Owner only; off hides everything and deletes nothing. */
function TeamChatSwitch() {
  const { t } = useTranslation('parametres');
  const { t: tv } = useTranslation('views');
  const toast = useToast();
  const qc = useQueryClient();
  const state = useOp(companyTeamChat, {}, { retry: false });
  const set = useOpMutation(companySetTeamChat);
  // an older server does not know it: nothing to switch
  if (!state.data) return null;
  return (
    <div className="o-settings__box">
      <div className="o-settings__left">
        <input
          id="team-chat-enabled"
          type="checkbox"
          className="o-check o-settings__check"
          checked={state.data.on}
          disabled={set.isPending}
          aria-describedby="team-chat-note"
          onChange={(e) => set.mutate({ on: e.currentTarget.checked }, {
            onSuccess: () => {
              void qc.invalidateQueries({ queryKey: opKey(companyTeamChat, {}) });
              void qc.invalidateQueries({ queryKey: opKey(mePermissions, {}) });
              toast.success(tv('form.saved'));
            },
          })}
        />
      </div>
      <div className="o-settings__right">
        <div className="o-settings__head">
          <label className="o-settings__title" htmlFor="team-chat-enabled">{t('general.teamChatEnabled')}</label>
          <InfoHint label={t('general.teamChatEnabled')}>{t('general.teamChatHelp')}</InfoHint>
        </div>
        <div className="o-settings__desc o-settings__note" id="team-chat-note">{t('general.teamChatNote')}</div>
        {set.isError && <div className="o-field__error" role="alert">{t('general.teamChatError')}</div>}
      </div>
    </div>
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
  const cashForecast = useOpMutation(companySetCashForecast);
  const portal = useOpMutation(companySetCustomerPortal);
  // 2026-12-18: the cash forecast is sold in Pro and Marchés only: no switch on Atelier
  const forecastSold = cashForecastSold(usePermissions());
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
          <div className="o-settings__head">
            <label className="o-settings__title" htmlFor="pack-construction">
              {t('general.constructionPack')}
            </label>
            <InfoHint label={t('general.constructionPack')}>{t('general.constructionPackHelp')}</InfoHint>
          </div>
          <div className="o-settings__desc o-settings__note">{t(owner ? 'general.constructionPackOffNote' : 'general.constructionPackOwner')}</div>
          {set.isError && set.error.code !== 'pin_required' && (
            <div className="o-field__error" role="alert">
              {t('general.constructionPackError')}
            </div>
          )}
        </div>
      </div>
      {/* 0972: payroll comes with the Pro and Marchés plans (on unless the owner switches it off). On Atelier there is
          nothing to switch: the box says which plan has it instead of a dead switch. payrollAvailable is absent on a
          server before 0972: the switch is drawn as before. */}
      {owner && company.data.payrollAvailable === false && (
        <div className="o-settings__box">
          <div className="o-settings__left" />
          <div className="o-settings__right">
            <div className="o-settings__title">{t('general.payrollTitle')}</div>
            <div className="o-settings__desc">{t('general.payrollPlanHelp')}</div>
            <div className="o-settings__desc o-settings__note">{t('general.payrollPlanOnly')}</div>
          </div>
        </div>
      )}
      {owner && company.data.payrollAvailable !== false && (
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
            {payroll.isError && (
              <div className="o-field__error" role="alert">
                {payroll.error.code === 'plan_upgrade_required' ? t('general.payrollPlanOnly') : t('general.payrollError')}
              </div>
            )}
          </div>
        </div>
      )}
      {owner && <TeamChatSwitch />}
      {owner && forecastSold && (
        <div className="o-settings__box">
          <div className="o-settings__left">
            <input
              id="cash-forecast-enabled"
              type="checkbox"
              className="o-check o-settings__check"
              checked={company.data.cashForecast ?? false}
              disabled={cashForecast.isPending}
              onChange={(e) => cashForecast.mutate({ on: e.currentTarget.checked }, { onSuccess })}
            />
          </div>
          <div className="o-settings__right">
            <div className="o-settings__head">
              <label className="o-settings__title" htmlFor="cash-forecast-enabled">{t('general.cashForecastEnabled')}</label>
              <InfoHint label={t('general.cashForecastEnabled')}>{t('general.cashForecastHelp')}</InfoHint>
            </div>
            {cashForecast.isError && (
              <div className="o-field__error" role="alert">
                {t('general.cashForecastError')}
              </div>
            )}
          </div>
        </div>
      )}
      {owner && company.data.customerPortalAvailable === false && (
        <div className="o-settings__box">
          <div className="o-settings__left" />
          <div className="o-settings__right">
            <div className="o-settings__title">{t('general.customerPortalTitle')}</div>
            <div className="o-settings__desc">{t('general.customerPortalPlanHelp')}</div>
            <div className="o-settings__desc o-settings__note">{t('general.customerPortalPlanOnly')}</div>
          </div>
        </div>
      )}
      {owner && company.data.customerPortalAvailable !== false && (
        <div className="o-settings__box">
          <div className="o-settings__left">
            <input
              id="customer-portal-enabled"
              type="checkbox"
              className="o-check o-settings__check"
              checked={company.data.customerPortal ?? false}
              disabled={portal.isPending}
              aria-describedby="customer-portal-note"
              onChange={(e) => portal.mutate({ on: e.currentTarget.checked }, { onSuccess })}
            />
          </div>
          <div className="o-settings__right">
            <div className="o-settings__head">
              <label className="o-settings__title" htmlFor="customer-portal-enabled">
                {t('general.customerPortalEnabled')}
              </label>
              <InfoHint label={t('general.customerPortalEnabled')}>{t('general.customerPortalInfo')}</InfoHint>
            </div>
            <div className="o-settings__desc" id="customer-portal-note">
              {t('general.customerPortalHelp')}
            </div>
            {company.data.customerPortal && company.data.portalCode && (
              <div className="o-settings__desc o-settings__note">
                {t('general.customerPortalAddress', { url: `https://portail.mosaid.ma/${company.data.portalCode}` })}
              </div>
            )}
            {portal.isError && portal.error.code !== 'pin_required' && (
              <div className="o-field__error" role="alert">
                {portal.error.code === 'plan_upgrade_required'
                  ? t('general.customerPortalPlanOnly')
                  : t('general.customerPortalError')}
              </div>
            )}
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
      <Box title={t('activityTypes.title')} info={t('activityTypes.help')}>
        <ActivityTypesBox />
      </Box>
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
      <Box title={t('general.planCurrent', { tier: t(`general.planTier.${planTier}`) })} info={t('general.planHelp')}>
        <div className="o-settings__desc">{t('general.planLogins', { used: activeLogins, max: maxLogins ?? '∞' })}</div>
        <div className="o-settings__desc">
          {t('general.planAiDocs', { used: usedAiDocs, quota: totalQuota })}
          {extraAiDocs > 0 ? ` (${t('general.planAiDocsExtra', { extra: extraAiDocs })})` : ''}
        </div>
        {totalQuota > 0 && <AiDocsMeter used={usedAiDocs} quota={totalQuota} />}
        <MosaidIaMeter />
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

/** 1521: AI documents read this month as a bar (the count line above stays). Resets on the 1st, Casablanca. */
function AiDocsMeter({ used, quota }: { used: number; quota: number }) {
  const { t } = useTranslation('parametres');
  const percent = usagePercent(used, quota);
  const level = usageLevelOf(percent);
  const date = formatResetDay(nextMonthStart());
  return (
    <UsageMeter className="o-settings__usage" percent={percent} level={level} label={t('general.planAiDocsLabel')}>
      {level === 'exhausted' ? (
        <p>{t('general.planAiDocsFull', { date })}</p>
      ) : (
        <>
          <p>{t('general.planAiDocsLine', { percent, date })}</p>
          {level === 'near' && <p>{t('general.planAiDocsNear', { date })}</p>}
        </>
      )}
    </UsageMeter>
  );
}

/**
 * 1521: Mosaid IA this month as a bar, from text_chat.status (a percent only). Drawn only when the server sends
 * the share and Mosaid IA is on; while loading or on error nothing is drawn (the plan box stays readable).
 */
function MosaidIaMeter() {
  const { t } = useTranslation('parametres');
  const q = useOp(textChatStatus, TEXT_STATUS_INPUT, { retry: false });
  const s = q.data;
  if (!s?.usage || !s.available || !s.on) return null;
  const percent = s.budgetBlocked ? 100 : s.usage.usedPercent;
  const level = s.budgetBlocked ? 'exhausted' : s.usage.level;
  const date = formatResetDay(s.usage.resetsOn);
  return (
    <UsageMeter className="o-settings__usage" percent={percent} level={level} label={t('general.planIaLabel')}>
      {level === 'exhausted' ? (
        <p>{t('general.planIaFull', { date })}</p>
      ) : (
        <>
          <p>{t('general.planIaLine', { percent, date })}</p>
          {level === 'near' && <p>{t('general.planIaNear', { date })}</p>}
        </>
      )}
    </UsageMeter>
  );
}

/** The AI assistants' screens of the menu (Assistants IA), also reachable from their section. */
function AiLinksBand() {
  const { t } = useTranslation('parametres');
  const granted = usePermissions();
  return (
    <Section id="ai-links" title={t('general.aiLinks')}>
      <Box title={t('general.aiLinks')} info={t('general.aiLinksHelp')}>
        <div className="mo-setnav__links">
          <Go to="/a/parametres/mes-connexions-ia">{t('menu.mes-connexions-ia')}</Go>
          {granted.has('ai_log.view') && <Go to="/a/parametres/connexions-ia">{t('menu.connexions-ia')}</Go>}
          {granted.has('ai_log.view') && <Go to="/a/parametres/journal-ia">{t('menu.journal-ia')}</Go>}
        </div>
      </Box>
    </Section>
  );
}

/** Each section's own icon (the views' icon set, plus three drawn for this page in icons.tsx). */
export const SECTION_ICONS: Record<SettingsSectionId, ComponentType<{ className?: string }>> = {
  societe: BuildingIcon,
  utilisateurs: PersonIcon,
  appareils: PhoneIcon,
  roles: LockIcon,
  metiers: LayersIcon,
  activites: CalendarViewIcon,
  emails: BellIcon,
  voix: MicIcon,
  ia: ChatIcon,
  langue: GlobeIcon,
  recuperation: KeyIcon,
  formule: StarIcon,
};

function useSectionLabels(owner: boolean | undefined): Record<SettingsSectionId, string> {
  const { t } = useTranslation('parametres');
  return {
    societe: t('general.nav.societe'),
    utilisateurs: t('general.users'),
    appareils: t('menu.appareils'),
    roles: t('general.roles'),
    metiers: owner ? t('general.nav.metiersPaie') : t('general.packs'),
    activites: t('activityTypes.title'),
    emails: t('mail.section'),
    voix: t('voice.title'),
    ia: t('general.connectors'),
    langue: t('voice.languageTitle'),
    recuperation: t('recovery.section'),
    formule: t('general.planSection'),
  };
}

/** One section's bands: the same pieces and the same checks the long page had. */
function SectionBody({ id, manage, companyEdit }: { id: SettingsSectionId; manage: boolean; companyEdit: boolean }) {
  switch (id) {
    case 'societe':
      return <CompanyBands canEdit={companyEdit} manage={manage} />;
    case 'utilisateurs':
      return <UsersBand />;
    case 'appareils':
      return <DevicesBand />;
    case 'roles':
      return <RolesBand />;
    case 'metiers':
      return <PackSection />;
    case 'activites':
      return <ActivityTypesSection />;
    case 'emails':
      return <MailBand />;
    case 'voix':
      return <VoiceSection />;
    case 'ia':
      return (
        <>
          <ConnectorsSection />
          <AiLinksBand />
          <Suspense fallback={null}>
            <CaptureSettingsCard />
          </Suspense>
        </>
      );
    case 'langue':
      return (
        <>
          <LanguageBand />
          <InstallBand />
        </>
      );
    case 'recuperation':
      return <RecoveryBand />;
    case 'formule':
      return <PlanSection />;
  }
}

function searchText(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

export function GeneralSettingsPage() {
  const { t } = useTranslation('parametres');
  const tv = useTranslation('views').t;
  const stubs = showStubs();
  const a = useAction();
  const granted = usePermissions();
  const manage = granted.has('users.manage');
  const companyEdit = granted.has('company.edit');
  const owner = useOp(meCompany, {}).data?.isOwner;
  const phone = useMediaQuery('(width < 48em)');
  const [params] = useSearchParams();
  const viewer = { manage, companyEdit, owner };
  const [filter, setFilter] = useState('');
  const { open, picked, waiting } = pickSection(params.get('section'), viewer, phone);
  const labels = useSectionLabels(owner);
  const query = searchText(filter);
  const matches = (name: string) => searchText(name).includes(query);
  const sections = visibleSections(viewer).filter(id => matches(labels[id]));
  const links = SETTINGS_LINKS.filter(l => granted.has(l.needs) && matches(t(`general.app.${l.id}`)));
  const addPerson = query && manage && (matches(t('general.addPerson')) || matches(t('general.addPersonLink')));
  const search = useRef<HTMLInputElement>(null);
  function clearFilter() {
    setFilter('');
    search.current?.focus();
  }
  // a phone without a chosen section shows the list only; with one, the section and its back link only
  const list = phone && !picked && !waiting;
  const mainRef = useRef<HTMLDivElement>(null);
  // A new section starts at its top; on a phone the focus moves to it (the list the person came from is gone).
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    main.scrollTop = 0;
    if (phone && picked) main.focus();
  }, [open, phone, picked]);
  return (
    <div className="o-settings mo-general" data-bureau={stubs ? undefined : 'settings'}>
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
        end={!stubs && manage && !picked && !query && (
          <Link to="/a/parametres/nouvel-utilisateur" className="o-btn o-btn--primary mo-setnav__add">
            <PlusIcon />{t('general.addPersonLink')}
          </Link>
        )}
        middle={
          stubs ? (
            <div className="o-settings__search" aria-disabled="true">
              <SearchIcon className="o-settings__search-icon" />
              <span className="o-settings__search-text">{tv('settings.search')}</span>
            </div>
          ) : undefined
        }
      />
      <div className="o-settings__body mo-setnav__body" data-mode={list ? 'list' : phone ? 'section' : 'sidebar'}>
        {(!phone || list) && (
          <nav className="mo-setnav" aria-label={t('general.nav.label')}>
            {!stubs && <div className="mo-setnav__filter">
              <SearchIcon className="mo-setnav__lens" />
              <input type="search" className="o-field__input" ref={search} value={filter}
                placeholder={t('general.nav.search')} aria-label={t('general.nav.search')}
                onChange={e => setFilter(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') clearFilter(); }} />
              {filter && <button type="button" className="o-btn" onClick={clearFilter}>{t('general.nav.clear')}</button>}
            </div>}
            {!addPerson && !sections.length && !links.length && <p role="status" className="mo-setnav__none">{t('general.nav.none')}</p>}
            {addPerson && <Link className="mo-setnav__item" to="/a/parametres/nouvel-utilisateur">
              <PersonIcon className="mo-setnav__icon" />{t('general.addPerson')}
            </Link>}
            <ul className="mo-setnav__list">
              {sections.map((id) => {
                const Icon = stubs ? StubAppIcon : SECTION_ICONS[id];
                return (
                  <li key={id}>
                    <Link className="mo-setnav__item" to={sectionHref(id)} onClick={() => setFilter('')} aria-current={id === open ? 'page' : undefined}>
                      <Icon className="mo-setnav__icon" />
                      <span className="mo-setnav__label">{labels[id]}</span>
                      {list && <ChevronIcon className="mo-setnav__chevron" />}
                    </Link>
                  </li>
                );
              })}
            </ul>
            {links.length > 0 && (
              <>
                <div className="mo-setnav__group" id="settings-other-apps">
                  {t('general.nav.otherApps')}
                </div>
                <ul className="mo-setnav__list" aria-labelledby="settings-other-apps">
                  {links.map((l) => {
                    const Icon = stubs ? StubAppIcon : l.id === 'ventes' ? SalesIcon : InvoiceIcon;
                    return (
                      <li key={l.id}>
                        <Link className="mo-setnav__item mo-admin__app-link" to={l.to}>
                          <Icon className="mo-setnav__icon" />
                          <span className="mo-setnav__label">{t(`general.app.${l.id}`)}</span>
                          {list && <ChevronIcon className="mo-setnav__chevron" />}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </nav>
        )}
        {!list && (
          <div className="o-settings__main mo-setnav__main" ref={mainRef} tabIndex={-1}>
            {phone && (
              <Link className="mo-setnav__back" to={sectionHref()}>
                <ChevronIcon className="mo-setnav__back-icon" />
                {t('general.nav.back')}
              </Link>
            )}
            {open === null ? <Loading rows={2} /> : <SectionBody id={open} manage={manage} companyEdit={companyEdit} />}
          </div>
        )}
      </div>
    </div>
  );
}
