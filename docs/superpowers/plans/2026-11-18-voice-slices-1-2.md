# Voice slices 1–2 (number words + phrase catalogue) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pure, tested code that turns amounts and counts into spoken Darija / French words **and** the list of pre-made clip ids that say them, plus the phrase catalogue the app will speak from. No network, no ElevenLabs call, no money.

**Architecture:** New folder `contract/src/speech/` (shared later by api, web and the pack tool). Each number function builds a list of clip ids; the text is made from the clip ids through one clip→text table, so text and clips can never disagree. Golden CSV tables (one per language) are both the test fixture and the sheet Ali corrects.

**Tech Stack:** TypeScript (strict, NodeNext), Vitest, Node `fs` in tests only. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-18-voice-elevenlabs-design.md` §6.1–6.3, §8b, §11 (slices 1–2, gates G1 / G1-FR).

## Global Constraints

- Amounts are integer **centimes**; range 0 … 99 999 999 999 centimes (999 999 999 DH). Counts: integers 0 … 999 999 999. Anything else (negative, fraction, NaN, too big) → `null` (the app then shows the figure instead).
- Dirhams, never ryal; "مليون" = 1 000 000 DH. On screen numbers stay digits; only the voice gets words.
- Languages: `'ary'` (Darija) and `'fr'`. Clip ids start with the language: `ary.…`, `fr.…`.
- Every Darija word below is a **draft "à vérifier"** — Ali's corrections in the golden tables win over this plan.
- No file in `contract/src/speech/` imports `fs`, a network module, or anything ElevenLabs.
- Tests never call the network.

## Review Focus

1. Zero in the middle (1 005, 2 000 050, 1 001 000): no doubled "و", no missing group → table rows exist for each.
2. Exactly 1 and 2 of a group (1 000, 2 000, 1 000 000, 2 000 000, 100, 200) use the special forms, not "واحد ألف" → table rows.
3. Centimes only (0,50 DH) and dirhams with 0 centimes (450,00) → table rows.
4. Range edges: 0, 999 999 999,99 DH, 1 000 000 000 DH (→ null), −1, 12.5 centimes (→ null) → unit tests.
5. A catalogue row whose voice text contains a digit or an unknown slot → catalogue test fails with the row key.

---

## File Structure

| File | Responsibility |
|---|---|
| `contract/src/speech/clips.ts` | `SpeechLang`, `Spoken` type, the clip→text tables for both languages, `textOf(clips)` |
| `contract/src/speech/ary-numbers.ts` | Darija: `aryInteger`, `aryAmount`, `aryDays` (return clip ids) |
| `contract/src/speech/fr-numbers.ts` | French: `frInteger`, `frAmount`, `frDays` |
| `contract/src/speech/index.ts` | `integerToSpeech`, `amountToSpeech`, `daysToSpeech` (pick language, wrap into `Spoken`), re-exports |
| `contract/src/speech/phrases.csv` | the phrase catalogue (Ali edits it) |
| `contract/src/speech/catalogue.ts` | `parseCatalogue(csv)`, `splitTemplate(t)`, types |
| `contract/test/speech/numbers.test.ts` | golden-table + unit tests |
| `contract/test/speech/numbers-ary.csv`, `numbers-fr.csv` | golden tables = Ali's check sheets |
| `contract/test/speech/catalogue.test.ts` | catalogue rules |
| `contract/src/index.ts` | add `export * from './speech/index.js';` |

---

### Task 1: Clip tables and Darija numbers

**Files:** Create `contract/src/speech/clips.ts`, `contract/src/speech/ary-numbers.ts`, `contract/test/speech/numbers.test.ts` (Darija part).

**Interfaces — Produces:**
```ts
export type SpeechLang = 'ary' | 'fr';
export interface Spoken { text: string; clips: string[] }
export const CLIP_TEXT: Record<string, string>;          // every clip id of both languages → its text
export function textOf(clips: readonly string[]): string; // CLIP_TEXT lookups joined with ' '; throws on an unknown id
export function aryInteger(n: number): string[] | null;
export function aryAmount(centimes: number): string[] | null;
export function aryDays(n: number): string[] | null;
```

**Darija clip ids and draft text (exact copy):**
- `ary.n.0` … `ary.n.99` — whole numbers as one clip. 0 صفر · 1 واحد · 2 جوج · 3 تلاتة · 4 ربعة · 5 خمسة · 6 ستة · 7 سبعة · 8 تمنية · 9 تسعة · 10 عشرة · 11 حداش · 12 تناش · 13 تلطاش · 14 ربعطاش · 15 خمسطاش · 16 سطاش · 17 سبعطاش · 18 تمنطاش · 19 تسعطاش · tens 20 عشرين · 30 تلاتين · 40 ربعين · 50 خمسين · 60 ستين · 70 سبعين · 80 تمانين · 90 تسعين. 21–99 not round = `<unit> و<ten>` with the **compound unit** forms 1 واحد · 2 تنين · 3 تلاتة · 4 ربعة · 5 خمسة · 6 ستة · 7 سبعة · 8 تمنية · 9 تسعة (e.g. 82 = "تنين وتمانين", 75 = "خمسة وسبعين").
- `ary.and.n.1` … `ary.and.n.99` — same text with "و" glued in front ("وخمسين").
- `ary.h.1` … `ary.h.9` — مية · متين · تلتمية · ربعمية · خمسمية · ستمية · سبعمية · تمنمية · تسعمية; `ary.and.h.1…9` with "و".
- `ary.alf` ألف · `ary.and.alf` وألف · `ary.alfayn` ألفين · `ary.and.alfayn` وألفين · `ary.alaf` آلاف · `ary.million` مليون
- `ary.dirham` درهم · `ary.darahim` دراهم · `ary.santim` سنتيم · `ary.youm` يوم · `ary.yamat` أيام · `ary.youmayn` يومين

**Rules (the algorithm the tests pin):**
- `below1000(x, joined)` for 1…999: hundreds h = ⌊x/100⌋, rest r. Clips: `h.h` (or `and.h.h` if `joined`), then if r>0: `and.n.r` when h>0, else `n.r` / `and.n.r` per `joined`.
- Groups millions M, thousands T, rest R. First non-empty group plain, every later group starts with its "and." form.
  - M: 1 → `million`; else below1000(M) + `million` (2 → "جوج مليون", 3 → "تلاتة مليون").
  - T: 1 → `alf`; 2 → `alfayn`; 3–10 → `n.T` + `alaf`; ≥11 → below1000(T) + `alf`.
  - R: below1000(R).
  - n = 0 → `[ary.n.0]`.
- `aryAmount`: D = dirhams, C = centimes part. Noun: D = 1 → `dirham` then `n.1` ("درهم واحد"); D 2–10 → number + `darahim`; else number + `dirham` (0 → "صفر درهم" only when C = 0). C>0: after the dirham part `and.n.C` + `santim`; when D = 0 just `n.C` + `santim`.
- `aryDays`: 1 → `youm` `n.1`; 2 → `youmayn`; 3–10 → number + `yamat`; else number + `youm`.

- [ ] **Step 1: Write the failing tests** in `numbers.test.ts`:
```ts
it('ary amounts match the 15 checked test phrases', () => {
  expect(textOf(aryAmount(45000)!)).toBe('ربعمية وخمسين درهم');
  expect(textOf(aryAmount(125000)!)).toBe('ألف ومتين وخمسين درهم');
  expect(textOf(aryAmount(1240000)!)).toBe('تناش ألف وربعمية درهم');
  expect(textOf(aryAmount(18200000)!)).toBe('مية وتنين وتمانين ألف درهم');
  expect(textOf(aryAmount(350000000)!)).toBe('تلاتة مليون وخمسمية ألف درهم');
  expect(textOf(aryAmount(7500)!)).toBe('خمسة وسبعين درهم');
  expect(textOf(aryAmount(280000)!)).toBe('ألفين وتمنمية درهم');
  expect(textOf(aryAmount(4500000)!)).toBe('خمسة وربعين ألف درهم');
  expect(textOf(aryAmount(65000000)!)).toBe('ستمية وخمسين ألف درهم');
  expect(textOf(aryAmount(9950)!)).toBe('تسعة وتسعين درهم وخمسين سنتيم');
  expect(textOf(aryAmount(860000)!)).toBe('تمنية آلاف وستمية درهم');
  expect(textOf(aryAmount(1800000)!)).toBe('تمنطاش ألف درهم');
  expect(textOf(aryInteger(3)!)).toBe('تلاتة');
  expect(textOf(aryInteger(30)!)).toBe('تلاتين');
});
it('rejects what it cannot say', () => {
  for (const v of [-1, 12.5, NaN, Infinity, 100_000_000_000]) expect(aryAmount(v)).toBeNull();
  for (const v of [-1, 1.5, 1_000_000_000]) expect(aryInteger(v)).toBeNull();
  expect(aryAmount(99_999_999_999)).not.toBeNull();
});
it('textOf throws on an unknown clip', () => { expect(() => textOf(['ary.nope'])).toThrow(); });
```
- [ ] **Step 2:** `cd contract && npx vitest run test/speech` → FAIL (module not found).
- [ ] **Step 3:** Implement `clips.ts` (tables generated in code from the word lists above — no 200-line literal) and `ary-numbers.ts`.
- [ ] **Step 4:** `npx vitest run test/speech` → PASS; `npx tsc --noEmit` → no errors.
- [ ] **Step 5:** Commit `contract: Darija number words + clip ids (voice slice 1)`.

### Task 2: French numbers

**Files:** Create `contract/src/speech/fr-numbers.ts`; extend `clips.ts` and `numbers.test.ts`.

**Interfaces — Produces:** `frInteger(n)`, `frAmount(centimes)`, `frDays(n)` → `string[] | null`, same ranges as Darija.

**French clip ids (exact copy):** `fr.n.0…99` standard French (zéro, un, … seize, dix-sept, … vingt et un, … soixante et onze, soixante-douze, … quatre-vingts, quatre-vingt-un, … quatre-vingt-dix-neuf; 1990 hyphens not needed); `fr.n.80x` "quatre-vingt" (before mille); `fr.cent` cent · `fr.cents` cents · `fr.mille` mille · `fr.million` million · `fr.millions` millions · `fr.de` de · `fr.dirham` dirham · `fr.dirhams` dirhams · `fr.et` et · `fr.centime` centime · `fr.centimes` centimes · `fr.jour` jour · `fr.jours` jours.

**Rules:** hundreds: 1 → `cent`; k>1 → `n.k` + (`cents` if nothing follows inside the group and the group is not followed by `mille`, else `cent`). 80 at the end of the thousands group → `n.80x`. Thousands: 1 → `mille`; else group + `mille`. Millions: 1 → `n.1 million`; else group + `millions`. Amount: noun `dirham` for D ≤ 1, else `dirhams`; add `de` before the noun when D ≥ 1 000 000 and D % 1 000 000 = 0. Centimes: `et` + `n.C` + `centime`/`centimes`; D = 0 → just `n.C` + noun. Days: `jour` for 0–1, else `jours`.

- [ ] **Step 1: Failing tests** — the 10 French amounts of `tools/gate-tests/src/voice/phrases.ts` (lower-case, "dirhams"), e.g. `frAmount(18200000)` → "cent quatre-vingt-deux mille dirhams", `frAmount(350000000)` → "trois millions cinq cent mille dirhams", `frAmount(9950)` → "quatre-vingt-dix-neuf dirhams et cinquante centimes", plus `frAmount(100000000)` → "un million de dirhams", `frAmount(8000000)` → "quatre-vingt mille dirhams", `frAmount(20000)` → "deux cents dirhams", `frAmount(100)` → "un dirham", `frAmount(50)` → "cinquante centimes".
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS, tsc clean.
- [ ] **Step 5:** Commit `contract: French number words + clip ids`.

### Task 3: Golden tables for Ali + public API

**Files:** Create `contract/src/speech/index.ts`, `contract/test/speech/numbers-ary.csv`, `numbers-fr.csv`; modify `contract/src/index.ts`; extend `numbers.test.ts`.

**Interfaces — Produces:**
```ts
export function amountToSpeech(centimes: number, lang: SpeechLang): Spoken | null;
export function integerToSpeech(n: number, lang: SpeechLang): Spoken | null;
export function daysToSpeech(n: number, lang: SpeechLang): Spoken | null;
export const ALL_CLIP_IDS: Record<SpeechLang, readonly string[]>;  // what a pack must contain
```

**Table format** (UTF-8 with BOM so Excel shows Arabic, `;` separator): `kind;value;digits;words;clips;statut` — `kind` = amount (value in centimes) / integer / days; `digits` = how it shows on screen ("12 400 DH"); `statut` = `à vérifier` or `confirmé`. About 215 rows per language: 0–30, every ten to 100, 99–120, every hundred, 101, 110, 1 000–1 012, 2 000–2 011, 3 000, 10 000, 11 000, 12 400, 100 000–100 005, 182 000, 999 999, 1 000 000, 1 001 000, 1 000 050, 2 000 000, 2 000 050, 3 500 000, 10 000 000, 999 999 999, centimes 0,01 / 0,50 / 1,00 / 1,50 / 2,05 / 99,50, days 1–12, 30, 31, 60, 90 — plus the 15 test-phrase values.

- [ ] **Step 1: Failing test** `golden tables`: reads both CSVs; for every row, `<fn>(value, lang)` text equals `words` and clips joined with space equal `clips`. If env `SPEECH_TABLE_WRITE=1`, it (re)writes the files from the code but **never changes a row marked `confirmé`** (Ali's corrected words stay; the normal run then shows the mismatch for the coder to fix).
- [ ] **Step 2:** `SPEECH_TABLE_WRITE=1 npx vitest run test/speech` creates the tables; then `npx vitest run test/speech` → PASS.
- [ ] **Step 3:** Test `every clip used by any table row is in ALL_CLIP_IDS[lang]`, and `ALL_CLIP_IDS.ary.length` between 220 and 260, `.fr` between 100 and 130.
- [ ] **Step 4:** full `npx vitest run` and `npx tsc --noEmit` → all pass.
- [ ] **Step 5:** Commit `contract: speech API + number check tables for Ali (G1, G1-FR)`.

### Task 4: Phrase catalogue

**Files:** Create `contract/src/speech/phrases.csv`, `contract/src/speech/catalogue.ts`, `contract/test/speech/catalogue.test.ts`.

**Format** (UTF-8 BOM, `;`): `key;meaning_fr;display_ary;voice_ary;voice_fr;statut`. `voice_*` are templates with slots `{name}`, `{amount}`, `{count}`, `{days}`, `{date}`; no digits. Start with the 5 alerts of the test set as templates, e.g.
`alert.customer_late;Client en retard de paiement;الكليان {name} تعطل فالخلاص: {amount}، هادي {days}.;الكليان {name} تعطل فالخلاص {amount} هادي {days};Le client {name} est en retard de paiement : {amount}, depuis {days}.;à vérifier`
and the same for stock low (`{name}`, `{count}`), invoice to check (`{amount}`), cheque due tomorrow (`{amount}`), project losing (`{name}`, `{amount}`), plus the voice-picker sample `voice.sample` ("أنا غادي نقرا ليك الأرقام والتنبيهات" / "Je vais vous lire les chiffres et les alertes").

**Interfaces — Produces:**
```ts
export interface CataloguePhrase { key: string; meaningFr: string; displayAry: string; voice: Record<SpeechLang, string>; checked: boolean }
export type TemplatePart = { kind: 'text'; text: string } | { kind: 'slot'; slot: 'name' | 'amount' | 'count' | 'days' | 'date' };
export function parseCatalogue(csv: string): CataloguePhrase[];   // throws Error naming the row key on a bad row
export function splitTemplate(t: string): TemplatePart[];        // text parts trimmed, empty ones dropped
export function phraseClipId(key: string, lang: SpeechLang, index: number): string; // `${lang}.p.${key}.${index}`
```

- [ ] **Step 1: Failing tests:** the shipped CSV parses; keys unique and match `/^[a-z]+(\.[a-z_]+)+$/`; same slot set in `voice_ary` and `voice_fr`; no digit in any voice text; `statut` ∈ {à vérifier, confirmé}; `splitTemplate('a {amount} b')` → text "a", slot amount, text "b"; an unknown slot `{price}` throws naming the key.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement (CSV split on `;`, BOM stripped; no quoting needed — a `;` inside text is not allowed and the test says so). **Step 4:** run → PASS; full suite + tsc clean.
- [ ] **Step 5:** Commit `contract: phrase catalogue + template parser (voice slice 2)`.

---

**Done when:** all contract tests and tsc pass; the two number tables and `phrases.csv` exist for Ali to check; nothing outside `contract/` and `docs/` changed; no network code.
