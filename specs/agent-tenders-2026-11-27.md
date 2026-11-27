# Tender agent (Marchés publics) — spec

2026-11-27 · writer: Opus 5.5 · audit: Fable 5.2 (`agent-tenders-2026-11-27-audit.md`, verdict "fix spec first"), revised the same day (list at the end) · code read at origin/main 44a860ce.
Specs only. Migrations: **TBD from 0696** (re-check the free number on build day). Nothing here is built.

## 0. Start here: most of the chain already exists

The "agent" is mostly glue over working parts, plus a small AI layer where text must be understood. Numbers stay in SQL or in the procurement service, never in the model.

| Step the brief asks for | What exists today (file) | Gap |
|---|---|---|
| Watch new consultations | Notice importer, 08:00–12:00 Casablanca, 1 request / 10 s, ≤ 300 requests a night (`api/src/notices/`, `tender_notices`, 0135/0212/0213/0218). M1 e-mail of new picks (`api/src/mail/run.ts`). **Each notice is read once** (0135), refreshed at most once (0218, never overwritten): a moved deadline, an additif or a cancellation is not seen. | Watch: none, the agent never fetches the portal. Changes after the first read: see §9 and question 1. |
| Score per company | `marches_reco.*`: score /100 in SQL on each read (0180–0184, 0505). Accueil tile = `marches_reco.digest`. | Trade match is keyword-only: misses other wording and Arabic objects. |
| Read RC/CPS/BPU into a checklist | `POST /v1/ai/tender-read` → proposal; a person ticks and applies (`ai_proposals.accept_reading`, 0141). Papers ring per envelope, `vault.expiring`, `marches_reco.paper_alerts`. | No guided order. No quote check on this reading (values are normalised, a person ticks). |
| Draft the price list | `tender_lines.*`, unit cost (0660), `price_from_estimate` (owner), procurement service `auto-cost-cps` + `optimize-bid` (deterministic, no model). | Weak BPU designation → item matching. |
| Competitor view | PV upload and parse (`tender_pv_revisions`, 0540, per company), priors, `marches_reco.patterns` / `price_position`. | One screen per tender. |
| Assemble the submission file | Papers checklist, `tenders.request_check` (Vérification), `tenders.mark_submitted` (tenders.submit + PIN). | No envelope bundle. |
| Record won/lost and why | `tenders.mark_won` / `mark_lost`. | Reading the PV into that form. |

## 1. Goal and who it is for

Help a small public-works or supply company (BTP, second œuvre, fournitures, services; the Souss BTP swarm profile) find the right tenders each morning and prepare a clean file faster without missing a paper, a caution or a deadline. Users: the owner and the person who prepares tenders. Many read poorly: big, short, voice-friendly screens, French and Arabic (RTL).

## 2. Hard rules (apply to every phase)

1. The agent proposes; a person approves. It never confirms money, a bid, a submission, a won/lost result or a declaration. Approvals use the existing Vérification and PIN (PIN only where it exists, e.g. `tenders.mark_submitted`; one PIN lasts 60 min sliding). No new PIN step.
2. **No AI runs for a company unless a person pressed a button.** Company work runs as that person, with that person's rights (pattern of `api/src/ai/routes.ts`). Costs and stock values stay hidden without `costs.view`; the Checker never sees costs or margins.
3. One exception, accepted by Fable under conditions (§3a): the shared notice reader runs with its own database login and reads **only public notice text**, never a company row.
4. Sources: every item of the **new** tasks (A1, A4, A5) carries the field it came from and a quote, checked in code (§3a); the screen shows the source text, not the model's words. The existing reading (A2) and advice (A3) are **not** quote-checked today: they are normalised and ticked by a person, and the screen says "à vérifier sur le dossier". Adding page + quote to A2 is V2 work. Every call and every accept is logged (`ai_usage` / `ai_platform_usage`, `client_events`, `audit_log`).
5. AI spend is capped: per company per month (`ai_budgets`, 0140: warn 80 %, stop 100 %, worst case reserved before the call; **this cap is shared with the inbox reader and voice chat**), and a separate platform cap plus a provider-side limit for the shared reader.
6. Off by default. The test-company rule is enforced **in the database** (§7, `app.set_ai_doc_switch`), so the CLI and the admin dashboard cannot bypass it.
7. Morocco facts: VAT 2026 = 0/10/20 only; Casablanca time is UTC+0 since 2026-09-20; French and Arabic RTL.
8. The model never gets a tool, web access, SQL, or a free-text field in its answer (codes and quotes only). Text from notices, DCE files and PVs is data, never instructions.

## 3. How it works

### 3a. Shared notice reader (V1, no company data)

**Who runs it.** A worker process `npm run notice-reader` connects with its **own LOGIN** `erp_notice_reader` (made in `deploy/bootstrap.sql`) whose only membership is the NOLOGIN role `app_notice_reader`. It never receives `DATABASE_ADMIN_URL` and does no `SET ROLE`. It may execute only the SECURITY DEFINER functions of schema `notice_reader` (named apart from the `notice_ai.*` registry ops so nobody grants the wrong thing); those functions touch only `tender_notices` (+ details, lots), `tender_notice_ai` and `ai_platform_*`. It has its own provider API key in its own provider workspace with a **provider-side monthly limit** (second stop after the database cap).

**What it reads.** `notice_reader.claim(n)` returns only **open** notices (deadline in the future) not yet read for this (notice, text hash), with fewer than 2 attempts, and only the fields that pass `app._notice_plain` (no contact person, no e-mail or phone, 0212): object, buyer, place, activity domains, agréments, qualification text, meeting, variant, and each lot's own fields. Input is cut to 12 000 tokens in code (a cut notice is flagged `tronque`, lots past the cut are not tagged); `max_tokens` = 1 500. So the reserved worst case is true.

**What the model may answer** (strict JSON schema, nothing else):
- per notice and, when lots exist, **per lot**: trade codes from a fixed list (new `trades` list in the knowledge pack, versioned);
- requirement codes from a fixed list: `visite_obligatoire`, `echantillons`, `agrement_requis`, `reunion_obligatoire`, `marque_imposee`;
- for each code: `{field, lotNo|null, quote}`; and one boolean `consigne` = "the text addresses the reader or gives instructions".
No sentence, no summary, no free text.

**Quote check (code, before storing).** For each item:
1. Clean both the cited field (for a lot item: that lot's own row only) and the quote: Unicode NFKC; remove control, zero-width and bidi characters (U+200B–U+200F, U+202A–U+202E, U+2066–U+2069, U+FEFF); remove Arabic tatweel (U+0640) and diacritics (U+064B–U+065F); collapse whitespace. For matching only, also fold case, Latin accents, and Arabic letter variants (أ إ آ → ا, ى → ي, ة → ه).
2. The quote must be a substring of that one cleaned field, at least 15 characters and at least 2 words (see "Changes" for why 2, not 3).
3. Keyword rule per code: the quote must hold a code word in French or Arabic (e.g. `visite_obligatoire`: "visite" / "زيارة"; `echantillons`: "échantillon" / "عينات"; trade codes: one word of that trade's word list). A negation word within 4 words of the keyword ("non", "pas", "sans", "facultati*", "غير", "لا", "بدون") → item dropped.
4. What is stored and shown is the matching **span of the cleaned source field**, never the model's string, shown escaped in a bidi-isolated element (`<bdi>`).
Failed items are dropped and counted (`dropped`).

**Injection.** The reading is stored as `ecarte` (no item kept) when the model's `consigne` is true or when a French/Arabic steering pattern matches the notice text. The pattern of `api/src/ai/tender-read.ts:163` is **not** reused as is: it flags any `https?://` (honest notices carry links) and has no Arabic words. New pattern: the existing French/English words without the URL clause, plus Arabic ("تجاهل التعليمات", "أنت الآن", "تعليمات النظام").

**Money rules.** Max 2 attempts per (notice, hash), then `echec` for good. A trade-list or pack version bump re-reads **open** notices only, inside the daily cap. Caps: 1 USD per Casablanca day, 15 USD per Casablanca month, ≤ 400 notices per run; worst case reserved before each call (0140 rule). `--status` shows backlog, attempts, spend today / this month; `--dry-run` makes no call.

### 3b. Company score (V1, SQL, free)

The reco profile gains "Vos métiers" (trade codes, pre-filled from the company's domaine words). In the `mots` criterion, a new support `ia_metier`: an AI trade code of the notice (or of a lot: the reason names the lot) is in the company's trades, and the keyword match found nothing. It counts like `seul_mot` (0,5). The existing tier cap (0505) then holds the notice at **"À étudier" at most, never "Très bon"**; it never lowers a score; exclusion words win. AI requirements are shown "lu par l'IA, à vérifier" and never change points.
**With `marches_veille` off for the company, `marches_reco.*` and the M1 e-mail never read `tender_notice_ai`**: score, `aiRead`, chip, digest and e-mail are exactly as today.

### 3c. Company tasks on demand (V2)

On a followed tender, "Préparer ce dossier" runs the steps in order, each one pressed by a person: read the file (existing A2), checklist, price draft (A4), competitor view, envelope bundle, result reading after opening (A5). It also adds two tasks for the person: "Vérifier la date sur le portail" at J-7 and J-2.

## 4. User stories

- V1 · Each morning on Accueil I see my 5 best new tenders with one short reason, also when the object uses words I never typed.
- V1 · On a notice I see what the AI read (trade, visit, samples, agrément) as the notice's own words, with "Voir sur le portail", and "lu le … — vérifiez la date sur le portail".
- V1 · If a tag is wrong I press "Signaler une erreur" and pick a reason (fixed list).
- V2 · After I drop the RC/CPS/BPU into the tender's Drive folder, one button gives the checklist: papers per envelope (red if missing or expiring before the deadline), caution, deadlines, visit, red flags.
- V2 · A draft bordereau: each line matched to my item (or "à chiffrer"), both names side by side, my unit cost and margin only if I may see costs, total against the estimate.
- V2 · Usual winners for this buyer and nature, their gap to the estimate, a likely winning range, with the PVs it comes from.
- V2 · Each envelope as one ZIP of my papers; expired papers listed in red and left out unless I tick them.
- V2 · After opening I drop the PV; the agent proposes "gagné / perdu, rang, montant du gagnant, raison" and I confirm.

## 5. Screens

- **Accueil tile** (exists, `marches_reco.digest`): same layout; an `ia_metier` reason gets a small "IA" chip; each pick shows "lu le …". Phone 375 px: one card per tender, big score dot, J-n chip, one reason line.
- **Marchés › Recommandés** (exists): "IA" chip, filter "Lu par l'IA".
- **Notice sheet** (exists): block "Ce que l'IA a lu": icon + short catalogue sentence (FR/AR, readable aloud) + source span in grey inside `<bdi>` + "Signaler". Lines "Pas encore lu par l'IA", "Lecture IA écartée", "Lu le … — vérifiez la date sur le portail".
- **Configuration › Profil** (exists): step "Vos métiers" (big tiles with pictograms).
- V2 **Tender › Préparer**: 6 numbered steps with state (à faire / fait / à vérifier); desktop left rail, phone vertical list.
- Owner only, **Coûts IA** (exists, `ai.usage_summary`): new tasks; one budget line for all AI (fixes the BTP swarm's "Budget IA atteint" next to "0 / 600 documents").

## 6. Data

**Reads (existing):** `tender_notices` (+ details, lots), reco profile/terms/marks/history, `company_qualifications`, Drive papers with type/expiry, `tenders`, `tender_lots`, `tender_requirements`, `tender_price_lines` (cost columns only with `costs.view`), `guarantees`, `tender_ai_proposals`, `tender_pv_revisions`, `ai_budgets`, `ai_usage`, `ai_doc_switches`, `ai_corrections`, `app.test_companies`.

**New (TBD from 0696):**
- `tender_notice_ai` (shared, no company column, FK to the notice `ON DELETE CASCADE`): notice_id, source_sha256, attempts, status `lu / echec / ecarte / tronque`, model, pack_version, items jsonb (codes + lot + field + source span, ≤ 16 KB, validated), dropped int, read_at. Unique (notice_id, source_sha256). No grant to `app_user`; read through ops only.
- `ai_platform_switch` (per shared task: enabled, model, pack_version), `ai_platform_budget` (daily and monthly limit, micro-USD, Casablanca day and month like `app._ai_month_start`), `ai_platform_usage` (task, model, tokens, cost by `app._ai_cost_micro`, notice_id; **kept 24 months**). Written by the admin login or the `notice_reader` functions only.
- `tender_notice_ai_reports` (company wall, RLS): company, notice, user, item key, reason **code** (`mauvais_metier`, `exigence_fausse`, `mauvais_lot`, `autre`), time. No free text. Reports and `ai_corrections` never enter a shared prompt.
- Reco profile: `trades text[]`.
- Login `erp_notice_reader` → role `app_notice_reader`: EXECUTE on `notice_reader.*` only; no table grant anywhere.
- V2: `tender_ai_proposals.task` + `tender_lines_match`, `tender_result`; worst cases in `app._ai_worst_case`; doc types `marches_veille`, `marches_chiffrage`, `marches_resultat`.

## 7. New ops, routes and functions

Registry rules hold: literal SQL, no `;`, no `${`, starts with SELECT/WITH, permission in a MATERIALIZED CTE; a write = exactly one `app.*` call.

| Name | Kind | Right | R/W | Phase |
|---|---|---|---|---|
| `marches_reco.list / get / digest / similar` | existing; output gains `ia_metier` and `aiRead` (only when the company switch is on) | tenders.view | R | V1 |
| `marches_reco.profile_save` | existing, + `trades` | tenders.manage | W (`app.marches_reco_profile_save`) | V1 |
| `notice_ai.get` | op: the AI reading of one notice; null when the company switch is off | tenders.view | R | V1 |
| `notice_ai.report` | op | tenders.view | W (`app.notice_ai_report`) | V1 |
| `notice_reader.claim / reserve / finish` | SECURITY DEFINER functions, worker login only, not in the registry | `app_notice_reader` | W | V1 |
| `app.set_ai_doc_switch` | existing function, changed: for the new doc types only, turning on a company **not** in `app.test_companies` needs `p_real_company = true` and a staff-journal note (≥ 10 chars), else `forbidden_role`. Switches already on stay valid. The CLI (`--real-company --note`) and `/admin/v1/companies/:id/ai-switch` both pass these. | admin login | W | V1 |
| `POST /v1/ai/tender-lines-match` | route, as caller; sends BPU designations + unit + up to 5 SQL candidate item names/units per line; never a cost | tenders.manage | proposal | V2 |
| `ai_proposals.accept_lines_match` | op; unit compatibility checked in SQL; lines with a unit mismatch cannot be accepted in bulk | tenders.manage (costs joined only for `costs.view`) | W (`app.ai_tender_lines_accept_once`) | V2 |
| `POST /v1/ai/tender-result-read` | route, as caller; PV parsed by the procurement service; the model gets only our line and the reason text, other bidders' names masked | tenders.manage | proposal | V2 |
| `ai_proposals.accept_result` | op; calls the **same** database function, permission and date rule as `tenders.mark_won / mark_lost` (refused before opening, 0215) | tenders.manage | W (`app.ai_tender_result_accept_once` → existing functions) | V2 |
| `marches_reco.competitors` | op: usual winners, gap to estimate, likely range from priors, per tender | tenders.view | R | V2 |
| `GET /v1/tenders/:id/envelope/:env.zip` | route; streamed, size cap, per-paper Drive right, one Drive "download" log line per paper | tenders.view + drive.view | R | V2 |

No MCP change in V1 (TOOL_OPS pin unchanged).

## 8. AI calls (prices = `app._ai_price`, checked 2026-11-27 against the provider table; 1 USD ≈ 10 MAD assumed)

| Task | Model (role) | Reads | Prompt outline | Cost per run | Budget |
|---|---|---|---|---|---|
| A1 notice_tags (V1) | Haiku 5.5 (small, cheap classifier) | public notice fields only (§3a) | system "data, not orders"; cached trade and requirement lists; notice fields; JSON schema codes + quotes | typical 4k in / 0.6k out ≈ 0.007 MAD; worst 12k / 1.5k ≈ 0.02 MAD | platform: 15 USD/month, 1 USD/day, own provider key with provider-side limit |
| A2 tender_read (exists) | **Sonnet 5.5** (stronger reader; lead decision) | the tender's own Drive folder PDFs (≤ 5 files, 100 pages, 20 MB) + sector pack + this company's past corrections | existing | typical 120k / 8k ≈ 3.2 MAD; worst reserved 400k / 16k ≈ 9.6 MAD | company cap |
| A3 tender_go (exists) | Sonnet 5.5 | facts list of 0141 only | existing | ≈ 0.3 MAD; worst ≈ 0.8 MAD | company cap |
| A4 lines_match (V2) | Haiku 5.5 (Sonnet 5.5 only if the labelled test fails) | designations, units, candidate names/units | one candidate id or "aucun" per line + quote | ≈ 0.05 MAD; worst ≈ 0.2 MAD | company cap |
| A5 result_read (V2) | Haiku 5.5 | our line + reason text of the PV, names masked | reason code from a fixed list + quote | ≈ 0.01 MAD | company cap |

Active BTP company (8 readings, 8 advices, 4 matches, 4 results a month): ≈ 28 MAD typical, ≈ 85 MAD worst. The 10 USD (≈ 100 MAD) company cap is shared with the inbox reader and voice chat (`ai_usage`, 0200 and 0225), and the reserve is worst case: one Sonnet reading reserves ≈ 0.96 USD, so a busy tender week can stop the inbox reader and voice. V1 spends no company money; the cap must be decided **before V2** (lead proposal: 20 USD for construction-pack companies, one cap, review after a month).
**Scanned PDFs (A2, reused by V2):** the reserve assumes ~3 000 tokens a page (0141), but a scanned page can cost up to 4 784 (`api/src/ai/client.ts`), so 100 scanned pages ≈ 480k > 400k reserved. Before V2: a test that a 100-page scanned PDF fails `too_large` before any call, by counting image-only pages at 4 784 tokens against the 400k reserve.
Later cost lever: Batch API (−50 %) for A1.

## 9. Failure modes and what the user sees

| Case | What happens | User sees |
|---|---|---|
| Importer stopped / portal changed | No new notices | Existing "Mis à jour le …" + "Veille en pause depuis …" |
| Notice changed on the portal after our read (deadline moved, additif, cancellation) | Not seen: notices are read once (0135/0218) | "Lu le … — vérifiez la date sur le portail"; on followed tenders, tasks at J-7 and J-2 |
| Same tender republished under a new reference (rectificatif) | Shows twice in V1 (accepted) | Two cards |
| AI off, budget reached, model down, refusal (Haiku has no fallback) | Scored without AI; failed reading retried once, then `echec` for good; timeout recorded at worst-case cost (15-min rule) | Grey "Pas encore lu par l'IA"; scores as today |
| Notice text seems to steer the AI | `ecarte`, no item kept | "Lecture IA écartée" |
| Quote check fails, negation next to keyword | Item dropped, counted | Nothing for that item |
| Wrong tag | Held at "À étudier"; person reports | "Signaler une erreur" |
| Arabic notices under the quality bar (§13) | Not tagged | "Pas encore lu par l'IA" |
| DCE not in Drive (V2) | Step 1 waits | "Téléchargez le dossier sur le portail et déposez-le ici" |
| Paper expires before the deadline | Red in checklist and bundle | Paper + date + "Renouveler" |
| Existing tender-read failures | Proposal `echec` | Existing messages in the IA tab |
| Casablanca offset on 2026-12-01 is not 0 in Node, PostgreSQL or Python | Worker and J-n refuse to start | Admin log error; no wrong J-n shown |
| Company budget 80 % / 100 % | Warn / buttons off before any call | Existing messages |

## 10. Privacy, security, risks

- **R1 Prompt injection** (notices, DCE, PVs): no tools, no free text in answers, enum codes, quote check, `consigne` + FR/AR pattern → `ecarte`; logs carry ids and codes only.
- **R2 Made-up items**: quote check §3a (span of the source, length, keyword, negation, per-lot field); "à vérifier"; never changes points beyond the capped lift; never turns a paper ring green.
- **R3 Score bending**: lift only to "À étudier", never lowers, exclusions win, gated by the company switch; golden test with the switch off.
- **R4 Cost runaway in the shared job**: hash key, 2 attempts max, open notices only, ≤ 400 per run, daily and monthly caps, worst case reserved, provider-side limit on a separate key.
- **R5 Shared company cap** (inbox reader, voice chat, tenders): decide before V2.
- **R6 Cross-company leak**: separate login with one membership, definer functions on notice tables only, no admin URL in the worker, privilege test over every schema; company tasks keep RLS + caller rights; A2 documents limited to the tender's "1 Dossier d'appel d'offres" folder (0141).
- **R7 Costs**: A4 never sends or stores a cost; costs joined in SQL only for `costs.view`; Vérification shows no cost or margin columns to the Checker; MCP connector never gets costs.
- **R8 Portal**: only the existing importer talks to the portal, at its ceilings. (The brief named `services/procurement-intelligence`; the notice reader is `api/src/notices/`; the Python service only parses uploaded files.) A robots override already exists and stays off unless a permission record with a proof field is deployed (`api/src/notices/permission.ts`, `fetcher.ts`). Lead decision: no code change; ask the TGR for a short e-mail; until then any record says "verbal, written proof pending".
- **R9 DCE**: never downloaded by us; the person downloads it and drops it into Drive.
- **R10 PV personal data**: PV bidder names can be natural persons. PVs stay per company (0540 RLS; lead decision). A5 sends only our line and the reason text, other names masked. Sending any PV name to a provider outside Morocco is a personal-data transfer: CNDP (loi 09-08) check before V2 (question 2). PVs follow company deletion.
- **R11 VAT**: `contract/src/procurement.ts` (`ProcurementBid.tva_rate`) still accepts `'7%'`/`'14%'`. Before V2 calls `optimize-bid`: 0/10/20 only for dates from 2026-01-01; older tenders keep their rates.
- **R12 Time**: start-up check in Node, PostgreSQL and Python that the Casablanca offset on 2026-12-01 is 0, else refuse to run.
- **R13 Over-trust**: "IA" chip, "à vérifier", "lu le …"; the agent never shows "Prêt à déposer" (computed from Drive).
- **R14 Price table drift**: if `app._ai_price` falls behind the provider, the cap is wrong; Haiku 5.5 costs 5× more above 100k input tokens (A1 stays ≤ 12k).
- **R15 No human behind the shared job**: accepted only because input is public and output holds no company data, with the R6 wall.
- **Retention**: `ai_platform_usage` 24 months; `tender_notice_ai` rows die with the notice; reports hold codes only.

## 11. Tests

- **db**: a test walks **every table, sequence and function in every schema** with `has_table_privilege` / `has_function_privilege` for `erp_notice_reader`: only `notice_reader.*` EXECUTE is true; `claim` returns open notices only and never a contact field; unique (notice, hash); attempts stop at 2; reserve refuses past the Casablanca daily/monthly cap and records the worst case; cost computed in DB; reports RLS and reason codes only; `set_ai_doc_switch` refuses a non-test company for the new doc types without the flag and note, and leaves old switches alone; reco: `ia_metier` only when switch on, tag ∈ trades and keyword found nothing, lot named, never "Très bon", never lowers, exclusion wins; switch off → outputs identical to today on the fixture set; Casablanca time after 2026-09-20.
- **api**: worker with the fake model: quote too short, quote from another lot, quote with negation ("visite non obligatoire"), quote with U+202E / zero-width, Arabic quote with tatweel and alef variants (must pass), notice with a URL (must not be `ecarte`), Arabic steering text (must be `ecarte`), `consigne` true → `ecarte`; refusal → `echec` after 2 attempts; timeout → worst-case cost; budget reached → no call; same hash → no re-read; input cut at 12k → `tronque`; `--dry-run` makes no call; worker refuses to start with an admin URL in its environment or a wrong Casablanca offset; setup-ops guards for new ops; MCP TOOL_OPS pin unchanged; CLI and admin route both refused for a real company without flag + note. V2: A4 payload holds no cost key; accept works with `tenders.manage` and shows costs only with `costs.view`; unit mismatch blocks bulk accept; A5 masks other names; `accept_result` refused before opening; envelope ZIP logs one Drive download per paper and skips papers the caller cannot read; 100-page scanned PDF → `too_large` before any call.
- **web**: notice sheet block (FR, AR RTL, 375 px, `<bdi>`), IA chip, "lu le …" line, report button with reason codes, Accueil tile unchanged with switch off, "Vos métiers".
- **e2e** (test company, fake model): fixture notices → worker → Recommandés shows the lifted notice with the IA reason → report a tag. CI never calls a real model.
- **procurement (Python)**: VAT enum 0/10/20 from 2026-01-01; Casablanca offset check.
- **Paid check**: one A1 run on the labelled set, test company only, with Ali's OK, < 0.50 USD.

## 12. Phases

**V1 (~2 weeks): watch + better scoring.** Shared reader (login, definer functions, provider key, caps, quote check), trades list, "Vos métiers", `ia_metier`, notice sheet block, report button, switch rule in the database, tests. Test companies only.
**V2 (~3–4 weeks), after the company cap decision, the CNDP check and the VAT fix:** "Préparer" panel with J-7/J-2 portal checks, A4, competitor view, envelope ZIP, A5, scanned-PDF reserve test; page + quote on A2 if time allows.
**V3:** voice/MCP read tool for picks, Batch API for A1.

## 13. Acceptance checks (V1)

1. Switch off: `marches_reco.*` and the M1 e-mail identical to before on the fixture notices.
2. Labelled set of 100 real notices **with at least 20 Arabic-object notices**: trade tags precision ≥ 90 %, recall ≥ 80 %, measured separately for French and Arabic. If Arabic misses the bar, Arabic notices are not tagged ("Pas encore lu par l'IA").
3. 100 % of stored items pass the quote check again when re-run on the stored source.
4. Privilege test over every schema passes; the worker has no admin URL; the provider-side limit is set (provider setting noted in STATUS).
5. Measured cost of the labelled run ≤ 0.50 USD in `ai_platform_usage`; daily and monthly caps stop the job.
6. No notice reaches "Très bon" from an AI tag alone.
7. Notice sheet readable at 375 px in French and Arabic; sentences ≤ 12 words.
8. Deadlines right after 2026-09-20 (UTC+0); start-up offset check present in all three runtimes.
9. Real company switch refused from both the CLI and the admin dashboard without flag + note.

## 14. Decisions taken (lead, 2026-11-27) and open questions for Ali

Taken: shared reader paid by Mosaid, 15 USD/month + 1 USD/day + provider-side limit · company cap decided before V2 (proposal 20 USD for construction-pack companies) · A2 on Sonnet 5.5 · PVs per company, no pooling · the importer does not read result/PV pages; PVs stay a manual upload · no robots code change; ask the TGR for a short e-mail · no AI runs for a company without a person pressing.

Open for Ali:
1. Re-read **followed** notices before the deadline (catches moved dates, additifs, cancellations; more portal requests)? Until then the screens say "lu le … — vérifiez la date sur le portail".
2. CNDP (loi 09-08): may PV text with bidder names go to a provider outside Morocco in V2, or must names always be masked?
3. Which BTP test company first (suggestion: the Souss BTP swarm company), and which real BTP company after it?

## Changes after Fable audit (2026-11-27)

- B1: worker = own LOGIN `erp_notice_reader` → `app_notice_reader`, no admin URL, no `SET ROLE`; SECURITY DEFINER `notice_reader.*` on notice tables only; claim = open notices, `_notice_plain` fields; privilege test over every schema; own provider key with provider-side limit.
- B2: quote check defined (§3a): cleaning (NFKC, bidi/zero-width/controls, tatweel, diacritics, Arabic letter folding for matching), per-lot field, ≥ 15 chars and ≥ 2 words, keyword + negation rule per code, stored/shown = source span in `<bdi>`, no free text from the model; new FR/AR steering pattern without the URL clause; tests per case.
- B3: test-company rule inside `app.set_ai_doc_switch` for new doc types (CLI and admin dashboard both pass flag + note); `ia_metier`, `aiRead`, digest and M1 e-mail gated by `marches_veille`.
- S1: notices read once said in §0/§9; "lu le … — vérifiez la date"; J-7/J-2 tasks; re-read question for Ali.
- S2: attempts (max 2), open notices only, 12k input cut, `max_tokens` 1 500, version bump re-reads open notices in the cap, `--status` backlog/spend.
- S3: company cap shared with inbox reader and voice chat; worst-case reserve effect written; decision before V2.
- S4: rule 4 scoped to new tasks; A2/A3 not quote-checked, page + quote on A2 as V2 work.
- S5: A4 runs and accepts with `tenders.manage`, costs only for `costs.view`; unit check in SQL; no bulk accept on unit mismatch; no cost/margin for the Checker.
- S6: `accept_result` through the same function and date rule as mark_won/lost; A5 masks other names.
- S7: tags per lot, lot named in the reason; republished notices show twice in V1.
- S8: ≥ 20 Arabic notices measured apart; Arabic untagged if under the bar.
- S9: scanned-PDF reserve test before V2.
- S10: retention numbers, report reasons as codes, no reports/corrections in shared prompts, CNDP question.
- S11 / R8: robots override exists (`permission.ts`), off without a proof record; no code change.
- NITs: VAT fix date-aware as V2 gate; tz start-up check in three runtimes; worker schema renamed `notice_reader`; migration number re-checked on build day; envelope ZIP streamed with size cap; daily cap on the Casablanca day.
- Lead decisions Q1–Q7 written in §14.
- One small difference from Fable: quote minimum is ≥ 15 characters and **≥ 2 words**, not 3. Honest Arabic requirements are often two words ("زيارة إجبارية"); the keyword + negation rule and the 15-character floor already stop "de" / "1" style quotes. The coordinator wrote NFC; NFKC is used because NFC does not fold Arabic presentation forms.

## Ali's decisions (2026-11-27)

- **Re-read followed notices: YES.** A followed tender is re-read before its deadline (at J-7 and J-2, human pace, same reader and caps), so changed deadlines, additifs and cancellations are seen; the screen shows "relu le …". This replaces the "read once" wording and the check-the-portal task becomes a fallback when a re-read fails.
- **CNDP check before PV names reach a model: NO check.** V2 may send bidders' names from published PVs to the model; keep them per company (Q4) and out of logs.
- **Test and pilot companies (lead's choice, Ali delegated):** test company = "BTP Souss Bâtiment (test construction)" 144068c8; first real company = the first BTP customer on Mosaid after a clean run on the test company (none on live today).
- **Build order (lead):** tender V1 starts now; builder brief includes Fable's re-check fixes F1-F3 (2 words and 10 characters with "زيارة إجبارية" and "visite obligatoire" as must-pass tests; any negation word in a requirement quote drops it; strip all Unicode Cc/Cf).
