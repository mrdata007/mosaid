// The styled list of a <select> (styles/dropdowns.css, appearance: base-select) is part of the page: the keys
// pressed in it bubble to the window around it, so Escape closed the whole dialog (typed data lost) and Tab was
// caught by its focus trap. While the list is open its keys are the list's own: the browser moves, chooses and
// closes as usual, and no handler of ours sees them. One place, so every dialog, drawer and menu is covered.

function openSelect(target: EventTarget | null): boolean {
  const select = target instanceof Element ? target.closest('select') : null;
  if (!select) return false;
  try {
    return select.matches(':open');
  } catch {
    return false; // a browser without :open has no styled list either: its own list keeps its keys
  }
}

function onKey(e: KeyboardEvent) {
  if (openSelect(e.target)) e.stopImmediatePropagation(); // never preventDefault: the browser closes the list
}

/** Called once per page, before anything else listens to the keyboard. */
export function guardOpenSelectKeys(win: Window = window): () => void {
  win.addEventListener('keydown', onKey, true);
  return () => win.removeEventListener('keydown', onKey, true);
}
