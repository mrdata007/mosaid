import type { AppDef, AppScreens } from '../apps/registry';

// One load per app for the whole session (the chunk is fetched once; a failed load is retried next time).
const screensCache = new Map<string, Promise<AppScreens>>();
export function screensOf(app: AppDef): Promise<AppScreens> {
  let p = screensCache.get(app.id);
  if (!p) {
    p = (app.loadScreens?.() ?? Promise.resolve({})).catch((e: unknown) => {
      screensCache.delete(app.id);
      throw e;
    });
    screensCache.set(app.id, p);
  }
  return p;
}

/** Starts loading an app's screens before it is opened (pointer over / focus on its home tile); errors are left to the real open. */
export function prefetchApp(app: AppDef): void {
  screensOf(app).catch(() => undefined);
}
