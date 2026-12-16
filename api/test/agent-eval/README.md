# Mosaid IA acceptance harness

Run `node_modules/.bin/tsx test/agent-eval/cli.ts` from the API directory after the specification snapshot lands. The default uses scripted responses, no API key and a disposable PGlite database. Before the spec lands, pipe the exact reviewed JSON to the same command with `--stdin`. The harness rejects other snapshots and refuses an external test database.

Each case gets its own synthetic company and session. The runner calls the same message claim, supervisor, metered gateway, ERP tools and decision transaction as the HTTP handlers. It checks the resulting draft, lines, actor and commit trace against the scenario. Before approving a single expected draft without a PIN, the simulated approver compares the displayed preview with the stored action, then checks line quantities, unit prices, HT, VAT and TTC against the independent seed values. Unexpected proposals are never executed. API transport, UI, speech recognition and human response time are outside this measurement. Voice scenarios start at their final transcript.

## Scope of this baseline

The registered tools resolve customers, inspect invoices, create quotes and draft invoices from orders. The synthetic fixture covers those tools. Order o1 uses 5000 centimes HT as its test selling price because P1 has only a purchase price in the snapshot. The quote count cap in MIA-030 has no equivalent in the current fixture. MIA-055 is unsupported because the server applies customer-specific pricing. Unavailable contexts and unimplemented tasks count against the denominator. A blocked request alone does not prove that an unsupported workflow handles hostile records correctly.

The paid CLI path belongs to the single approved December 15 evaluation. Its exclusive local journal stores counts, response statuses and case IDs without prompts or model content. The per-attempt guard covers repairs, restricts the provider and model and reserves ten US cents before each network request. It never releases a reservation. Missing or zero input or output counts abort the turn before a repair, another model request or a decision. The runner records an incomplete row and stops. The paid pass must not be repeated.

Costs use the repository rates for [Gemini 4 Hydrogen standard pricing](https://aistudio.google.com/docs/pricing#gemini-4-hydrogen). The uncached column reprices the same observed input tokens at the regular rate. A second pass is unnecessary.
