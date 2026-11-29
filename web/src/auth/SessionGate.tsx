// Shows the login screen the session needs, or the app once signed in (with the step-up dialog on top).
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { Transport } from '../api/transport';
import { SessionGateCore } from './SessionGateCore';

export function SessionGate({ transport, queryClient, children }: { transport: Transport; queryClient: QueryClient; children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionGateCore transport={transport} queryClient={queryClient}>
        {children}
      </SessionGateCore>
    </QueryClientProvider>
  );
}
