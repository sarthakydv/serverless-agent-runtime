# feat-006 — Transcript and event schema

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — the `messages` and `events` tables live in the DO's own SQLite, history survives a `wrangler dev` restart, and the next turn carries correct context. `bun run typecheck` clean; `bun test` 25 pass / 0 fail (was 14).

ACCEPTANCE (wrangler dev 4.115.0, local, glm-4.7, thread `feat006`):

Turn 1:
  $ curl -sN -X POST localhost:8787/thread/feat006/chat -H 'x-agent-secret: …' \
      -d '{"prompt":"Use the echo tool to echo exactly: transcript-anchor-8812"}'
  {"type":"start","model":"glm-4.7","thread":"feat006","seq":1}
  {"type":"tool_call","toolCallId":"tool-f552b05d…","toolName":"echo","args":{"text":"transcript-anchor-8812"},"seq":2}
  {"type":"tool_result",…,"result":{"echoed":"transcript-anchor-8812","echoCallsInThisThread":1},"seq":3}
  {"type":"text","delta":"The echo","seq":4} … 12 more deltas, seq 5-16 …
  {"type":"done","text":"The echoed text is \"transcript-anchor-8812\" and echoCallsInThisThread is 1.","echoCalls":1,"stopReason":"stop","usage":{"input":606,"output":38,"cacheRead":0,"cacheWrite":0,"totalTokens":644,"requests":2,"reasoning":0},"seq":17}

  $ curl -s localhost:8787/thread/feat006/history
  {'thread':'feat006','messages':4,'events':17,'lastEventSeq':17,'contextMessages':4,'echoCalls':1}
  rows: 1 user | 2 assistant | 3 toolResult | 4 assistant

KILL AND RESTART:
  $ pkill -f 'wrangler dev --port 8787'
  $ curl -s -m 2 localhost:8787/health  -> SERVER DOWN (expected)
  $ bunx wrangler dev --port 8787       (fresh process, same .wrangler/state)
  $ curl -s localhost:8787/thread/feat006/history
  {'thread':'feat006','messages':4,'events':17,'lastEventSeq':17,'contextMessages':4,'echoCalls':1}   <- intact

Turn 2, on the restarted process:
  $ … -d '{"prompt":"Do not call any tool. Answer only from this conversation: what exact text did you echo earlier, and what echoCallsInThisThread value did the tool return?"}'
  {"type":"start",…,"seq":18}
  {"type":"done","text":"I echoed the text \"transcript-anchor-8812\" and the tool returned echoCallsInThisThread with a value of 1.","echoCalls":1,"stopReason":"stop","usage":{"input":382,"output":29,…,"totalTokens":411,"requests":1},"seq":35}

NEGATIVE CONTROL — identical prompt on a fresh thread with no history:
  {"type":"done","text":"I haven't called the echo tool yet in this conversation, so there is no earlier echoed text or echoCallsInThisThread value to report. This is our first interaction.","echoCalls":0,…}
Neither `transcript-anchor-8812` nor the count is in the prompt or the system prompt; they exist only in rows written before the process was killed. The control is what rules out any other source.

Second kill/restart: counts read messages:6 events:35 contextMessages:6 immediately before the kill and identically after — persistence is not a one-off.

ONE TRANSACTION PER WRITE, read back out of the tables (`ts` is stamped once per append, so equal `ts` == one commit):
  start event ts 1785423253605 == user message ts 1785423253605
  tool_result event ts 1785423256379 == toolResult message ts 1785423256379
Text deltas each carry their own ts — they are write-through, deliberately, because feat-008's resume cursor needs token-granular durability. That exception is documented in docs/ARCHITECTURE.md and docs/DECISIONS.md rather than hidden, along with the read-side repair (`repairTranscript`) that handles a torn turn.

ROLLBACK is tested, not asserted: test/transcript.test.ts runs the store against a real SQLite engine (bun:sqlite), and a write whose event fails to serialize *after* its message row was inserted leaves the table with neither row.

ALSO DONE, as the session-3 handoff required: `usage` added to the `done` event, summed over every provider request in the turn with a `requests` count. No `cost` field — z.ai's coding plan publishes no per-token rates. Feature spend: 1392 tokens total (644 + 411 + 337).

NOT ESTABLISHED: local only (a process restart is inherently local); nothing measured deployed; streaming granularity must not be judged from these runs per the session-3 finding; hibernation untested — that is feat-008.
