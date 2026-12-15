// Unified conversation thread types for the floating Mosaid assistant (voice + text + file).
// Session-only in browser memory: never persisted to browser storage or sent to external hosts.
import type { InboxItem, TextChatAgentAnswer, TextChatAgentBody, z } from '@erp/contract';

export type AssistantInboxItem = z.infer<typeof InboxItem>;

export interface AssistantLink {
  label: string;
  to: string;
}

/** Keep the original request in the session thread for retries across panel close/reopen.
 * No action input or receipt becomes legacy chat history. */
export interface AgentTurn {
  id: string;
  kind: 'agent';
  request: z.infer<typeof TextChatAgentBody>;
  answer?: z.infer<typeof TextChatAgentAnswer>;
  error?: string;
}

export type ThreadItem =
  | AgentTurn
  | {
      id: string;
      kind: 'text';
      role: 'user' | 'assistant';
      text: string;
      links?: AssistantLink[];
      isError?: boolean;
    }
  | {
      id: string;
      kind: 'voice';
      /** Explicit end/status sentence, or null for a completed voice turn (rendered via assistant:voice.turnDone). */
      text: string | null;
    }
  | {
      id: string;
      kind: 'file';
      fileName: string;
      /** Set once inbox.upload succeeded. */
      itemId?: string;
      uploading?: boolean;
      errorCode?: 'invalidFile' | 'tooLarge' | 'uploadError';
      /** Latest inbox.get snapshot (polled until settled when document reader is on). */
      item?: AssistantInboxItem;
      /** True when the server's document reader is off (INBOX_READER=off). */
      readerOff?: boolean;
    };

export type FloatingSide = 'end' | 'start';
