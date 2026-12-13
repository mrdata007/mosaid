import { useOptionalSession } from '../../auth/session';
import { usePlan } from '../../plan/context';
import { usePermissions } from '../../shell/context';

export function useBridgeRights() {
  const perms = usePermissions();
  const plan = usePlan();
  const tier = plan?.tier;
  // The signed-in owner flag comes from plan.status: the session answer only carries isOwner on the signed-out screen
  // (found by the 2026-12-11 function test: the owner-only « pont » buttons never showed for a signed-in owner).
  const sessionOwner = useOptionalSession()?.isOwner;
  const isOwner = (plan?.isOwner ?? sessionOwner) === true;
  const owner = isOwner && perms.has('costs.view') && perms.has('calc.price');
  return { perms, owner, pro: tier === 'pro' || tier === 'marches', marches: tier === 'marches' };
}

export function useCalcTenderPricing() {
  const r = useBridgeRights();
  return r.owner && r.marches && r.perms.has('tenders.manage');
}
