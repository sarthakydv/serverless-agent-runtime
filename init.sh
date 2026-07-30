#!/bin/bash
set -e

echo "=== Serverless Agent Runtime — session init ==="
echo ""

if [ ! -f package.json ]; then
  echo "No package.json yet — project is still at the planning stage."
  echo "First feature is feat-001 (Worker + Durable Object skeleton)."
  echo ""
else
  echo "=== bun install ==="
  bun install

  echo "=== typecheck ==="
  bun run typecheck || echo "FAILED: typecheck"

  echo "=== tests ==="
  bun test || echo "FAILED: tests"
fi

echo ""
echo "=== Tracker state ==="
CHECK="$(cd "$(dirname "$0")/.." && pwd)/scripts/check-feature-list.py"
if [ -f "$CHECK" ]; then
  python3 "$CHECK" feature_list.json --wip-max 1 || echo "FAILED: feature_list.json"
else
  echo "note: $CHECK not found — read feature_list.json's statuses directly."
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
