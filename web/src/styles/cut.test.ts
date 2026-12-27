// A text cut with "…" is cut at its own end, whatever the page's direction: a Latin name on the Arabic screen must not
// lose its beginning. So every cut rule takes the text's own direction (unicode-bidi: plaintext).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(process.cwd(), 'src');
const sheets = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.css'));

/** Rules that only ever hold translated words (the page's own direction is theirs), and the table cell, which has its own rule. */
const TRANSLATED = [
  '.o-list th, .o-list td', '.o-list__label', '.o-cal__toolbar .o-not-applied', '.mo-launch a > span', '.o-app__caption',
  'html[data-customer] .o-home .o-app .o-app__caption', '.o-finance-name > bdi', '.o-plan-strip[data-tone=\'trial\'] > .o-plan-strip__text',
  '.o-plan-strip__text', '.design-review .design-review-label', 'html[data-customer] .o-verif__tools [data-size="list"] select.o-field__input',
  '.o-jcard__bucket', '.o-mp-cal__kind', '.o-mp-profile__add .o-field__input::placeholder', '.o-calc-steps__label',
  // the second line of a card takes its own direction in the markup, or is a restatement of a rule above
  'html[data-customer] :is(.o-kanban__title, .o-kanban__column-title)', 'html[data-customer] .o-dialog[data-bureau="dialog"] .o-field__input',
];

/** Each rule with its own declarations, comments and nested rules left out. */
function rules(css: string): [string, string][] {
  const out: [string, string][] = [];
  const stack: { selector: string; own: string }[] = [];
  let buffer = '';
  for (const c of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (c === '{') {
      const cut = buffer.lastIndexOf(';') + 1;
      if (stack.length) stack[stack.length - 1]!.own += buffer.slice(0, cut);
      stack.push({ selector: buffer.slice(cut).replace(/\s+/g, ' ').trim(), own: '' });
      buffer = '';
    } else if (c === '}') {
      const rule = stack.pop()!;
      out.push([rule.selector, rule.own + buffer]);
      buffer = '';
    } else buffer += c;
  }
  return out;
}

describe('cut texts', () => {
  it('cuts every name at its own end', () => {
    const bad = sheets.flatMap((file) => rules(readFileSync(join(src, file), 'utf8'))
      .filter(([selector, own]) => /text-overflow\s*:\s*ellipsis|line-clamp\s*:\s*\d/.test(own)
        && !/unicode-bidi\s*:\s*plaintext/.test(own) && !TRANSLATED.includes(selector))
      .map(([selector]) => `${file} ${selector}`));
    expect(bad).toEqual([]);
  });

  // Chrome knows only the prefixed name: without it a name would move to its own side of the line.
  it('keeps a cut name on the page\'s side of its line, in Chrome too', () => {
    const bad = sheets.flatMap((file) => rules(readFileSync(join(src, file), 'utf8'))
      .filter(([, own]) => /text-align\s*:\s*match-parent/.test(own) && !/-webkit-match-parent/.test(own))
      .map(([selector]) => `${file} ${selector}`));
    expect(bad).toEqual([]);
  });
});
