READY T03-001 [S2] Add admin PIN-gated replay-safe cash.create_register op
Branch: gemini/fix-T03-001   Commit: c16beb1ebae808188ff8156de93248db0030a5d1   Based on main: 5a429eb
Migration: 0400_cash_register_create_once
Root cause: `public.cash_registers` had an internal SQL function `app.create_cash_register` (0032) but no replay-safe `*_once` wrapper, no contract op, and no API registry endpoint — making it impossible to create a cash register through the API.
Fix: Added `db/migrations/0400_cash_register_create_once.sql` (`app.create_cash_register_once` with `cash.manage` check, name validation 1..120 chars, SHA-256 payload hash, `app._event_begin`/`_event_end`), `cashRegistersCreate` (`cash.create_register`, `stepUp: true`) in `contract/src/ops/accounting.ts`, and registered it in `api/src/registry/accounting.ts` with `guard: { permission: 'cash.manage' }`. Updated `api/test/health.test.ts` and `api/test/setup-ops.test.ts`.
Tests: new `api/test/cash-registers.test.ts` and `db/test/cash.test.ts` tests; contract 228/228, db 34/34 (`cash`, `rls-meta`, `permission-meta`), api 47/47 (`cash-registers`, `accounting-flow`, `health`, `setup-ops`, `registry-meta`), tsc clean.
Risk: Low — purely additive op matching `bank_accounts.add` conventions.
