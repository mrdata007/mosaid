// Function test 2026-12-11: the owner-only « pont » buttons (affecter le budget, créer les lots, préparer les achats / fabrications,
// reporter les coûts, calculer ce bordereau) never showed for a signed-in owner: the session answer carries isOwner only on the
// signed-out screen, so the hook read undefined. The owner flag now comes from plan.status.
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PlanContext, type PlanStatus } from '../../../plan/context';
import { useBridgeRights } from '../bridge-rights';

let granted = new Set<string>();
vi.mock('../../../shell/context', () => ({ usePermissions: () => granted }));

const plan = (over: Partial<PlanStatus>): PlanStatus => ({ state: 'active', access: 'full', daysLeft: null, trialEndsOn: null, isOwner: true, tier: 'marches', ...over }) as PlanStatus;

function wrap(p: PlanStatus | null, perms: string[]) {
  granted = new Set(perms);
  return ({ children }: { children: ReactNode }) => <PlanContext.Provider value={p}>{children}</PlanContext.Provider>;
}

describe('useBridgeRights', () => {
  it('a signed-in owner (plan.status isOwner) with costs.view and calc.price is the owner', () => {
    const { result } = renderHook(() => useBridgeRights(), { wrapper: wrap(plan({}), ['costs.view', 'calc.price']) });
    expect(result.current.owner).toBe(true);
    expect(result.current.marches).toBe(true);
  });
  it('not the owner without the plan flag, nor without the rights', () => {
    expect(renderHook(() => useBridgeRights(), { wrapper: wrap(plan({ isOwner: false }), ['costs.view', 'calc.price']) }).result.current.owner).toBe(false);
    expect(renderHook(() => useBridgeRights(), { wrapper: wrap(plan({}), ['costs.view']) }).result.current.owner).toBe(false);
  });
});
