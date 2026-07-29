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
echo "1. Read AGENTS.md, then feature_list.json and progress.md"
echo "2. Pick ONE feature whose dependencies are all 'done'"
echo "3. Implement only that feature"
echo "4. Run its done-criteria check and paste real output into the evidence field"
echo "5. Record any measurement in docs/DECISIONS.md before claiming done"
