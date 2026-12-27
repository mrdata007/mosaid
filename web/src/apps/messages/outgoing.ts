// Where the messages on their way out are kept: with the person's cached data, not with the screen. They outlive a change of
// screen, and go when the cached data go (sign-out, another person, another company).
import { skipToken, useQuery, type QueryClient } from '@tanstack/react-query';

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

const KEY = ['team_chat.outgoing'];
const NONE: Outgoing[] = [];

export const outgoing = (cache: QueryClient) => cache.getQueryData<Outgoing[]>(KEY) ?? NONE;

export function setOutgoing(cache: QueryClient, change: (all: Outgoing[]) => Outgoing[]) {
  cache.setQueryDefaults(KEY, { gcTime: Infinity });
  cache.setQueryData<Outgoing[]>(KEY, (all) => change(all ?? NONE));
}

export function useOutgoing(): Outgoing[] {
  return useQuery<Outgoing[]>({ queryKey: KEY, queryFn: skipToken, gcTime: Infinity, structuralSharing: false }).data ?? NONE;
}
