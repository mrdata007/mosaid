// A date box holding a text that is not a date ("31/11/2026") has no value to hand over: its caller still holds the one
// from before, and saving stored that one without a word (live test 2026-12-22: a payment dated today, a supplier bill
// with its old date; the date decides the VAT month). So the box marks itself (data-bad-date, views/form/DateInput.tsx)
// and every way to save asks badDateIn first: the record form (FormView), the save buttons of a window (Dialog) and, for
// everything else on a page, the page's own API client (api/query.ts pageClient). A new screen is covered as it is.
// What goes past those three (a direct upload or download) asks by itself, at the press of its button.

/** What a mistyped date holds back: every save of the page (the default), only the form around it, or nothing (a filter). */
export type DateStops = 'page' | 'form' | 'nothing';

/**
 * Is there a mistyped date in `root`? If so the cursor goes to the first one, which says "Date invalide" (also when the
 * save came without leaving the box). `stops` 'page': leaves out the boxes that hold back only their own form.
 */
export function badDateIn(root: ParentNode | null | undefined, stops?: 'page'): boolean {
  const box = root?.querySelector<HTMLElement>(stops ? `[data-bad-date="${stops}"]` : '[data-bad-date]');
  if (!box) return false;
  box.closest('details')?.setAttribute('open', '');
  box.focus();
  box.blur(); // left: the box says so at once
  box.focus();
  return true;
}
