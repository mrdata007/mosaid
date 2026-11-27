// How a keyword is recognised on a page: its meaningful words follow each other, ignoring accents, small
// words (de, pour, au...) and plurals: "logiciel comptabilité maroc" is met by "logiciel de comptabilité au Maroc".
const STOP = new Set(['a', 'au', 'aux', 'd', 'de', 'des', 'du', 'en', 'et', 'l', 'la', 'le', 'les', 'un', 'une', 'pour', 'dans', 'sur', 'the', 'for', 'in', 'of', 'في', 'من', 'على']);

export const tokens = (s) =>
  s.normalize('NFD').replace(/[̀-ًͯ-ٟ]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t && !STOP.has(t)).map((t) => (t.length > 3 ? t.replace(/[sx]$/, '') : t));

/** How many times the words of `needle` appear in a row in `hay` (both already tokens). */
export const count = (hay, needle) => {
  let n = 0;
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((t, j) => hay[i + j] === t)) n++;
  return n;
};
