// Text direction: right-to-left when the URL asks for it (?rtl=1), for the RTL checks before Arabic lands.
export type Dir = 'ltr' | 'rtl';

export function directionFromSearch(search: string): Dir {
  return new URLSearchParams(search).get('rtl') === '1' ? 'rtl' : 'ltr';
}

export function applyDirection(doc: Document, search: string): Dir {
  const dir = directionFromSearch(search);
  doc.documentElement.dir = dir;
  return dir;
}
