# BLOCKED sage-task-1 Foundations X0

## Legal parameter verification

The spec calls for unsigned production rows to stay unverified until the accountant signs. The task also requires immutable rows and rejects overlapping dates for the same code. Together those rules leave no way to verify an unsigned row for its original validity dates.

1. Hold unsigned production figures in the reviewed input file and insert them after signature.
2. Store signatures as separate immutable attestations that reference the original parameter row.
3. Allow a narrowly authorized one-time update of verification fields.

Astra recommends option 1 for X0. It preserves immutability and requires no change to the lookup schema. If unsigned rows must already be queryable in production, option 2 preserves their history.

## Bank account encryption

The existing 0064 key lookup requires `drive.upload`. Bank account management requires `cash.manage`. The crypto primitives can reuse the company data key, but the current key lookup couples access to Drive. The brief requires a decision when the helper cannot be reused as-is.

1. Authorize a bank-scoped internal key lookup guarded by `cash.manage`, using the existing 0064 company key and encryption primitives.
2. Require `drive.upload` in addition to `cash.manage`, changing who can manage bank accounts.
3. Defer bank-account operations until key access can be shared across domains.

Astra recommends option 1. This keeps bank access tied to the specified permission and preserves the existing company key scheme.

## Audit role coverage and API scope

`audit.view` requires `costs.view`, which requires `wages.view` and transitively `employees.view`. A valid role with `audit.view` and without wage or employee access cannot be created today. The API also has no production operation that reads `public.audit_log` and the task limits new production operations to bank accounts.

1. Preserve the existing permission graph and test table-specific denial with a valid role missing an independent permission. Exercise the SQL policy through the API executor with a test-only registry operation.
2. Approve a change to the permission graph and a production audit endpoint, and define which roles may see each sensitive field.

Astra recommends option 1 for X0 and a separate permissions review before option 2. A test-only ACL that violates the permission graph cannot demonstrate a valid production role.

## Integration

The integrator owns the API health migration pin. It currently expects `0226_voice_chat_finish` and will require updating after task migrations land.
