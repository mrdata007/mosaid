# BLOCKED · Sage Task 3 bank reconciliation

## Partial instruments and undo

Migration 0035 changes the status of a whole payment. A bounce releases its allocations, which can reopen the customer or supplier invoice. The available transitions do not restore an allocation or return a cleared instrument to deposited. Migration 0055 adds replay handling to the same transition. A partial link to an already-cleared transfer has no such side effects.

1. **Recommended for B1.** Record partial cheque or LCN matches as reconciliation facts. Clear only when a person confirms the final centime. Require a separate explicit full-face bounce. Undo removes the link only after showing that the payment status and any released allocations remain in effect.
2. Require an accountant-approved compensating payment operation for a mistaken clearance or bounce. This needs a new rule and an extension to the payment module. The Task 3 brief reserves that module to the lead.
3. Keep partial instrument clears and undo of a posted status change unavailable until that compensating operation exists.

Pending the decision, the branch supports partial links to cleared payments, explicit full-face instrument transitions and undo of link-only matches. Undo of a status-changing match and partial instrument transitions fail closed.

## Original file and upload route

Task 3.1 specifies a locked encrypted original with access for the company owner, the individual uploader, or someone holding both bank.import and payroll.view. The existing Drive open function checks folder and record visibility. Ordinary folder ACLs grant by role. A role shared by two uploaders cannot enforce access to just one's own upload. The payroll permission arrives in a later phase.

1. **Recommended when the original is not required.** Discard the original after parse and retain the statement facts and duplicate fingerprint. The lead must approve this change to section 3.1.
2. Retain one encrypted original and implement the document-specific access rule in all Drive paths, including opening by file id, versions and re-linking. Keep the archive inaccessible until those tests pass.

The 0195 reader accepts up to 5 MiB. The existing JSON operation endpoint has a 64 KiB ceiling. A binary upload needs a registration in api/src/server.ts, outside the brief's allowed paths. Recommend authorizing that registration. The manual grid works independently.

## Fees and unmatched transactions

Main has no ledger mapping to 6147. The ordinary expense flow requires supporting evidence and explicit VAT inputs. Task 3 also asks for a category mapped to 6147. A 150 DH debit alone cannot establish its VAT treatment. Recommend having the user select a configured fee category, supply evidence and confirm the tax fields through the normal expense flow. An alternative is to leave fees for the accountant until B2 supplies the mapping. No accounting or tax rate is inferred from a bank label.
