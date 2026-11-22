# Ledger activation perf scripts (lead workstation, 2026-11-21)

Copied unchanged (only local scratch paths replaced by `<scratch>`) from the lead's scratchpad.
Synthetic data only: test companies from `db/test/fixtures/invoicing.ts`, deterministic RNG (seed 12345).

| File | What |
| --- | --- |
| `perf-pre.mts` | Pre-activation workload generator + timings. Run: `cd db && npx tsx <file> 20000` (it imports from a worktree path `C:/dev/moussaid-ledger-perf/db/`; change `W` to your checkout). |
| `perf-act.mts`, `perf-post.mts` | Activation and post-activation measurement runs. |
| `perf-report.md` | The historical report. |
| `resultpre-20000.json`, `resultpre-20003.json`, `runpre-20000.out`, `resultpost-20000.json` | Recorded results for the 20,000-event workload. |

No fixture database dump exists; the workload is regenerated from the script and its fixed seed.
Not for merge into main.
