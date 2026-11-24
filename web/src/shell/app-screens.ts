import type { AppDef, AppScreens } from '../apps/registry';

// One load per app for the whole session (the chunk is fetched once; a failed load is retried next time).
const screensCache = new WeakMap<() => Promise<AppScreens>, Promise<AppScreens>>();
const resolvedScreens = new WeakMap<() => Promise<AppScreens>, AppScreens>();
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
    p = load().then((screens) => {
      resolvedScreens.set(load, screens);
      return screens;
    }).catch((e: unknown) => {
      screensCache.delete(load);
      throw e;
    });
    screensCache.set(load, p);
  }
  return p;
}

/** Starts loading an app's screens before it is opened (pointer over / focus on its home tile); errors are left to the real open. */
export function prefetchApp(app: AppDef, actionId: string): void {
  screensOf(app, actionId).catch(() => undefined);
}
