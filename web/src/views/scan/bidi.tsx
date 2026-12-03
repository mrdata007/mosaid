// Mixed-direction scan sentences (review, Arabic): an Arabic sentence carries French item names, units and digits.
// Each such value is marked as an isolate (iso: FSI ... PDI, the plain-text form of <bdi>) where the sentence is
// built; BidiText draws every marked piece in its own <bdi>, so "1 Unité" or "Carreau 60x60 gris" keep their own
// direction inside a right-to-left line and the pieces never swap places.
import type { ReactNode } from 'react';

const FSI = String.fromCharCode(0x2068);
const PDI = String.fromCharCode(0x2069);

/** A value that keeps its own direction inside the sentence. */
export const iso = (value: string): string => `${FSI}${value}${PDI}`;

/** The pieces of a sentence: plain text, and the marked values (each one drawn in a <bdi>). */
export function bidiParts(text: string): { text: string; isolated: boolean }[] {
  const out: { text: string; isolated: boolean }[] = [];
  let rest = text;
  while (rest !== '') {
    const start = rest.indexOf(FSI);
    if (start < 0) {
      out.push({ text: rest, isolated: false });
      break;
    }
    const end = rest.indexOf(PDI, start + 1);
    if (end < 0) {
      out.push({ text: rest.replace(FSI, ''), isolated: false });
      break;
    }
    if (start > 0) out.push({ text: rest.slice(0, start), isolated: false });
    out.push({ text: rest.slice(start + 1, end), isolated: true });
    rest = rest.slice(end + 1);
  }
  return out;
}

export function BidiText({ text }: { text: string }): ReactNode {
  return bidiParts(text).map((p, i) => (p.isolated ? <bdi key={i}>{p.text}</bdi> : p.text));
}
