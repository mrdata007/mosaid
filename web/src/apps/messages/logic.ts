// Pure helpers of Messages: names, times, what a line of the list says, links inside a text.
import { moroccoDay, moroccoFormat, type TeamChatMessageValue, type TeamChatPersonValue } from '@erp/contract';
import { apiBase } from '../../api/transport';

const clock = moroccoFormat('fr-MA', { hour: '2-digit', minute: '2-digit', hour12: false });
const shortDay = moroccoFormat('fr-MA', { day: '2-digit', month: '2-digit' });
const fullDay = moroccoFormat('fr-MA', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** An open Messages screen asks "anything new?" this often; the bar's counter less often. */
export const LIVE_MS = 3_000;
export const BADGE_MS = 20_000;
export const PAGE_SIZE = 30;
/** One's own message can be deleted this long (the database decides; the button only follows). */
export const DELETE_MS = 24 * 3600_000;

export const timeOf = (iso: string): string => clock(new Date(iso));

/** In the lists (DESIGN.md, Dates): the time today, « 25/12 » this year, the full date for another year. */
export function listTime(iso: string, now: Date): string {
  const at = new Date(iso);
  const day = moroccoDay(at);
  if (day === moroccoDay(now)) return clock(at);
  return day.slice(0, 4) === moroccoDay(now).slice(0, 4) ? shortDay(at) : fullDay(at);
}

export const fileUrl = (fileId: string): string => `${apiBase()}/v1/files/${encodeURIComponent(fileId)}`;

export const peopleNames = (people: readonly TeamChatPersonValue[]): string => people.map((p) => p.displayName).join(', ');

/** What one thread item is drawn next to: a new day, or the same author a few minutes later (name not repeated). */
export function follows(previous: TeamChatMessageValue | undefined, m: TeamChatMessageValue): { newDay: boolean; sameAuthor: boolean } {
  if (!previous) return { newDay: true, sameAuthor: false };
  const newDay = moroccoDay(new Date(previous.at)) !== moroccoDay(new Date(m.at));
  const close = new Date(m.at).getTime() - new Date(previous.at).getTime() < 5 * 60_000;
  return { newDay, sameAuthor: !newDay && close && previous.authorId === m.authorId };
}

/** A text cut into plain pieces and web addresses. Only http(s) becomes a link; closing punctuation stays outside. */
export function textParts(body: string): { text: string; href?: string }[] {
  const parts: { text: string; href?: string }[] = [];
  let last = 0;
  for (const m of body.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const raw = m[0].replace(/[.,;:!?)\]»،؛؟]+$/u, '');
    if (!URL.canParse(raw)) continue;
    if (m.index > last) parts.push({ text: body.slice(last, m.index) });
    parts.push({ text: raw, href: raw });
    last = m.index + raw.length;
  }
  if (last < body.length) parts.push({ text: body.slice(last) });
  return parts;
}
