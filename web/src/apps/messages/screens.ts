// Messages screens chunk. Catalogues first (i18n/index.ts): the full text loads alongside the screens.
import '../../i18n/ns/messages';
import '../../i18n/ns/views';
import './messages.css';
import type { AppScreens } from '../registry';
import { MessagesPage } from './MessagesPage';
import { MonitorLogPage, MonitorPage } from './Monitor';

export const SCREENS: AppScreens = {
  discussions: { page: MessagesPage },
  controle: { page: MonitorPage },
  journal: { page: MonitorLogPage },
};
