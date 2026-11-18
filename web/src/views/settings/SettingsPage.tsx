// Settings page (catalogue V-20 "Paramètres"): control panel Enregistrer / Ignorer + title, the app sidebar,
// sections of setting boxes in two columns. As Odoo, a tick is only a draft until "Enregistrer"; "Ignorer"
// drops it. Only the def's live boxes are drawn in the pilot build (and only for people with the live
// permission); every other box is a stub of the replica build (inert, catalogued state).
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { grants } from '../../apps/permissions';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../ControlPanel';
import { ArrowRightIcon, SearchIcon, StubAppIcon } from '../icons';
import { showStubs } from '../replica';
import { Empty, ErrorState, Loading, useToast } from '../states/states';
import type { SettingBox, SettingsDef } from './types';
import './settings.css';

export function SettingsPage({ def }: { def: SettingsDef }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const a = useAction();
  const granted = usePermissions();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const values = def.live.useValues();
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const mayEdit = grants(granted, def.live.needs);
  const stubs = showStubs();

  // a read-only or text box shows the database to everyone who may open the page; a writable one needs live.needs
  const shown = (b: SettingBox) => (b.readOnly || b.text ? true : b.live ? mayEdit : stubs);
  const sections = def.sections.map((s) => ({ ...s, boxes: s.boxes.filter(shown) })).filter((s) => s.boxes.length > 0);
  const changed = Object.fromEntries(Object.entries(draft).filter(([k, v]) => values.data?.[k] !== v));

  async function save() {
    if (Object.keys(changed).length === 0) {
      setDraft({});
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await def.live.save(client, changed);
      setDraft({});
      await queryClient.invalidateQueries();
      toast.success(t('form.saved'));
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  }

  const body = () => {
    if (values.isPending) return <Loading rows={4} />;
    if (values.error) return <ErrorState error={values.error} onRetry={values.refetch} />;
    if (sections.length === 0) return <Empty help={t('settings.nothing')} />;
    return sections.map((s) => (
      <section key={s.id} className="o-settings__section" aria-labelledby={`settings-${s.id}`}>
        <h2 className="o-settings__h2" id={`settings-${s.id}`}>
          {label(s.labelKey)}
        </h2>
        <div className="o-settings__boxes">
          {s.boxes.map((b) => {
            const live = b.live !== undefined || b.text !== undefined;
            const writable = b.live !== undefined && !b.readOnly;
            const checked = b.live !== undefined ? (draft[b.live] ?? values.data?.[b.live] ?? false) : b.on === true;
            const text = b.text !== undefined ? values.texts?.[b.text] : undefined;
            return (
              <div key={b.id} className="o-settings__box" data-stub={live ? undefined : true}>
                <div className="o-settings__left">
                  {b.checkbox !== false && b.text === undefined && (
                    <input
                      type="checkbox"
                      className="o-check o-settings__check"
                      id={`setting-${b.id}`}
                      checked={checked}
                      // a stub keeps its catalogued look (teal when on): inert, not greyed by "disabled"
                      disabled={(writable && busy) || b.readOnly}
                      aria-disabled={live ? undefined : true}
                      onChange={(e) => {
                        if (writable) setDraft({ ...draft, [b.live!]: e.target.checked });
                      }}
                    />
                  )}
                </div>
                <div className="o-settings__right">
                  <label className="o-settings__title" htmlFor={b.checkbox !== false ? `setting-${b.id}` : undefined}>
                    {label(b.labelKey)}
                    {b.help && <span className="o-settings__help" aria-hidden="true" />}
                  </label>
                  {b.descKey && <div className="o-settings__desc">{label(b.descKey)}</div>}
                  {text !== undefined && <div className="o-settings__desc o-settings__value">{text}</div>}
                  {b.readOnly && <div className="o-settings__desc o-settings__note">{t('settings.readOnly')}</div>}
                  {b.linkKey && (
                    <span className="o-settings__link" aria-disabled="true">
                      <ArrowRightIcon className="o-settings__link-icon" />
                      {label(b.linkKey)}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    ));
  };

  return (
    <div className="o-settings">
      <ControlPanel
        start={
          <>
            <button type="button" className="o-btn o-btn--primary o-settings__save" disabled={busy} onClick={() => void save()}>
              {t('settings.save')}
            </button>
            <button type="button" className="o-btn o-btn--secondary o-settings__discard" disabled={busy} onClick={() => setDraft({})}>
              {t('settings.discard')}
            </button>
            <Breadcrumbs crumbs={a.crumbs} />
          </>
        }
        middle={
          stubs ? (
            <div className="o-settings__search" aria-disabled="true">
              <SearchIcon className="o-settings__search-icon" />
              <span className="o-settings__search-text">{t('settings.search')}</span>
            </div>
          ) : undefined
        }
      />
      <div className="o-settings__body">
        <nav className="o-settings__apps" aria-label={t('settings.apps')}>
          {def.sidebar
            .filter((x) => x.selected || stubs)
            .map((x) => (
              <div key={x.id} className="o-settings__app" aria-current={x.selected ? 'page' : undefined} aria-disabled={x.selected ? undefined : true}>
                <StubAppIcon className="o-settings__app-icon" />
                {label(x.labelKey)}
              </div>
            ))}
        </nav>
        <div className="o-settings__main">
          {failure !== null && <ErrorState error={failure} />}
          {body()}
        </div>
      </div>
    </div>
  );
}
