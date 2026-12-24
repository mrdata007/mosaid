// After a write: what the screen says and reads again, sent or kept on the phone.
import type { QueryClient } from '@tanstack/react-query';
import { i18n } from '../i18n';
import { isKept } from './slot';

/** The quantities on screen show the kept work at once; the reads this phone cannot answer keep what they show. */
export async function refreshKept(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ predicate: (q) => q.state.data !== undefined && KEPT_SHOWS.has(String(q.queryKey[0])) });
}
/** The reads that show work not sent yet (answers.ts withKept). */
const KEPT_SHOWS: ReadonlySet<string> = new Set(['stock.on_hand', 'stock_counts.lines', 'stock_counts.get']);

export const keptText = (): string => i18n.t('offline.kept', { ns: 'common' });
export { isKept };
