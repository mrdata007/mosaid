// Capture screens chunk: loaded lazily only when the user opens Capture.
// Catalogues first (i18n/index.ts): full FR/AR text loads alongside the screens.
import '../../i18n/ns/capture';
import '../../i18n/ns/views';
import './capture.css';
import type { AppScreens } from '../registry';
import { ReviewPage } from './ReviewPage';
import { UploadPage } from './UploadPage';

export const SCREENS: AppScreens = {
  capturer: { page: UploadPage },
  'a-valider': { page: ReviewPage },
};
