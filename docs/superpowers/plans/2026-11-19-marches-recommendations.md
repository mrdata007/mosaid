# Marchés recommendations — design and build plan

**Date:** 2026-11-19 · **Author:** dev-architect (Fable) · **Builders:** Opus team · **Status:** plan, nothing built.
**Goal:** company-level advice on public tenders: which new notices fit this company, what its win / loss history says, where its prices stand, which papers and cautions will block it, and when it is overloaded.
**Principle (Ali):** rules and history first, at no AI cost. The AI only explains the top picks in plain French, on request, under the existing per-company budget. The AI proposes; people decide.

---

## 1. For Ali — 10 lines

1. A new screen **Marchés › Recommandés** ranks the new public notices for *your* company, with a score out of 100 and the reasons in plain words.
2. The score is plain arithmetic on eight criteria: trade words, qualification, zone, size, caution, workload, papers, and your past results. No AI, no cost.
3. You set your profile once (5 minutes): natures, usual size, zones, trade words, words to avoid, the ceiling of your bank cautions.
4. With little history the score simply ignores the "past results" criterion and says so. You can type or paste your old results to start faster.
5. **Analyse** shows sentences like "vous gagnez 3 sur 10 en travaux sous 2 M DH, 1 sur 20 au-dessus", and your price against the winner's when you typed it.
6. **À surveiller** lists papers to renew before named deadlines, weeks with too many deadlines, and cautions blocked against your ceiling.
7. **Accueil** gets one tile: this week's picks, plus the alerts.
8. Optional button "Expliquer avec l'IA": a short French summary of the top 5. About 0,001 USD per press on the cheapest model; off until you switch it on.
9. No monthly cost, no new service, no new library. Migrations 0180–0184 only.
10. **The catch:** this needs real notices. The notice import has never touched the real portal (MI0 not done). Until then everything is built and tested on invented notices.

---

## 2. What exists today (checked in the repo, main `31b859e`)

| Piece | Where | What it gives this feature |
|---|---|---|
| Tenders, lots, papers, price lines, cautions, qualifications | `db/migrations/0068_tenders.sql`, `0103`, `0114`; `contract/src/ops/tenders.ts` | Stages `repere … depose → gagne / perdu / annule`; result fields `winner_name`, `winning_amount_centimes`, `our_rank`, `lost_reason`, `result_at`; `estimate_centimes`, `caution_centimes`, `place`, `qualification_text`, `nature`, `procedure`; `app.tender_bid_amounts`, `app.tender_papers`, `app._requirement_state`, `app.guarantees_blocked`, `app.deadline_chip`, `app.casablanca_local`. `company_qualifications` (sector code, qualification code, class, expiry) with the rule "never an automatic *you qualify*". |
| Paper templates per nature with `doc_type` | `tender_requirement_templates` (0068) | The papers a notice of that nature will ask, before it is followed. Travaux seeded; fournitures / services empty. |
| Vault papers with expiry | `drive_documents.doc_type / expires_on` (0064); `vault.expiring` | Paper readiness on a given day, under the caller's Drive rights. |
| Shared notices | `db/migrations/0135_tender_notices.sql`; `contract/src/ops/notices.ts`; `api/src/registry/notices.ts` | `tender_notices` (no company column, read = `tenders.view`): procedure, nature, reference, object, buyer, place, estimate, caution, qualification text, deadline, `first_seen_at`, `parse_status`, `missing_fields`. `tenders.notice_id` = followed. `app._notice_key` (accent / case folding). **Built on invented pages only.** |
| Marchés AI | `0140_ai_usage.sql`, `0141_ai_proposals.sql`; `contract/src/ops/ai.ts`; `api/src/ai/` | Budget 10 USD / month / company (`app._ai_budget_reserve`, worst case incl. runs in flight), cost computed in the DB from tokens, switches in `ai_doc_switches`, `ModelClient` interface (**no real client wired: 503 `ai_unavailable`**), go / no-go advice from a fixed facts list (`app._ai_tender_facts`: no cost, no person, no price line). |
| Construction pack | `0175_construction_pack.sql`; `contract/src/ops/pack.ts`; `api/src/executor.ts` `applyPackGate` | 403 `pack_off` by op-name prefix, before the SQL. |
| Web Marchés | `web/src/apps/marches/` (`app.ts`, `screens.ts`, `notices.tsx`, `ai.tsx`, `config.tsx`, `pages.tsx`) | Avis publiés cards / list / sheet, Configuration, Coûts IA. **Analyse is a replica-only stub.** |
| Accueil | `web/src/apps/accueil/` (`page.tsx`, `logic.ts`) | Owner tiles; a `tenders` tile already reads `tenders.list`. |
| MP3 contracts / décomptes | branch `claude/mp3-decomptes-769dcb`, `0130–0134` (not on main) | `public.contracts` (`tender_id` null for a contract made alone, `initial_ttc_centimes`, `nature`); guarantees gain `contract_id`, so définitive cautions land in the same `guarantees` table. |

**Three things found while reading, that matter here:**

- **Pack gate hole (existing).** `CONSTRUCTION_PACK_PREFIXES` has `tenders.` but not `tender_notices.` or `ai_proposals.`, and the internal ops `ai.tender_read_begin` / `ai.tender_go_begin` are not listed. So with the pack off, notices and Marchés AI still answer. Read in `pack.ts`; to be confirmed by a failing test in R1 and fixed there (question Q6).
- **No per-line winner prices exist.** A lost tender stores one winning total. "Price position per line family" can only mean per *trade family of the tender*, not per bordereau line (§3.6).
- **`winning_amount_centimes` has two meanings:** on a win it is our TTC bid total (`tender_mark_won`); on a loss it is whatever the user typed, HT or TTC not stated. Price comparison needs that settled (Q4).

---

## 3. Decisions

### 3.1 Shape of the solution

- **Scores are computed live, in SQL, on each read.** Nothing is stored per notice and no night job is added. Open notices are a few thousand rows at most; one function scores them in one pass. A stored score would go stale every time a paper expires, a caution is released or the profile changes.
- **The company stores only what it decides:** its search profile, its trade / exclusion / zone words, its marks on notices ("écarté", "plus tard"), and old results typed in.
- **One op prefix: `marches_reco.`** One line in the pack list gates everything.
- **No new permission code.** Reads need `tenders.view`, writes `tenders.manage`. Both are already pack codes. (If Ali wants Analyse for the owner only: Q3.)
- **Reasons are codes + data, never server-written sentences.** The server sends `{code, state, points, max, data}`; the web builds the French sentence from its catalogue (Arabic later costs nothing). Dates come as Casablanca text and `daysLeft` from the server.
- **Never a cost or a margin** anywhere in this feature. Our bid totals (prices) appear in Analyse only, for `tenders.view` readers, who can already read bid lines.

### 3.2 Scoring model

**Step A — set aside automatically** (never ranked; visible under the filter "Écartés" with the reason):

| Code | Rule |
|---|---|
| `avis_illisible` | `parse_status = 'illisible'` |
| `delai_trop_court` | deadline passed, or `daysLeft < profile.min_days` (default 5) |
| `nature_hors_profil` | notice nature known and not in `profile.natures` |
| `mot_exclu` | the object contains one of the company's exclusion words (the word is shown) |
| `hors_taille` | estimate known and above `estimate_max × 1,5` or below `estimate_min ÷ 1,5` |

A notice the company already follows, or marked "écarté", is left out of the ranked list.

**Step B — eight criteria, 100 points.** Each gives a value 0 … 1, or **inconnu** when the data is missing.

| # | Criterion | Max | Value | Inconnu when |
|---|---|---|---|---|
| 1 | `mots` Trade words | 20 | 1 if a trade family's word is in the object (words shown), else 0 | no family set |
| 2 | `qualification` | 15 | sector code **and** qualification code of one of our certificates found as whole tokens in the notice text → 1; sector only → 0,5; neither → 0. The matching certificate expires before the deadline day → halved, reason `certificat_expire_avant`. **Class is shown side by side, never compared** ("demandée : … · la vôtre : … — à vérifier") | notice text empty (often only in the DCE), or no certificate typed |
| 3 | `zone` | 20 | 1 if the place contains one of the company's zone words, else 0 | place empty, or no zone set |
| 4 | `taille` | 15 | inside `[estimate_min, estimate_max]` → 1; outside but within the 1,5 factor → 0,5 | estimate empty, or no range set |
| 5 | `charge` Workload | 10 | own open tenders (`repere / etude / preparation`, not no-go) with a deadline within ±3 Casablanca days of this one: 0 → 1; 1 → 0,5; `≥ profile.max_same_week` (default 2) → 0 | notice deadline empty |
| 6 | `caution` | 5 | caution ≤ ceiling − blocked − to set up → 1, else 0 (figures shown) | caution empty, or no ceiling set |
| 7 | `papiers` | 5 | share of the nature's template papers (`asked_from = 'tous'`, active, with a `doc_type`) valid on the deadline day, among papers the caller may read | nature unknown or template empty |
| 8 | `historique` | 10 | `(won + 1) / (decided + 2)` in the segment *nature × amount band* (falls back to nature, then all) | fewer than 5 decided results in every fallback |

**Score** = `round(100 × Σ(weight × value) / Σ(weight))` over **known** criteria only.
**Confiance** = known weight ÷ total weight: `élevée ≥ 70 %`, `moyenne ≥ 40 %`, `faible` below. Under 30 % the notice is not ranked: "Profil à compléter".
**Tiers:** `≥ 75` Très bon · `50–74` À étudier · `< 50` Faible (never in the digest). Order: score, then confiance, then nearest deadline.

**Importance per criterion** (company setting, three plain choices): Ignorer × 0 · Normal × 1 · Important × 2. Stored as `weights` on the profile.

**All numbers above** (points, 1,5 factor, ±3 days, 5 results, tiers, amount bands) live in **one function `app._reco_defaults()`** returning jsonb, so a later tuning is one small migration. They are product choices, not law. Amount bands (estimate TTC): `< 500 000 DH · 500 000 – 2 M · 2 M – 5 M · 5 M – 20 M · > 20 M`.

**Word matching (one helper, `app._reco_words(text)`):** lower case, accents folded with the `translate` list of `app._notice_key`, every non-alphanumeric run → one space. A word or phrase matches as a whole word, with a final `s` or `x` tolerated ("route" matches "routes", never "déroute"; "eau" never matches "bureau"). Minimum 3 characters. No extension (`pg_trgm`, `unaccent`) — PGlite tests must keep running.

**Cold start**

| Situation | What the screen does |
|---|---|
| No profile row | Recommandés shows a 4-step set-up card instead of a list. Pre-filled suggestions: natures from the company's sectors (`btp / amenagement` → travaux), size range from the p10–p90 of its own tenders' estimates when it has 5 or more, else blank. |
| Profile, no history | Criterion 8 is inconnu; its 10 points leave the denominator. The reasons panel says "Pas assez de résultats (3 sur 5)". |
| Wants history now | **Anciens résultats** (§3.3 `tender_history_entries`): typed one by one or pasted from a spreadsheet. They count in criterion 8 and in Analyse. |
| Notice fields missing | Each missing field is inconnu, never a penalty; confiance drops and the panel lists "non lu sur l'avis — à vérifier sur le portail". |

**How the company sets its profile** — Configuration › **Profil de recherche** (`tenders.manage`):
- Natures (ticks) · usual size (two amounts) · caution ceiling (one amount, "plafond de vos cautions à la banque") · minimum days to prepare · deadlines per week it can carry.
- **Domaines:** named families, each a list of words ("Voirie : voirie, chaussée, route, trottoir"). **Mots à éviter:** one list.
- **Zones:** pick regions from a list; each region drops its province / prefecture names in as words, editable; own words (a commune) can be added.
- **Qualifications:** link to the existing screen (`company_qualifications`), nothing new.
- Importance per criterion.

The region → province list is a static constant in `contract/src/ops/reco-geo.ts` (12 regions of the 2015 division). **[Verify the province / prefecture names against an official list (HCP or Ministère de l'Intérieur) before building; do not type them from memory.]**

### 3.3 Data model and migrations

| No. | Slice | Content |
|---|---|---|
| **0180_marches_reco** | R1 | Profile, terms, marks, scoring, paper alerts, capacity, digest |
| **0181_marches_history** | R3 | Old results, win / loss patterns, price position |
| **0182_marches_reco_ai** | R5 | AI explanations, budget wiring |
| **0183** | — | Spare: review fixes once 0180–0182 are merged (merged files are not edited) |
| **0184_marches_reco_mp3** | R6 | Only after MP3 is on main: contracts made alone count as wins |

All tables: company wall, `UNIQUE (company_id, id)`, composite FKs, owner `app_owner`, RLS on with a SELECT policy `company_id = app.current_company_id() AND app.has_permission('tenders.view')`, `GRANT SELECT` to `app_user`, no write grant (writes through `app.*` SECURITY DEFINER functions, `app.require_permission` first line), `audit_row` trigger, and the table added to `AUDITED_TABLES` (`db/test/audit.test.ts`).

**0180**

- `tender_reco_profiles` — PK `company_id`; `natures text[]` (subset of travaux / fournitures / services, not empty); `estimate_min_centimes`, `estimate_max_centimes` (null or min ≤ max); `caution_ceiling_centimes` null; `min_days int` 0–60 default 5; `max_same_week int` 1–20 default 2; `weights jsonb` (keys = the eight criterion codes, values 0 | 1 | 2; checked in the save function); `rev int`; `updated_by`, `updated_at`.
- `tender_reco_terms` — `id`, `company_id`, `kind` `domaine | exclusion | zone`, `label` (1–80), `words text[]` (1–40 entries, each 3–60 characters, stored as typed; matched through `app._reco_words`), `region_code` null (zones only), `position`. Unique `(company_id, kind, lower(label))`.
- `tender_notice_marks` — PK `(company_id, notice_id)`, FK `notice_id → tender_notices(id)`; `mark` `ecarte | plus_tard`; `reason` `hors_metier | trop_loin | trop_grand | trop_petit | pas_le_temps | acheteur | autre` (required for `ecarte`); `note` ≤ 300; `marked_by`, `marked_at`.
- Functions
  - `app._reco_defaults() → jsonb` (IMMUTABLE), `app._reco_words(text) → text` (IMMUTABLE), `app._reco_hit(words text, term text) → boolean`.
  - `app.reco_profile() → jsonb` (`tenders.view`): profile + terms + `suggestions` (cold start) + `complete` flag. Null profile when none.
  - `app.reco_profile_save(p_fields jsonb, p_expected_rev int) → int` (`tenders.manage`): the whole profile and the whole terms list (replace-all). **Same content as stored → no write, no rev bump, returns the current rev** (a retry after a lost answer is harmless). Different content and `p_expected_rev` ≠ stored → `stale`. Keys checked with `app._json_keys`.
  - `app.reco_notice_mark(p_notice, p_mark, p_reason, p_note)` / `app.reco_notice_unmark(p_notice)` (`tenders.manage`): upsert / delete on the PK, so replay-safe by nature. Unknown notice → `not_found`.
  - `app._reco_score(p_notices uuid[]) → TABLE (notice_id, status, score, confidence, known_weight, reasons jsonb)` — internal, the only place the arithmetic lives. **Company-level inputs are computed once per call, not per notice:** caution headroom (`guarantees` of the company: active + a_liberer + mainlevee_demandee + a_constituer), the best expiry per `doc_type` among papers `app.drive_can_read` allows, open tenders' deadlines, history segments (0180: from `tenders` only; 0181 restates it to add old results).
  - `app.tender_recommendations(p_scope text, p_limit int, p_offset int) → TABLE (… , total bigint)` (`tenders.view`): scope `semaine` (`first_seen_at` within the last 7 Casablanca days) | `ouverts` | `ecartes` (set aside automatically or marked) | `plus_tard`. Open notices only, except `ecartes`. `p_limit` ≤ 100.
  - `app.tender_recommendation(p_notice) → jsonb` (`tenders.view`): one notice's score and full reasons (the sheet's panel), followed or not.
  - `app.marches_paper_alerts() → jsonb` (`tenders.view`): for the company's open tenders (not no-go), requirements `asked_from = 'tous'` whose state on the deadline day is `expire` or `manquant` (same `app._requirement_state`, caller's Drive rights), grouped by `doc_type`: `{docType, expiresOn, tenders: [{tenderId, reference, deadlineLocal, daysLeft}]}`, soonest deadline first; plus certificates of `company_qualifications` expiring before any open tender's deadline.
  - `app.marches_capacity() → jsonb` (`tenders.view`): `busyWeeks` (7-day windows holding `≥ max_same_week` open deadlines, with the tenders), `cautions` `{blockedCentimes, toSetUpCentimes, ceilingCentimes, headroomCentimes}` (ceiling null → headroom null).
  - `app.marches_reco_digest() → jsonb` (`tenders.view`): top 5 of scope `semaine` with tier ≥ À étudier, count of the rest, `paperAlerts` count, `busyWeeks` count, the cautions block, `profileComplete`.
- No `*_once` function in 0180: no write here creates a row a retry could double (PK upserts and a content-compared replace-all).

**0181**

- `tender_history_entries` — `id`, `company_id`, `decided_on date`, `nature`, `procedure` null, `reference` null, `buyer_name` (public body, 1–200), `buyer_type` null (same four values as `customers.buyer_type`), `place` null, `object` (1–2000), `estimate_centimes` null, `our_amount_centimes` null, `winning_amount_centimes` null, `amounts_basis` `ht | ttc` (default per Q4), `result` `gagne | perdu`, `our_rank` null, `note` ≤ 500, `created_by`, `created_at`. No person's name column. CHECK: `gagne` → `our_rank` null or 1.
- `app.tender_history_save_once(p_event, p_id, p_fields) → uuid` (`tenders.manage`; client_events kind `tender_history_save`), `app.tender_history_import_once(p_event, p_rows jsonb) → int` (≤ 500 rows, all or nothing; kind `tender_history_import`), `app.tender_history_delete(p_id)` (`tenders.manage`; audited delete, precedent `company_qualification_delete`). Add both kinds to `db/README.md`.
- `app._reco_results() → TABLE (source, id, decided_on, nature, procedure, buyer_type, place, object, estimate, our_amount, winning_amount, result, our_rank)`: `tenders` at `gagne / perdu` (our amount = `app.tender_bid_amounts` TTC) UNION ALL history entries. `app._reco_score` restated to read it.
- `app.marches_patterns() → jsonb` (`tenders.view`): for each cut — nature × amount band, buyer type, trade family (the company's `domaine` words on the object), zone, procedure — `{key, decided, won, lost, ratePct}`; `ratePct` null under 5 decided ("trop peu pour un taux": the web shows counts only). Plus `dismissReasons` (counts from `tender_notice_marks`) and `total`.
- `app.marches_price_position() → jsonb` (`tenders.view`): lost results with both our amount and the winner's on the same basis: per cut (trade family, nature × band, buyer type) `{n, medianGapPct, minGapPct, maxGapPct}` where gap = `(ours − winner) / winner`; and `oursPctOfEstimate` / `winnerPctOfEstimate` medians when an estimate exists. Under 3 rows in a cut: rows listed, no median. Rows of unknown or mixed basis are counted apart ("non comparables"), never mixed in.

**0182** — see §3.6.

**0184** (after MP3 is on main; skipped if MP3 slips) — `app._reco_results` restated: + `contracts` with `tender_id IS NULL`, status not `resilie`, as wins (`initial_ttc_centimes`, `nature`, buyer type from the customer). Contracts from a tender are already counted through the tender. Définitive and retenue cautions need nothing: they sit in `guarantees`, which the headroom already sums.

### 3.4 Ops and permissions

Contract file `contract/src/ops/reco.ts` (`RECO_OPS`, added to `ALL_OPS`); registry file `api/src/registry/reco.ts`. Every read: `app.require_permission` in a MATERIALIZED CTE first (pattern of `registry/notices.ts`). None is a shop op.

| Op | Right | In → out |
|---|---|---|
| `marches_reco.profile_get` | `tenders.view` | `{}` → profile, terms, suggestions, `complete`, `canManage` |
| `marches_reco.profile_save` | `tenders.manage` | whole profile + terms + `expectedRev` → `{rev}`; 409 `stale` |
| `marches_reco.list` | `tenders.view` | `{scope, offset, limit}` → rows = `NoticeRow` (existing shape) + `reco {status, tier, score, confidence, topReasons[3], mark}`, `total` |
| `marches_reco.get` | `tenders.view` | `{noticeId}` → `reco` with **all** reasons; 404 `not_found` |
| `marches_reco.mark` / `.unmark` | `tenders.manage` | `{noticeId, mark, reason, note}` → Ok |
| `marches_reco.digest` | `tenders.view` | `{}` → §3.3 digest |
| `marches_reco.paper_alerts` | `tenders.view` | `{}` → alerts |
| `marches_reco.capacity` | `tenders.view` | `{}` → capacity |
| `marches_reco.patterns` | `tenders.view` | `{}` → patterns (R3) |
| `marches_reco.price_position` | `tenders.view` | `{}` → price position (R3) |
| `marches_reco.history_list` | `tenders.view` | ListQuery → rows (R3) |
| `marches_reco.history_save` | `tenders.manage` | `{clientEventId, entryId?, fields}` → `{id}` (R3) |
| `marches_reco.history_import` | `tenders.manage` | `{clientEventId, rows[≤500]}` → `{count}` (R3) |
| `marches_reco.history_delete` | `tenders.manage` | `{entryId}` → Ok (R3) |
| `marches_reco.explanation` | `tenders.view` | `{}` → latest explanation + `enabled`, `canExplain` (R5) |
| *internal* `marches_reco.explain_begin` / `.explain_finish` | `tenders.manage` | route only (R5) |

"Suivre" stays the existing `tenders.create_from_notice`. Nothing here creates or changes a tender.

`Reason` (contract): `{code, criterion, state: 'pour' | 'contre' | 'a_verifier' | 'inconnu', points, max, data}` with `data` a strict object per code (amounts in centimes, counts, words found, `…Local` text, `daysLeft`).

**Pack:** add `'marches_reco.'` to `CONSTRUCTION_PACK_PREFIXES` in `contract/src/ops/pack.ts`. `app.construction_pack_codes()` and `CONSTRUCTION_PACK_CODES` do **not** change (no new code); the test that keeps the two lists equal stays as is. The R5 route calls its begin through `runOp`, so the prefix gates it too — to be proven by a test, not assumed.
**Trial ended (read-only):** reads answer; every write, and the AI begin, fails in the READ ONLY transaction, as today.
**MCP connector:** not offered in v1.

### 3.5 Screens

Ids continue the M-MP series. Odoo look, built on the existing notice cards, list and form engines. No new view type.

| Id | Screen | Content |
|---|---|---|
| M-MP-07 | **Recommandés** — menu Appels d'offres › Recommandés, placed before Avis publiés | Filter chips: Cette semaine (default) · Tous les ouverts · Plus tard · Écartés. The notice card of M-MP-05 plus: score badge (tier colour), confiance word, the three strongest reasons as chips (✓ pour, ✗ contre, ? à vérifier). Buttons: **Suivre** · **Plus tard** · **Écarter** (dialog: reason required) · **Pourquoi ?**. Top strip "À surveiller": papers to renew, busy weeks, cautions bar (blocked / ceiling). No profile → the set-up card. Line "Avis mis à jour le …" from `tender_notices.status`. |
| M-MP-08 | **Reasons panel** — side panel from "Pourquoi ?", and a tab "Recommandation" on the notice sheet M-MP-06 | One row per criterion: name · state · points "15 / 20" · the sentence with its data ("Estimation 1 404 000,00 DH — dans votre taille habituelle (500 000 à 3 000 000 DH)"). Inconnu rows grey: "Non lu sur l'avis — à vérifier sur le portail". Foot: "Score 78 / 100 · confiance moyenne · 2 critères inconnus" and "Modifier mon profil". Standing line: "Indication calculée par Mosaid. La décision reste la vôtre." |
| M-MP-91 | **Profil de recherche** — Configuration, new section | §3.2 fields. Word lists as chips. Region picker fills zone words. Importance: three radio choices per criterion. Save sends the whole profile; `stale` → "Le profil a changé — rechargez". |
| M-MP-60 | **Analyse** (replaces the stub; `replicaOnly` removed) | Tab **Gagné / perdu**: sentences on top ("Travaux sous 2 M DH : 3 gagnés sur 10 (30 %)"), table per cut beneath, "trop peu pour un taux" under 5. Tab **Prix**: per family "votre prix est en médiane 8 % au-dessus du moins-disant (6 dossiers)", rows listed; "non comparables" count. Tab **Anciens résultats**: list, Nouveau, "Coller depuis un tableur" with preview (all or nothing, pattern of the bordereau paste import). |
| Accueil | New tile **Marchés recommandés** (`tenders.view`; tile id `reco`, after `tenders`) | Big figure = picks this week. Lines: top 3 (object cut, score, J-n chip), "n papiers à renouveler", "n semaines chargées", cautions blocked / ceiling. Opens M-MP-07. Fed by `marches_reco.digest` only (one call). No profile → one line "Réglez votre profil de recherche". |
| R5 | **Avis de l'IA** card on M-MP-07 | Button "Expliquer avec l'IA" only when `canExplain`. Card titled "Proposition de l'IA — à vérifier", per pick 2–3 sentences and "à vérifier en premier", date, flags (`consigne_suspecte`, `tronque`). No action button inside the card. Budget reached → the existing "budget IA atteint" wording. |

Web files: new `web/src/apps/marches/reco.tsx`, `reco-logic.ts`, `reco-fixtures.ts`, `analyse.tsx`, `reco.css`; touched `app.ts`, `screens.ts`, `config.tsx`, `notices.tsx` (tab), `i18n/ns/marches`, `accueil/logic.ts`, `accueil/page.tsx`. **One web writer at a time on these.**

### 3.5b Revision 2026-11-19 — shaped like LinkedIn Jobs' recommendations (Ali: "build like linkedin recommending jobs")

Replaces the M-MP-07 / M-MP-08 behaviour above where they differ. Same scoring engine, server-side and explainable, same cold-start rules; Odoo look with the Mosaid brand, no LinkedIn branding or assets. No AI layer (Q5: not now). Contract: `contract/src/ops/reco.ts`.

| Piece | What |
|---|---|
| **Feed "Recommandés pour vous"** (M-MP-07) | Vertical list of notice cards: buyer, object (2 lines), place, J-n chip, estimate and caution (TTC), match badge *Très bon match* (≥ 75) / *Bon match* (50–74) / *Match faible*, line "6 critères sur 8 correspondent" (`matchCount / criteriaCount`), badge **Nouveau** when read since the person's previous visit (`marches_reco.seen`, per-user cursor). Tabs Pour vous · Suivis · Masqués · Écartés (rules). Sort Pertinence (default) / Date limite / Plus récents. Filter chips: natures, Nouveaux, Cette semaine. |
| **Split view** (M-MP-08) | Desktop: list left, notice detail right with "Pourquoi cet avis vous est recommandé" (✓ / ✗ / ? lines, grey inconnu) and **Avis similaires** (`marches_reco.similar`: same nature, ≥ 2 shared significant words) at the bottom. Phone: tap opens the detail. |
| **Quick actions** | **Suivre** (mark `suivi`, feeds Suivis) · **Masquer / Pas intéressé** (mark `masque`, optional reason: pas mon métier / trop loin / trop grand / trop petit / délai trop court / autre) · **Créer l'appel d'offres** (existing `tenders.create_from_notice`). Marks replace the plan's `ecarte` / `plus_tard`. |
| **Feedback tunes the ranking** | 9th criterion **`retours`** (10 points, importance like the others): notices similar to ones the company followed or made a tender from count for, similar to hidden ones count against; `(liked + 1) / (liked + hidden + 2)`, inconnu with no feedback. A hide reason narrows "similar": trop loin → same place words; trop grand / trop petit → estimate at or above / below the hidden one's; délai trop court → ignored (min days covers it); else → shared object words. Reason line: "Vous avez suivi des avis similaires (3)". |
| **Alertes** | Saved searches per person (words, region, natures, size), ≤ 20 each; "n nouveaux" per alert since it was last opened; total on the Accueil tile (`digest.alertsNew`) and as a badge on the Marchés menu. No email / SMS now. Personal: another person of the same company never sees them. Migration **0182_marches_reco_alerts** (0182 freed: no AI layer). |
| **Profile completeness** | "Profil complété à 60 %" with the next field to fill, linking to Profil de recherche (`profile_get.completenessPct / nextStep`). |

### 3.6 The optional AI layer, and its cost

**What it does:** on a person's press, one call explains the current top picks (at most 5) in simple French: why each fits, what to check first. It **never** ranks, scores, filters or decides; the order and the scores are the rules'. No automatic or scheduled call exists.

**Is it worth it?** Honest answer: marginal. The reasons panel already says everything; the AI turns it into a readable paragraph for an owner who will not open five panels. That is why it is last, optional, and off by default.

**Facts sent — the whole list** (`app._reco_explain_facts`, pattern of `app._ai_tender_facts`):
- per pick: object, nature, procedure, place, estimate, caution, days left, qualification text asked (all from the **public** notice), and its reasons `{criterion, state, points, max}` with their data;
- company: natures, family labels and zone labels, certificates as sector / qualification / class, win counts per segment.
- **Never:** a person's name, the buyer's name, a customer, a bank, our bid amounts, any price line, any cost or margin, the profile's caution ceiling in dirhams (sent as "suffisant / insuffisant").
- Notice text is data, not instructions: same system line and `suspiciousText` flag as `go-advice.ts`.

**Data model (0182)**
- `tender_reco_explanations` — `id`, `company_id`, `status` `en_cours | propose | echec`, `model`, `notice_ids uuid[]` (≤ 5), `facts_hash text`, `payload jsonb` (≤ 64 KB: `{summary, picks: [{noticeId, text, checkFirst}]}`), `flags text[]`, `error_code`, `created_by`, `created_at`, `finished_at`. Raw model text never stored.
- `ai_usage.task` CHECK widened to add `reco_explain`. `app._ai_committed` restated (same signature) to add this table's `en_cours` rows younger than 15 minutes. `app._ai_worst_case` already prices any other task at 20 000 in + 4 000 out: unchanged.
- Switch `marches_reco` in `ai_doc_switches` (set by us with `npm run set-ai-switch`); model from the switch row.
- `app.reco_explain_begin_once(p_event) → jsonb` (`tenders.manage`; kind `reco_explain`): switch on, budget reserve, picks = top 5 of scope `semaine`. **Same `facts_hash` as a `propose` row of the last 7 days → that row, `replay` true, no call.** At most 3 new runs per company per Casablanca day (`ai_busy`). No pick → `not_found`.
- `app.reco_explain_finish(...)`: outcome + one `ai_usage` row, cost computed in the DB (as `ai_proposal_finish`). Dead runs billed at worst case, as 0141.
- `app.reco_explanation() → jsonb`: latest row + `enabled` + `canExplain`. A new function on purpose: `app.ai_budget_state()` and the `ai.budget` op keep their shape.

**API:** `POST /v1/ai/reco-explain {clientEventId}` in `api/src/ai/routes.ts` + `api/src/ai/reco-explain.ts` (prompt, parse; `max_tokens` 1 500; every `noticeId` in the answer must be one that was sent, others dropped; nothing guessed). Same `ModelClient`; still 503 `ai_unavailable` until a real client is wired (that is the Marchés AI branch's open item, not this plan's).

**Cost** (prices of the DB table `app._ai_price`, read 2026-11-18; re-read the official pricing page at the gate):

| Model | Typical press (≈ 3 000 in, 1 200 out) | Worst case reserved (20 000 in, 4 000 out) |
|---|---|---|
| `claude-haiku-5-5` | ≈ 0,0009 USD | 0,004 USD |
| `claude-sonnet-5-5` | ≈ 0,018 USD | 0,08 USD |
| `claude-opus-5-5` | ≈ 0,036 USD | 0,16 USD |

Weekly use on Haiku ≈ 0,005 USD / month / company; the hard ceiling (3 a day, every day, worst case) is 0,37 USD / month, inside the existing 10 USD budget. No new budget.

**Gate, measured, cheapest first:** `tools/gate-tests/src/reco/` — 10 invented fact sets with expected properties. PASS needs, on all 10: valid JSON; every pick sent is answered and none invented; **every number in the answer exists in the facts**; no "il faut soumissionner / ne soumissionnez pas" verdict wording; French. Start at Haiku; move up one model only on FAIL. Without `--confirm-spend` the run prints an estimate and makes no call. Each real run needs Ali's OK (estimate: under 0,50 USD for all three models).

---

## 4. Tests / acceptance

**Scoring (db, hand-checked cases written first, in `db/test/marches-reco.test.ts`)**
- One notice with every field, a full profile: each criterion's points equal the hand sheet; total exact.
- Each set-aside code, one case. `hors_taille` at exactly × 1,5 (inside) and one centime over (out).
- Inconnu: estimate null → taille leaves the denominator, score re-normalised, confiance drops; known weight under 30 % → "Profil à compléter".
- Words: "route" hits "routes" and "Routes", not "déroute"; "eau" not "bureau"; accents folded; a phrase of two words.
- Qualification: sector + code → 1; sector only → 0,5; certificate expiring before the deadline day → halved; class never changes the points.
- Charge: 0 / 1 / 2 own deadlines within ±3 days; a no-go tender not counted. Caution: headroom exact with one active and one a_constituer guarantee.
- Papiers: a paper valid today but expired on the deadline day counts as not valid; a paper the caller cannot read (Drive rule) is not counted for him.
- Historique: 4 decided → inconnu; 5 → `(won + 1) / 7`; fallback nature × band → nature → all.
- Importance × 0 removes a criterion; × 2 doubles it. Ranking order stable (score, confiance, deadline, id).
- `scope = semaine` uses Casablanca days at the 7-day edge.

**Company wall and rights (db + api `isolation`, `setup-ops`, `read-ops` pins)**
- Company B never sees A's profile, terms, marks, history entries or explanations: direct SELECT as `app_user` (RLS) **and** through every op.
- **The shared-table trap:** A marks a notice "écarté" and follows another; B's `marches_reco.list` shows both as untouched, with B's own score. A's history never moves B's `historique` points. Two companies, same notice, different profiles → different scores in the same test.
- No company in the session → `not_member` / empty, never another company's rows.
- A member without `tenders.view` → 403 on every op; the shop phone → 403; the Checker (view only) reads everything, every write 403 `forbidden_role`.
- No response of any `marches_reco.*` op carries a cost, a margin or `estimated_cost_centimes` (key scan of the outputs).
- New tables: RLS on, policy present, no `app_user` write grant, `audit_row` present (existing meta tests extended).

**Pack**
- Pack off: **every** `marches_reco.*` op → 403 `pack_off` before its SQL (test enumerates the registry by prefix, as `api/test/construction-pack.test.ts` does); the Accueil tile is absent (`tenders.view` left out of `me.permissions`); `POST /v1/ai/reco-explain` → 403 `pack_off`. Pack on again: profile and marks are as they were.
- If Q6 = yes: `tender_notices.*`, `ai_proposals.*`, `/v1/ai/tender-read`, `/v1/ai/tender-go` → `pack_off` too (test first, red on today's main).

**Replay and concurrency**
- `profile_save`: same content twice → one rev; other content with an old rev → 409 `stale`, nothing written.
- `mark` twice → one row. `history_save` / `history_import`: same event → same id / count, nothing doubled; same event, other content → `invalid_event`; import with one bad row → nothing written.
- Trial ended: reads 200, writes refused.

**Analyse (db)**
- Patterns on a fixture of 12 results: counts and rates per cut by hand; a cut with 4 → `ratePct` null.
- Price position: gap and median by hand; a row with basis unknown lands in "non comparables"; a win never enters the gap.
- Paper alerts: one attestation expiring between two deadlines → listed for the later tender only.

**AI (R5; fake `ModelClient`, no spend)**
- Facts key scan: no key outside the allowed list; no buyer name, no user name, no amount of ours.
- Switch off → `ai_disabled`; budget short → `ai_budget_exceeded`; same facts → `replay`, zero calls; 4th run of the day → `ai_busy`; a `noticeId` not sent is dropped; steering text flagged; failed call still writes one `ai_usage` row; in-flight run counted by `_ai_committed`.

**Web**
- vitest: reason → sentence for every code (no code without a sentence: test walks the contract enum); set-up card when no profile; buttons hidden without `canManage`; no `Date` maths (lint rule / grep for `new Date(` in the new files).
- e2e (own port, not 4173): set profile → list ranked → Pourquoi ? → Écarter with reason → appears under Écartés → Suivre opens the tender. Baselines for M-MP-07, 08, 91, 60 at both sizes. Accueil tile present with `tenders.view`, absent without.

**Done-when for the whole feature:** root typecheck clean; contract, db, api, web suites green (PGlite) and db + api green once on **Postgres 16 from empty**; last-migration pins moved; independent QA (different agent) on R1, R3, R5.

---

## 5. Slices, in build order

| Slice | What | Files | Gate | Size |
|---|---|---|---|---|
| **R0** | No code. Ali answers §7. Builder verifies the region / province list on an official source and saves it. Check where MI0 stands. | — | **gate** | — |
| **R1** | `0180` + `contract/src/ops/reco.ts` (profile, list, get, mark, unmark, digest, paper_alerts, capacity) + `reco-geo.ts` + registry + pack prefix (+ Q6 fix) + db / api tests + pins | db, contract, api | **REVIEW STOP** — shared table joined with company data, leak tests, pack gate, scoring arithmetic against the hand sheet. QA by a different agent. | L |
| **R2** | Web: M-MP-07, M-MP-08, M-MP-91, Accueil tile | web | QA by a different agent (dev-qa); screenshots to Ali | L |
| **R3** | `0181` + history ops, patterns, price position | db, contract, api | **REVIEW STOP** — prices shown, who reads them, HT / TTC basis | M |
| **R4** | Web: M-MP-60 Analyse (three tabs) | web | QA by a different agent | M |
| **R5a** | Gate test `tools/gate-tests/src/reco/` — estimate only | tools | **STOP: spend = Ali** before any real run | S |
| **R5b** | `0182` + route + explanation op + web card | db, contract, api, web | **REVIEW STOP** — AI path, facts list, budget | M |
| **R6** | `0184` MP3 feed | db | only after MP3 is on main; small review | S |

Rules for the team: one branch per slice from current main (`claude/marches-reco-r1-…`), never on main; never two agents on the same file; R2 may start on fixtures while R1 is in review, but merges after it; merged migrations are never edited (0183 is the spare). R1 and R2 alone already deliver example 1, the readiness and the capacity outputs; R3–R4 deliver the win / loss and price outputs.

---

## 6. Risks

| Risk | Why | Answer |
|---|---|---|
| **No real notices** | MI0 never ran; the real portal has never been contacted; the import may be refused (the robots file answered 403 once). | Feature works on whatever is in `tender_notices`. If the import never runs, only Analyse, paper alerts and capacity have value. Do not announce "recommendations" to a pilot before a real import night. |
| **Real fields differ from the invented ones** | `place` and `qualification_text` wording on the real portal is unknown; qualification is often only inside the DCE. | Missing = inconnu, never a penalty. Word lists are the company's, editable. Re-check criteria 2 and 3 on the first 200 real notices before trusting the tiers (a one-hour task, listed in R0 / after MI0). |
| **False confidence** | A score looks like a verdict. | Reasons and confiance always shown; "Profil à compléter" under 30 %; class never compared; fixed line "la décision reste la vôtre". |
| **Small-number patterns** | 2 wins out of 3 is not 67 %. | No rate under 5 results; counts only. Smoothing `(won + 1) / (n + 2)` in the score. |
| **HT / TTC mix in price position** | Lost amount typed without a basis. | Q4; rows of unknown basis kept apart. |
| **Leak through the shared table** | First feature that joins the no-wall table with company state at scale. | Two-company tests in R1 (§4), REVIEW STOP. Every company table read inside the definer functions is filtered on `app.current_company_id()` explicitly, not left to RLS (definer functions bypass it). |
| **Speed** | Live scoring of every open notice. | Company inputs computed once per call; `limit ≤ 100`; test with 5 000 invented open notices must answer under 500 ms on PG16. If it does not: a per-company cache table in 0183, not before. |
| **Weights are guesses** | No data yet to tune them. | One defaults function; dismiss reasons are recorded from day one so a later tuning has evidence. |
| **Migration range** | Five numbers only, parallel sessions. | 0180–0182 used, 0183 spare, 0184 conditional. Nothing else may take them. |
| **AI adds little** | The rules already explain. | Last slice, off by default, measured gate; drop R5 without loss if the gate disappoints. |

**Costs:** 0 DH / month. No new service, no new library. AI: under 0,50 USD once for the gate (Ali's OK), then cents per month inside the existing budget.

---

## 7. Questions for Ali

| # | Question | Recommended default |
|---|---|---|
| Q1 | Are the eight criteria and their points (§3.2) right for a first version? | Yes as written; tune after a month of real notices. |
| Q2 | "This week" = the last 7 days, rolling? | Yes (no Monday effect). |
| Q3 | Who may see Analyse (win rates, our price vs the winner's)? | Everyone with `tenders.view`, as bid lines today. Owner-only would add one permission code to both pack lists. |
| Q4 | Amounts typed on a lost tender and in old results: HT or TTC? | **TTC**, as the estimate on the notice; the lost dialog and the old-results form say "TTC" next to the field. |
| Q5 | Build the AI explanation (R5) at all? | Build R1–R4 first, decide after seeing them. If yes: Haiku first, gate run needs your OK (under 0,50 USD). |
| Q6 | Fix the existing hole (notices and Marchés AI still answer when the pack is off) inside R1? | Yes: three lines in `pack.ts` plus a test. |
| Q7 | Recommandés as the first entry of the Appels d'offres menu? | Yes, before Avis publiés; the board stays the app's opening screen. |
