// Shared by every e2e spec instead of '@playwright/test': a screenshot is taken only after every <img> (the
// shell icons are SVG files, fetched after the first paint) is loaded and decoded, and the fonts are ready.
// Without this a slow PC can capture an empty round button where the moon should be.
import { expect as base, type Locator, type Page } from '@playwright/test';

export * from '@playwright/test';

async function settle(target: Page | Locator): Promise<void> {
  const page = 'page' in target && typeof target.page === 'function' ? target.page() : (target as Page);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const waiting = Array.from(document.images).filter((img) => !img.complete);
    await Promise.all(
      waiting.map(
        (img) =>
          new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true });
            img.addEventListener('error', () => resolve(), { once: true });
          }),
      ),
    );
    await Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => undefined)));
  });
}

export const expect = base.extend({
  async toHaveScreenshot(received: Page | Locator, ...args: unknown[]) {
    await settle(received);
    // The real matcher throws on a mismatch, with its own message and attachments.
    await (base(received as Page) as unknown as { toHaveScreenshot(...a: unknown[]): Promise<void> }).toHaveScreenshot(...args);
    return { pass: true, message: () => '' };
  },
});
