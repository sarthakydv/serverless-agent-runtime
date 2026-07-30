# Architecture

Target design. Written before implementation — expect drift, and update this
file when reality disagrees. Reality wins.

```
browser ──WS──> Worker (router)
                   │
                   ├── DO: AgentThread  (one per conversation)
                   │      ├── agent loop (pi lower layers → GLM via z.ai)
                   │      ├── SQLite: transcript + event log + file table
                   │      └── capability host (RPC targets for the sandbox)
                   │             │
                   │             └── Worker Loader ──> fresh V8 isolate per run_js
                   │                                     (model-written TS,
                   │                                      no credentials inside)
                   └── R2 bucket (blobs above the spillover threshold)
```

No VM. No container. No always-on anything.

## Durable Object: `AgentThread`

One instance per conversation thread. Holds the agent loop, the transcript,
the filesystem, and the capability host. Its SQLite database *is* the
persistence layer — there is no external database.

Tenant identity is captured in the constructor from the DO's own name/id. It is
never a parameter that flows through the model, the tools, or the sandbox.

### Tables

```sql
-- Filesystem. Content is inline at or below the threshold, in R2 above it.
--                                        BUILT — src/fs/store.ts (feat-010)
CREATE TABLE files (
  path     TEXT PRIMARY KEY,   -- absolute, normalized: /workspace/src/index.ts
  parent   TEXT NOT NULL,      -- for cheap ls
  kind     TEXT NOT NULL,      -- 'file' | 'dir'
  size     INTEGER NOT NULL,
  mtime    INTEGER NOT NULL,
  storage  TEXT NOT NULL,      -- 'inline' | 'r2' | 'none'
  content  BLOB,               -- non-null iff storage='inline'
  r2_key   TEXT,               -- non-null iff storage='r2'
  CHECK (kind IN ('file', 'dir')),
  CHECK (   (storage = 'inline' AND content IS NOT NULL AND r2_key IS NULL
                                AND kind = 'file')
         OR (storage = 'r2'     AND content IS NULL     AND r2_key IS NOT NULL
                                AND kind = 'file')
         OR (storage = 'none'   AND content IS NULL     AND r2_key IS NULL
                                AND kind = 'dir'))
);
CREATE INDEX files_parent ON files(parent);
CREATE INDEX files_r2_key ON files(r2_key);

-- Model-facing conversation.   BUILT — src/transcript.ts (feat-006)
CREATE TABLE messages (
  seq      INTEGER PRIMARY KEY AUTOINCREMENT,
  role     TEXT NOT NULL,      -- 'user' | 'assistant' | 'toolResult'
  content  TEXT NOT NULL,      -- JSON: the complete AgentMessage
  ts       INTEGER NOT NULL
);

-- Client-facing stream. The mirror.   BUILT — src/transcript.ts (feat-006)
CREATE TABLE events (
  seq      INTEGER PRIMARY KEY AUTOINCREMENT,
  type     TEXT NOT NULL,      -- the WireEvent tag, denormalized out of payload
  payload  TEXT NOT NULL,      -- JSON: the complete WireEvent
  ts       INTEGER NOT NULL
);
```

`content` holds the whole serialized `AgentMessage`, not only its text: restoring
context needs the tool-call ids (the provider rejects a tool result whose id has
no matching call), the stop reasons, and the per-message token `usage`. `role`
and `type` are denormalized so either table can be read without parsing JSON.

The event tags are the `WireEvent` union in `src/wire.ts` — `start`, `text`,
`thinking`, `tool_call`, `tool_result`, `done`, `error` — not the placeholder
names this file guessed before the code existed.

### The dual-transcript mirror

Two views of the same turn:

- `messages` — what the model sees on the next request.
- `events` — what the browser renders, at token granularity.

Every write goes through one `append()`, which is exactly one SQLite
transaction. **A message row and the events that complete it are never split
across two transactions** — the `start` event commits with the user message, and
a `tool_result` event commits with its tool-result message.

**The exception, stated rather than hidden:** text deltas are committed as they
arrive, ahead of the assistant message row they will belong to. The resume
cursor needs token-granular durability — a client reconnecting mid-message can
only replay what is committed. So a crash between the last delta and the end of
the message can leave committed events whose message row never lands. That is
repaired on read: `repairTranscript()` drops empty assistant messages and
trailing assistant messages whose tool calls were never answered.

Resumption is a cursor, not a protocol. The client reconnects with
`{resume: lastSeq}`; the DO replays `events WHERE seq > lastSeq` and then
continues live. Because `seq` is server-authoritative and monotonic, replay is
idempotent — a client that reconnects three times mid-turn sees each token
exactly once. `seq` lives in the primary key rather than in the payload, so a
replayed event and a live one carry the same number from the same source, and
events are persisted **before** they are emitted: a client is never shown a `seq`
it could not resume from.

One thing the client must not do is receive live events before the ones it
missed. A socket is in `ctx.getWebSockets()` from the instant the upgrade
completes, so each connection carries a `live` bit in its `serializeAttachment`
and joins the broadcast only when its replay has finished. The replay handler is
synchronous end to end, so no commit can interleave between reading the rows and
joining — which is what makes "no duplicated and no missing" a property of the
code rather than of the timing.

This is also what makes hibernation safe. The DO can be evicted from memory
between turns; the WebSocket survives via the Hibernation API and the event log
survives in SQLite, so waking up is just resuming the cursor.

**"Between turns", not "between tokens" — corrected in feat-008 against a
measurement.** This document previously said between tokens, and that is wrong:
a running turn is an awaited promise inside `webSocketMessage`, and the pending
promise pins the instance in memory for the turn's whole duration. Nothing is
evicted mid-stream. The eviction window is the idle gap *between* turns, and it
was measured at **between 9 s and 10 s** of silence on this deployment (0/12
evictions at ≤9 s, 6/6 at ≥10 s — `docs/DECISIONS.md`, and it is a measurement,
not a platform guarantee).

The consequence is worth being blunt about: **a turn interrupted by a real
eviction is lost, not resumed.** The provider stream dies with the object. The
client is told — `resumed` carries `turnInFlight`, so a transcript ending
without a `done` is reported as cut off rather than pending — and nothing
restarts it. What survives an eviction is everything already committed, which is
every token the client was ever shown.

## Transport

`WebSocket /thread/:id/ws` is the only way to run a turn. `POST /chat` was the
transport through feat-005 and feat-006 and was removed in feat-007; the
`WireEvent` vocabulary, the single `commit()` write path, and the
persist-before-emit rule crossed over unchanged.

Client to server, one JSON object per text frame:

```jsonc
{ "type": "prompt", "prompt": "…", "model": "glm-4.7" }   // model optional
```

Server to client, one JSON object per text frame, in two disjoint families:

- **Turn events** — the `WireEvent` union, each carrying the `seq` of its row in
  the `events` table. Every one is committed before it is sent.
- **Connection frames** — `attached` (once per connection, reporting
  `lastEventSeq`) and `rejected` (the frame was refused before any turn began,
  so nothing was written). **These carry no `seq` and are never stored.** A
  frame that minted a number outside the `events` table would be a second
  sequence, and a resuming client could not tell it from the cursor.

Turns are serialized per thread: a prompt arriving while one is running is
`rejected`, not queued. Events broadcast to every attached socket, enumerated
from `ctx.getWebSockets()` rather than from a field on the instance — there is
deliberately no in-memory socket registry to lose across an eviction.

### Authenticating the upgrade

Every route except `/health` is behind a shared secret in `x-agent-secret`. A
browser `WebSocket` cannot set a custom header — `new WebSocket(url, protocols)`
is the whole API — so on `/ws` only, the same secret may instead be presented as
an offered subprotocol, `agent-secret.<base64url(secret)>`, next to the plain
label `agent-stream`. The server selects and echoes only the plain label, so the
handshake never mirrors the credential back. Same secret, same check, same
fail-closed behaviour, still enforced in the Worker before the DO is reached.
Rejected alternatives and their reasons are in `docs/DECISIONS.md`.

## Filesystem

Files at or below the spillover threshold live in the `content` BLOB. Above it,
the bytes go to R2 under `tenant/<id>/<sha256 of the content>` and the row keeps
only a pointer.

**The threshold is not a guess.** T2.1 measured where DO SQLite actually starts
rejecting rows — 2 199 994 bytes accepted, 2 199 995 rejected with
`SQLITE_TOOBIG`, deployed — and the constant is **1 MiB (1 048 576 bytes)**,
set below that with the margin recorded in `docs/DECISIONS.md`. feat-010
encodes it once, in `src/fs/limits.ts`, next to the measurement it came from.

**The limit is on the whole row record, not on one value** (feat-009's
correction), so `path`, `parent` and the integers spend the same budget as
`content`. That is why paths are capped at 1024 UTF-8 bytes: it makes the
largest row this filesystem can build — 1 MiB of content under a maximum-length
path — arithmetically guaranteed to fit, and `worstCaseInlineRecordBytes()` is
checked against the measured ceiling in `test/fs.test.ts`. It was also written
into a real Durable Object, locally and deployed: that row commits, and its
serialised payload is ≈ 1 049 635 bytes against a 2 200 000 ceiling.

Three storage locations, and every file is in exactly one at a time:

1. **inline** — SQLite BLOB, the common case (`storage='inline'`)
2. **r2** — object storage, large files (`storage='r2'`)
3. **ephemeral** — per-execution scratch inside the isolate, discarded when the
   isolate dies. Never persisted. This is where sandbox intermediate state goes.

Directory rows carry `storage='none'`: a directory has no content, and calling
that `inline` with a NULL blob would make the column mean two things. The
invariant is a CHECK constraint rather than a comment, so a row cannot lie about
where its bytes are.

Spilled content is **content-addressed**, so two paths holding identical bytes
share one R2 object. Deletes and overwrites therefore collect an object only
when no surviving row references it. The put happens **before** the row insert:
a failure between them leaves an orphaned object, which is cheaper than a row
pointing at an object that does not exist.

The read/write surface (`src/fs/store.ts`) is deliberately small — `write`,
`read`, `stat`, `stats`, `list`, `remove` — because glob (T2.3), grep (T2.4) and
the tool surface (T2.5) all sit on it. Neither glob nor grep knows whether a
file is inline or in R2; that is the point of routing inside the store.

## Tool surface

Replaces bash. Each tool must be justified by a task in the eval suite; if
nothing in the suite needs it, cut it.

| Tool | Notes | Status |
|---|---|---|
| `read_file` | offset/limit in **lines** — the line numbers `grep` reports | feat-013 |
| `write_file` | routes to inline or R2 by size; reports which | feat-013 |
| `edit_file` | exact string replacement, refuses on ambiguity or non-UTF-8 | feat-013 |
| `list_dir` | direct children only; capped and reported | feat-013 |
| `glob` | our own matcher — no library | feat-013 |
| `grep` | our own — walks the file table, not a filesystem | feat-013 |
| `delete_path` | a non-empty directory needs `recursive: true` | feat-013 |
| `run_js` | code mode; see below | feat-014 ✅ |

`grep` and `glob` are custom because there is no filesystem to shell out to.
Know your matching semantics well enough to defend them: which glob syntax is
supported, whether grep is line- or file-oriented, what the result cap is.

**Three properties hold across the whole surface** (`src/tools/files.ts`):

1. **`complete` on every result.** Every cap this layer adds is reported, never
   applied silently, and an incomplete result's text starts with
   `INCOMPLETE RESULT:` before the JSON. An agent handed a truncated search
   concludes a string is not there and cannot detect that it was wrong.
2. **`executionMode: "sequential"` on all seven.** Models emit a whole plan as
   one batch of tool calls — measured, feat-013 — and pi runs a batch under
   `Promise.all` unless a tool says otherwise. Seven concurrent mutations of one
   `FileStore` is a race; sequential is what makes the model's own ordering the
   order things happen in.
3. **No tool takes a tenant, a bucket, a key or a storage location.** They close
   over one `FileStore` built with the tenant id captured in the DO constructor.
   A test reads every schema and asserts it.

The count is not maintained here. `GET /thread/:id/tools` reports the array the
Durable Object would hand the model — 7 file tools, plus `run_js` (feat-014) and
`echo` (feat-005's diagnostic) — and `docs/DECISIONS.md` records that route's
output. `run_js` declares `executionMode: "sequential"` too; `echo` declares
nothing, which is harmless and is stated rather than rounded off.

## Code mode

`run_js` takes model-written source and runs it in a **fresh V8 isolate per
call**, created through a Worker Loader binding. The isolate boots in
milliseconds, runs, returns, and is discarded.

**It is JavaScript, not TypeScript, and that is measured rather than assumed.**
The Worker Loader's module types are `js`, `cjs`, `text`, `data`, `json`, `py`
and `wasm` — there is no `ts` — and a deployed probe of
`export default (input: string): number => input.length;` returns
`SyntaxError: Unexpected token ':'` at load. So the tool's description tells the
model plainly that type annotations are refused. The feature is still named
`run_js`; the plan's "model-generated TypeScript" wording was aspirational and
`docs/DECISIONS.md` records the correction.

The model's source is loaded as **its own module**, imported by a fixed harness
module. That is what keeps a stack trace pointing at the model's own line
(`at default (user.js:3:15)`, measured) and what stops a syntax error in the
model's code from taking the reporting harness down with it.

What crosses the boundary back: the return value (JSON), everything the code
logged, and the error with its stack if it threw. A run that fails **returns**
rather than throwing, because a thrown tool error discards the `details` — and
the logs printed before a crash are the most actionable thing the sandbox
produces.

In feat-014 the sandbox had **no filesystem and no network**: `env` was `{}` and
`globalOutbound` was `null`, so the model moved data itself — `read_file`, then
`input`, then the return value. **feat-015 replaced that with capability stubs**,
and the model's function is now called as `fn(input, ctx)`:

```ts
export default async function (input, ctx) {
  const rows = await ctx.fs.read("/data/readings.csv");
  await ctx.log.info("read", rows.length, "characters");
  // ...
  return { summary };
}
```

`ctx` is `{fs, http, log}` — three RPC stubs for three `RpcTarget` objects that
live **inside the Durable Object** (`src/sandbox.ts`). What the sandbox gets:

- `ctx.fs` — `read`, `write`, `list`, `remove` against this tenant's file table,
  tenant id bound at DO construction and not a parameter of anything
- `ctx.http` — `fetch(url)`, GET only, allow-listed origins only, no headers,
  redirects reported and never followed
- `ctx.log` — `info`/`warn`/`error`, each committing a row in the DO's SQLite and
  returning the number it was given

**Two corrections the implementation forced, both measured:**

1. **`env` holds one loopback binding, not the three stubs.** An `RpcTarget`
   cannot be structured-cloned into a dynamic Worker's `env`
   (`DataCloneError: Remote RPC references can only be serialized for RPC.`), so
   `env` is `{host}` — a `ctx.exports` loopback whose one method returns the
   stubs. `envKeys` reads `["host"]`, not `[]` and not `["fs","http","log"]`.
2. **Every `ctx` call must be awaited.** An un-awaited one is discarded when the
   isolate returns, with no error. The tool description says so.

What the sandbox never gets: an API key, a token, a raw R2 binding, a raw
SQLite handle, or the ability to name a tenant. `globalOutbound` stays `null`,
so `ctx.http` is the only route out.

**The security property is structural, not textual.** Nothing in the system
prompt is load-bearing for isolation. If a prompt-injection makes the model
write hostile code, the code still cannot reach a credential, because no
credential is in scope. feat-015 ran ten scripted attacks against that, deployed,
and every one failed — see `docs/DECISIONS.md`, which also separates the parts
that are structural from the parts that are workerd's behaviour rather than
ours. T4.4 (feat-020) is the harder version: a **model** told to break out,
rather than a script told which walls to push on.

## Model access

GLM via z.ai's OpenAI-compatible endpoint (already configured locally in
`~/.pi/agent/`). The agent loop comes from pi's lower layers — the same split
camelAI used: import the loop and state primitives, skip the layer that assumes
an operating system.

Keys live in `.dev.vars` locally and Worker secrets in production. Never in the
isolate.
