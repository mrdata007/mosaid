// Messages on their way out. Each one keeps its own number (clientEventId) and its files' numbers, so trying again after a
// dropped connection never makes a second message. Messages of one conversation leave one after the other, in order.
import { FileUploadAnswer, teamChatSend, teamChatThread } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { request } from '../../api/client';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { prepareCaptureFile } from '../capture/logic';

export interface OutFile {
  fileId: string;
  file: File;
}
export interface Outgoing {
  id: string;
  chatId: string;
  body: string;
  files: OutFile[];
  /** null while it is on its way. */
  error: unknown;
}

export function useOutbox() {
  const client = useApiClient();
  const { transport } = useSession();
  const cache = useQueryClient();
  const [items, setItems] = useState<Outgoing[]>([]);
  const lines = useRef(new Map<string, Promise<void>>());
  const uploaded = useRef(new Set<string>());

  const push = useCallback((m: Outgoing) => {
    const deliver = async () => {
      try {
        for (const f of m.files) {
          if (uploaded.current.has(f.fileId)) continue;
          const upload = transport.upload?.bind(transport);
          if (!upload) throw new Error('upload_unsupported');
          const ready = await prepareCaptureFile(f.file);
          await request(() => upload(`/v1/files?id=${f.fileId}&kind=chat`, ready), FileUploadAnswer, false);
          uploaded.current.add(f.fileId);
        }
        await client.callOp(teamChatSend, { chatId: m.chatId, clientEventId: m.id, body: m.body, files: m.files.map((f) => ({ fileId: f.fileId, name: f.file.name.slice(0, 200) || 'photo' })) });
        await cache.invalidateQueries({ queryKey: [teamChatThread.name, m.chatId] });
        setItems((all) => all.filter((x) => x.id !== m.id));
      } catch (error) {
        setItems((all) => all.map((x) => (x.id === m.id ? { ...x, error: error ?? new Error('failed') } : x)));
      }
    };
    lines.current.set(m.chatId, (lines.current.get(m.chatId) ?? Promise.resolve()).then(deliver));
  }, [cache, client, transport]);

  const send = useCallback((chatId: string, body: string, files: OutFile[]) => {
    const m: Outgoing = { id: crypto.randomUUID(), chatId, body, files, error: null };
    setItems((all) => [...all, m]);
    push(m);
  }, [push]);
  const retry = useCallback((m: Outgoing) => {
    setItems((all) => all.map((x) => (x.id === m.id ? { ...x, error: null } : x)));
    push(m);
  }, [push]);
  const discard = useCallback((id: string) => setItems((all) => all.filter((x) => x.id !== id)), []);
  return { items, send, retry, discard };
}
export type Outbox = ReturnType<typeof useOutbox>;
