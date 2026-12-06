# Mosaid — project rules

UI work (web, landing, emails): read [DESIGN.md](DESIGN.md) first.

## Construction pack (migration 0175)

A company switch hides Chantiers, Pointage, site stores / requests and Marchés. Every new construction or Marchés feature must join it:

- **New op:** add its name prefix to `CONSTRUCTION_PACK_PREFIXES` (or the op to `CONSTRUCTION_PACK_OPS`) in `contract/src/ops/pack.ts`. An op left out is NOT refused while the pack is off.
- **New permission code** for a construction app: add it to `app.construction_pack_codes()` (a new migration restating it from the latest body) AND to `CONSTRUCTION_PACK_CODES` in `contract/src/ops/pack.ts`. `api/test/construction-pack.test.ts` checks that the two lists match.
- **New Checker subject or chatter record type** belonging to construction: add it to `CONSTRUCTION_PACK_CHECK_SUBJECTS` / `CONSTRUCTION_PACK_RECORD_TYPES`, and to the `checks.waiting` filter in `api/src/registry/partners.ts` (a test keeps the two equal).
- Add a `pack_off` case to `api/test/construction-pack.test.ts` for the new ops.
- Off hides, never deletes. Manufacturing (shop floor, Fabrication) and general apps (Projets, Employés, stock) are never in the pack.
