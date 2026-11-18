# Voice slice 5 (web): speaker player + "Voix" card

**Spec:** `docs/superpowers/specs/2026-11-18-voice-elevenlabs-design.md` §6.1, §6.4, §6.5, §8, §8b. **Branch:** `feature/voice-web` in worktree `C:\dev\moussaid-voice-web` (made from `feature/plan-4b-web` + the voice commits). **Pack:** already in `web/public/voice-pack/v1/<badr|ghalia>/<ary|fr>/` (`manifest.json` + `<clipId>.mp3`).

**Goal:** the web app can say any amount, count, number of days and catalogue phrase from the pack in the company's voice and the user's language, offline once cached; the owner picks Badr / Ghalia and every user picks Darija / French in Paramètres. No server call to speak (names are skipped until slice 6).

## Rules for every part
- Code only under the files listed for your part. Don't commit (the lead commits). Don't touch `web/public/voice-pack`, other apps, or anything outside `web/`.
- Follow the web app's patterns: ops through `web/src/api/query.ts` hooks, French UI strings the way other Paramètres screens do them, tests next to existing ones (`__tests__`, vitest + Testing Library).
- Nothing plays without a tap (§0). A screen never breaks because voice is off, offline or the pack is missing (§6.5).
- Run `npx vitest run <your tests>` and `npx tsc --noEmit` in `web/` before finishing.

## Part A: core (`web/src/voice/`)
Files: `pack.ts`, `player.ts`, `script.ts`, `__tests__/voice-core.test.ts`.
```ts
export type VoiceKey = 'badr' | 'ghalia';
export interface Pack { voice: VoiceKey; lang: SpeechLang; has(clipId: string): boolean; url(clipId: string): string }
export function loadPack(voice: VoiceKey, lang: SpeechLang, fetchFn?: typeof fetch): Promise<Pack>;  // reads /voice-pack/v1/<voice>/<lang>/manifest.json
export function cachePack(pack: Pack): Promise<void>;  // puts every clip in Cache Storage 'mosaid-voice-v1'; no-op when Cache Storage is missing; never throws
export interface Player { play(urls: string[], onIndex?: (i: number) => void): Promise<'done' | 'stopped'>; stop(): void }
export function createPlayer(makeAudio?: (url: string) => HTMLAudioElement): Player;  // plays back to back; a clip that fails to load is skipped; play() while playing stops the first
export type SpeechPiece =
  | { kind: 'phrase'; key: string; slots?: { name?: string; amount?: number; count?: number; days?: number } }
  | { kind: 'amount'; centimes: number } | { kind: 'count'; n: number } | { kind: 'days'; n: number };
export function buildScript(pieces: SpeechPiece[], lang: SpeechLang, catalogue: CataloguePhrase[]): { clips: string[]; skipped: string[] };
export function loadCatalogue(): CataloguePhrase[];  // parses contract/src/speech/phrases.csv imported with Vite `?raw`
```
- `buildScript`: phrase text parts → `phraseClipId(key, lang, i)` (i counts text parts only, same as the pack tool `tools/gate-tests/src/voice-pack/items.ts`); amount/count/days → `amountToSpeech` / `integerToSpeech` / `daysToSpeech` clips from `@erp/contract`; a `name` slot or an unknown phrase key → listed in `skipped`, not thrown; a value that cannot be said (null) → skipped.
- Tests: L01 (`alert.customer_late`, amount 1 240 000, days 30, name 'Benali') in `ary` gives the same clips as the pack tool's test sentence except the name clip, which is in `skipped`; player plays in order, skips a failing clip, `stop()` resolves `'stopped'`; `loadPack().has()` true for `ary.n.50`, false for unknown; `cachePack` with no `caches` global resolves.

## Part B: speaker (`web/src/voice/`)
Files: `useVoice.ts`, `SpeakerButton.tsx`, `speaker.css`, `__tests__/speaker.test.tsx`. Uses Part A.
- `useVoice()` → `{ voice: VoiceKey; language: SpeechLang; ready: boolean; status }` from the `voice.status` op (defaults `badr` / `ary` while loading or on error).
- `useSpeak()` → `{ speak(pieces: SpeechPiece[]): Promise<void>; stop(): void; speaking: boolean; index: number }` (loads the pack once per voice+language, then `cachePack` in the background).
- `<SpeakerButton pieces label />`: one big button with a speaker icon and `aria-label` = label; tap = speak, tap while speaking = stop; pack not reachable → crossed-out speaker, disabled, `title` explains; never throws.
- Tests: tap plays the right URLs in order; second tap stops; pack load failure shows the crossed-out state and the screen still renders.

## Part C: Paramètres "Voix" card (`web/src/apps/parametres/`)
Files: `voice.tsx`, `__tests__/voice.test.tsx`, and the smallest edit to register it where the other Paramètres sections are registered (`screens.ts` / `app.ts` / `general.tsx`; find the pattern). Uses Parts A + B.
- Owner: two big tiles (man / woman picture: simple inline SVG silhouettes, no text needed to choose), each with ▶ that plays phrase `voice.sample` in that voice; the chosen one has the green tick; tap a tile = `company.set_voice`. Non-owner: sees the chosen voice, cannot change it.
- Every user except the shop phone: two flag tiles (Morocco / France, inline SVG) = `voice.set_language`.
- Owner only: this month's voice spend as a bar against the cap (`spentMicroUsd` / `capMicroUsd` from `voice.status`), green under 80 %, orange from 80 %, red at 100 %.
- Tests: owner sees tiles and spend bar and a tap calls `company.set_voice`; a non-owner sees no spend bar and cannot change the voice; language tile calls `voice.set_language`.
