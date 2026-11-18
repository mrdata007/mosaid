# Sector AI knowledge — Design

*2026-11-18. Status: final draft, waiting for Ali's approval.*
Legend: **[Ali]** = decided by Ali. **[Call]** = Claude's proposal, open to change.

## 1. Intent

Mosaid's AI must work like an insider in each of the pilot trades **[Ali]**:

- **Construction (BTP)** and **fit-out (aménagement)** — the Marchés publics company, public and private contracts.
- **Wholesalers / distributors.**
- **Manufacturing (workshops).**

"Trained" means two things **[Ali]**:

1. **Understand their documents.** It reads each trade's papers, words and nicknames the way a clerk from that trade would.
2. **Know their trade.** It can warn and advise the owner the way an experienced person in that trade would.

Claude and Mistral cannot be retrained by us. "Training" here means giving the model the right knowledge for each company's trade at the moment it reads or answers, and proving with tests that it works. **[Call]**

**Why:** this is the product's edge (design §1). Owners who can't read only trust a tool that "talks their trade". A wrong reading or wrong advice costs trust, which is very hard to win back.

## 2. Goals, non-goals, anti-goals

**Goals**
- Each sector has a knowledge pack the AI uses for every document reading and every owner question in that sector.
- Each pack has a pass/fail test on real documents. A pack (or one document type inside it) is switched on only when its test passes.
- Every human correction (✗ then a fix) is kept and improves the next readings for that company.
- A sector library the AI can look things up in (rules, standard texts, reference terms) when the pack is not enough.

**Non-goals (for now)**
- Fine-tuning or hosting our own model.
- AI that acts alone: it never confirms, submits, prices or writes to a customer or buyer. Design rule: every AI output is a proposal until a person confirms it.
- Market price feeds or competitor prices.

**Anti-goals (failure even if it "works")**
- **The AI makes up a number.** Every figure in advice comes from the company's own data (read-only queries) or a quoted rule with its source. If it has neither, it says it doesn't know.
- One company's data or corrections leaking into another company's readings or answers.
- Costs over the cap: **10 USD / month / company** in the pilot **[Ali, DECISIONS 2026-11-17]**.
- A pack nobody can read or fix. Ali or an expert must be able to open a pack and correct it without code.

## 3. Constraints (already decided)

- Providers: **Mistral + Claude**. Model ladder per document type: Haiku alone → Mistral OCR + Haiku → Sonnet → Opus; keep the cheapest that passes **[Ali]**.
- Every AI call logged: cost, input reference, output **[design §7]**.
- All AI work runs through the server AI module (`DocReader`) of the S1 inbox, which isn't built yet. S1 waits for Ali's S0 run with his API key **[plan-new-apps]**.
- Spending (test runs, API calls) needs Ali's OK each time. Data protection: the lawyer/CNDP brief covers both providers **[Verify]**.
- Money in integer centimes, MAD. Official figures are computed by the server, never by the AI.
- Roles: costs, margins and profit are owner-only **[DECISIONS 2026-11-17]**. Trade advice that uses them is shown only to people allowed to see them.

## 4. Approaches

Three ways were considered. **Ali chose all three [Ali]:**

| | What it is | Trade-off |
|---|---|---|
| **A. Sector packs** | Plain files per sector: glossary, document types with worked examples, trade rules, warning signs, owner questions. Loaded into the AI's instructions per company. | Cheap, testable, readable by people. Limited to what fits in the instructions. |
| **B. Sector library** | A searchable store of longer reference material (CCAG texts, decree articles, trade guides, standard clauses). The AI looks up the passages it needs and quotes them. | Covers far more. Costs more per call, needs material we have the right to use, harder to test. |
| **C. Learn from corrections** | Each ✗-and-fix is saved as an example for that company. The best ones are proposed for the sector pack after review. | Gets better per customer over time. Does nothing on day one; needs A underneath. |

**Order [Call]:** A first, with C's saving built in from the start (corrections are kept even before they are used). Then C's use. Then B, aimed at the gaps that A's tests show. Reason: A is the base the other two plug into, and B is only worth its cost where A fails.

## 5. Design

### 5.1 A — Sector packs

One folder per sector in the repo, e.g. `knowledge/btp/`, `knowledge/amenagement/`, `knowledge/negoce/`, `knowledge/fabrication/`, plus `knowledge/commun/` for what all share (Moroccan VAT, ICE, invoice mentions, payment terms, Darija numbers and units). **[Call]**

Each pack holds:

- **Glossary.** Term → meaning → other spellings (French, Darija in Arabic letters and in Latin letters, common misspellings, local nicknames). Example: "*zellige*", "*placo*" = plaque de plâtre BA13, "*gravette*" 15/25.
- **Document types.** For each one: what it looks like, the fields to pull out, the checks (e.g. décompte: previous total + this period = cumulative; retention = % of the works amount), and **3 to 10 worked examples** (redacted document + the correct answer).
- **Trade rules and warning signs.** Short rules with their source, e.g. "the retention is paid back after the final acceptance (*réception définitive*)" [source], "a quote with tiling under X % margin → warn", "a customer whose average days to pay rises 3 months in a row → warn". Each rule says which company data it reads.
- **Owner questions.** The questions owners in this trade really ask, each mapped to a pre-built read-only query or chart (design §6 "ask for a chart"). The AI picks the query; it does not do the maths.

**First document types per sector [Call, from the existing plans]:**

| Sector | Documents |
|---|---|
| BTP | tender file (avis, RC, CPS, bordereau des prix), ordre de service, attachement, décompte, PV de réception |
| Aménagement | quote by room / m², client plan or sketch photo, supplier invoice (finishes) |
| Négoce | handwritten bon de commande, WhatsApp order screenshot, supplier invoice, delivery note |
| Fabrication | supplier invoice, delivery note, fiche technique, stock photo |

**How a company gets its pack:** by its sector(s) at set-up. A company can have more than one (e.g. BTP + aménagement). `commun` is always on.

**Pack versions:** each pack has a version. Every AI call logs the pack version it used, so a bad reading can be traced to the pack that caused it.

### 5.2 Tests (the "training" check)

- A **test set per document type**: real documents, redacted, with the correct answer typed and checked by a person. The source is Ali and the pilot companies (STATUS 2026-11-17 lists what is already asked for).
- A **test set per sector for advice**: owner questions with company data and the correct answer or warning, including "should say it doesn't know" cases.
- Same shape as the existing gate tests (`tools/gate-tests`): estimate first, no API call without `--confirm-spend`, report PASS / FAIL / INCOMPLETE with cost per document.
- **Pass marks [Call]:** reading fields ≥ 95 % right on amounts and dates, ≥ 90 % on everything else; zero made-up numbers in advice. Ali can change them.
- A pack change re-runs its sector's tests before it goes live.

### 5.3 C — Learning from corrections

- Each ✗-and-fix stores: company, sector, document type, the original reading, the fix, who fixed it, pack version.
- **Use for that company [Call]:** the next reading of the same document type for that company includes up to N of its most recent and closest past fixes as examples (e.g. "for this company, 'sac blanc' = ciment CPJ 45, 50 kg"). Company-only, never shared.
- **Use for the sector [Call]:** a fix seen in several companies is proposed for the sector pack. A person reviews and redacts it before it goes in, so no company data crosses over.
- Product nicknames learned this way also go into the company's product list as other names, so matching works even without the AI.

### 5.4 B — Sector library

- Stored in Postgres, the database we already use. Search starts with Postgres full-text search (no new service). Meaning-based search (pgvector) is added only if the tests show full-text misses things. **[Call]**
- Each passage keeps its source (document, article, page) and is quoted with it in the answer.
- Only material we have the right to use: official texts (decrees, CCAG), our own written guides, and material Ali or the pilot companies give us. Each item records where it came from.
- Shared per sector, read-only for companies. Company documents are **not** in this library (they stay in each company's Drive and inbox).

### 5.5 Where it plugs in

- **Document reading:** S1 inbox → `DocReader` → picks the company's sector pack + company examples (C) + library passages (B) if needed → proposal → ✓/✗.
- **Owner assistant / advice:** question → matched to an owner question in the pack → read-only query → AI explains the result in plain words (spoken Darija later, after the voice decision) with the rule and its source.
- **Already planned AI steps that use the packs:** Marchés AI-1 to AI-4 (BTP), AI order capture (négoce), photo stock and invoices (fabrication).

## 6. What Ali (and experts) provide

- Real documents per sector, with the right to use them, for the test sets and worked examples.
- An expert check of each pack's trade rules before pilot use (as already planned for the CCAG-T set).
- Spend OK for each test run.

## 6b. Settled after the builder check [Call]

- **Sector order [Ali]:** construction (BTP) first, aménagement with it where documents overlap; then the others.
- **Rules checker [Ali]:** Ali checks the construction trade rules before pilot use. Each rule shows its source so he can check it against the text.

- **Phases.** Phase 1 = document reading (packs + tests + saving corrections). Phase 2 = using corrections. Phase 3 = owner advice: its read-only queries are built per owner question in this phase (few exist today), and the assistant's place in the screens is designed then. Phase 4 = library. Advice is not in the first slice.
- **Budget.** The 10 USD cap covers all AI use of a company (reading + advice), tracked from the AI call log. At 80 % the owner gets a warning; at 100 % AI proposals stop until next month and every screen still works by hand. No silent switch to a cheaper model. Pack text is sent with prompt caching to keep each call small.
- **"Closest" past fixes** = same document type, then same supplier or customer, then same field. No meaning-based search for this.
- **Corrections and privacy.** Kept while the company is a customer; the owner can delete them; deleted with the company's data. Sending them to the AI provider as examples is added to the lawyer/CNDP brief, and phase 2 waits for that answer. Saving them (phase 1) does not send anything new.
- **Who edits packs.** Packs are text files in the repo. Ali (with Claude) edits them; no editor in the app in v1. A fix proposed for a sector pack arrives as a proposed change Ali approves.
- **On/off.** A switch per company and per document type, set by Ali after the test passes. Off = no AI proposal; the person enters it by hand as today.
- **Darija and Arabic script** are in the test sets, scored separately so a weak handwritten-Darija result doesn't block printed invoices.

## 7. Left to the builder

- File format of the packs (Markdown / YAML), as long as a non-coder can read and edit them.
- Table design for corrections and the library (new migrations from the next free number).
- How many past fixes to include per reading, and how to pick the "closest".
- How the AI instructions are built from the pack (caching, order, size limits).
