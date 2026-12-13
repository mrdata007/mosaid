import type { OpDef } from '@erp/contract';
import type { ListViewDef } from '../../views/list/types';

// Use the list's banner slot so the styles stay local even without an invitation or a navigation rail.
export function settingsList<T extends OpDef>(list: ListViewDef<T>): ListViewDef<T> {
  const Banner = list.banner;
  return {
    ...list,
    phoneCards: true,
    banner: () => <div className="mo-settings-list-banner">{Banner && <Banner />}</div>,
  };
}
