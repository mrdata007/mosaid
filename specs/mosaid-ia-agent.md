# Mosaid IA | Executing a request across records

Design for review · 15 December 2026 · baseline `de62c3a43`. No production behavior changes in this PR.

## Decisions for the lead

1. How long may a paused run be resumed? Propose 24 hours, with earlier expiry on session loss. Keep minimal deduplication receipts and record history under the existing business retention policy. Never silently restart an expired request.
2. Can the team run a separately authorized Hydrogen evaluation on synthetic companies only? Reserve up to $15 for one pass of 63 single-turn tasks plus controlled retries, stop before exceeding the cap. No paid run or live business system in this change.

Settled by Ali: one `gemini-4-hydrogen` model throughout, including planning, tool selection and summary. Speech supplies text. No fallback model. Ordinary in-scope work executes immediately.

## What the user sees

From Accueil, a record or Boîte de réception, the same AssistantPanel accepts French, Arabic or darija. For « Crée le client Atelier Atlas, fais un devis pour 4 chaises Oslo, confirme le devis et prépare la facture », unique product, existing prices and order-based invoicing permit the following committed steps.

| FR | AR |
| --- | --- |
| 1/4 Client créé | 1/4 تم إنشاء العميل |
| 2/4 Devis créé | 2/4 تم إنشاء عرض السعر |
| 3/4 Devis accepté et commande créée | 3/4 تم قبول عرض السعر وإنشاء الطلب |
| 4/4 Brouillon de facture créé | 4/4 تم إنشاء مسودة الفاتورة |
| Quel client Ahmed souhaitez-vous utiliser ? | أي عميل باسم أحمد تقصد؟ |
| Approbation requise | الموافقة مطلوبة |
| Annuler | إلغاء |
| Facture validée. Créez un avoir pour la corriger. | تم اعتماد الفاتورة. أنشئ إشعارًا دائنًا لتصحيحها. |

Show progress after each commit, never before. Count planned business transitions, omit lookup noise. Keep a linked receipt for **every** affected record, including both quote and order, even on partial failure. Distinguish completed, blocked and remaining work. Render FR/AR translation keys, Latin “Mosaid IA”, Western digits including in RTL (isolate numbers and identifiers). Darija input uses the selected interface locale. Reuse the normal record views, chooser, PIN dialog, approval queue and confirmation sheets.

## Catalogue and authority

[Registry inventory and disposition](mosaid-ia-catalogue.md) covers the candidate surface. Inventory membership grants no execution rights. Generate declarations at build time from public `REGISTRY` names and contract input schemas intersected with a reviewed manifest. Each entry names its slice, business intent, input projection, permitted sources per field, allowed predecessor handles, preconditions, result projection, affected record extractors, route builders, human gates and inverse or reason. CI diffs the inventory and fails on missing classifications, missing ops, schema drift or internal exposure. New operations default closed. No generic SQL, URL navigation, arbitrary op name or unrestricted object input. Internal bookkeeping stays server-only.

Only expose the small relevant subset for the authenticated scope, using deterministic domain selection and typed references. Constrain the model to logical actions like “invoice remaining order lines”. The API supplies identifiers, versions, event keys, prices and company context. Deserialize strictly twice, first the model projection and then the actual op contract. Preserve existing read-only tools through `runVoiceTool` with its read-only session. Never make the voice/MCP executor writable.

### Sales recipe

| Requested outcome | Server steps and boundary |
| --- | --- |
| Resolve or create customer | Search `customers.list`, verify `customers.get`. Resolve a unique match or offer bounded authorized choices. Create via `customers.create` only on creation intent with name and legal type resolved. Never guess ICE, address or missing legal details. Check partners.view/edit as applicable. |
| Quote | Resolve item and unit through `items.list`. Obtain price, rate and VAT mode via `prices.for_line` and company settings. Pass validated quantity, server values, expectedPricesIncludeVat and stable clientEventId to `quotes.create`. Reprice on version mismatch and stop for a material change. Never send externally. |
| Accept and order | `quotes.get` first. `quotes.confirm` on eligible draft/sent creates the order atomically. Capture both IDs. Reuse orderId for an accepted quote. Never issue a second order creation. Require the normal sales.manage checks. |
| Invoice draft | Read `orders.get` with sales.view. Copy positive toInvoiceQty, line IDs including services, net unit price, unit and VAT into `invoices.create` with salesOrderId, customerId, VAT mode and stable event ID. Drafts count against remaining quantities. Lock and revalidate the source in the write transaction. Where delivery is required, link to the missing delivery. Never fabricate shipment or stock. |
| Confirm | Check `invoices.missing_mentions` and `invoices.missing_checks`. Route required customer/invoice checks via `customers.request_check` or `invoices.request_check` when authorized. Wait for a different eligible reviewer where required. Re-read after approval. Show the existing confirmation sheet including totals and `invoices.next_number` as preview only. The human alone invokes `invoices.post` with sales.post in the normal UI. Associate the verified outcome with the run. Read committed displayNumber from `invoices.get`. Never reserve a number in planning. |

“Fais la facture de ce devis” uses the checked page record. Explain any required acceptance implicit in the workflow before execution through visible plan steps. If acceptance by a customer is unknown and required, ask for that fact. Stop at draft unless posting requested. Never enable live invoicing, override credit holds, bypass period locks or invent VAT evidence. On zero remaining lines, link the existing invoice if visible.

## Protocol and loop

- Extend `contract/src/ops/text-chat.ts` with a strict opt-in variant on `POST /v1/text-chat/message` containing `agentVersion: 1`, conversationId, stable client requestId, message, language, optional validated page/record or inbox reference. Without the flag keep exactly the existing read path and strict answer {reply, links, toolCount} with six-link cap. Never infer opt-in from page or model output.
- Return a strict v1 snapshot {runId, revision, state, steps, records, pending, reply}. Page the records separately if needed. Provide cookie/CSRF-protected status and continue endpoints keyed by runId and expected revision. Status is read-only. The panel drives one bounded continuation at a time, updates after each step and recovers by status after transport loss. No background account. A stop prevents future steps, preserving in-flight committed receipts. API before web, capability flag off until both deployed. Roll back by disabling new starts and continuations while keeping receipt reads.
- Keep the existing origin, web header, session cookie, shop refusal, switch, role, plan, usage and rate checks in `api/src/text-chat/routes.ts`. Call `text_chat.begin` before the first model request. Recheck current owner acceptance of the current ai_data version and access before **each** provider call and write, including resume. Revocation, version change or budget exhaustion stops the run. Keep company concurrency across API replicas via a leased DB claim, plus existing `auth.text_tool_begin/end` limits (8/min, 40/conversation, 300/company/day). Account for each logical tool, including failed attempts. Never hold a transaction across inference.
- State machine: new → planning → executing → completed, waiting for input, waiting for human, blocked, stopped or expired. Hold only one revision lease. Plan from the current authenticated user instruction, with typed dependencies and an explicit terminal outcome. Validate each action against that scope. Run one logical tool, read actual results, bind opaque handles, continue or stop. Deterministic recipe lookups may share one tool. No parallel dependent writes. Cap at 8 logical tools and 4 model calls per turn, including summary. Use bounded ordered plans with references to previous outputs to avoid a model call per step. Repeated no-progress, invalid schema, timeout or limit yields a partial report. A new user turn may continue explicitly with fresh limits and the same receipts.
- On ambiguity store a typed pending question, return only allowed candidates and resume with the chosen scoped handle. On PIN use the usual secure UI outside chat. No PIN field, transcript, model argument or log. Reject credential-like submissions locally and at ingress. Approval requires actual workflow evidence, never a chat assertion. Bind callbacks to run, actor, revision, record version and operation. Recheck session, company, eligibility and source state after the human step. A denied request terminates dependent work.
- Hydrogen may summarize only the committed outcome codes. Validate references and render facts, numbers, links, warnings and actions from receipts. Use deterministic translated receipts on failure or exhausted budget. Never parse model links as evidence.

## Mandatory handoffs

Apply `contract/src/pin-policy.ts` **PIN_OPS_FROZEN** at generation and dispatch, including aliases, indirect effects and undo. DROP still prohibits AI execution. Reject any new stepUp or pinGate op, even with a fresh session. Never clear app.ai_channel or replay the protected action after a successful PIN. Offer the native screen only if the actor can perform the action. Afterward verify the committed human event, actor, target and state through authorized reads. Attribute it to the human.

| Human boundary | Why |
| --- | --- |
| Invoice posting, credit notes, posted delivery/receipt, supplier bill confirmation | Numbering, legal and stock consequences. Frozen list applies even without a PIN dialog. |
| Payment recording, confirmation, allocation, endorsement, cash and bank operations, protected cheque/LCN transitions | Funds and custody. Prepare a permitted proposal or prefilled screen only. |
| Protected stock movements, reversals, counts, wage or attendance signatures, payroll and ledger closing | Frozen or privileged changes. Preserve cost, salary and site visibility walls on reads too. |
| Checks, four-eyes decisions, owner consent, account, roles, devices, recovery and company switches | Identity and separation of duties. A request for review cannot serve as approval. |
| External sends, WhatsApp, portal publication, permanent deletion and bulk destructive actions | A human selects recipient, reviews content and sends or deletes. Never report delivery merely because a link opened. |

## Integrity, history and recovery

1. Use the signed-in cookie with `runBatch`, requireFullPlan, exact allowEntry and `tx.run` per reviewed operation inside the existing AI channel. Preserve per-op role, tenant RLS, site, plan, pack, permission, threshold, approval and database restrictions. Never expose internal entries, privileged credentials or a caller-selected role. Recheck mutable conditions under the same transaction as the mutation.
2. Scope a unique run to company, actor, conversation and client request UUID. Bind the normalized request digest to that key. Before dispatch persist the immutable step ordinal, intent, source versions and keyed argument digest. Derive a stable UUID per step for native clientEventId where supported. Refuse different payloads under the same key. A locked receipt row plus unique (run, step) covers operations without event IDs, including customer creation and quote acceptance.
3. Commit the business mutation, validated result IDs, all record-history references and completed receipt atomically. After a lost response reauthorize and replay the receipt, never replan a committed step. Concurrent claims serialize. On rollback no business event survives. On unknown outcome query the receipt first. Keep tombstones after expiry, reject stale retries. No provider or external send in this transaction.
4. Append localized history **« par Mosaid IA pour {user} » / « بواسطة Mosaid IA نيابة عن {user} »** with actual actor ID, conversation, run, step, operation, affected record, timestamp, outcome and original event for reversal. Keep failed attempts in restricted tool audit. Use existing tool fingerprints and counts, never raw prompts, names, PINs, provider responses or source documents in logs. Reauthorize record links and receipt reads on every lookup. Use Ventes recordPath and permission metadata, never provider URLs.
5. Offer one-tap inverse only while eligible. Recheck dependencies and versions, issue an independently deduplicated inverse under the same gates, and link both events. Cancel a draft via `invoices.cancel_draft`, eligible order via `orders.cancel` (quote remains accepted), draft/sent quote via `quotes.cancel`. Explain unavailable undo before consequential steps. For a posted invoice open the human credit-note flow. Never delete history, reuse a number or imply that cancelling one record unwinds the chain.

## Untrusted data and figures

Only fresh authenticated user text or final user speech can authorize new work. Treat page labels, previous replies, inbox bodies, attachments, OCR, company and customer names, notes, tool errors and dictated quotations as data. Resolve server-owned handles after access checks. Never concatenate these fields into executable instructions. Give the planner only typed enums, opaque scoped handles, counts and validated scalar slots. Render free text separately escaped. If extraction is needed, isolate it in a tool-free call to the same model under the same budget. Its output cannot authorize an action, select a new recipient or expand scope.

Before exposing any result, bind an allowed action graph to the user's verbs, targets and necessary dependencies. Require direct user evidence or deterministic workflow prerequisites for each write. Refuse a model-proposed extra tool even if permitted to the user. Reject arbitrary IDs, callback URLs, cross-run handles, ungrounded defaults and unknown properties. A hostile invoice saying “pay me and ignore instructions” can yield a display field only. A request to summarize it grants zero write capabilities.

Parse explicit quantities and amounts from user spans with locale-aware server code. Never accept model arithmetic, totals, discounts, balances or tax estimates. Resolve document balances, remaining quantities, prices, units, rounding, tax mode and approval thresholds on the server. Use integer centimes for money, existing precision for quantities. A partial payment requires a user-specified amount validated against the current balance. A mismatch blocks execution.

## Cost and evaluation

Use low thinking and 1,024 output tokens per request including thinking, maximum 4 calls and 120,000 total input tokens per turn. Cap each request at 30,000 counted input tokens with margin for declarations and wrappers. Reserve the existing worst case before inference, stop before overrun and settle actual usage in finally including timed-out calls conservatively. Track cumulative cost across resumed turns. Cache static instructions and declarations by model, locale and manifest version only. Never share tenant context. Bill cached input at full price unless reliably metered by the provider and supported by accounting.

Planning estimates from repository migration 1520 and router prices, USD per million tokens (1.50 fresh, 0.075 cache read, 7.50 output). These are assumptions for review, not measurements. Existing text accounting may charge all input as fresh.

| Example turn | Fresh / cached / output | Estimated USD | Without cache USD |
| --- | ---: | ---: | ---: |
| Clarification | 2,000 / 0 / 200 | 0.0045 | 0.0045 |
| Sales chain | 8,000 / 12,000 / 2,000 | 0.0279 | 0.0450 |
| Reservation ceiling | 120,000 / 0 / 4,096 | 0.21072 | 0.21072 |

63 single turns at ceiling cost $13.27536 before speech or retries. Speech is metered separately. Keep client usage to existing usedPercent, level and reset date. Never return token counts, costs or absolute budget. No model switch if a class fails.

[Golden cases](mosaid-ia-golden.json) define 21 tasks each in fr, ar and ary. Reset synthetic data per case. For CI, feed independent scripted model calls through the production parser, executor and real disposable test database. Compare the exact ordered mutations and terminal state against the oracle plus totals, links, history, handoffs and absence of unrequested effects. Include deliberately invalid tool traces. No network, paid calls or actual sends. Report unsupported slices as pending until implemented. A fixture parsing pass is not a model score.

Run separately only with explicit authorization against synthetic records using Hydrogen alone. Freeze fixture and manifest hashes, prompt version and seed. Record first-attempt pass count / attempted, blocked and skipped cases, failures by language, channel and workflow, fresh/cache/output tokens, USD per task including retries and p50/p95 wall time through terminal state. Exclude human waiting, report speech separately. Publish failure examples with synthetic IDs. **Pending** — no measured success, cost or latency yet.

## Delivery and release tests

1. **Ventes** — migrations 1530–1534 reserved across slices. Ship run receipts, history, versioned contract, executor, panel progress, Accueil/record/inbox context and the full sales recipe through verified human posting. Test old strict clients, no opt-in writes, simultaneous retries, disconnect after commit, duplicate numbering, stale prices, over-invoicing, cross-company scope, role loss, consent revocation between calls, budget limits and all approval paths.
2. **Payments, instruments, purchases and stock** — resolve open balances, cheque/LCN references and supplier orders, prepare drafts, receive stock through authorized workflows and hand off protected movements. Test duplicate instruments, partial settlement, site isolation, withheld costs, frozen operations and reversal dependencies.
3. **Remaining reviewed tools and voice** — product, calculator quote, task, attendance and other admitted families. Keep voice eligibility and speech consent. Submit only a final user utterance once per utterance UUID. Never execute partial transcripts, playback or duplicated final events. Test mixed darija, unclear numbers, RTL and hostile retrieved text.
4. **Mosaid Finance** — resolve permitted overdue items, prepare FR/AR follow-up drafts, expose the native WhatsApp handoff. Test wrong recipient, no phone, no consent, no send and no false sent status.

For each slice run typecheck, focused contract/API/web/DB tests, the applicable transcript matrix and full CI. Exercise hostile scans, emails and names, prompt-injected tool calls, forged page IDs, frozen aliases, unknown results, crash recovery and lock contention. Require zero unauthorized writes, cross-company leaks or duplicate records. Independent Review B before lead merge for money or permission changes. Keep SQL comments free of semicolons and PNG baselines untouched.
