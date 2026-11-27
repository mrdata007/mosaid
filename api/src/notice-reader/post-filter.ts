// Tags 1.2.0 (labelled run of 2026-11-27: trade precision 88,5 % < the 90 % bar): the false positives the judge
// confirmed that code can recognise for sure are dropped AFTER the model and the quote check, before anything is
// stored. Drops only: a filter never adds a tag (recall is the prompt's job) and never touches requirements.
//   category_only     a span taken from a portal domain's CATEGORY ("Travaux / <catégorie> / <activité>") when that
//                     category groups SEVERAL trades ("étanchéité, isolation, plomberie et menuiserie") and the
//                     activity of the entry is not this trade: only the activity says what is asked (a one-trade
//                     category, "Travaux d'électricité", is fine evidence);
//   road_drainage     eau_assainissement in a road job (the object is about roads / tracks / streets and names no
//                     water work) when the evidence is a ROAD drainage phrase (B.3 "ouvrages d'assainissement
//                     routiers") or a portal category, not an activity of its own ("pose de conduites
//                     d'assainissement" stays);
//   study_service     the object is a study / technical assistance / supervision / control / testing service: only
//                     etudes_controle stays, never the trade of the works being studied or supervised;
//   road_not_building gros_oeuvre whose evidence is about streets / roads / tracks / sidewalks (concrete paving);
//   framing_only      every domain activity of the notice is framing (charpente): the building, joinery, waterproofing
//                     and plumbing tags drop, charpente_metallique stays.
import { cleanText, fold, hasWord, type NoticeSource, type StoredItem, type TagRules } from './quote-check.js';

export type PostFilterReason = 'category_only' | 'road_drainage' | 'study_service' | 'road_not_building' | 'framing_only';

const ROAD = /(^|[^\p{L}])(routes?|routiers?|routieres?|pistes?|voiries?|chaussees?|rues?|trottoirs?|dallages? des rues)([^\p{L}]|$)/u;
const WATER = /(^|[^\p{L}])(eau|eaux|potable|adduction|assainissement|epuration|station|stations|pompage|pompes?|reservoirs?|forages?|puits|abreuvement|irrigation|hydro|egouts?|canalisations?)([^\p{L}]|$)/u;
/** A service about works, at the head of the object. */
const STUDY_HEAD =
  /^(realisation des? |prestations? d[e']s? ?|mission d[e']s? ?)?(etudes?|assistance technique|suivi|controle|controles|maitrise d'oeuvre|essais|surveillance|supervision|expertise|audit)([^\p{L}]|$)/u;
const BUILD_TRADES = new Set(['gros_oeuvre', 'menuiserie', 'etancheite', 'plomberie']);

/** The portal's domains as entries of segments ("Travaux / catégorie / activité" ; …), cleaned. */
function domainEntries(domains: string | undefined): string[][] {
  if (!domains) return [];
  return cleanText(domains)
    .split(' ; ')
    .map((e) => e.split(' / ').map((x) => x.trim()))
    .filter((e) => e.length > 0);
}

/** The trade codes whose key words appear in a folded text. */
const tradesIn = (text: string, rules: TagRules) => [...rules.trades].filter(([, ws]) => ws.some((w) => hasWord(text, w, false))).map(([c]) => c);

/**
 * Is this span ONLY in category segments (index 1 of an entry with an activity after it)? With `code`: only in
 * categories that group several trades, the entry's activity not naming that trade.
 */
function categoryOnly(span: string, entries: string[][], rules: TagRules, code: string | null): boolean {
  const f = fold(span);
  let inCategory = false;
  for (const e of entries) {
    for (let i = 0; i < e.length; i++) {
      const seg = fold(e[i]!);
      if (!seg.includes(f)) continue;
      const isCategory = i >= 1 && i < e.length - 1;
      if (!isCategory) return false;
      if (code !== null && (tradesIn(seg, rules).length < 2 || tradesIn(fold(e[e.length - 1]!), rules).includes(code))) return false;
      inCategory = true;
    }
  }
  return inCategory;
}

export function postFilter(source: NoticeSource, items: readonly StoredItem[], rules: TagRules): { items: StoredItem[]; reasons: PostFilterReason[] } {
  const object = fold(source.notice.object ?? '');
  const entries = domainEntries(source.notice.activity_domains);
  const roadJob = ROAD.test(object) && !WATER.test(object);
  const studyJob = STUDY_HEAD.test(object.trim());
  const leaves = entries.map((e) => fold(e[e.length - 1] ?? ''));
  const framingOnly = leaves.length > 0 && leaves.every((l) => l.includes('charpente'));
  const kept: StoredItem[] = [];
  const reasons: PostFilterReason[] = [];
  for (const it of items) {
    let why: PostFilterReason | null = null;
    if (it.kind === 'trade') {
      const domainSpan = it.lotNo === null && it.field === 'activity_domains';
      if (domainSpan && categoryOnly(it.span, entries, rules, it.code)) why = 'category_only';
      else if (
        it.code === 'eau_assainissement' && roadJob && !(it.lotNo === null && it.field === 'object') &&
        (/routier/.test(fold(it.span)) || (domainSpan && categoryOnly(it.span, entries, rules, null)))
      )
        why = 'road_drainage';
      else if (studyJob && it.lotNo === null && it.code !== 'etudes_controle') why = 'study_service';
      else if (it.code === 'gros_oeuvre' && ROAD.test(fold(it.span))) why = 'road_not_building';
      else if (framingOnly && BUILD_TRADES.has(it.code)) why = 'framing_only';
    }
    if (why) reasons.push(why);
    else kept.push(it);
  }
  return { items: kept, reasons };
}
