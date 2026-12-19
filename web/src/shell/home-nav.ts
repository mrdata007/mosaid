// F10: the apps last opened from Home (kept in this browser only), and arrow keys over the tiles (one tab stop).
import { isStringArray, readPref, writePref } from '../lib/prefs';

const RECENT_PREF = 'home.recent';
/** One row on a phone. */
export const RECENT_MAX = 3;

export const readRecent = (): string[] => readPref(RECENT_PREF, [], isStringArray);

export function rememberApp(id: string): void {
  writePref(RECENT_PREF, [id, ...readRecent().filter((x) => x !== id)].slice(0, RECENT_MAX * 2));
}

const tilesOf = (root: Element) => Array.from(root.querySelectorAll<HTMLAnchorElement>('a.o-app'));

/** Leaves exactly one tile in the tab order: `active`, else the one already there, else the first. */
export function rove(root: Element, active?: Element | null): void {
  const tiles = tilesOf(root);
  const current = tiles.find((x) => x === active) ?? tiles.find((x) => x.getAttribute('tabindex') === '0') ?? tiles[0];
  for (const tile of tiles) tile.tabIndex = tile === current ? 0 : -1;
}

/** The tile an arrow / Home / End key goes to from `from`; null when there is none that way. */
export function tileForKey(root: Element, from: Element, key: string): HTMLAnchorElement | null {
  const tiles = tilesOf(root);
  const i = tiles.indexOf(from as HTMLAnchorElement);
  if (i < 0) return null;
  const step = from.closest('[dir]')?.getAttribute('dir') === 'rtl' ? -1 : 1;
  if (key === 'ArrowRight') return tiles[i + step] ?? null;
  if (key === 'ArrowLeft') return tiles[i - step] ?? null;
  if (key === 'Home') return tiles[0] ?? null;
  if (key === 'End') return tiles[tiles.length - 1] ?? null;
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
  // up / down: the nearest row that way (across headings), then the closest column
  const down = key === 'ArrowDown' ? 1 : -1;
  const here = from.getBoundingClientRect();
  let best: { tile: HTMLAnchorElement; dy: number; dx: number } | null = null;
  for (const tile of tiles) {
    const box = tile.getBoundingClientRect();
    const dy = (box.top - here.top) * down;
    const dx = Math.abs(box.left - here.left);
    if (dy > 1 && (!best || dy < best.dy - 1 || (dy <= best.dy + 1 && dx < best.dx))) best = { tile, dy, dx };
  }
  return best?.tile ?? null;
}
