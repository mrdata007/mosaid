// The upload of one inbox item (slice S1): each chosen page is sent as raw bytes (POST /v1/files?id=<uuid>&kind=inbox,
// photo or PDF, 5 MB), then inbox.upload { clientEventId, fileIds, note } makes ONE item of all the pages.
//  - Each page keeps its file id until the item is made: "Réessayer" sends the same id with the same bytes, which the
//    server answers 200 without storing or counting it twice.
//  - The dialog makes ONE clientEventId when it opens (UploadEvent) and keeps it across retries, by the money rule of
//    comptabilite/money.tsx: kept after a failure whose outcome is unknown (network, bad answer, invalid_event: the
//    same id goes again and the server answers the first item), renewed only after a refusal certain to have written
//    nothing (logic.ts NOTHING_WRITTEN), so a changed page list is not refused as invalid_event.
// Nothing of the files' content is kept here: ids only, in memory, never in the browser's storage.
import { FileUploadAnswer, inboxUpload } from '@erp/contract';
// The bin (inbox.bin / inbox.restore) follows the same rule: BinEvent below.
import type { ApiClient } from '../../api/client';
import { request } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import type { Transport } from '../../api/transport';
import { fileProblem, inboxCode, NOTHING_WRITTEN, UNSUPPORTED, type InboxCode } from './logic';

/** One upload dialog = one event id (see the header). */
export class UploadEvent {
  private id: string;
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {
    this.id = make();
  }
  get current(): string {
    return this.id;
  }
  afterFailure(code: InboxCode): void {
    if (NOTHING_WRITTEN.includes(code)) this.id = this.make();
  }
}

/**
 * One bin dialog = one event id; one "Restaurer" flow (a row, until it works) = one event id. Same rule as the upload:
 * kept after a failure whose outcome is unknown, renewed after a refusal certain to have written nothing.
 */
export class BinEvent extends UploadEvent {}

export interface ChosenPage {
  key: string;
  file: File;
}

/** The same file (name, size, date) = the same pending page. */
export function pageKey(f: { name: string; size: number; lastModified: number }): string {
  return `${f.name}|${f.size}|${f.lastModified}`;
}

const pendingFiles = new Map<string, string>();

/** The pending file id of one chosen page, made on first use and kept until its item is made. */
export function pendingFileId(key: string): string {
  let id = pendingFiles.get(key);
  if (!id) pendingFiles.set(key, (id = crypto.randomUUID()));
  return id;
}

/** For tests: forget every pending id. */
export function resetPending(): void {
  pendingFiles.clear();
}

/** One page refused (before the item): its key and why. */
export class PagesFailed extends Error {
  constructor(readonly failed: ReadonlyMap<string, InboxCode>) {
    super('pages_failed');
    this.name = 'PagesFailed';
  }
}

export type PageState = { state: 'sending' } | { state: 'sent' } | { state: 'failed'; code: InboxCode };

/**
 * Sends the pages in their order, then makes the item. A page that fails stops nothing of the others but the item
 * is made only when all are sent (PagesFailed lists them). Returns the new item id.
 */
export async function sendItem(
  transport: Transport,
  client: ApiClient,
  pages: readonly ChosenPage[],
  note: string,
  event: UploadEvent,
  onPage: (key: string, s: PageState) => void = () => undefined,
): Promise<string> {
  const upload = transport.upload?.bind(transport);
  if (!upload) throw new Error(UNSUPPORTED);
  const failed = new Map<string, InboxCode>();
  const fileIds: string[] = [];
  for (const p of pages) {
    onPage(p.key, { state: 'sending' });
    try {
      // refused here before any byte leaves (the server would answer the same)
      const problem = fileProblem(p.file);
      if (problem) throw new ApiFailure(problem === 'too_large' ? 413 : 400, problem);
      const fileId = pendingFileId(p.key);
      await request(() => upload(`/v1/files?id=${fileId}&kind=inbox`, p.file), FileUploadAnswer, false);
      fileIds.push(fileId);
      onPage(p.key, { state: 'sent' });
    } catch (e) {
      const code = inboxCode(e);
      failed.set(p.key, code);
      onPage(p.key, { state: 'failed', code });
    }
  }
  if (failed.size > 0) throw new PagesFailed(failed);
  const trimmed = note.trim();
  try {
    const out = await client.callOp(inboxUpload, { clientEventId: event.current, fileIds, note: trimmed === '' ? null : trimmed });
    for (const p of pages) pendingFiles.delete(p.key);
    return out.id;
  } catch (e) {
    event.afterFailure(inboxCode(e));
    throw e;
  }
}
