# feat-005 — Agent loop inside the DO

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — the agent loop runs inside the Durable Object, a tool call round-trips, and the response streams. `bun run typecheck` clean; `bun test` 9 pass / 0 fail.

Built on the `Agent` class from @earendil-works/pi-agent-core (the portable '.' subpath), NOT createAgentSession. streamFn (src/stream.ts) wraps pi-ai's openai-completions streamSimple against https://api.z.ai/api/coding/paas/v4; the key is read from env.ZAI_API_KEY inside the DO and reaches the provider call via Agent.getApiKey — it is never persisted and never enters an isolate's env.

ACCEPTANCE (wrangler dev 4.115.0, local, glm-4.7):

  $ curl -N -X POST localhost:8787/thread/feat005/chat \
      -d '{"prompt":"Use the echo tool to echo exactly: serverless-agent-runtime feat-005"}'
  {"type":"start","model":"glm-4.7","thread":"feat005"}
  {"type":"tool_call","toolCallId":"tool-16b5b829...","toolName":"echo","args":{"text":"serverless-agent-runtime feat-005"}}
  {"type":"tool_result","toolCallId":"tool-16b5b829...","toolName":"echo","isError":false,"result":{"echoed":"serverless-agent-runtime feat-005","echoCallsInThisThread":1}}
  {"type":"text","delta":"Echoe"} ... {"type":"text","delta":"hread = 1."}
  {"type":"done","text":"Echoed: \"serverless-agent-runtime feat-005\" with echoCallsInThisThread = 1.","echoCalls":1,"stopReason":"stop"}

The tool ran in the DO rather than being hallucinated: `echo` increments an echo_calls row in the DO's own SQLite and returns the new count, a number the model cannot see or guess.

  turn 2, same thread   -> echoCallsInThisThread: 2, echoCalls: 2   (state survived the turn)
  turn 1, other thread  -> echoCallsInThisThread: 1, echoCalls: 1   (separate DO, isolated)

Model selection works: {"model":"glm-4.5-air"} -> {"type":"start","model":"glm-4.5-air",...}, tool call round-trips the same way. An unknown id is rejected (400) rather than silently falling back.

Arrival offsets within one response (python urllib, per line):
  22 ms start | 2384 ms tool_call | 2384 ms tool_result | 4477 ms first text delta | 4479 ms done
Single local sample — NOT a claimable figure, feat-019 owns end-to-end latency.

CAVEAT, recorded in full in docs/DECISIONS.md and NOT worked around: text deltas within one model turn all arrive in the same millisecond. Four measurements locate the cause below us — z.ai streams smoothly to the host with and without gzip; the DO->client transport delivers a 300 ms tick stream at 300 ms; workerd's subrequest fetch delivers that same stream chunk-for-chunk; but the provider's SSE body reaches the Worker in ~16 KB blocks (15506 / 15946 / 16074 bytes, ~7 s apart). A short answer fits in one block, so it lands as one burst. Whether this reproduces on a DEPLOYED Worker is untested — feat-003's gate blocks it. It is a live risk for feat-007 and feat-008.
