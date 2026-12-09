// One module switch change, the same on the company page and in the matrix:
//   click -> written reason (ReasonDialog, prefilled) -> the switch moves at once (optimistic) -> the write is sent
//   (turning a module OFF: the server asks the PIN, the PIN dialog opens and the SAME write is sent again) ->
//   on any failure the switch goes back and a toast says why. Nothing is shown as saved until the server said so.
import { useRef, useState, type ReactNode } from 'react';
import { useToast } from '../../views/states/states';
import { ReasonDialog } from '../ReasonDialog';
import { useAdminSession } from '../session';
import { PinCancelled, pinFailureText, usePinGate } from '../security/PinGate';
import { codeOf, staffWrite } from '../security/staffClient';
import { useT } from '../security/t';

export const MODULE_KEYS = ['btp', 'marches', 'ubl', 'paie', 'depots'] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];
export type Modules = Record<ModuleKey, boolean>;

interface Asking {
  company: { id: string; name?: string };
  module: ModuleKey;
  enabled: boolean;
  /** Sets the switch on the screen (the optimistic move, and its rollback). */
  set: (enabled: boolean) => void;
}

export function useModuleChange(): {
  request: (company: { id: string; name?: string }, module: ModuleKey, enabled: boolean, set: (enabled: boolean) => void) => void;
  dialog: ReactNode;
  /** company id + module currently being written. */
  isPending: (companyId: string, module: ModuleKey) => boolean;
} {
  const t = useT();
  const toast = useToast();
  const { withPin } = usePinGate();
  const session = useAdminSession();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const busy = useRef(new Set<string>());
  const keyOf = (c: string, m: ModuleKey) => `${c}:${m}`;

  const name = (m: ModuleKey) => t(`flags.modules.${m}.name`);

  async function confirm(a: Asking, reason: string) {
    const k = keyOf(a.company.id, a.module);
    if (busy.current.has(k)) return;
    busy.current.add(k);
    setPending(new Set(busy.current));
    setAsking(null);
    a.set(a.enabled);
    try {
      await withPin(() => staffWrite(`/companies/${encodeURIComponent(a.company.id)}/modules`, { module: a.module, enabled: a.enabled }, reason));
      toast.success(t(a.enabled ? 'flags.changedOn' : 'flags.changedOff', { name: name(a.module) }));
    } catch (e) {
      a.set(!a.enabled);
      const code = codeOf(e);
      if (e instanceof PinCancelled) toast.warning(t('flags.pinCancelled'));
      else if (code === 'no_session') {
        toast.warning(t('pin.sessionEnded'));
        void session.refresh();
      } else if (code === 'forbidden_role') toast.warning(t('flags.forbidden'));
      else if (code === 'pin_locked' || code === 'bad_pin') toast.warning(pinFailureText(t, e));
      else toast.warning(t('flags.failed'));
    } finally {
      busy.current.delete(k);
      setPending(new Set(busy.current));
    }
  }

  const dialog = asking && (
    <ReasonDialog
      title={t(asking.enabled ? 'flags.turnOnTitle' : 'flags.turnOffTitle', { name: name(asking.module) })}
      confirmLabel={t(asking.enabled ? 'flags.confirmOn' : 'flags.confirmOff')}
      initialReason={t(asking.enabled ? 'flags.reasonOn' : 'flags.reasonOff', { name: name(asking.module) })}
      onClose={() => setAsking(null)}
      onConfirm={(reason) => void confirm(asking, reason)}
    >
      {!asking.enabled && <p className="mo-pin-dialog__intro">{t('flags.turnOffWarn')}</p>}
    </ReasonDialog>
  );

  return {
    request: (company, module, enabled, set) => setAsking({ company, module, enabled, set }),
    dialog,
    isPending: (c, m) => pending.has(keyOf(c, m)),
  };
}
