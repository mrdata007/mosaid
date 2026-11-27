import { expect, it } from 'vitest';
import { lists } from '../../../../../api/src/export/lists/index';
import type { AppScreens } from '../../../apps/registry';

const screens = import.meta.glob<{ SCREENS: AppScreens }>('../../../apps/*/screens.ts');

it('can export every live displayed column of the registered paged lists', async () => {
  const missing: string[] = [];
  for (const load of Object.values(screens)) {
    const { SCREENS } = await load();
    for (const action of Object.values(SCREENS ?? {})) {
      const def = action.list;
      if (!def || def.source) continue;
      const ids = new Set(lists.get(def.op.name)?.map((c) => c.id));
      for (const c of def.columns)
        if (!c.stub && !ids.has(c.id)) missing.push(def.op.name + ' ' + def.key + ' ' + c.id);
    }
  }
  expect(missing).toEqual([]);
});
