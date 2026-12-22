// What a person can read, measured in the built app: the WCAG 2 contrast of the words on the colours painted behind them.
import type { Page } from '@playwright/test';

/**
 * The words inside `sel` whose contrast is under `min`, as "<ratio> <words>"; [] = all of them can be read.
 * Left out: words that are not drawn, disabled controls, and words over a picture or a gradient (no one colour behind them).
 */
export async function faintWords(page: Page, sel: string, min = 4.5): Promise<string[]> {
  return page.evaluate(
    ([s, least]) => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      // the browser itself lays the colours on each other (alpha, color-mix, any notation)
      const light = (colours: string[]) => {
        ctx.clearRect(0, 0, 1, 1);
        for (const c of colours) {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const out = new Set<string>();
      for (const root of Array.from(document.querySelectorAll(s))) {
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const words = (n.textContent ?? '').replace(/\s+/g, ' ').trim();
          const e = n.parentElement;
          if (!words || !e || e.closest('[disabled], [aria-disabled="true"]') || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          const box = range.getBoundingClientRect();
          if (box.width < 2 || box.height < 2) continue; // read aloud only, not drawn
          const behind: string[] = [];
          let picture = false;
          for (let p: Element | null = e; p; p = p.parentElement) {
            const st = getComputedStyle(p);
            if (st.backgroundImage !== 'none') picture = true;
            behind.unshift(st.backgroundColor);
          }
          if (picture) continue;
          const [ink, sheet] = [light([...behind, getComputedStyle(e).color]), light(behind)];
          const ratio = (Math.max(ink, sheet) + 0.05) / (Math.min(ink, sheet) + 0.05);
          if (ratio < least) out.add(`${ratio.toFixed(2)} ${words.slice(0, 60)}`);
        }
      }
      return Array.from(out);
    },
    [sel, min] as const,
  );
}
