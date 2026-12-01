// G1 (UI review 2026-11-30): a report table whose every column is money (e.g. Balance âgée: nine amounts per
// partner) cannot hide a column (lead decision "money is never truncated") and must not scroll sideways. It is drawn
// as a table while it fits its box, else as one card per row (CSS on [data-stacked]); the width the table needed is
// remembered, so it comes back as soon as the box is wide enough again.
import { useLayoutEffect, useState, type RefObject } from 'react';

/** Stacked when the table needs more than the box gives; back to a table once the box is at least `need` wide. */
export function nextStacked(state: { stacked: boolean; need: number }, box: number, tableNeed: number | null): { stacked: boolean; need: number } {
  if (box <= 0) return state;
  if (state.stacked) return box >= state.need ? { stacked: false, need: state.need } : state;
  if (tableNeed !== null && tableNeed > box + 1) return { stacked: true, need: tableNeed };
  return state;
}

/**
 * `box` holds the table. Returns whether to stack it and whether it was measured (false in a test without a
 * layout, or before the first measure).
 */
export function useStackWhenNarrow(box: RefObject<HTMLElement | null>, key: unknown): { stacked: boolean; measured: boolean } {
  const [state, setState] = useState({ stacked: false, need: 0, measured: false });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth;
      if (width <= 0) return;
      setState((s) => {
        const table = el.querySelector('table');
        // in the stacked form the table no longer says what it needs: the remembered width decides
        const need = !s.stacked && table ? table.scrollWidth : null;
        const next = nextStacked(s, width, need);
        return next.stacked === s.stacked && next.need === s.need && s.measured ? s : { ...next, measured: true };
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // measured again after going back to a table (the rows may have changed while stacked)
  }, [box, key, state.stacked]);
  return { stacked: state.stacked, measured: state.measured };
}
