// Messages (database 1628): colleagues write to each other. The codes come with me.permissions only while the owner has
// Messages on for the company, so the tile, the menu and the bar's counter go together.
import type { AppDef } from '../registry';

export const MESSAGES: AppDef = {
  id: 'messages',
  nameKey: 'messages:app',
  icon: 'documents',
  hue: 'slate',
  needs: [],
  anyOf: ['team_chat.use'],
  menu: [
    { id: 'discussions', labelKey: 'messages:menu.chats', action: 'discussions' },
    { id: 'controle', labelKey: 'messages:menu.monitor', action: 'controle' },
    { id: 'journal', labelKey: 'messages:menu.log', action: 'journal' },
  ],
  loadScreens: () => import('./screens').then((m) => m.SCREENS),
  actions: {
    discussions: { titleKey: 'messages:menu.chats', needs: ['team_chat.use'], views: [] },
    controle: { titleKey: 'messages:menu.monitor', needs: ['team_chat.monitor'], views: [] },
    journal: { titleKey: 'messages:menu.log', needs: ['team_chat.monitor'], views: [] },
  },
};
