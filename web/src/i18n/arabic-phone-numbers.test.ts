// F20 (midscene test, 2026-12-22): inside an Arabic sentence a phone number was drawn backwards: "06 12 34 56 78" as "78 56 34 12 06", and
// "+212…" with its plus at the wrong end. A right-to-left line places the groups of a number one after the other from the right, so the number
// carries its own direction: U+2066 … U+2069, written escaped in the catalogue to be seen in a review.
// The order on the screen is measured in e2e/arabic-phone-order.spec.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(process.cwd(), 'src/i18n/ar');
const PHONE = /\+212|\+\d(?: ?\d){7,}|(?<!\d)0[5-8](?: ?\d{2}){4}|\{\{(?:phone|mosaidNumber)\}\}/g;
/** The marks stand around the value the screen fills in (WhatsAppLinkCard), or the text is only read aloud (the call link of a contact). */
const NOT_IN_THE_TEXT = /^(?:capture:whatsapp\.(?:subtitle|codeInstructions|confirmBody)|contacts:directory\.call)$/;

/** The phone numbers of a text that have no direction of their own. */
const bare = (text: string): string[] => text.replace(/[\u2066\u2068][^\u2069]*\u2069/g, '').match(PHONE) ?? [];

function* texts(node: unknown, path: string[] = []): Generator<[key: string, text: string]> {
  if (typeof node === 'string') yield [path.join('.'), node];
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) yield* texts(v, [...path, k]);
}

describe('a phone number inside an Arabic text reads from left to right', () => {
  it('finds the numbers it is meant to find', () => {
    expect(bare('مثال: 06 12 34 56 78 أو +212 6 12 34 56 78.')).toEqual(['06 12 34 56 78', '+212']);
    expect(bare('مثال: +33 1 23 45 67 89')).toEqual(['+33 1 23 45 67 89']);
    expect(bare('مسجّل بصيغة {{phone}}')).toEqual(['{{phone}}']);
    expect(bare('مثال: \u206606 12 34 56 78\u2069 أو \u2066+212 6 12 34 56 78\u2069.')).toEqual([]);
  });

  it('every phone number of the catalogue has its own direction', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(20);
    const found = files.flatMap((f) => {
      const ns = f.replace('.json', '');
      return [...texts(JSON.parse(readFileSync(join(DIR, f), 'utf8')))]
        .filter(([key]) => !NOT_IN_THE_TEXT.test(`${ns}:${key}`))
        .flatMap(([key, text]) => bare(text).map((n) => `${ns}:${key} ${n}`));
    });
    expect(found).toEqual([]);
  });
});
