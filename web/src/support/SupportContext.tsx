import { SupportContactAnswer, type SupportContact } from '@erp/contract';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Transport } from '../api/transport';
import { DEFAULT_SUPPORT_CONTACT } from './contact';

const SupportContext = createContext<SupportContact>(DEFAULT_SUPPORT_CONTACT);

export function SupportProvider({ transport, children }: { transport: Transport; children: ReactNode }) {
  const [contact, setContact] = useState<SupportContact>(DEFAULT_SUPPORT_CONTACT);

  useEffect(() => {
    let active = true;
    transport.get('/v1/public/support').then(
      (res) => {
        if (!active || res.status !== 200) return;
        const parsed = SupportContactAnswer.safeParse(res.body);
        if (!parsed.success) return;
        setContact({
          email: parsed.data.email.trim() || DEFAULT_SUPPORT_CONTACT.email,
          phone: parsed.data.phone?.trim() || null,
          whatsapp: parsed.data.whatsapp?.trim() || null,
          hours: parsed.data.hours?.trim() || null,
        });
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
