# feat-007 — WebSocket token streaming

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — tokens render incrementally in a bare HTML client, against the DEPLOYED Worker, through the shared-secret gate. `bun run typecheck` clean; `bun test` 37 pass / 0 fail (was 25).

`POST /thread/:id/chat` is REMOVED. `WebSocket /thread/:id/ws` replaces it, per the brief. The `WireEvent` vocabulary, the single `commit()` write path and the persist-before-emit rule crossed over unchanged — the swap touched the transport only.

ACCEPTANCE — public/client.html (one file, no build, no framework, no dependency), opened from the filesystem and pointed at the deployed URL. Output from the page itself:

  done — 85 text deltas in 83 distinct arrival milliseconds, first delta +4186ms, last +9825ms, span 5639ms.
  rendered 815 chars; done.text is 815 chars; identical: true
  usage: 823 tokens over 2 provider requests

  +9088ms  seq  77  text      "mable "
  +9375ms  seq  78  text      "even under"
  +9392ms  seq  79  text      " failures, de"
  +9393ms  seq  80  text      "livering a"
  +9395ms  seq  81  text      " re"
  +9524ms  seq  82  text      "liable"
  +9527ms  seq  83  text      ", at-"
  +9530ms  seq  84  text      "least-onc"
  +9747ms  seq  85  text      "e delivery"
  +9749ms  seq  86  text      " model for"
  +9756ms  seq  87  text      " real-time ap"
  +9825ms  seq  88  text      "plications."
  +9835ms  seq  89  done      stopReason=stop echoCalls=1 usage={"input":658,"output":165,"cacheRead":0,"cacheWrite":0,"totalTokens":823,"requests":2,"reasoning":0}

The answer pane is written in exactly one place — els.answer.append(delta), one call per frame. No timer, no buffer, no re-render. Nothing is chunked on a timer; the prohibition was unnecessary as well as respected.

CORROBORATED SERVER-SIDE, independently of what the page reported:

  $ GET /thread/feat007-browser/events?since=0
  event rows: 89 | seq 1 -> 89 | gapless: True
  by type: {'start': 1, 'tool_call': 1, 'tool_result': 1, 'text': 85, 'done': 1}
  stored deltas reassemble to 815 chars; done.text 815 chars; identical: True
  distinct commit ts across the 85 text rows: 82
  $ GET /thread/feat007-browser/history
  {'thread':'feat007-browser','messages':4,'events':89,'lastEventSeq':89,'contextMessages':4,'echoCalls':1}
  message rows: [(1,'user'), (2,'assistant'), (3,'toolResult'), (4,'assistant')]

THE NUMBER WORTH KEEPING: the DO committed 85 deltas at 82 distinct millisecond timestamps; the browser received them at 83 distinct arrival milliseconds. Two independently recorded clocks — one written into SQLite before sending, one from performance.now() in the page — agreeing to within one moment. That is what rules out the deltas having been produced or paced anywhere but the model stream.

AUTHENTICATING THE UPGRADE — the collision with commit e8b840c, resolved and NOT dropped. A browser WebSocket takes (url, protocols) and nothing else, so page JavaScript cannot send x-agent-secret. Rejected: `?secret=` (URLs land in CF request logs, browser history and referrers, and this secret has no expiry) and a short-lived ticket (the page still needs the shared secret in memory to mint one, so exposure is unchanged — that is the right answer only when a separate trusted backend mints it, and there isn't one). Chosen: the secret rides as a second offered subprotocol, `agent-secret.<base64url(secret)>`, alongside the plain label `agent-stream` — a real request header with the same exposure profile x-agent-secret already has. Same secret, same checkAuth, same fail-closed behaviour, still enforced in the Worker BEFORE the DO is reached; the fallback is scoped to the `ws` action only. The server selects and echoes only `agent-stream`, so the 101 never mirrors the credential back. base64url because subprotocol values must be RFC 7230 tokens. Full reasoning in docs/DECISIONS.md.

  20x upgrade, NO credential                    -> 401 every time
  20x upgrade, WRONG secret in the subprotocol  -> 401 every time
  10x POST /thread/gate/chat WITH the right secret -> 404 every time (route removed)
  5x /health, unauthenticated                   -> 200 every time

DESIGNED FOR feat-008, NOT AROUND IT: ctx.acceptWebSocket, not server.accept(). The latter would force a Set<WebSocket> instance field — exactly the state that dies on eviction. Fan-out is ctx.getWebSockets(). The ONLY in-memory state is a `turnInFlight` boolean, in memory deliberately: the turn's awaited promise pins the instance for its duration, and if the instance dies losing the lock is correct, where a SQLite lock would survive as one nothing releases. NO HIBERNATION CLAIM IS MADE — no eviction, no serializeAttachment, no resume protocol. seq stays a single sequence: `attached`/`rejected` are a separate union with NO seq; `attached` reports lastEventSeq read from the events table rather than minting anything. The replay query already answers correctly — /events?since=60 returned exactly seq 61..86 on another thread.

FAN-OUT AND SERIALIZATION, deployed — two sockets on one thread:
  A attached, lastEventSeq=0 / B attached, lastEventSeq=0
  A sent a prompt
  B REJECTED: a turn is already running on this thread
  B REJECTED: frame must be JSON
  B REJECTED: unknown frame type "resume"; expected "prompt"
  A received 37 events, seq 1..37 | B received 37 events, seq 1..37 | identical: true
B never prompted and saw the identical stream, which is what shows the broadcast comes from ctx.getWebSockets() and not from the requesting socket.

DEPLOYED vs LOCAL, same code, same day — the feat-005 finding reproducing as predicted: deployed 82 deltas / 54 distinct arrival ms (raw-socket client) and 102 / 87 (Bun client, header auth); local 5 deltas / 3 distinct. Streaming was verified deployed, never locally.

TOOLING FINDING: Bun 1.2.15's WebSocket client closes 1002 against workerd whenever it offers ANY subprotocol — with or without the secret, echoed or not; it opens fine against a Bun server. Not assumed to be Bun: a client built on a raw TCP socket writing the byte-identical browser handshake gets a conforming 101 with `Sec-WebSocket-Protocol: agent-stream` and streams normally. Fault located in Bun's client, not workerd and not our code. scripts/raw-ws.ts was kept as the only headless witness for the browser's auth path. The mechanism inside Bun was not investigated and is not claimed.

Feature spend: 4 270 tokens over 6 turns / 12 provider requests, summed from stored `done` events rather than estimated. No dollar figure — the coding plan publishes no rates.

NOT ESTABLISHED: hibernation (untested — no eviction, no wake); resume (a client reconnecting mid-turn rejoins live and misses the gap — the cursor and replay query work, the protocol using them does not exist yet); latency (n=3 deployed turns, one client location, glm-4.7 — feat-019 owns it); behaviour under load or with many sockets (two sockets, one thread).
