// Launch smoke (release gate "E2E smoke"): a test fails on ANY uncaught page error or unhandled promise
// rejection, in the main page and in every popup / new page of the same browser context. The errors are
// attached to the report (errors.txt) so the reader sees what broke without the trace.
import { test as base, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';

const REJECTION_TAG = '[launch-smoke:unhandledrejection]';

export interface ErrorLog {
  errors: string[];
}

function watchPage(page: Page, log: ErrorLog): void {
  page.on('pageerror', (err) => log.errors.push(`pageerror on ${page.url()}: ${err.stack ?? err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && msg.text().startsWith(REJECTION_TAG)) {
      log.errors.push(`unhandled rejection on ${page.url()}: ${msg.text().slice(REJECTION_TAG.length).trim()}`);
    }
  });
}

/** Watches every page of the context, the ones opened later (popups, new tabs) included. */
export async function guardContext(context: BrowserContext): Promise<ErrorLog> {
  const log: ErrorLog = { errors: [] };
  // Chromium reports most unhandled rejections as page errors already; this catches the rest.
  await context.addInitScript((tag: string) => {
    window.addEventListener('unhandledrejection', (e) => {
      const r = (e as PromiseRejectionEvent).reason as { stack?: string; message?: string } | undefined;
      console.error(`${tag} ${r?.stack ?? r?.message ?? String(r)}`);
    });
  }, REJECTION_TAG);
  for (const p of context.pages()) watchPage(p, log);
  context.on('page', (p) => watchPage(p, log));
  return log;
}

/** Attaches the errors collected since the last call and fails the test when there are any. */
export async function expectNoPageErrors(log: ErrorLog, info: TestInfo): Promise<void> {
  const found = log.errors.splice(0);
  if (found.length) await info.attach('errors.txt', { body: found.join('\n\n'), contentType: 'text/plain' });
  expect(found, `uncaught page errors / unhandled rejections:\n${found.join('\n')}`).toEqual([]);
}

/** The default `page` fixture, guarded the same way (for tests that use it). */
export const test = base.extend<{ pageErrors: ErrorLog }>({
  pageErrors: [
    async ({ context }, use, info) => {
      const log = await guardContext(context);
      await use(log);
      await expectNoPageErrors(log, info);
    },
    { auto: true },
  ],
});
export { expect };
