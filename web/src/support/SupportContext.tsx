import type { SupportContact } from '@erp/contract';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Transport } from '../api/transport';
import { DEFAULT_SUPPORT_CONTACT, parseSupportContact } from './contact';

const SupportContext = createContext<SupportContact>(DEFAULT_SUPPORT_CONTACT);

export function SupportProvider({ transport, children }: { transport: Transport; children: ReactNode }) {
  const [contact, setContact] = useState<SupportContact>(DEFAULT_SUPPORT_CONTACT);

  useEffect(() => {
    let active = true;
    transport.get('/v1/public/support').then(
      (res) => {
        if (!active || res.status !== 200) return;
        const contact = parseSupportContact(res.body);
        if (contact) setContact(contact);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [transport]);

  return <SupportContext.Provider value={contact}>{children}</SupportContext.Provider>;
}

export function useSupportContact(): SupportContact {
  return useContext(SupportContext);
}
