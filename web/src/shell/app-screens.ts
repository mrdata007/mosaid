import { ApiFailure } from '../api/errors';
import type { AppDef, AppScreens } from '../apps/registry';
import { preloadArabic, withArabic } from '../i18n';
import { SCREEN_FILE } from '../lib/recovery';

// One load per app for the whole session (the chunk is fetched once; a failed load is retried next time).
const screensCache = new WeakMap<() => Promise<AppScreens>, Promise<AppScreens>>();
const resolvedScreens = new WeakMap<() => Promise<AppScreens>, AppScreens>();
const RETRY_MS = 500;
const empty: AppScreens = {};
const emptyScreens = Promise.resolve(empty);

export function loadedScreens(app: AppDef, actionId: string): AppScreens | undefined {
  const load = app.screenLoaders?.[actionId] ?? app.loadScreens;
  return load ? resolvedScreens.get(load) : empty;
}
export function screensOf(app: AppDef, actionId: string): Promise<AppScreens> {
  const load = app.screenLoaders?.[actionId] ?? app.loadScreens;
  if (!load) return emptyScreens;
  let p = screensCache.get(load);
  if (!p) {
    preloadArabic(app.screenLoaders?.[actionId] ? `${app.id}/${actionId}` : app.id);
    p = withArabic(load()).then((screens) => {
      resolvedScreens.set(load, screens);
      return screens;
    }).catch(() => {
      // kept a moment: React reads the failed promise again, and a new one each time would load for ever
      setTimeout(() => screensCache.delete(load), RETRY_MS);
      throw new ApiFailure(0, 'network', undefined, SCREEN_FILE);
    });
    screensCache.set(load, p);
  }
  return p;
}

/** Starts loading an app's screens before it is opened (pointer over / focus on its home tile); errors are left to the real open. */
export function prefetchApp(app: AppDef, actionId: string): void {
  screensOf(app, actionId).catch(() => {
    const load = app.screenLoaders?.[actionId] ?? app.loadScreens;
    if (load) screensCache.delete(load);
  });
}
