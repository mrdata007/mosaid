// "Installer Mosaid sur le téléphone" (/installer): the steps for this phone first, a switch for the others, the
// browser's own install button when it offers one (Android / Chromium), and a line on why. Big pictures, few words.
import '../i18n/ns/onboarding';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { InstallArt, type ArtKind } from './InstallArt';
import { detectInstallDevice, installTabFor, useInstallPrompt, type InstallTab } from './install';
import { isStandalone } from './platform';
import './install.css';

const TABS: InstallTab[] = ['desktop', 'iphone', 'android', 'samsung'];

const ART: Record<InstallTab, ArtKind[]> = {
  desktop: [],
  iphone: ['ios-bar', 'ios-sheet', 'ios-add'],
  android: ['top-bar', 'dropdown', 'dialog'],
  samsung: ['samsung-bar', 'samsung-sheet', 'dialog'],
};

export function InstallGuidePage() {
  const { t, i18n } = useTranslation('onboarding');
  const rtl = i18n.language === 'ar';
  const device = detectInstallDevice();
  const [tab, setTab] = useState<InstallTab>(() => installTabFor(device));
  const { canPrompt, installed, prompt } = useInstallPrompt();
  const standalone = isStandalone();
  const openSafari = device === 'ios-other';
  const desktop = device === 'desktop';

  return (
    <div className="mo-install">
      <h1>{t(desktop ? 'install.titleDesktop' : 'install.title')}</h1>
      <p className="mo-install__lead">{t('install.intro')}</p>

      <section className="mo-install__why" aria-labelledby="install-why">
        <h2 id="install-why">{t('install.whyTitle')}</h2>
        <ul>
          <li>{t('install.why.full')}</li>
          <li>{t('install.why.fast')}</li>
          <li>{t('install.why.icon')}</li>
        </ul>
        <p>{t('install.note')}</p>
      </section>

      {(standalone || installed) && (
        <p className="mo-install__ok" role="status">
          {installed ? t('install.installedNow') : t('install.alreadyInstalled')}
        </p>
      )}

      {openSafari && (
        <div className="mo-install__warn" role="alert">
          <h2>{t('install.openSafari.title')}</h2>
          <p>{t('install.openSafari.body')}</p>
        </div>
      )}

      {canPrompt && !standalone && (
        <>
          <button type="button" className="o-btn o-btn--primary mo-install__go" onClick={() => void prompt()}>
            {t('install.installNow')}
          </button>
          <p className="mo-install__note">{t(desktop ? 'install.installNowHelpDesktop' : 'install.installNowHelp')}</p>
        </>
      )}

      <div className="mo-install__tabs" role="tablist" aria-label={t('install.tabsLabel')}>
        {TABS.map((id) => (
          <button key={id} type="button" role="tab" id={`install-tab-${id}`} aria-selected={tab === id} aria-controls="install-panel" className="mo-install__tab" onClick={() => setTab(id)}>
            {t(`install.tab.${id}`)}
          </button>
        ))}
      </div>

      <div id="install-panel" role="tabpanel" aria-labelledby={`install-tab-${tab}`}>
      <ol className="mo-install__steps">
        {tab === 'desktop' && (
          <li className="mo-install__step mo-install__step--text">
            <h2>{t('install.desktop.title')}</h2>
            <p>{t('install.desktop.body')}</p>
          </li>
        )}
        {tab !== 'desktop' && ([1, 2, 3] as const).map((n) => (
          <li className="mo-install__step" key={`${tab}-${n}`}>
            <InstallArt kind={ART[tab][n - 1]!} n={n} label={t(`install.${tab}.s${n}.label`)} appName="Mosaid" rtl={rtl} />
            <h2>
              <span className="mo-install__num" aria-hidden="true">{n}</span>
              <span className="mo-install__sr">{t('install.stepOf', { n }) + '. '}</span>
              {t(`install.${tab}.s${n}.title`)}
            </h2>
          </li>
        ))}
        {tab !== 'desktop' && <li className="mo-install__step mo-install__done">
          <InstallArt kind="home" appName="Mosaid" rtl={rtl} label={t('install.icon')} />
          <h2>{t('install.done.title')}</h2>
          <p>{t('install.done.body')}</p>
        </li>}
      </ol>
      </div>

      <p className="mo-install__note">{t('install.note')}</p>
      <Link className="o-btn o-btn--secondary" to="/">{t('back')}</Link>
    </div>
  );
}
