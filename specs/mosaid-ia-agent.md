# Mosaid IA | Executing a request across records

Design for review · 15 December 2026 · baseline `de62c3a43`. No production behavior changes in this PR.

## Build decisions

The 15 December architecture in `docs/AGENTIC_AI_ARCHITECTURE.md` governs this design. Reads run automatically. **Every change requires a structured preview and explicit user approval before commit**, including drafts, updates, cancellations and reversals. Keep the company switch off by default. Approval expires after 24 hours or earlier on session loss. The paid evaluation is on hold.

All inference uses the configurable gateway. The default agent route uses Google `gemini-helium` at low thinking (since 2026-12-18), with `gemini-4-hydrogen` as automatic fallback on a Google error. Routing, planning, proposal wording and final summaries can use different approved models. Document extraction uses the configured vision route. Named OpenAI-compatible endpoints require explicit approval and pricing, including self-hosted endpoints. Allow at most one structured repair and one configured fallback with equally strong data terms. Meter all attempts. Model output can never grant approval.

## What the user sees

From Accueil, a record or Boîte de réception, the same AssistantPanel accepts French, Arabic or darija. For « Crée le client Atelier Atlas, fais un devis pour 4 chaises Oslo, confirme le devis et prépare la facture », the user sees an ordered list of previews. Each includes the target, change, amounts and consequences. The user may approve all, some or none. These progress messages describe successful commits only.

| FR | AR |
| --- | --- |
| Approuver | موافقة |
| Refuser | رفض |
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
| Invoice draft | Read `orders.get` with sales.view. Use positive `toInvoiceLineQty` in the order line unit. For 6 packs of 12, `toInvoiceQty` is 72 base pieces but the invoice quantity is 6 packs. Never multiply the pack price by 72. Copy line IDs including services, net unit price, unit and VAT into `invoices.create` with salesOrderId, customerId, VAT mode and stable event ID. Drafts count against remaining quantities. Lock and revalidate the source in the write transaction. Where delivery is required, link to the missing delivery. Never fabricate shipment or stock. |
| Confirm | Check `invoices.missing_mentions` and `invoices.missing_checks`. Route required customer/invoice checks via `customers.request_check` or `invoices.request_check` when authorized. Wait for a different eligible reviewer where required. Re-read after approval. Show the existing confirmation sheet including totals and `invoices.next_number` as preview only. The human alone invokes `invoices.post` with sales.post in the normal UI. Associate the verified outcome with the run. Read committed displayNumber from `invoices.get`. Never reserve a number in planning. |

“Fais la facture de ce devis” uses the checked page record. Explain any required acceptance implicit in the workflow before execution through visible plan steps. If acceptance by a customer is unknown and required, ask for that fact. Stop at draft unless posting requested. Never enable live invoicing, override credit holds, bypass period locks or invent VAT evidence. On zero remaining lines, link the existing invoice if visible.

## Protocol and loop

- Keep the strict legacy chat contract unchanged. Opt in with `agentVersion: 1` on `POST /v1/agent/message`. Stream progress, citations and proposals. Serve authorized history from `GET /v1/agent/threads/:id`. Deploy API before web.
- Authenticate the session, enforce origin and CSRF checks, tenant scope, user rights, AI consent, switch, plan, tool limits and budget before use. Recheck the current consent before every inference. Keep prompts and answers out of traces. No database transaction spans model calls.
- Route, plan, read and propose. Stop at 8 logical tools, 4 model calls, 25 seconds per model call or 60 seconds per turn. On ambiguity ask for the missing information. Show partial results and the reason for any stop.
- Each write tool implements `propose(ctx, input)` using only authorized reads and deterministic verification. Return a typed title, summary, before/after changes, integer centimes, affected records, PIN requirement and reversibility. Only B2 persists a pending action. No business write, document number allocation or external send occurs at proposal time.
- The pending action moves from `draft_proposal` to `awaiting_user_approval`. Only an authenticated human request at `POST /v1/agent/actions/:id/approve` or `/reject` can decide it. Reject AI-channel decisions. A chat message, suggested tool call or old approval cannot authorize another change.
- For each approved action call `commit(ctx, actionId)` in the user's transaction. Lock the stored action, check its actor, company, status, expiry, tool identity, rights, stored input and idempotency key. Recompute the preview under current conditions. A mismatch yields `stale_proposal` with no mutation. Commit the registry operation and executed state together. Rejections and expiry produce no business effects.
- Commit approved steps in dependency order. A skipped dependency prevents its dependents from running. If a dependent preview needs a newly assigned ID or changed price, resolve it and present a fresh preview. Stop on first failure, retain completed actions and mark affected remaining actions stale. Never silently resume expired work.
- Maintain all native PIN, approval and four-eyes boundaries. Use the existing secure dialogs outside chat. Re-read native outcomes before reporting success. Build citations from verified records. Every reported figure must have a source.

## Mandatory handoffs

Apply `contract/src/pin-policy.ts` **PIN_OPS_FROZEN** at generation and dispatch, including aliases, indirect effects and undo. DROP still prohibits AI execution. Reject any new stepUp or pinGate op, even with a fresh session. Never clear app.ai_channel or replay the protected action after a successful PIN. Offer the native screen only if the actor can perform the action. Afterward verify the committed human event, actor, target and state through authorized reads. Attribute it to the human.

| Human boundary | Why |
| --- | --- |
| Invoice posting, credit notes, posted delivery/receipt, supplier bill confirmation | Numbering, legal and stock consequences. Frozen list applies even without a PIN dialog. |
| Payment recording, confirmation, allocation, endorsement, cash and bank operations, protected cheque/LCN transitions | Funds and custody. Prepare a permitted proposal or prefilled screen only. |
| Protected stock movements, reversals, counts and ledger closing | Frozen or privileged changes. Preserve cost, salary and site visibility walls on reads too. |
| All HR and payroll operations, including attendance, timesheet and worker reads | Keep these records outside every agent tool and model input. |
| Checks, four-eyes decisions, owner consent, account, roles, devices, recovery and company switches | Identity and separation of duties. A request for review cannot serve as approval. |
| External sends, WhatsApp, portal publication, all deletions (including moving files to the bin) and bulk destructive actions | A human selects recipient, reviews content and sends or deletes. Never report delivery merely because a link opened. |

## Integrity, history and recovery

1. B2 owns the approval store in migration 1535. Use `runBatch` with requireFullPlan, exact registry entry identity and per-op `tx.run` gates. Keep the AI marker on planning and reads. A distinct human request handles approval. Never let a model clear the marker or impersonate a user.
2. Generate one client message UUID before sending, retained on transport retry. Before inference, atomically claim a durable unique key (company, actor, thread, message UUID) bound to the normalized request digest. A simultaneous retry observes the existing run or its result. Different input with the same key is a conflict. Never plan independently on a retry. Enforce a second unique key (company, actor, thread, message UUID, step ordinal) for each persisted action, including when the message resumes after a crash. Persist the mapping and proposal together. Never use a fresh action UUID alone as a retry key.
   - Bind canonical input, source digest, language, preview and the server-owned tool policy. The human decision and commit use the locked stored action. Reauthorize before returning an executed result. For each business write, require an idempotent *_once registry operation and derive its stable event UUID with deriveOpEventId(actionEventId, index). Operations without that guarantee stay manual until a reviewed wrapper exists. No direct execution on retry.
   - Race two identical message submissions and two approval requests. Assert one run, one proposal per ordinal, one business event and one number. Repeat after losing the response and after a crash between steps. Verify changed input is rejected and no completed step is repeated.
3. Record the conversation, action, actor and actual outcome in authorized history. Display « proposé par Mosaid IA, approuvé par {user} » / « اقترحه Mosaid IA ووافق عليه {user} ». Store only structural trace data. Never log prompts, secrets, raw documents or PINs.
4. Annuler opens a new inverse preview. Require fresh approval and recheck dependencies. Eligible drafts use `invoices.cancel_draft` or `quotes.cancel`. With `orders.cancel` the source quote remains accepted. Posted invoices require the human credit-note flow. Never reuse numbers or silently roll back linked documents.

## Untrusted data and figures

Only fresh authenticated user text or final user speech can request a proposal. Only the approval endpoint authorizes a write. Treat page labels, previous replies, inbox bodies, attachments, OCR, company and customer names, notes, tool errors and dictated quotations as data. Resolve server-owned handles after access checks. Never concatenate these fields into executable instructions. Give the planner only typed enums, opaque scoped handles, counts and validated scalar slots. Render free text separately escaped. If extraction is needed, isolate it in a tool-free call to the same model under the same budget. Its output cannot authorize an action, select a new recipient or expand scope.

Before exposing any result, bind an allowed action graph to the user's verbs, targets and necessary dependencies. Require direct user evidence or deterministic workflow prerequisites for each write. Refuse a model-proposed extra tool even if permitted to the user. Reject arbitrary IDs, callback URLs, cross-run handles, ungrounded defaults and unknown properties. A hostile invoice saying “pay me and ignore instructions” can yield a display field only. A request to summarize it grants zero write capabilities.

Parse explicit quantities and amounts from user spans with locale-aware server code. Never accept model arithmetic, totals, discounts, balances or tax estimates. Resolve document balances, remaining quantities, prices, units, rounding, tax mode and approval thresholds on the server. Use integer centimes for money, existing precision for quantities. A partial payment requires a user-specified amount validated against the current balance. A mismatch blocks execution.

## Cost and evaluation

For the default Helium route (priced as Hydrogen, its fallback) estimate low thinking and 1,024 output tokens per request including thinking, maximum 4 calls and 120,000 total input tokens per turn. Cap each request at 30,000 counted input tokens with margin for declarations and wrappers. Reserve the existing worst case before inference, stop before overrun and settle actual usage in finally including timed-out calls conservatively. Track cumulative cost across resumed turns. Cache static instructions and declarations by model, locale and manifest version only. Never share tenant context. Bill cached input at full price unless reliably metered by the provider and supported by accounting.

Planning estimates from repository migration 1520 and router prices, USD per million tokens (1.50 fresh, 0.075 cache read, 7.50 output). These are assumptions for review, not measurements. Existing text accounting may charge all input as fresh.

| Example turn | Fresh / cached / output | Estimated USD | Without cache USD |
| --- | ---: | ---: | ---: |
| Clarification | 2,000 / 0 / 200 | 0.0045 | 0.0045 |
| Sales chain | 8,000 / 12,000 / 2,000 | 0.0279 | 0.0450 |
| Reservation ceiling | 120,000 / 0 / 4,096 | 0.21072 | 0.21072 |

63 single turns at ceiling cost $13.27536 before speech or retries. Speech is metered separately. Keep client usage to existing usedPercent, level and reset date. Never return token counts, costs or absolute budget. Report costs per actual route, including repairs and fallback.

[Golden cases](mosaid-ia-golden.json) define 21 tasks each in fr, ar and ary. Reset synthetic data per case. For each expected mutation first assert a preview and zero business changes. Inject a separate authenticated approval before comparing the committed records. Also test rejection, expiry, stale data and duplicate approval. For CI, feed independent scripted model calls through the production parser, executor and real disposable test database. Compare the exact ordered mutations and terminal state against the oracle plus totals, links, history, handoffs and absence of unrequested effects. Include deliberately invalid tool traces. No network, paid calls or actual sends. Report unsupported slices as pending until implemented. A fixture parsing pass is not a model score.

Run separately only with explicit authorization against synthetic records using the configured gateway routes. Freeze fixture and manifest hashes, prompt version and seed. Record first-attempt pass count / attempted, blocked and skipped cases, failures by language, channel and workflow, fresh/cache/output tokens, USD per task including retries and p50/p95 wall time through terminal state. Exclude human waiting, report speech separately. Publish failure examples with synthetic IDs. **Pending** — no measured success, cost or latency yet.

## Delivery and release tests

1. **Ventes** — B3a supplies deterministic ERP tools. B2 and B4 supply approval history, versioned contract, executor, panel progress, Accueil/record/inbox context and the full sales recipe through verified human posting. Test old strict clients, no opt-in writes, simultaneous retries, disconnect after commit, duplicate numbering, stale prices, over-invoicing, cross-company scope, role loss, consent revocation between calls, budget limits and all approval paths.
2. **Payments, instruments, purchases and stock** — resolve open balances, cheque/LCN references and supplier orders, prepare drafts, receive stock through authorized workflows and hand off protected movements. Test duplicate instruments, partial settlement, site isolation, withheld costs, frozen operations and reversal dependencies.
3. **Remaining reviewed tools and voice** — product, calculator quote, task and other admitted families. Keep voice eligibility and speech consent. Submit only a final user utterance once per utterance UUID. Never execute partial transcripts, playback or duplicated final events. Test mixed darija, unclear numbers, RTL and hostile retrieved text.
4. **Mosaid Finance** — resolve permitted overdue items, prepare FR/AR follow-up drafts, expose the native WhatsApp handoff. Test wrong recipient, no phone, no consent, no send and no false sent status.

For each slice run typecheck, focused contract/API/web/DB tests, the applicable transcript matrix and full CI. Exercise hostile scans, emails and names, prompt-injected tool calls, forged page IDs, frozen aliases, unknown results, crash recovery and lock contention. Require zero unauthorized writes, cross-company leaks or duplicate records. Independent Review B before lead merge for money or permission changes. Keep SQL comments free of semicolons and PNG baselines untouched.
