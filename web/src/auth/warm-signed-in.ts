import { mePermissions, planStatus } from '@erp/contract';
import type { QueryClient } from '@tanstack/react-query';
import { getAppQueryClient } from '../api/app-query';
import { warmOp } from '../api/query';
import type { Transport } from '../api/transport';

export function warmSignedIn(queryClient: QueryClient | undefined, transport: Transport): void {
  const qc = queryClient ?? getAppQueryClient();
  void import('../App').catch(() => undefined);
  warmOp(qc, transport, planStatus, {});
  warmOp(qc, transport, mePermissions, {});
}
