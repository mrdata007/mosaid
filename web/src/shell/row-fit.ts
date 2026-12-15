// Measures the app's menu row and keeps it on one line (section-fit.ts): loaded by Navbar AppSections once an app is
// open, out of the first load (bundle budget).
import { fitSections } from './section-fit';

type Widths = { current: { signature: string; values: number[]; fonts?: boolean } | null };

/** The row's fit from the drawn entries (null: nothing to do; 'measure': draw them all once to measure). */
function rowFit(ul: HTMLUListElement | null, more: HTMLLIElement | null, widths: Widths, signature: string, active: number): number[] | 'measure' | null {
  if (!ul || ul.clientWidth === 0) return null; // under 64rem the row is the burger menu
  if (widths.current?.signature !== signature) {
    const items = [...ul.querySelectorAll<HTMLElement>(':scope > li[data-section]')];
    if (items.some((li) => li.hidden)) return 'measure';
    widths.current = { signature, values: items.map((li) => li.getBoundingClientRect().width), fonts: document.fonts?.status === 'loaded' };
  } else {
    // an entry in the row can grow after the first measure (a badge arriving): take the drawn ones afresh
    const values = widths.current.values;
    ul.querySelectorAll<HTMLElement>(':scope > li[data-section]').forEach((li, i) => {
      if (!li.hidden) values[i] = li.getBoundingClientRect().width;
    });
  }
  const gap = parseFloat(getComputedStyle(ul).columnGap) || 0;
  // what else leads the row (Mosaid Finance's Bêta name) is not an entry: its width and gap come off the room
  const lead = [...ul.querySelectorAll<HTMLElement>(':scope > li:not([data-section]):not(.o-navbar__more)')]
    .reduce((sum, li) => sum + li.getBoundingClientRect().width + gap, 0);
  return fitSections(widths.current.values, ul.clientWidth - lead, more?.getBoundingClientRect().width ?? 0, gap, active);
}

/**
 * Fits the row now and again whenever it or an entry changes size, or the web font arrives. `onFit(null)`: draw every
 * entry once to measure them. Returns the stop function.
 */
export function watchRow(ul: HTMLUListElement | null, more: HTMLLIElement | null, widths: Widths, signature: string, active: number, onFit: (kept: number[] | null) => void): () => void {
  const run = () => {
    const next = rowFit(ul, more, widths, signature, active);
    if (next === 'measure') onFit(null);
    else if (next) onFit(next);
  };
  run();
  // widths taken before the web font arrived are too narrow: measure again once it is there
  let live = true;
  void document.fonts?.ready.then(() => {
    if (!live || widths.current?.signature !== signature || widths.current.fonts) return;
    widths.current = null;
    run();
  });
  const row = ul?.parentElement;
  const ro = row && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(run) : null;
  if (row) ro?.observe(row);
  // and each entry: a badge that arrives late widens its entry
  ul?.querySelectorAll(':scope > li[data-section]').forEach((li) => ro?.observe(li));
  return () => {
    live = false;
    ro?.disconnect();
  };
}
