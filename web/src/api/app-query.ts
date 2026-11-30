import type { QueryClient } from '@tanstack/react-query';
import { createQueryClient } from './query';

let appClient: QueryClient | null = null;

export function getAppQueryClient(): QueryClient {
  return (appClient ??= createQueryClient());
}

export function clearAppQueryClient(): void {
  appClient?.clear();
}

export function invalidateAppPlan(): void {
  void appClient?.invalidateQueries({ queryKey: ['plan.status'] });
}
