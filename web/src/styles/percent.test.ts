// A percent built in code is drawn "% 20" among Arabic words unless it is isolated (i18n/format.ts: isolated,
// isolatedLabel, isolatePercents) or sits in a left-to-right element. Translated sentences are handled by i18n itself.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(process.cwd(), 'src');
const files = (readdirSync(src, { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/'))
  .filter((f) => /\.tsx?$/.test(f) && !/__tests__|\.test\.|fixtures|^admin\//.test(f));

/** A text that ends a figure with a percent: `${x} %`, `}%`, ' %' or "%" on its own. */
const BUILDS = /(\}|\d)(\u00a0| |\\u00a0)?%`|['"](\u00a0| |\\u00a0)?%['"]/;
/** Safe on the line itself: isolated, left-to-right, read back from a field, or a CSS size. */
const SAFE = /isolated|ltr\(|dir="ltr"|\\u2066|replace\(|inlineSize|blockSize|insetInlineStart|background|'--|data-sign/;
/** Shown only inside a left-to-right element or as the sign after a box (both put the % after the figure). */
const PLACED: Record<string, RegExp> = {
  'apps/calculateur/ui.tsx': /^export const PCT/,
  'apps/calculateur/compare.tsx': /^const PCT/,
  'apps/calculateur/editor.tsx': /const pctText|cat\(.*' %'\)/,
  'assistant/UsageMeter.tsx': /^const PCT|aria-valuetext/,
  'apps/marches/contracts.tsx': /^const pct = /,
};

describe('percents in Arabic', () => {
  it('builds no percent without isolating it', () => {
    const bad = files.flatMap((f) => readFileSync(join(src, f), 'utf8').split('\n')
      .filter((line) => BUILDS.test(line) && !SAFE.test(line) && !PLACED[f]?.test(line))
      .map((line) => `${f}: ${line.trim()}`));
    expect(bad).toEqual([]);
  });
});
