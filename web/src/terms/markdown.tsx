// The small part of markdown the published texts use (1130): "## " / "### " headings, "- " lists, "> " quotes,
// **bold**, blank-line paragraphs. Rendered as React elements (never as HTML): a text can hold nothing that runs.
import type { ReactNode } from 'react';

type Block =
  | { kind: 'h2' | 'h3' | 'p' | 'quote'; text: string }
  | { kind: 'ul'; items: string[] };

/** Text -> blocks. Exported for the tests. */
export function parseBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let quote: string[] = [];
  let list: string[] | null = null;
  const flush = () => {
    if (para.length) blocks.push({ kind: 'p', text: para.join(' ') });
    if (quote.length) blocks.push({ kind: 'quote', text: quote.join(' ') });
    if (list) blocks.push({ kind: 'ul', items: list });
    para = [];
    quote = [];
    list = null;
  };
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (line === '') {
      flush();
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ kind: h[1]!.length <= 2 ? 'h2' : 'h3', text: h[2]! });
      continue;
    }
    const li = /^[-*]\s+(.*)$/.exec(line);
    if (li) {
      if (para.length || quote.length) flush();
      (list ??= []).push(li[1]!);
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      if (para.length || list) flush();
      quote.push(q[1]!);
      continue;
    }
    if (list || quote.length) flush();
    para.push(line);
  }
  flush();
  return blocks;
}

/** **bold** spans of one line. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).filter((p) => p !== '').map((p, i) =>
    p.startsWith('**') && p.endsWith('**') && p.length > 4 ? <strong key={i}>{p.slice(2, -2)}</strong> : p,
  );
}

export function TermsMarkdown({ text }: { text: string }) {
  return (
    <>
      {parseBlocks(text).map((b, i) => {
        switch (b.kind) {
          case 'h2':
            return <h2 key={i}>{inline(b.text)}</h2>;
          case 'h3':
            return <h3 key={i}>{inline(b.text)}</h3>;
          case 'quote':
            return <blockquote key={i}>{inline(b.text)}</blockquote>;
          case 'ul':
            return (
              <ul key={i}>
                {b.items.map((it, j) => (
                  <li key={j}>{inline(it)}</li>
                ))}
              </ul>
            );
          default:
            return <p key={i}>{inline(b.text)}</p>;
        }
      })}
    </>
  );
}
