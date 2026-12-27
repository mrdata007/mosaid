// "Anything new?" for an open Messages screen: one small question every few seconds (never while the tab is hidden).
// The list and the open conversation are asked again only when their mark changed.
import { teamChatGet, teamChatList, teamChatState, teamChatThread, teamChatWork } from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useApiClient } from '../../api/query';
import { LIVE_MS } from './logic';

export function useLive(chatId: string | null) {
  const client = useApiClient();
  const cache = useQueryClient();
  const seen = useRef<{ chatId: string | null; list: string; work: string; chat: string | null } | null>(null);
  const q = useQuery({
    queryKey: [teamChatState.name, { chatId }],
    queryFn: ({ signal }) => client.callOp(teamChatState, { chatId }, signal),
    refetchInterval: LIVE_MS,
    // a dropped connection: the next question comes by itself
    retry: false,
  });
  const state = q.data;
  useEffect(() => {
    if (!state) return;
    const before = seen.current;
    seen.current = { chatId, list: state.listMark, work: state.workMark, chat: state.chatMark };
    if (!before) return;
    if (before.list !== state.listMark) {
      void cache.invalidateQueries({ queryKey: [teamChatList.name] });
      void cache.invalidateQueries({ queryKey: [teamChatState.name, { chatId: null }] });
    }
    if (before.work !== state.workMark) {
      void cache.invalidateQueries({ queryKey: [teamChatWork.name] });
      void cache.invalidateQueries({ queryKey: [teamChatState.name, { chatId: null }] });
    }
    if (before.chatId === chatId && before.chat !== state.chatMark) {
      void cache.invalidateQueries({ queryKey: [teamChatThread.name, chatId] });
      void cache.invalidateQueries({ queryKey: [teamChatGet.name, { chatId }] });
    }
  }, [state, chatId, cache]);
  return q;
}
