# Task 1 plan

Sol writes a failing test before each implementation. Astra reviews each step before Sol begins the next.

1. Legal parameters. Add migration 0260, the CLI and npm script, and append the error codes in contract, API and French translations. Test date selection, missing and unverified results, overlap rejection, CLI insertion and immutability.
2. Audit privacy. Add migration 0261 and DB and API audit role tests. Check the existing SQL guards for CIN and wages before assigning rules. Test tenant isolation, audit permission and secondary permission independently, and verify masking and retained metadata with a fake trigger fixture. Add a sensitive-table coverage meta-test and prove it fails when a covered rule is removed. Record any unresolved permissions in a BLOCKED note.
3. Bank accounts. Add migration 0262, contract and registry operations, shared-list entries, and DB and API tests. Verify company-key reuse before wiring encryption. Test PIN and permission checks, retry semantics, default uniqueness, company isolation, deactivation and ciphertext exclusion from browser and audit responses.
4. Integration. Bring current main into this branch, run package type checks and full contract, DB, and API suites, and verify fresh and upgrade migration paths on PostgreSQL 16 where available. Astra reviews the full diff and publishes the handoff with the verdict and open points.
