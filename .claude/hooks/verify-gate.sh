#!/usr/bin/env bash
# Mosaid deterministic Stop gate (Phase 3, Ali 2026-12-02).
# Blocks the end of a turn (exit 2) when the code being worked on has changed since the last green run
# and either the typecheck or the cross-module Golden Chains (api/test/cross-module) fail.
#
# Which checkout is checked:
#   - $MOSAID_GATE_DIR if set, else the first line of .claude/gate-dir (relative to this repo), else this repo.
#   Phase 3 fixes are made in a dedicated worktree; point .claude/gate-dir at it.
# Fast exit 0 when:
#   - no code or test file is modified/staged/untracked in that checkout (read-only answers, questions);
#   - the change fingerprint equals the last one that passed (nothing new to check).
# Loop safety: at most 2 consecutive automatic retries while blocked (stop_hook_active), then the blocker is
#   surfaced on stderr and the stop is allowed (exit 0), so an environment or database outage cannot hang the session.
set -uo pipefail

payload="$(cat 2>/dev/null || true)"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
state_dir="$here/.claude/hooks/.state"
mkdir -p "$state_dir"

target="${MOSAID_GATE_DIR:-}"
if [[ -z "$target" && -f "$here/.claude/gate-dir" ]]; then
  target="$(head -n1 "$here/.claude/gate-dir" | tr -d '\r')"
  [[ "$target" != /* && ! "$target" =~ ^[A-Za-z]: ]] && target="$here/$target"
fi
target="${target:-$here}"
if [[ ! -d "$target" ]]; then
  echo "verify-gate: gate directory not found: $target (fix .claude/gate-dir)" >&2
  exit 0
fi

# 1. Only code/test changes count (not docs, STATUS.md, backups, scratch).
changes="$(git -C "$target" status --porcelain --untracked-files=all 2>/dev/null \
  | awk '{print $NF}' \
  | grep -E '^(db|api|web|contract|knowledge|services|deploy)/.*\.(ts|tsx|js|mjs|sql|sh|json|css)$' \
  | grep -v -E '(^|/)(node_modules|dist|\.state)/' || true)"
if [[ -z "$changes" ]]; then
  rm -f "$state_dir/retries"
  exit 0
fi

# 2. Fingerprint of the current change set (diff + untracked file contents).
fp="$( { git -C "$target" diff HEAD -- db api web contract knowledge services deploy 2>/dev/null
         while IFS= read -r f; do [[ -f "$target/$f" ]] && { echo "== $f"; cat "$target/$f"; }; done <<< "$changes"; } \
       | sha256sum | cut -d' ' -f1)"
if [[ -f "$state_dir/last-green" && "$(cat "$state_dir/last-green")" == "$fp" ]]; then
  rm -f "$state_dir/retries"
  exit 0
fi

# 3. Loop safety.
active="false"
if printf '%s' "$payload" | grep -q '"stop_hook_active"[[:space:]]*:[[:space:]]*true'; then active="true"; fi
retries=0
[[ -f "$state_dir/retries" ]] && retries="$(cat "$state_dir/retries")"
if [[ "$active" == "true" ]]; then
  retries=$((retries + 1))
  echo "$retries" > "$state_dir/retries"
  if (( retries > 2 )); then
    echo "verify-gate: still failing after 2 automatic retries; surfacing the blocker instead of looping. Last log: $state_dir/last-fail.log" >&2
    rm -f "$state_dir/retries"
    exit 0
  fi
else
  echo 0 > "$state_dir/retries"
fi

# 4. The gate: typecheck (all packages) + the Golden Chains.
log="$state_dir/last-fail.log"
: > "$log"
if ! (cd "$target" && npm run -s typecheck) >>"$log" 2>&1; then
  echo "verify-gate: TYPECHECK FAILED in $target" >&2
  grep -E 'error TS|ERR!' "$log" | head -n 20 >&2
  exit 2
fi
if ! (cd "$target/api" && npx vitest run test/cross-module --maxWorkers=2 --reporter=dot) >>"$log" 2>&1; then
  echo "verify-gate: GOLDEN CHAINS FAILED in $target (api/test/cross-module)" >&2
  grep -E 'FAIL|✗|×|AssertionError|Error:|Tests ' "$log" | head -n 30 >&2
  exit 2
fi
echo "$fp" > "$state_dir/last-green"
rm -f "$state_dir/retries"
exit 0
