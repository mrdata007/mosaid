// DocReader: turns the pages of an inbox item into an InboxReading (class + printed fields + lines).
// One interface so the reader can change (Claude Opus today: model-reader.ts; a self-hosted model
// later) without touching the worker. The reader gets bytes and a note; it is given no tool and its
// answer can only fill fields (the database checks every field again).
//
// FakeDocReader: no network, no cost. It reads a small JSON "label" when the page itself is one
// (dev / demo / tests write the reading they want as the page), else it answers by the sha256 of
// page 1 from a fixture map, else 'other' with nothing read. Never used in production (config.ts
// refuses INBOX_READER=fake there).
import { InboxReading } from '@erp/contract';

export interface ReaderPage {
  mime: string;
  bytes: Buffer;
  sha256: string;
}

export interface ReaderResult {
  reading: InboxReading;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Cache tokens (none today: the reader sends no cached part). */
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
  costMicroUsd: number;
}

/**
 * A paid reader (0200): the worker checks the pages with `check` (a code = the item is not read, no
 * call), reserves the budget for `model` before the call, and records the tokens after it, also for a
 * failed call. A reader without it (the fake) costs nothing and skips both.
 */
export interface ReaderBilling {
  model: string;
  check(pages: readonly ReaderPage[]): string | null;
}

export interface DocReader {
  readonly billing?: ReaderBilling;
  /**
   * 0214: a paid reader read by the worker when this one fails with a provider error, a timeout, a
   * refusal or an unusable answer (Opus behind Gemini). Its call gets its own budget reservation.
   */
  readonly backup?: DocReader;
  read(pages: readonly ReaderPage[], note: string | null): Promise<ReaderResult>;
}

/** Marker a fake page may carry after its image / PDF signature: `MOSAID-FAKE-READING:` + JSON. */
export const FAKE_MARKER = 'MOSAID-FAKE-READING:';

export class FakeDocReader implements DocReader {
  constructor(private readonly bySha: ReadonlyMap<string, unknown> = new Map()) {}

  async read(pages: readonly ReaderPage[]): Promise<ReaderResult> {
    const first = pages[0];
    let raw: unknown = first ? this.bySha.get(first.sha256) : undefined;
    if (raw === undefined && first) {
      const text = first.bytes.toString('latin1');
      const at = text.indexOf(FAKE_MARKER);
      if (at >= 0) {
        const end = text.indexOf('\n', at);
        const json = text.slice(at + FAKE_MARKER.length, end < 0 ? undefined : end);
        try {
          raw = JSON.parse(Buffer.from(json, 'latin1').toString('utf8'));
        } catch {
          raw = { class: 'unreadable' };
        }
      }
    }
    const parsed = InboxReading.safeParse(raw ?? { class: 'other' });
    return {
      reading: parsed.success ? parsed.data : { class: 'unreadable', fields: {}, confidence: {}, lines: [] },
      model: 'fake-reader',
      inputTokens: 0,
      outputTokens: 0,
      costMicroUsd: 0,
    };
  }
}
