// Search box with facets (catalogue G-10): facets, a text input that proposes "Rechercher <champ> pour : …",
// and the toggler that opens the panel. Backspace in an empty box removes the last facet.
import './search.css';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { readPref, writePref } from '../../lib/prefs';
import { useLabel } from '../../shell/context';
import { Dropdown } from '../Dropdown';
import { CaretDownIcon, CloseIcon, FilterIcon, LayersIcon, SearchIcon } from '../icons';
import { showStubs } from '../replica';
import type { ViewState } from '../url-state';
import { facets, removeFacet, removeLastFacet, setSearch, type Facet, type SearchCaption, type SearchDef, type SearchState } from './model';
import { SearchPanel, type Favorite } from './SearchPanel';

const isFavorites = (v: unknown): v is Favorite[] =>
  Array.isArray(v) && v.every((f) => typeof f === 'object' && f !== null && typeof (f as Favorite).name === 'string' && typeof (f as Favorite).state === 'object');

/** Direction of a string from its first strong character (Arabic/Hebrew: rtl, Latin: ltr); undefined when there is none. */
export const textDir = (s: string): 'ltr' | 'rtl' | undefined => {
  if (/^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(s)) return 'rtl';
  return /\p{L}/u.test(s) ? 'ltr' : undefined;
};

function FacetValue({ text, remove }: { text: string; remove: () => void }) {
  const { t } = useTranslation('views');
  return (
    <>
      <bdi className="o-facet__values" title={text}>{text}</bdi>
      <button type="button" className="o-facet__remove" aria-label={t('search.removeFacet', { facet: text })} onClick={remove}>
        <CloseIcon />
      </button>
    </>
  );
}

function ResolvedFacet({ value, useLabelFor, remove }: { value: string; useLabelFor: (value: string) => string; remove: () => void }) {
  const text = useLabelFor(value);
  return <FacetValue text={text} remove={remove} />;
}

export function SearchBar({ def, prefsKey, state, onChange, title, searchCaption }: { searchCaption?: SearchCaption; def: SearchDef; prefsKey: string; state: ViewState; onChange: (s: SearchState) => void; title: string }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const placeholder = t('search.placeholder');
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const [favorites, setFavorites] = useState<Favorite[]>(() => readPref(`${prefsKey}.favorites`, [], isFavorites));
  const compactTasks = prefsKey === 'projet.mesTaches' || prefsKey === 'projet.taches';
  const shown = facets(def, state).filter(f => !compactTasks || f.kind !== 'filter' ||
    !f.values.every(v => ['open', 'closed', 'mine', 'late', 'high'].includes(v)));
  const suggestions = text.trim() ? def.searchFields : [];

  useEffect(() => {
    if (!suggestions.length) return;
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active, suggestions.length]);

  const facetLabel = (f: Facet): string => {
    if (f.kind === 'search') {
      if (searchCaption?.field === f.field && searchCaption.value === f.text && typeof searchCaption.name === 'string' && searchCaption.name.trim()) return searchCaption.name;
      const field = def.searchFields.find((s) => s.id === f.field);
      return t('search.facetField', { field: field ? label(field.labelKey) : f.field, text: f.text });
    }
    if (f.kind === 'groupBy') return f.values.map((v) => label(def.groupBys.find((g) => g.id === v)!.labelKey)).join(t('search.groupSep'));
    return f.values
      .map((v) => {
        const [id, opt] = v.split(':');
        const fd = def.filters.find((x) => x.id === id);
        const optLabel = opt ? fd?.options?.find((o) => o.id === opt)?.label : undefined;
        return fd ? (optLabel ? t('search.filterOption', { filter: label(fd.labelKey), option: optLabel }) : label(fd.labelKey)) : v;
      })
      .join(t('search.orSep'));
  };

  function pick(i: number) {
    const field = suggestions[i];
    if (!field) return;
    onChange(setSearch(def, state, field.id, text));
    setText('');
    setActive(0);
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'ArrowDown' && suggestions.length) {
      e.preventDefault();
      setActive((active + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp' && suggestions.length) {
      e.preventDefault();
      setActive((active - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Escape') {
      if (text) {
        e.stopPropagation();
        setText('');
      }
    } else if (e.key === 'Backspace' && text === '') {
      const last = shown.at(-1);
      if (compactTasks) {
        if (last) onChange(removeFacet(def, state, last));
      } else onChange(removeLastFacet(def, state));
    }
  }

  const saveFavorites = (list: Favorite[]) => {
    setFavorites(list);
    writePref(`${prefsKey}.favorites`, list);
  };

  return (
    <div className="o-searchview" data-wrap-facets={def.wrapFacets || undefined}>
      <div className="o-searchview__box">
        <SearchIcon className="o-searchview__icon" />
        <ul className="o-searchview__facets">
          {shown.map((f, i) => {
            const resolve = f.kind === 'search' ? def.searchFields.find((field) => field.id === f.field)?.useFacetLabel : undefined;
            const remove = () => onChange(removeFacet(def, state, f));
            return (
              <li key={i} className="o-facet" data-kind={f.kind}>
                {f.kind !== 'search' && (
                  <span className="o-facet__kind" aria-hidden="true">
                    {f.kind === 'groupBy' ? <LayersIcon /> : <FilterIcon />}
                  </span>
                )}
                {resolve && f.kind === 'search'
                  ? <ResolvedFacet key={f.field} value={f.text} useLabelFor={resolve} remove={remove} />
                  : <FacetValue text={facetLabel(f)} remove={remove} />}
              </li>
            );
          })}
        </ul>
        <input
          className="o-searchview__input"
          dir={text ? 'auto' : textDir(placeholder)}
          placeholder={placeholder}
          aria-label={placeholder}
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls={suggestions.length > 0 ? listId : undefined}
          aria-activedescendant={suggestions.length ? `${listId}-${active}` : undefined}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKey}
        />
        {suggestions.length > 0 && (
          <ul ref={listRef} id={listId} className="o-searchview__suggestions" role="listbox">
            {suggestions.map((s, i) => (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- keyboard handled on the input (combobox)
              <li
                key={s.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className="o-searchview__suggestion"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(i);
                }}
              >
                {t('search.for', { field: label(s.labelKey), text: text.trim() })}
              </li>
            ))}
          </ul>
        )}
      </div>
      <Dropdown label={t('search.toggle')} button={showStubs() ? <CaretDownIcon /> : <svg className="o-searchview__chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>} buttonClassName="o-searchview__toggle" menuClassName="o-search-menu" align="end">
        {() => (
          <SearchPanel
            def={def}
            state={state}
            onChange={onChange}
            favorites={favorites}
            defaultFavoriteName={title}
            onSaveFavorite={(name) =>
              saveFavorites([...favorites.filter((f) => f.name !== name), { name, state: { filters: state.filters, groupBy: state.groupBy, search: state.search } }])
            }
            onDeleteFavorite={(name) => saveFavorites(favorites.filter((f) => f.name !== name))}
          />
        )}
      </Dropdown>
    </div>
  );
}
