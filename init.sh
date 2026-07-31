#!/bin/bash
# Deliberately NOT `set -e`: this script runs several independent checks and the
# point is to run all of them and then report. `set -e` plus `|| echo "FAILED"`
# — the shape this file used to have — swallows every failure, because the `||`
# makes the whole command succeed. A green run then means nothing. Failures are
# counted instead, and the exit status is the count.
set -uo pipefail

FAILURES=0

fail() {
  echo "FAILED: $1"
  FAILURES=$((FAILURES + 1))
}

# Run a check, print its output, and record a failure if it exits non-zero.
run_check() {
  local label="$1"
  shift
  if ! "$@"; then
    fail "$label"
  fi
}

cd "$(dirname "$0")" || exit 1

echo "=== Serverless Agent Runtime — session init ==="
echo ""

if [ ! -f package.json ]; then
  echo "No package.json yet — project is still at the planning stage."
  echo "First feature is feat-001 (Worker + Durable Object skeleton)."
  echo ""
else
  echo "=== bun install ==="
  run_check "bun install" bun install

  echo "=== typecheck ==="
  run_check "typecheck" bun run typecheck

  echo "=== lint ==="
  run_check "lint" bun run lint

  echo "=== tests ==="
  run_check "tests" bun test
fi

echo ""
echo "=== Tracker state ==="
run_check "feature_list.json" bun scripts/check-feature-list.ts feature_list.json --wip-max 1

echo ""
echo "=== Decisions index ==="
run_check "decisions index (run: bun scripts/decisions-index.ts)" \
  bun scripts/decisions-index.ts --check

echo ""
echo "=== README figures ==="
# Same argument as the decisions index above: a README whose numbers no longer
# trace to docs/DECISIONS.md is worse than none, because it is trusted. Drift
# fails the session rather than sitting there. Quiet on success — the full
# report is 60 lines and belongs in `bun scripts/readme-check.ts`, not here.
README_REPORT=$(bun scripts/readme-check.ts 2>&1)
if [ $? -eq 0 ]; then
  echo "$README_REPORT" | tail -1
else
  echo "$README_REPORT"
  fail "README figures (run: bun scripts/readme-check.ts)"
fi

echo ""
echo "=== Secrets check ==="
if [ -f .dev.vars ]; then
  echo ".dev.vars present"
else
  echo "WARNING: .dev.vars missing — the agent loop needs ZAI_API_KEY to run."
  echo "Copy it from ~/.pi/agent/auth.json. Never commit it."
fi

echo ""
if [ "$FAILURES" -ne 0 ]; then
  echo "=== Verification FAILED — $FAILURES check(s) above ==="
  exit 1
fi

echo "=== Verification Complete ==="
echo ""
echo "Next steps:"
echo "1. Read AGENTS.md, then progress.md and session-handoff.md"
echo "2. Take the next available feature named above — read ONLY its entry in"
echo "   feature_list.json, plus its task in docs/TASKS.md. Do not read the"
echo "   whole tracker."
echo "3. Implement only that feature"
echo "4. Run its done-criteria check and paste the real output VERBATIM into"
echo "   docs/evidence/<feat-id>.md; the tracker's evidence field is one line —"
echo "   the verdict plus that path"
echo "5. Record any measurement in docs/DECISIONS.md before claiming done"
