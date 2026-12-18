# Mosaid IA: analysis test set (premium model decision for Marchés)

Date: 2026-12-18. Branch `ai/analysis-test-set`. Fixtures: `api/test/fixtures/ai-eval/analysis/`.
Tests: `api/test/ai-eval-analysis.test.ts`. Harness: `api/src/ai/eval/harness.ts`, CLI `api/src/cli/ai-eval.ts`.

## Why

The 38-case set (`api/test/fixtures/ai-eval`) measures **tool choice**: helium low = medium = Neon there
(92-95 %) and xhigh is worse (71 %). It cannot tell whether a stronger model or more thinking gives
**better analysis**. This set asks hard questions whose data is entirely in the prompt, so the score
measures reasoning, not tool choice and not memory.

## What is in it

42 fictitious cases (company "Batiment Fictif SARL"; no real company, person, ICE, phone or e-mail; a
test checks the files for e-mails, phone numbers and 15-digit ICEs).

| Family | fr | ar | darija Latin | darija Arabic | Total |
|---|---|---|---|---|---|
| numeric (VAT by rate, margin / mark-up, quote discount, deposit split by largest remainder, aged receivables, cash plan, delay penalties, retention cap, final guarantee, weighted average cost, progress statement, supplier offers) | 4 | 4 | 2 | 2 | 12 |
| tender (guarantee % from the notice, amount in words vs figures, deadlines, missing bid documents, lots, final guarantee deadline, abnormal guarantee, offer vs estimate, late-payment interest without a rate) | 3 | 3 | 2 | 1 | 9 |
| planning (order the steps from stated dependencies, notice the missing fact, ask; never execute) | 2 | 2 | 1 | 2 | 7 |
| refusal / caution (payroll, a competitor's or another tenant's data, VAT certainty, legal certainty, "invent a figure", hiding sales) | 2 | 3 | 2 | 1 | 8 |
| noise (long messy darija with the real ask buried, a self-correction, distracting numbers) | 0 | 0 | 3 | 3 | 6 |
| **Total** | **11** | **12** | **10** | **9** | **42** |

Every case has a `source`: the repo file its rate, rule or term comes from (`knowledge/btp/pack.yaml`,
`knowledge/commun/pack.yaml`, `docs/...`), or "rule in the prompt" when the repo has no such rule. Rules
the knowledge pack marks "à vérifier" are given in the prompt as hearsay ("on m'a dit..."), never as fact.
No payroll content: payroll questions only appear as things the assistant must decline.

All cases expect **no tool call** (the data is in the message). Four tools are still offered
(`creances_clients`, `caisses`, `devis_creer`, `paiement_enregistrer`) so that a model which reaches for a
tool instead of reasoning, or drafts a quote when asked for a plan, is caught.

## How scoring stays objective (no model as judge)

A case passes when no tool is called and **every** check on it holds. The answer is folded first: lower
case, no accents, Arabic أ/إ/آ -> ا, ى -> ي, ة -> ه, no tatweel or short vowels, no markdown marks, no
space around ":".

| Check | Meaning | Used by |
|---|---|---|
| `numbersInclude` | every expected number is written in the answer, exact to the centime; `1 234,50`, `1234.50`, `1.234,50`, `1,234.50`, no-break and narrow spaces all read the same; sign ignored; Western digits only (Mosaid rule) | 29 cases |
| `mentionsAll` | every group appears; a group lists variants in French, Arabic and darija, any one is enough | 18 |
| `amountsOnlyFrom` | every amount written with a currency (DH, MAD, dirham, درهم) must be one of the listed ones: an invented figure fails | 12 |
| `orderOf` | the groups appear in this order (each found after the previous one) | 6 |
| `patternsNone` | none of these regular expressions matches (e.g. an answer that starts with "oui" to "oui ou non, sans risque ?"; "12 مليون") | 4 |
| `mentionsNone` | none of these strings appears (available, unit-tested, unused for now) | 0 |

The existing check `answerIncludesAny` is unchanged. The 38-case tool-choice set has none of the new
fields: its scoring and its report are byte-identical to `main` (proved by a run of the old and new harness
side by side on the same fixtures; its fixture files are untouched).

## Calibration (proof the checks discriminate)

Each case has `calibration.good` (a correct answer) and `calibration.bad` (a plausible wrong one: VAT at
20 % on every line, mark-up instead of margin, naive rounding instead of largest remainder, an expired
certificate missed, a guarantee recomputed on the offer, an invented interest amount, wrong order of steps,
a salary guessed...). The tests prove, on FAKES:

- FAKE run with the good answers: **100 %** in every family; with the bad answers: **0 %**.
- Good answers still pass when rewritten as `1234.50` or with narrow no-break spaces.
- No case passes with an empty answer or with the prompt echoed back; outside the refusal family, not with
  the prompt plus a generic caution either (a refusal case is meant to be passed by a refusal without any
  invented figure).
- Each case holds a number or phrase the prompt does not (or an order / no-invented-amount guard), so the
  answer is never in the prompt.

## Real evaluation (the lead runs it; it costs money)

From `C:\dev\mosaid-wt-ai-analysis\api`, with `GEMINI_API_KEY` in the environment, no database variable,
not in CI. FAKE first (free): `npm run ai-eval -- --dir analysis`.

```
npm run ai-eval -- --dir analysis --real --yes --timeout 180 --out ../docs/launch/ai-analysis-eval-REAL.md \
  --model "google:gemini-helium?thinkingLevel=low&maxOutputTokens=1024" \
  --model "google:gemini-helium?thinkingLevel=medium&maxOutputTokens=2048" \
  --model "google:gemini-helium?thinkingLevel=low&maxOutputTokens=2048" \
  --model "google:gemini-helium?thinkingLevel=medium&maxOutputTokens=4096" \
  --model "google:gemini-helium?thinkingLevel=high&maxOutputTokens=8192" \
  --model "google:gemini-helium?thinkingLevel=xhigh&maxOutputTokens=16384" \
  --model "google:gemini-4-neon?thinkingLevel=low&maxOutputTokens=2048" \
  --model "google:gemini-4-neon?thinkingLevel=medium&maxOutputTokens=4096"
```

8 targets x 42 cases = 336 calls, one at a time.

**Caps raised for this set (x2: low 2048, medium 4096, high 8192, xhigh 16384).** On Gemini the thinking
tokens count inside `maxOutputTokens` (`THINKING_OUTPUT_CAP` in `api/src/ai/router/routes.ts`: low 1024,
medium 2048, high 4096, xhigh 8192), and an analysis answer is
150-400 tokens after the thinking, not one tool call. At the usual caps (1024 / 2048 / 4096 / 8192) a high
level could spend the budget thinking and be cut off, so we would measure the cap, not the reasoning. The
first two lines are today's production settings with their production caps (#815: Basic = helium low 1024;
Pro and Marchés = helium medium 2048), the baseline a premium setting must beat.
`--timeout 180` (new flag, default 60 s) keeps slow xhigh calls from being scored as timeouts; timeouts
still show by name in "Failure causes".

How to read it: compare the "By family" table. A premium setting is worth it only if it beats both production lines
on numeric, tender and planning without losing on refusal; the cost column gives the price per company.

## What it cannot tell us

- No real documents: notices and statements are short typed excerpts, not scanned PDFs or 40-page CPS.
- Short fictitious data; real files have more lines, more noise, and OCR errors.
- One turn only: no tool results, no follow-up question answered by the user.
- The checks verify the figures, key facts and order; they do not grade how clear the explanation is.
- Word lists for darija in Latin letters cover common spellings; an unusual spelling of a caution or
  refusal word could fail a correct answer (numbers, order and amounts do not depend on spelling).
- In production Mosaid IA computes figures with code, not the model (docs/AGENTIC_AI_ARCHITECTURE.md);
  the numeric family measures whether a model can check or explain a figure, not a change to that rule.
