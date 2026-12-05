// The search dropdown (catalogue G-10): Filtres | Regrouper par | Favoris.
// Items are menuitemcheckbox buttons: arrows move (Dropdown), Enter / Space toggles, Esc closes.
import { Fragment, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CaretDownIcon, CheckIcon, CloseIcon, FilterIcon, LayersIcon, StarIcon } from '../icons';
import { showStubs } from '../replica';
import type { ViewState } from '../url-state';
import { useLabel, usePermissions } from '../../shell/context';
import { activeFilters, toggleFilter, toggleGroupBy, type SearchDef, type SearchState } from './model';

export interface Favorite {
  name: string;
  state: SearchState;
}

export function SearchPanel({
  def,
  state,
  onChange,
  favorites,
  onSaveFavorite,
  onDeleteFavorite,
  defaultFavoriteName,
}: {
  def: SearchDef;
  state: ViewState;
  onChange: (s: SearchState) => void;
  favorites: Favorite[];
  onSaveFavorite: (name: string) => void;
  onDeleteFavorite: (name: string) => void;
  defaultFavoriteName: string;
}) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const granted = usePermissions();
  const active = activeFilters(def, state);
  const [openOptions, setOpenOptions] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(defaultFavoriteName);
  // a group whose filters all need a right the person lacks is not drawn (no lone separator)
  const groups = [...new Set(def.filters.filter((f) => (f.needs ?? []).every((c) => granted.has(c))).map((f) => f.group))];

  function save(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    onSaveFavorite(name.trim());
    setSaving(false);
  }

  return (
    <div className="o-search-panel">
      <section className="o-search-panel__col" aria-label={t('search.filters')}>
        <h3 className="o-search-panel__title">
          <FilterIcon /> {t('search.filters')}
        </h3>
        {groups.map((g, gi) => (
          <Fragment key={g}>
            {gi > 0 && <hr className="o-search-panel__sep" />}
            {def.filters
              .filter((f) => f.group === g && (!f.stub || showStubs()) && (f.needs ?? []).every((c) => granted.has(c)))
              .map((f) =>
                f.stub ? (
                  <button key={f.id} type="button" role="menuitemcheckbox" aria-checked="false" aria-disabled="true" className="o-search-panel__item">
                    <span className="o-search-panel__check" />
                    {label(f.labelKey)}
                    {f.options && <CaretDownIcon className="o-search-panel__caret" />}
                  </button>
                ) : f.options ? (
                  <Fragment key={f.id}>
                    <button
                      type="button"
                      role="menuitem"
                      aria-expanded={openOptions === f.id}
                      className="o-search-panel__item"
                      onClick={() => setOpenOptions(openOptions === f.id ? null : f.id)}
                    >
                      <span className="o-search-panel__check">{active.some((a) => a.startsWith(`${f.id}:`)) && <CheckIcon />}</span>
                      {label(f.labelKey)}
                      <CaretDownIcon className="o-search-panel__caret" />
                    </button>
                    {openOptions === f.id &&
                      f.options.map((o) => {
                        const id = `${f.id}:${o.id}`;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={active.includes(id)}
                            className="o-search-panel__item o-search-panel__item--option"
                            onClick={() => onChange(toggleFilter(def, state, id))}
                          >
                            <span className="o-search-panel__check">{active.includes(id) && <CheckIcon />}</span>
                            {o.label}
                          </button>
                        );
                      })}
                  </Fragment>
                ) : (
                  <button
                    key={f.id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={active.includes(f.id)}
                    className="o-search-panel__item"
                    onClick={() => onChange(toggleFilter(def, state, f.id))}
                  >
                    <span className="o-search-panel__check">{active.includes(f.id) && <CheckIcon />}</span>
                    {label(f.labelKey)}
                  </button>
                ),
              )}
          </Fragment>
        ))}
        {showStubs() && (
          <>
            <hr className="o-search-panel__sep" />
            <button type="button" role="menuitem" aria-disabled="true" className="o-search-panel__item">
              {t('search.customFilter')}
            </button>
          </>
        )}
      </section>

      <section className="o-search-panel__col" aria-label={t('search.groupBy')}>
        <h3 className="o-search-panel__title">
          <LayersIcon /> {t('search.groupBy')}
        </h3>
        {def.groupBys
          .filter((g) => !g.stub || showStubs())
          .map((g) =>
            g.stub ? (
              <button key={g.id} type="button" role="menuitemcheckbox" aria-checked="false" aria-disabled="true" className="o-search-panel__item">
                <span className="o-search-panel__check" />
                {label(g.labelKey)}
              </button>
            ) : (
          <button
            key={g.id}
            type="button"
            role="menuitemcheckbox"
            aria-checked={state.groupBy.includes(g.id)}
            className="o-search-panel__item"
            onClick={() => onChange(toggleGroupBy(def, state, g.id))}
          >
            <span className="o-search-panel__check">{state.groupBy.includes(g.id) && <CheckIcon />}</span>
            {label(g.labelKey)}
          </button>
            ),
          )}
        {showStubs() && (
          <>
            <hr className="o-search-panel__sep" />
            <select className="o-search-panel__select" aria-disabled="true" aria-label={t('search.customGroup')} disabled>
              <option>{t('search.customGroup')}</option>
            </select>
          </>
        )}
      </section>

      <section className="o-search-panel__col" aria-label={t('search.favorites')}>
        <h3 className="o-search-panel__title">
          <StarIcon /> {t('search.favorites')}
        </h3>
        {favorites.map((f) => (
          <div key={f.name} className="o-search-panel__fav">
            <button type="button" role="menuitem" className="o-search-panel__item" onClick={() => onChange(f.state)}>
              {f.name}
            </button>
            <button type="button" className="o-search-panel__del" aria-label={t('search.deleteFavorite', { name: f.name })} onClick={() => onDeleteFavorite(f.name)}>
              <CloseIcon />
            </button>
          </div>
        ))}
        {favorites.length > 0 && <hr className="o-search-panel__sep" />}
        <button type="button" role="menuitem" aria-expanded={saving} className="o-search-panel__item" onClick={() => setSaving((s) => !s)}>
          <span className="o-search-panel__label">{t('search.saveCurrent')}</span>
          <CaretDownIcon className="o-search-panel__caret" />
        </button>
        {saving && (
          <form className="o-search-panel__save" onSubmit={save}>
            <input
              className="o-search-panel__name"
              dir={name ? 'auto' : undefined}
              aria-label={t('search.favoriteName')}
              value={name}
              onChange={(e) => setName(e.target.value)}
              data-menu-focus
            />
            {showStubs() && (
              <>
                <label className="o-search-panel__check-row">
                  <input type="checkbox" className="o-check" aria-disabled="true" disabled />
                  {t('search.defaultFilter')}
                </label>
                <label className="o-search-panel__check-row">
                  <input type="checkbox" className="o-check" aria-disabled="true" disabled />
                  {t('search.shared')}
                </label>
              </>
            )}
            <button type="submit" className="o-btn o-btn--primary" data-menu-focus>
              {t('search.save')}
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
