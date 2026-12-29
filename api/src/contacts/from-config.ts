import type { Config } from '../config.js';
import { fakeGoogleClient, realGoogleClient, type GoogleClient } from './google.js';

/** GOOGLE_CONTACTS: null = off on this server. */
export const googleFromConfig = (config: Config): GoogleClient | null =>
  !config.googleContacts ? null : config.googleContacts === 'fake' ? fakeGoogleClient() : realGoogleClient(config.googleContacts);
