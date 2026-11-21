# Task 3 decisions · resolved by the lead

The lead approved these B1 rules on 21 November 2026.

1. A partial cheque or LCN match records the amount against the statement line. A person must explicitly confirm the final outstanding centime to clear the instrument through the existing payment operation. A bounce is an explicit full-face action. Undo removes a reconciliation link only. The screen explains that payment status and released allocations stay as they are. The API refuses undo of a match that changed payment status.
2. The approved amendment to section 3.1 discards the CSV or Excel file after parsing. Only statement facts and a duplicate fingerprint are kept. The application has a binary preview route and an editable manual grid. The file is never archived in Drive.
3. Unmatched lines stay à traiter for the accountant. Recognized fees are reserved for the accountant pending B2 and the 6147 mapping. B1 creates no expense and infers no account or VAT from the label.

See the [review handoff](READY-task-3.md) for the tested commit, suite results and integration work.
