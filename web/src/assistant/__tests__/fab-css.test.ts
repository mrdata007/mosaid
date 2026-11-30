// G5 (UI review 2026-11-30): the floating "m" button never hides content: while it is mounted every screen's
// scroller (.o-content) ends with room for it (desktop and phone, safe area included); dark mode gets a soft ring.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// a Windows checkout has CRLF: compare on LF
const css = readFileSync(join(process.cwd(), 'src/assistant/fab.css'), 'utf8').replace(/\r\n/g, '\n');

describe('assistant button CSS', () => {
  it('reserves room under the last row: button offset + 56 px + air, desktop and phone', () => {
    expect(css).toMatch(/\.o-webclient:has\(\.mo-asst-root\) \.o-content \{\s*padding-block-end: calc\(20px \+ 56px \+ 12px \+ env\(safe-area-inset-bottom, 0px\)\);/);
    const phone = css.slice(css.indexOf('@media (width < 48em)'));
    expect(phone).toMatch(/\.mo-asst-root \{\s*inset-block-end: calc\(76px \+ env\(safe-area-inset-bottom, 0px\)\);/);
    expect(phone).toMatch(/\.o-webclient:has\(\.mo-asst-root\) \.o-content \{\s*padding-block-end: calc\(76px \+ 56px \+ 12px \+ env\(safe-area-inset-bottom, 0px\)\);/);
  });

  it('dark mode: a soft accent ring, not the light lavender one', () => {
    expect(css).toMatch(/html\[data-theme="dark"\] \.mo-asst-fab \{\s*border-color: rgb\(164 157 251 \/ 28%\);/);
  });

  it('logical properties only (RTL puts it bottom-left)', () => {
    expect(css).not.toMatch(/\b(left|right|margin-left|margin-right|padding-left|padding-right|bottom|top):/);
  });
});
