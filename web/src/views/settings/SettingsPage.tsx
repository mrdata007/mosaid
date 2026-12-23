// Settings page (catalogue V-20 "Paramètres"): control panel Enregistrer / Ignorer + title, the app sidebar,
// sections of setting boxes in two columns. As Odoo, a tick is only a draft until "Enregistrer"; "Ignorer"
// drops it. Only the def's live boxes are drawn in the pilot build (and only for people with the live
// permission); every other box is a stub of the replica build (inert, catalogued state).
// The views catalogue first (i18n/index.ts): this engine's chunk loads it.
import '../../i18n/ns/views';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { grants } from '../../apps/permissions';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { i18n } from '../../i18n';
import { ControlPanel } from '../ControlPanel';
import { Dialog } from '../dialog/Dialog';
import { ArrowRightIcon, InvoiceIcon, LockIcon, SalesIcon, SearchIcon, SlidersIcon, StubAppIcon } from '../icons';
import { InfoHint } from '../info/InfoHint';
import { showStubs } from '../replica';
import { Empty, ErrorState, Loading, useToast } from '../states/states';
import type { SettingBox, SettingsDef } from './types';
import '../bureau/bureau.css';
import './settings.css';
import './settings-bureau.css';

function SectionIcon({ section }: { section: string }) {
  if (section === 'orders') return <SalesIcon />;
  if (section === 'invoicing' || section === 'invoices') return <InvoiceIcon />;
  return <SlidersIcon />;
}

/** An `input` box with `options`: one radio per choice while writable, else the chosen label (or nothing). */
function Choices({ box, value, writable, busy, onPick }: { box: SettingBox; value: string; writable: boolean; busy: boolean; onPick: (v: string) => void }) {
  const label = useLabel();
  const options = box.options ?? [];
  if (!writable) {
    const chosen = options.find((o) => o.value === value);
    return <div className="o-settings__desc o-settings__value">{chosen ? label(chosen.labelKey) : ''}</div>;
  }
  return (
    <div className="o-settings__choices" role="radiogroup" aria-label={label(box.labelKey)}>
      {options.map((o) => (
        <label key={o.value} className="o-settings__choice">
          <input type="radio" className="o-settings__radio" name={`setting-${box.id}`} value={o.value} checked={value === o.value} disabled={busy} onChange={() => onPick(o.value)} />
          {label(o.labelKey)}
        </label>
      ))}
    </div>
  );
}

/** An `input` box with `presets`: one radio per ready value, the typed field (children) behind "Plus d'options". */
function Presets({ box, saved, value, busy, open, onPick, children }: { box: SettingBox; saved: string; value: string; busy: boolean; open: boolean; onPick: (v: string) => void; children: ReactNode }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const presets = box.presets ?? [];
  return (
    <>
      <div className="o-settings__choices" role="radiogroup" aria-label={label(box.labelKey)}>
        {(presets.includes(saved) ? presets : [saved, ...presets]).map((p) => (
          <label key={p} className="o-settings__choice">
            <input type="radio" className="o-settings__radio" name={`setting-${box.id}`} value={p} checked={value === p} disabled={busy} onChange={() => onPick(p)} />
            <bdi dir="ltr">{box.previewText?.(p) ?? p}</bdi>
          </label>
        ))}
      </div>
      <details className="o-settings__more" open={open || undefined}>
        <summary>{t('settings.moreOptions')}</summary>
        {children}
      </details>
    </>
  );
}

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
  const [draftText, setDraftText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  // FW1 (MOS-UX-003): the box being switched on whose consequence is asked first (SettingBox.confirmOn)
  const [asking, setAsking] = useState<SettingBox | null>(null);
  const mayEdit = grants(granted, def.live.needs);
  const stubs = showStubs();
  const bureau = !stubs && (def.key === 'ventes.parametres' || def.key === 'compta.parametres');

  // a read-only, showReadOnly or text box shows the database to everyone who may open the page; a writable one needs live.needs
  const shown = (b: SettingBox) => (b.readOnly || b.showReadOnly || b.text || b.ownerOnly ? true : b.live || b.input ? mayEdit : stubs);
  // an owner-only box is drawn for everyone, writable for the owner only (the database checks it again)
  const ownerLocked = (b: SettingBox) => b.ownerOnly === true && values.isOwner !== true;
  const sections = def.sections.map((s) => ({ ...s, boxes: s.boxes.filter(shown) })).filter((s) => s.boxes.length > 0);
  const hasWritableBox = sections.some((s) => s.boxes.some((b) => (b.live !== undefined || b.input !== undefined) && !b.readOnly && !ownerLocked(b)));
  const canSave = mayEdit && (values.isPending || hasWritableBox);
  const changed = Object.fromEntries(Object.entries(draft).filter(([k, v]) => values.data?.[k] !== v && !values.blocked?.[k]));
  const changedText = Object.fromEntries(Object.entries(draftText).filter(([k, v]) => values.strings?.[k] !== v));
  const dirty = Object.keys(changed).length > 0 || Object.keys(changedText).length > 0;
  // a known refusal of save in a plain sentence (SettingsDef.live.errorKeys)
  const failureText = (e: unknown): string | undefined => {
    // an ApiFailure by its code; a refusal of the page itself (nothing sent) by its message
    const key = e instanceof ApiFailure ? def.live.errorKeys?.[e.code] : e instanceof Error ? def.live.errorKeys?.[e.message] : undefined;
    return key ? label(key) : undefined;
  };
  const discard = () => {
    setDraft({});
    setDraftText({});
  };

  // a box switched ON (confirmOn) or toggled either way (confirmChange, unless askConfirm[key] === false) that asks first
  const askFirst =
    sections.flatMap((s) => s.boxes).find((b) => {
      if (b.live === undefined) return false;
      if (b.confirmOn && changed[b.live] === true) return true;
      if (b.confirmChange && b.live in changed && values.askConfirm?.[b.live] !== false) return true;
      return false;
    }) ?? null;
  const activeConfirm = asking?.confirmOn ?? asking?.confirmChange ?? null;

  async function save(confirmed = false) {
    for (const box of sections.flatMap(s => s.boxes)) {
      if (box.input && box.input in changedText && box.validateText?.(changedText[box.input]!)) {
        document.getElementById('setting-' + box.id)?.focus();
        return;
      }
    }
    if (askFirst && !confirmed) {
      setAsking(askFirst);
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await def.live.save(client, changed, changedText);
      discard();
      await queryClient.invalidateQueries();
      toast.success(t('form.saved'));
    } catch (e) {
      // Never leave a refused toggle visually ticked while the server value is still off (BUG-018).
      if (e instanceof ApiFailure) setDraft({});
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
          {bureau && <SectionIcon section={s.id} />}
          {label(s.labelKey)}
        </h2>
        <div className="o-settings__boxes">
          {s.boxes.map((b) => {
            const typed = b.input ? draftText[b.input] ?? values.strings?.[b.input] ?? '' : '';
            const problem = b.input && mayEdit && !ownerLocked(b) && !b.readOnly ? b.validateText?.(typed) : null;
            const live = b.live !== undefined || b.text !== undefined || b.input !== undefined;
            const key = b.live ?? b.input;
            const block = key !== undefined ? values.blocked?.[key] : undefined;
            const notes = key !== undefined ? (values.notes?.[key] ?? []) : [];
            const extra = key !== undefined ? values.extra?.[key] : undefined;
            const writable = mayEdit && (b.live !== undefined || b.input !== undefined) && !b.readOnly && !ownerLocked(b) && !block;
            const checked = b.live !== undefined ? (block ? (values.data?.[b.live] ?? false) : (draft[b.live] ?? values.data?.[b.live] ?? false)) : b.on === true;
            const text = b.text !== undefined ? values.texts?.[b.text] : undefined;
            const readOnly = b.readOnly === true || (b.showReadOnly === true && !mayEdit);
            const describedBy = [b.descKey && 'desc-' + b.id, bureau && readOnly && 'lock-' + b.id].filter(Boolean).join(' ');
            return (
              <div key={b.id} className="o-settings__box" data-stub={live ? undefined : true}>
                <div className="o-settings__left">
                  {b.checkbox !== false && b.text === undefined && b.input === undefined && (
                    <input
                      type="checkbox"
                      className="o-check o-settings__check"
                      id={`setting-${b.id}`}
                      checked={checked}
                      aria-describedby={describedBy || undefined}
                      // a stub keeps its catalogued look (teal when on): inert, not greyed by "disabled"
                      disabled={(writable && busy) || readOnly || ownerLocked(b) || Boolean(block)}
                      aria-disabled={live ? undefined : true}
                      onChange={(e) => {
                        if (writable) setDraft({ ...draft, [b.live!]: e.target.checked });
                      }}
                    />
                  )}
                </div>
                <div className="o-settings__right">
                  {/* Ali 2026-12-17: the box's description opens from the "i" after its title (views/info/InfoHint);
                      warnings and notes below stay written */}
                  <div className="o-settings__head">
                    <label className="o-settings__title" htmlFor={b.checkbox !== false || (bureau && writable && b.input && !b.options && !b.presets) ? `setting-${b.id}` : undefined}>
                      {label(b.labelKey)}
                      {b.help && (!b.descKey || b.descAlways) && <span className="o-settings__help" aria-hidden="true" />}
                    </label>
                    {b.descKey && !b.descAlways && (
                      <InfoHint label={label(b.labelKey)} id={'desc-' + b.id}>
                        {label(b.descKey)}
                      </InfoHint>
                    )}
                  </div>
                  {bureau && readOnly && <span className="o-settings__lock" id={'lock-' + b.id}><LockIcon />{t('settings.locked')}</span>}
                  {b.descKey && b.descAlways && <div className="o-settings__desc" id={'desc-' + b.id}>{label(b.descKey)}</div>}
                  {text !== undefined && <div className="o-settings__desc o-settings__value">{text}</div>}
                  {b.input !== undefined && b.options !== undefined && (
                    <Choices box={b} value={draftText[b.input] ?? values.strings?.[b.input] ?? ''} writable={writable} busy={busy} onPick={(v) => setDraftText({ ...draftText, [b.input!]: v })} />
                  )}
                  {b.input !== undefined &&
                    b.options === undefined &&
                    (() => {
                      if (!writable) {
                        const saved = values.strings?.[b.input] ?? '';
                        return (
                          <div className="o-settings__desc o-settings__value">
                            <bdi dir="ltr">{b.previewText ? b.previewText(saved) : saved}</bdi>
                          </div>
                        );
                      }
                      const field = (
                        <>
                          <input
                            id={'setting-' + b.id}
                            aria-invalid={!!problem || undefined}
                            aria-describedby={problem ? 'error-' + b.id : describedBy || undefined}
                            className="o-field__input o-settings__input"
                            dir="ltr"
                            aria-label={label(b.labelKey)}
                            value={typed}
                            disabled={busy}
                            onChange={(e) => setDraftText({ ...draftText, [b.input!]: e.target.value })}
                          />
                          {problem && <p className="o-field__error" role="alert" id={'error-' + b.id}>{label(problem)}</p>}
                          {b.previewText && (
                            <output htmlFor={'setting-' + b.id} className="o-settings__value" aria-label={bureau ? t('preview.crumb') : undefined}>
                              {bureau && <span>{t('preview.crumb')}</span>}
                              <bdi dir="ltr">{b.previewText(typed)}</bdi>
                            </output>
                          )}
                        </>
                      );
                      if (!b.presets) return field;
                      return (
                        <Presets box={b} saved={values.strings?.[b.input] ?? ''} value={typed} busy={busy} open={!!problem} onPick={(v) => setDraftText({ ...draftText, [b.input!]: v })}>
                          {field}
                        </Presets>
                      );
                    })()}
                  {b.readOnly && !bureau && <div className="o-settings__desc o-settings__note">{t('settings.readOnly')}</div>}
                  {!b.readOnly && ownerLocked(b) && <div className="o-settings__desc o-settings__note">{t('settings.ownerOnly')}</div>}
                  {!b.readOnly && block && (
                    <>
                      <div className="o-settings__desc o-settings__note">{block.message}</div>
                      {block.linkTo && block.linkLabel && (
                        <Link className="o-settings__link" to={block.linkTo}>
                          <ArrowRightIcon className="o-settings__link-icon" />
                          {block.linkLabel}
                        </Link>
                      )}
                    </>
                  )}
                  {notes.map((n) => (
                    <div key={n} className="o-settings__desc o-settings__note o-settings__warning" role="note">
                      {n}
                    </div>
                  ))}
                  {extra && <div className="o-settings__extra">{extra}</div>}
                  {key !== undefined && values.links?.[key] && (
                    <Link className="o-settings__link" to={values.links[key]!.to}>
                      <ArrowRightIcon className="o-settings__link-icon" />
                      {values.links[key]!.label}
                    </Link>
                  )}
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

  const actions = canSave && (
    <>
      <button type="button" className="o-btn o-btn--primary o-settings__save" disabled={busy || !dirty} onClick={() => void save()}>
        {t('settings.save')}
      </button>
      <button type="button" className="o-btn o-btn--secondary o-settings__discard" disabled={busy} onClick={discard}>
        {t('settings.discard')}
      </button>
    </>
  );

  return (
    <div className="o-settings" data-bureau={bureau ? 'settings' : undefined}>
      <ControlPanel
        start={
          <>
            {!bureau && actions}
            <Breadcrumbs crumbs={a.crumbs} />
          </>
        }
        end={bureau && actions}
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
        {!bureau && <nav className="o-settings__apps" aria-label={t('settings.apps')}>
          {def.sidebar
            .filter((x) => x.selected || stubs)
            .map((x) => (
              <div key={x.id} className="o-settings__app" aria-current={x.selected ? 'page' : undefined} aria-disabled={x.selected ? undefined : true}>
                <StubAppIcon className="o-settings__app-icon" />
                {label(x.labelKey)}
              </div>
            ))}
        </nav>}
        <div className="o-settings__main">
          {failure !== null && <ErrorState error={failure} message={failureText(failure)} />}
          {body()}
        </div>
      </div>
      {asking && activeConfirm && (
        <Dialog
          title={label(activeConfirm.titleKey)}
          onClose={() => setAsking(null)}
          buttons={[
            // the safe answer first: it has the focus, so Enter never confirms by mistake
            { label: label(activeConfirm.backKey), primary: true, onClick: () => setAsking(null) },
            {
              label: label(activeConfirm.confirmKey),
              onClick: () => {
                setAsking(null);
                void save(true);
              },
            },
          ]}
        >
          <div className="o-settings__confirm" data-testid="settings-confirm">
            <p className="o-dialog__text">{fill(activeConfirm.bodyKey, values.strings)}</p>
            <ul className="o-settings__confirm-points">
              {activeConfirm.pointKeys.map((p) => (
                <li key={p}>{fill(p, values.strings)}</li>
              ))}
            </ul>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** A catalogue text with the page's string values put in (e.g. {{numberFormat}}). */
function fill(key: SettingBox['labelKey'], strings: Record<string, string> | undefined): string {
  return (i18n.t as unknown as (k: string, v: Record<string, string>) => string)(key, strings ?? {});
}
