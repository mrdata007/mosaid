import { useQuery } from '@tanstack/react-query';
import { useSession } from '../auth/session';
import { usePermissions } from '../shell/context';
import { fetchGuideStatus } from './eligibility';
import { guideStatusKey, readGuideStatus } from './status';

export function useGuideStatus({ enabled = true, observation = 'observe' }: { enabled?: boolean; observation?: 'observe' | 'probe' } = {}) {
  const { identity, sessionProof, transport, refresh } = useSession();
  const permissions = usePermissions();
  const queryKey = guideStatusKey(identity, permissions, observation);
  const query = useQuery({
    queryKey,
    enabled: enabled && identity !== null,
    queryFn: ({ signal }) => observation === 'observe'
      ? readGuideStatus(transport, identity!, sessionProof, () => !signal.aborted)
      : fetchGuideStatus(transport, sessionProof),
  });
  return { query, queryKey, identity, sessionProof, transport, refresh };
}
