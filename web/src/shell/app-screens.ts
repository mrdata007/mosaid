import type { AppDef, AppScreens } from '../apps/registry';

// One load per app for the whole session (the chunk is fetched once; a failed load is retried next time).
const screensCache = new WeakMap<() => Promise<AppScreens>, Promise<AppScreens>>();
const resolvedScreens = new WeakMap<() => Promise<AppScreens>, AppScreens>();
const empty: AppScreens = {};
const emptyScreens = Promise.resolve(empty);

function loaderFor(app: AppDef, actionId: string, full: boolean): (() => Promise<AppScreens>) | undefined {
  return full ? (app.loadScreens ?? app.screenLoaders?.[actionId]) : (app.screenLoaders?.[actionId] ?? app.loadScreens);
}

export function loadedScreens(app: AppDef, actionId: string, full = false): AppScreens | undefined {
  const load = loaderFor(app, actionId, full);
  return load ? resolvedScreens.get(load) : empty;
}
export function screensOf(app: AppDef, actionId: string, full = false): Promise<AppScreens> {
  const load = loaderFor(app, actionId, full);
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
