// Messages on their way out. Each one keeps its own number (clientEventId) and its files' numbers, so trying again after a
// dropped connection never makes a second message. Messages of one conversation leave one after the other, in order.
// They keep going when the person leaves the screen (outgoing.ts); one that fails while its conversation is not on screen is
// said in a message box, and the bar's counter shows it until it is sent again or dropped.
import { FileUploadAnswer, teamChatSend, teamChatThread } from '@erp/contract';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { useToast } from '../../views/states/states';
import { prepareCaptureFile } from '../capture/logic';
import { outgoing, setOutgoing, useOutgoing, type OutFile, type Outgoing } from './outgoing';

interface Way {
  lines: Map<string, Promise<void>>;
  uploaded: Set<string>;
  /** The conversation on screen, if any. */
  open: string | null;
}
const ways = new WeakMap<QueryClient, Way>();
function wayOf(cache: QueryClient): Way {
  const way = ways.get(cache) ?? { lines: new Map(), uploaded: new Set(), open: null };
  ways.set(cache, way);
  return way;
}

export function useOutbox(open: string | null) {
  const client = useApiClient();
  const { transport } = useSession();
  const cache = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation('messages');
  const items = useOutgoing();
  useEffect(() => {
    const way = wayOf(cache);
    way.open = open;
    return () => { way.open = null; };
  }, [cache, open]);

  const push = useCallback((m: Outgoing) => {
    const way = wayOf(cache);
    // gone from the list: dropped, or the person signed out. It must never leave under the next person's name.
    const wanted = () => outgoing(cache).some((x) => x.id === m.id);
    const deliver = async () => {
      try {
        for (const f of m.files) {
          if (!wanted()) return;
          if (way.uploaded.has(f.fileId)) continue;
          const upload = transport.upload?.bind(transport);
          if (!upload) throw new Error('upload_unsupported');
          const ready = await prepareCaptureFile(f.file);
          if (!wanted()) return;
          await request(() => upload(`/v1/files?id=${f.fileId}&kind=chat`, ready), FileUploadAnswer, false);
          way.uploaded.add(f.fileId);
        }
        if (!wanted()) return;
        await client.callOp(teamChatSend, { chatId: m.chatId, clientEventId: m.id, body: m.body, files: m.files.map((f) => ({ fileId: f.fileId, name: f.file.name.slice(0, 200) || 'photo' })) });
        await cache.invalidateQueries({ queryKey: [teamChatThread.name, m.chatId] });
        setOutgoing(cache, (all) => all.filter((x) => x.id !== m.id));
      } catch (error) {
        if (!wanted()) return;
        setOutgoing(cache, (all) => all.map((x) => (x.id === m.id ? { ...x, error: error ?? new Error('failed') } : x)));
        if (way.open !== m.chatId) toast.warning(t('chat.failedAway'));
      }
    };
    way.lines.set(m.chatId, (way.lines.get(m.chatId) ?? Promise.resolve()).then(deliver));
  }, [cache, client, transport, toast, t]);

  const send = useCallback((chatId: string, body: string, files: OutFile[]) => {
    const m: Outgoing = { id: crypto.randomUUID(), chatId, body, files, error: null };
    setOutgoing(cache, (all) => [...all, m]);
    push(m);
  }, [cache, push]);
  const retry = useCallback((m: Outgoing) => {
    setOutgoing(cache, (all) => all.map((x) => (x.id === m.id ? { ...x, error: null } : x)));
    push(m);
  }, [cache, push]);
  const discard = useCallback((id: string) => setOutgoing(cache, (all) => all.filter((x) => x.id !== id)), [cache]);
  return { items, send, retry, discard };
}
export type Outbox = ReturnType<typeof useOutbox>;
