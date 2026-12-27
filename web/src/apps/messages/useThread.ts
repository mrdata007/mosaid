// The pages of one conversation, newest first. When something changed, the pages on screen are asked again together, so a
// deleted message disappears from an old page too.
import { teamChatMonitorThread, teamChatThread } from '@erp/contract';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { PAGE_SIZE } from './logic';

type Op = typeof teamChatThread | typeof teamChatMonitorThread;

export function useThread(op: Op, chatId: string) {
  const client = useApiClient();
  const watched = op.name === teamChatMonitorThread.name;
  const q = useInfiniteQuery<Awaited<ReturnType<typeof client.callOp<typeof teamChatThread>>>, ApiFailure, { pages: { items: import('@erp/contract').TeamChatMessageValue[]; hasMore: boolean }[] }, readonly string[], string | null>({
    queryKey: [op.name, chatId],
    queryFn: ({ pageParam, signal }) => client.callOp(op, { chatId, before: pageParam, limit: PAGE_SIZE }, signal),
    initialPageParam: null,
    getNextPageParam: (last) => (last.hasMore ? last.items.at(-1)?.seq ?? null : null),
    // a look by a monitor is written in the log: never asked again by itself
    ...(watched ? { refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false, gcTime: 0 } : {}),
  });
  return { ...q, items: q.data?.pages.flatMap((p) => p.items) ?? [] };
}
