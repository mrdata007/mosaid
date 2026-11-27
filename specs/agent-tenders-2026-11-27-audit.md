# Audit — Tender agent spec (agent-tenders-2026-11-27.md)

2026-11-27 · auditor: Fable 5.2 · code read at origin/main 44a860ce (read-only). Nothing was run; findings come from reading the spec and the code.

## Verdict: FIX SPEC FIRST (3 blockers, about half a day of spec edits), then build V1

The design is sound: numbers stay in SQL, the model has no tool, the AI lift is capped at "À étudier" (cap exists: `db/migrations/0505_reco_real_data.sql:71, 722-727`), V1 spends no company money. Cost figures check out against `app._ai_price` (`0140_ai_usage.sql:79-88`). The exception for the shared reader is **accepted with the conditions in B1**.

## BLOCKER

**B1. The "own DB role" is not a real wall as written.** §7 lists `npm run notice-ai` with right "admin". The importer it copies connects with the admin login and only does `SET LOCAL ROLE` (`api/src/notices/store.ts:38-41`). A process that holds the admin URL, the model key and reads outsider text is one bug (a missed `SET ROLE`, a new query) away from every company table; acceptance check 3 would still pass.
Required: (a) the worker connects with its own LOGIN whose only membership is `app_notice_ai`; it never receives `DATABASE_ADMIN_URL`; (b) `notice_ai.*` functions are SECURITY DEFINER and touch only `tender_notices` (+ details, lots), `tender_notice_ai`, `ai_platform_*`; claim returns open notices only and only the fields of `app._notice_plain` (no contact person, 0218 header); (c) the db test walks every table and function in every schema with `has_table_privilege` / `has_function_privilege`, not a hand-written list; (d) the worker uses its own provider API key/workspace with a provider-side monthly limit as a second stop.

**B2. The "quote must exist" check is not defined, and has easy bypasses.** Spec says only "quote ≤ 200 chars is really in that field".
- No minimum length: a quote of "de" or "1" is in every field, so any made-up item passes.
- Present but opposite: "visite des lieux non obligatoire" quoted for "visit compulsory"; or a quote from lot 3 used for lot 1.
- Unicode: zero-width and bidi-override characters (U+202E) make the shown quote differ from the matched one; Arabic tatweel/alef forms make honest quotes fail.
- The existing detector would misfire: `api/src/ai/tender-read.ts:163` flags any `https?://` and has no Arabic pattern. Notices often carry a URL, so reusing it marks honest notices "écartée", while Arabic steering passes.
Required in §3a: match = exact substring of the one cited field (for a lot item: that lot's own row) after NFKC, whitespace collapse, removal of control/zero-width/bidi characters and Arabic tatweel; quote ≥ 3 words and ≥ 15 characters; the same cleaned text is what is stored and shown, escaped, in a bidi-isolated element. Per requirement code, a code-side keyword rule (e.g. "visite" must be in the quote; a negation word next to it → drop). The model returns no free text at all (codes + quotes only); `consigne_suspecte` is computed on the model's answer shape and its own flag, not on URLs in quotes. Tests for each case above.

**B3. "Off by default, test companies first" is not enforced where switches are really flipped.** The CLI has no `--real-company` flag today (`api/src/cli/set-ai-switch.ts:44`), and the admin dashboard flips the same switch by another door (`api/src/admin/write-routes.ts:99`). A CLI-only check is bypassed from the dashboard. Also §3b never says the `ia_metier` lift is gated by the company switch (only acceptance 1 implies it).
Required: the test-company rule lives in the database function (`app.set_ai_doc_switch`), for the new doc types only (so switches already on for real companies keep working); both doors pass the explicit flag + journal note. State in §3b and §7: with `marches_veille` off, `marches_reco.*` never reads `tender_notice_ai` (score, `aiRead`, chip, digest, morning e-mail all unchanged).

## SHOULD

**S1. Notices are read once; the spec assumes changes are seen.** `0135_tender_notices.sql:26` ("each notice read once"), `0218:8-12` (one refresh, never overwrites). A moved deadline, an additif or a cancellation never reaches us, so "notices whose text changed" almost never fires and the morning top 5 can show a wrong J-n. Required: say so in §0/§9; the notice sheet and tile show "lu le … — vérifiez la date sur le portail"; a followed tender gets a "re-check on the portal" task at J-7 and J-2 (done by the person). Re-reading followed notices = more portal traffic = Ali's call (new question).

**S2. Shared-job money rules are incomplete.** Not said: what happens to an `echec` row (retried every run = the daily 1 USD eaten by the same bad notices, new notices never read; never retried = a permanent hole). Required: attempts column, max 2 tries per (notice, hash), then `echec` for good; only notices still open are read; input cut to 12k tokens and `max_tokens` 1 500 in code so the reserved worst case is true; a pack/trade-list version bump re-reads open notices only, inside the daily cap; `--status` shows backlog and spend.

**S3. The company cap is shared with more than the inbox reader.** Voice chat writes the same `ai_usage` (`0225_voice_chat.sql:106`). Reserve is worst case: one reading reserves 0.96 USD on Sonnet, 1.92 on Opus, so on Opus the button dies with ~19 % of the 10 USD left, and one busy tender week can stop the inbox reader and voice. Fix §8 wording; see Q2/Q3.

**S4. Rule 4 overclaims.** The existing reading (A2) and advice (A3) have no quote check: values are normalised and a person ticks (`api/src/ai/tender-read.ts:1-10`). Either scope rule 4 to the new tasks, or add "page + quote" to A2 as V2 work. As written a builder or Ali believes every AI item is source-checked.

**S5. V2 line matching.** §7 demands `costs.view` to run A4, yet the story says "my unit cost (if I may see costs)". Pick one: run and accept with `tenders.manage`; costs joined only for `costs.view`. BPU text is outsider text and can steer a line to a cheap item (underpriced bid): unit compatibility checked in SQL, both names shown side by side, no "accept all" for lines with a unit mismatch. Vérification must not show the Checker cost or margin columns.

**S6. V2 result reading.** `ai_proposals.accept_result` must pass through the same function, permission and date rule as `tenders.mark_won/lost` (`api/src/registry/tenders.ts:308, 314`; refused before opening, `0215_tender_header_result.sql:10`), not a copy. PV text sent to the model carries other bidders' names (some are natural persons): send only our line and the reason text, other names masked; say it in R10.

**S7. Lots.** Trade tags are per notice; a 5-lot notice (plumbing, electricity, …) lifts for every trade. Required: tags stored per lot when lots exist; the reason line names the lot. Rectificatifs/re-publications under a new reference appear twice: accept for V1, say so.

**S8. Arabic.** The 100-notice labelled set must hold Arabic-object notices (≥ 20) with their own precision/recall; if not met, Arabic notices are shown "Pas encore lu par l'IA". Otherwise the spec promises Arabic it never measured.

**S9. Scanned and huge files (existing A2, reused by V2).** Reserve assumes ~3 000 tokens a page (`0141:171-172`); a scanned page can cost up to 4 784 (`api/src/ai/client.ts:79`), so 100 scanned pages ≈ 478k > the 400k reserved. I did not verify whether the estimate is checked before the call. Required: a test that a 100-page scanned PDF fails `too_large` before any call, or cost can pass the reserve.

**S10. Privacy and retention are missing numbers.** Add: report reasons are fixed codes (no free text), reports and corrections never enter a shared prompt; `ai_platform_usage` kept 24 months; `tender_notice_ai` rows die with the notice; PVs follow company deletion. Sending PV names to a provider outside Morocco is a transfer of personal data: Ali should check the CNDP (loi 09-08) position before V2 (question below).

**S11. R8 is wrong about the code.** A robots override already exists and is off unless a permission record with a `proof` field is deployed (`api/src/notices/permission.ts:1-10`, `api/src/notices/fetcher.ts:201-203`). Q6 is not a code change; it is "deploy the record on a verbal OK or not".

## NIT

- N1. VAT: `contract/src/procurement.ts:62` still accepts `'7%'`/`'14%'`; the spec's R11 gate (fix before V2 calls `optimize-bid`) is right. Keep it an acceptance check of V2, date-aware (old tenders keep old rates).
- N2. Time: deadlines are stored as local text (`submission_deadline_local`), good. Add a start-up check in Node, PostgreSQL and Python that Casablanca offset on 2026-12-01 is 0, else the worker and J-n refuse to run. I did not verify the tzdata release name.
- N3. Naming: worker functions `notice_ai.claim/reserve/finish` and registry ops `notice_ai.get/report` share a prefix; name the worker schema differently so nobody grants the wrong thing.
- N4. Migrations: origin/main ends at 0682; I could not confirm 0683–0695 are taken. Re-check the number on build day.
- N5. Envelope ZIP: streamed, size cap, per-paper Drive right (already said). Registry rules (§7) are restated correctly; nothing in the spec breaks them.
- N6. The platform daily cap needs its day defined (Casablanca day, like `app._ai_month_start`).

## Recommended answers to "decisions for Ali"

1. Yes: 15 USD/month, 1 USD/day, plus a provider-side limit on a separate key.
2. Not needed for V1 (V1 spends no company money). Decide before V2: simplest is 20 USD for construction-pack companies, one cap, review after a month of real use.
3. Sonnet 5.5. Half the price, and half the worst-case reserve.
4. Per company. No pooling until there are several consenting companies and a legal check.
5. No. PVs stay a manual upload until the TGR permission is in writing.
6. No code change (see S11). Ask the TGR for a short e-mail; until then the record must say "verbal, written proof pending".
7. No. Nothing per company runs without a person pressing.
8. Ali only. Suggest the Souss BTP swarm test company first; the first real BTP company is his pick.

New questions only Ali can answer: (a) re-read followed notices before the deadline (more portal requests) — yes/no? (b) CNDP check before PV names go to the model in V2?

## Re-check (2026-11-27, revised spec, 227 lines)

Read: the revised §2, §3a, §6, §7, §11, §13 and the "Changes after Fable audit" list. Spec text only; nothing is built or run.

**Verdict now: BUILD V1.** The three blockers are closed in the spec. Two small fixes below go in the builder's brief; they do not need another spec round.

- **B1 closed.** Own LOGIN `erp_notice_reader` → `app_notice_reader`, no admin URL, no `SET ROLE`, definer functions in schema `notice_reader` on notice tables only (spec l.39, 98, 111); privilege test over every table, sequence and function (l.175); worker refuses to start with an admin URL (l.176); own provider key with provider-side limit (l.39, acceptance 4).
- **B2 closed, with fix F1.** Cleaning, per-lot field, keyword + negation, source span shown in `<bdi>`, no free text, FR/AR steering pattern without the URL clause, a test per case (l.47-53, 176).
- **B3 closed.** Rule inside `app.set_ai_doc_switch` for new doc types, flag + note from both the CLI and the admin route, old switches untouched (l.112, 175, acceptance 9); `marches_veille` off = `marches_reco.*` and the M1 e-mail never read `tender_notice_ai` (l.63).

**The writer's two differences**
- **NFKC instead of NFC: accept.** My audit asked for NFKC. It folds Arabic presentation forms and full-width characters; NFC does not.
- **2 words instead of 3: accept. But the 15-character floor breaks the writer's own example.** "زيارة إجبارية" is 13 characters (5 + space + 7), fewer once diacritics are stripped, so it would be dropped. **F1 (required): floor = ≥ 2 words and ≥ 10 characters**, and "زيارة إجبارية" plus "visite obligatoire" become must-pass tests. The keyword rule is what stops junk quotes; the length floor is only a backstop.

**Still open (small, for the build brief)**
- **F2. Negation window is too narrow.** "La visite des lieux n'est pas obligatoire" puts "pas" 5 words after "visite"; the 4-word rule (l.52) lets it through as "visit compulsory". Rule to use: for requirement codes, a negation word anywhere in the quote drops the item. Trade codes skip the negation rule (else "travaux sans …" kills honest tags). Add that sentence as a test.
- **F3 (nit). Strip by Unicode category, not by list**: all of Cc and Cf. The list at l.50 misses U+061C (Arabic letter mark), U+00AD and U+2060–U+2064.
- Unchanged from before, Ali only: re-read followed notices before the deadline; CNDP check before PV names go to a model (V2); which BTP test company and first real company.
- Not verified by me: the tzdata release name; whether migrations 0683–0695 are taken.
