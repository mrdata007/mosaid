// Status chips above a list (UI polish A5 / C2): big tappable chips that set the list's EXISTING search filters
// (same as ticking them in the filter menu) and show the one in force as selected. Counts only when the caller
// has them (never computed here). Only the chip-owned filters change; others (Mes devis…) are kept.
import { useAction } from '../shell/ActionPage';
import { activeFilters, type SearchDef, type SearchState } from './search/model';
import './status-tabs.css';

export interface StatusTab {
  id: string;
  label: string;
  /** Search filters this chip sets; empty = "Tous" (clears the chip filters). */
  filters: string[];
  count?: number | null;
}

/** The chip in force: the one whose filters are exactly the chip-owned filters now active; else null. */
export function selectedTab(tabs: StatusTab[], active: string[]): string | null {
  const owned = new Set(tabs.flatMap((t) => t.filters));
  const on = active.filter((f) => owned.has(f));
  // Tous = nothing filtered at all: with another filter on (Mes devis) it is not shown as selected
  if (on.length === 0) return active.length === 0 ? (tabs.find((t) => t.filters.length === 0)?.id ?? null) : null;
  const hit = tabs.find((t) => t.filters.length === on.length && t.filters.every((f) => on.includes(f)));
  return hit ? hit.id : null;
}

/** The next search state when a chip is tapped (the caller puts the page back to 1). */
export function applyTab(def: SearchDef, s: SearchState, tabs: StatusTab[], tab: StatusTab): SearchState {
  const owned = new Set(tabs.flatMap((t) => t.filters));
  // Tous clears every filter; a status chip keeps the others
  const kept = tab.filters.length === 0 ? [] : activeFilters(def, s).filter((f) => !owned.has(f));
  return { ...s, filters: [...kept, ...tab.filters] };
}

export function StatusTabs({ def, tabs, label }: { def: SearchDef; tabs: StatusTab[]; label: string }) {
  const a = useAction();
  const sel = selectedTab(tabs, activeFilters(def, a.state));
  return (
    <nav className="o-status-tabs" aria-label={label}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          className="o-status-tabs__chip"
          data-tab={t.id}
          aria-pressed={sel === t.id}
          onClick={() => a.setState({ ...a.state, ...applyTab(def, a.state, tabs, t), page: 1 })}
        >
          <span>{t.label}</span>
          {typeof t.count === 'number' && <bdi dir="ltr" className="o-status-tabs__n">{t.count}</bdi>}
        </button>
      ))}
    </nav>
  );
}
