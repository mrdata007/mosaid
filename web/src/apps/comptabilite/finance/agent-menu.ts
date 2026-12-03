// G3 (UI review 2026-11-30): while the finance agent is OFF for the company, its screens say nothing useful, so the
// menu hides "Lettres" and "Réglages finance". The flag is the existing one: finance_agent.status (available + enabled).
// Exception: the owner keeps "Réglages finance" while it is off, because that screen holds the only switch to turn it on.
import { financeAgentStatus, type OpOutput } from '@erp/contract';
import { useOp } from '../../../api/query';

export const FINANCE_AGENT_ACTIONS = ['lettres-finance', 'reglages-finance'] as const;

type Status = Pick<OpOutput<typeof financeAgentStatus>, 'available' | 'enabled' | 'isOwner'>;

/** The Comptabilité actions to leave out of the menu for this agent status (unknown = off). */
export function hiddenFinanceActions(status: Status | undefined): ReadonlySet<string> {
  if (status?.available && status.enabled) return new Set();
  const ownerCanSwitchOn = Boolean(status?.available && status.isOwner);
  return new Set(ownerCanSwitchOn ? ['lettres-finance'] : FINANCE_AGENT_ACTIONS);
}

const NONE: ReadonlySet<string> = new Set();

/** Only the Comptabilité menu asks (one cheap read, shared with the screens); other apps get an empty set. */
export function useHiddenActions(appId: string): ReadonlySet<string> {
  const status = useOp(financeAgentStatus, {}, { enabled: appId === 'comptabilite', retry: false });
  return appId === 'comptabilite' ? hiddenFinanceActions(status.data) : NONE;
}
