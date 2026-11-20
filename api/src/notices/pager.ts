// Turning the pages of the portal's notice list (Ali, 2026-11-20: "the bot can turn list pages like a
// person clicking 'next', 10 s apart. Nothing else."). The portal (PRADO) has no page link: "next page"
// and "50 per page" send its list form back. This module reads that form from a list page and builds the
// two bodies a browser would send for those two clicks, and nothing else: no search criteria filled in,
// no other button, no login. The fetcher only sends a body whose target is one of the two below.
import { decodeEntities } from './parse.js';

/** The two clicks allowed: "next page" (top pager) and the "results per page" list (top). */
const NEXT = 'ctl0$CONTENU_PAGE$resultSearch$PagerTop$ctl2';
const PAGE_SIZE = 'ctl0$CONTENU_PAGE$resultSearch$listePageSizeTop';
export const PAGE_SIZES = ['10', '20', '50'] as const;

export interface PagerForm {
  /** The form's action, a path on the portal. */
  action: string;
  /** Every field a browser sends with the form (hidden, text, textarea, selected option), in page order. */
  fields: [string, string][];
  /** The page shown and the number of pages, as the list says. */
  page: number | null;
  pages: number | null;
}

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? '') : null;
};

/** The list form of a list page, or null when the page has none we recognise. */
export function readPagerForm(html: string): PagerForm | null {
  const visible = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const fm = /<form\b[^>]*>/i.exec(visible);
  if (!fm) return null;
  const action = attr(fm[0], 'action');
  if (!action || !action.startsWith('/index.php?')) return null;
  const body = visible.slice(fm.index, visible.search(/<\/form\s*>/i) > fm.index ? visible.search(/<\/form\s*>/i) : undefined);
  if (!body.includes('resultSearch_PagerTop')) return null;
  const found: { at: number; field: [string, string] }[] = [];
  for (const m of body.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0];
    const name = attr(tag, 'name');
    if (!name) continue;
    const type = (attr(tag, 'type') ?? 'text').toLowerCase();
    // Buttons are only sent when clicked; none is clicked here. Check boxes / radios: only when checked.
    if (['submit', 'image', 'button', 'reset', 'file'].includes(type)) continue;
    if ((type === 'checkbox' || type === 'radio') && !/\bchecked\b/i.test(tag)) continue;
    found.push({ at: m.index!, field: [name, attr(tag, 'value') ?? (type === 'checkbox' || type === 'radio' ? 'on' : '')] });
  }
  for (const m of body.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea\s*>/gi)) {
    const name = attr(`<t ${m[1]}>`, 'name');
    if (name) found.push({ at: m.index!, field: [name, decodeEntities(m[2]!)] });
  }
  for (const m of body.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select\s*>/gi)) {
    const name = attr(`<s ${m[1]}>`, 'name');
    if (!name) continue;
    const opts = [...m[2]!.matchAll(/<option\b([^>]*)>([^<]*)/gi)];
    const sel = opts.find((o) => /\bselected\b/i.test(o[1]!)) ?? opts[0];
    if (sel) found.push({ at: m.index!, field: [name, attr(`<o ${sel[1]}>`, 'value') ?? sel[2]!.trim()] });
  }
  const fields = found.sort((a, b) => a.at - b.at).map((f) => f.field);
  if (!fields.some(([n]) => n === 'PRADO_PAGESTATE')) return null;
  const num = (id: string) => {
    const v = new RegExp(`id="ctl0_CONTENU_PAGE_resultSearch_${id}"[^>]*>\\s*([0-9]{1,7})\\s*<`).exec(html)?.[1];
    return v ? Number(v) : null;
  };
  const page = Number(fields.find(([n]) => n === 'ctl0$CONTENU_PAGE$resultSearch$numPageTop')?.[1] ?? NaN);
  return { action, fields, page: Number.isFinite(page) ? page : null, pages: num('nombrePageTop') };
}

function encode(fields: [string, string][]): string {
  return fields.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
}

/** The body of a click on `target`, every other field as the page gave it (as a browser would). */
function click(form: PagerForm, target: string, set: Record<string, string> = {}): string {
  const fields = form.fields
    .filter(([n]) => n !== 'PRADO_POSTBACK_TARGET' && n !== 'PRADO_POSTBACK_PARAMETER')
    .map(([n, v]): [string, string] => [n, set[n] ?? v]);
  for (const [n, v] of Object.entries(set)) if (!fields.some(([k]) => k === n)) fields.push([n, v]);
  fields.push(['PRADO_POSTBACK_TARGET', target], ['PRADO_POSTBACK_PARAMETER', '']);
  return encode(fields);
}

/** "Next page". */
export function nextPageBody(form: PagerForm): string {
  return click(form, NEXT);
}

/** "N results per page" (10, 20 or 50). */
export function pageSizeBody(form: PagerForm, size: (typeof PAGE_SIZES)[number]): string {
  return click(form, PAGE_SIZE, {
    [PAGE_SIZE]: size,
    'ctl0$CONTENU_PAGE$resultSearch$listePageSizeBottom': size,
  });
}

/** The fetcher's last check: the body clicks one of the two allowed targets, and nothing else. */
export function isPagerClick(body: string): boolean {
  const params = new URLSearchParams(body);
  const targets = params.getAll('PRADO_POSTBACK_TARGET');
  if (targets.length !== 1) return false;
  if (targets[0] === NEXT) return true;
  if (targets[0] !== PAGE_SIZE) return false;
  return (PAGE_SIZES as readonly string[]).includes(params.get(PAGE_SIZE) ?? '');
}
