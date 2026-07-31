# Demo recording script

Everything needed to record the demo, in the order it should be recorded.
**This file is the script, not the recording.** The recording is done by a
person, live, because the interesting shot — close the tab mid-answer, reopen
it, watch the answer finish — has to be driven by a hand on the keyboard to be
worth watching.

**Every duration attached to a command** was observed on the deployed Worker
(`e6bad153-bb9b-4884-9867-82e12b96ac76`) while this script was written, or is
cited to the measurement it comes from. Nothing about the system is estimated.

**The `(~n s)` on each shot heading is a budget for the recording, not a
measurement** — it is how long that shot should take with a person narrating it.
The one thing neither this script nor this system controls is how long the model
takes to write 700 words, so shot 3's length is given as a range with the run it
comes from.

**Target length: about 3 minutes.** Shot 3 is the demo; everything else is
there so shot 3 means something.

---

## Before you hit record

### Prerequisites

| | |
|---|---|
| `bun` | on `PATH` — `bun --version` |
| `.dev.vars` | present, holding `AGENT_SHARED_SECRET` and `ZAI_API_KEY` |
| network | shot 3 spends z.ai tokens; shots 1, 2 and 4 spend none |
| browser | any; the page is one file with no build step |

### Preflight — run this before recording, not on camera

```sh
./init.sh
curl -s https://serverless-agent-runtime.saarthak-yadav.workers.dev/health
```

`./init.sh` must exit 0 — typecheck, lint, 442 tests, the tracker, the decisions
index and the README-figures check, in **1.7 s** wall clock.

`/health` must return `"ok": true` and a `version`. **If the version is not
`e6bad153-bb9b-4884-9867-82e12b96ac76`, the numbers quoted on camera were taken
against different code** — either redeploy that version or say the version you
are on out loud.

### Screen setup

- Terminal at a font size that is legible at 1080p. Two columns of ~100 chars.
- One browser window, nothing else on the desktop.
- **The secret must never be visible.** The commands below read it out of
  `.dev.vars` inline, so it never appears in shell history or on screen. In the
  browser the secret field is `type="password"`, so it renders as dots — but do
  not paste it while the clipboard manager is visible, and clear the terminal
  scrollback before recording.

### Warm the thread you will use in shot 3

A cold thread pays 605 ms to construct the Durable Object (measured, n = 20,
`docs/DECISIONS.md`). It is not worth spending on camera. Pick the thread id you
will use, and touch it once beforehand:

```sh
curl -s -X POST https://serverless-agent-runtime.saarthak-yadav.workers.dev/thread/demo-live/run \
  -H 'content-type: application/json' \
  -H "x-agent-secret: $(grep '^AGENT_SHARED_SECRET=' .dev.vars | cut -d= -f2-)" \
  -d '{"code":"export default () => \"warm\""}'
```

Then open `public/client.html`, click **forget cursor** for `demo-live`, and
close the tab. Shot 3 starts from a clean cursor on a warm object.

---

## Shot 1 — what it is, in one screen (~20 s)

**On screen:** `docs/architecture.svg`, full width.

**Say:** a coding agent whose loop, conversation and filesystem all live in one
Durable Object. No VM, no container, nothing always-on. It writes TypeScript
instead of bash, and that TypeScript runs in a V8 isolate created for that one
call.

Nothing runs in this shot. Do not read the diagram aloud — point at the three
things the rest of the recording proves: the Durable Object, the SQLite/R2 split,
and the isolate.

---

## Shot 2 — a fresh isolate, per call (~25 s)

**Command** — one `run_js` call with no model in the loop, so it is fast and
costs nothing:

```sh
curl -s -X POST https://serverless-agent-runtime.saarthak-yadav.workers.dev/thread/demo-isolate/run \
  -H 'content-type: application/json' \
  -H "x-agent-secret: $(grep '^AGENT_SHARED_SECRET=' .dev.vars | cut -d= -f2-)" \
  -d '{"code":"export default async (input, ctx) => { await ctx.fs.write(\"/hello.txt\", \"from a fresh isolate\"); return { bytes: (await ctx.fs.read(\"/hello.txt\")).length }; }"}'
```

**Run it three times.** Same command, same thread, up-arrow twice.

**Observed:** first call `elapsedMs: 602`, 1.69 s wall — that call also
constructs the Durable Object. Second and third: `elapsedMs` **25** and **20**,
0.20 s and 0.17 s wall. Matches the measured median of 17 ms warm / 605 ms cold.

**Point at three fields, in this order:**

| field | reads | why it matters |
|---|---|---|
| `"callsInThisIsolate": 1` | `1` on **every** call | the isolate is new each time — a reused one would say 2 |
| `"envKeys": ["host"]` | exactly one key | no `ZAI_API_KEY`, no `R2`, no `LOADER` in sandbox scope |
| `"elapsedMs"` | 602 → 25 → 20 | what "cold" costs, and that you pay it once |

**Say:** the code is real, it runs in a real isolate, it reached the filesystem
through a capability stub, and the only thing in its environment is a loopback
handle back to the Durable Object.

---

## Shot 3 — close the tab mid-answer, reopen, nothing is lost (60–120 s)

**This is the demo.** Everything else is context for it.

### 3a. Open and connect (~15 s)

```sh
open public/client.html
```

Fill in:

| field | value |
|---|---|
| worker | `wss://serverless-agent-runtime.saarthak-yadav.workers.dev` |
| thread | `demo-live` |
| secret | paste `AGENT_SHARED_SECRET` (renders as dots) |
| model | `glm-5-turbo` |

Click **connect**. Status goes green. The `instance` line fills in with an id, a
`boots` count and `sockets 1`.

> **Model choice is a recording-length decision, and it is worth stating.**
> `glm-5-turbo` has the lowest measured median turn latency of the three tiers
> (feat-019: 4 497 ms per task turn, against 11 091 ms and 19 343 ms). The
> feat-008 run that this shot reproduces used `glm-4.7` and took about 80 s end
> to end. Any of the three works; the slower ones make a longer recording, not a
> different result.

### 3b. Send the long prompt

The prompt box is already filled with the feat-008 prompt: echo a marker, then
700+ words on how sequence numbers make a stream resumable. **Do not shorten
it.** A short answer arrives in one burst and there is nothing left to cut in
half.

Click **send**. Watch:

1. `start`, then a `tool_call` / `tool_result` pair for `echo` — the agent loop
   really is calling a tool.
2. Text deltas appending one at a time, never rewritten. The blinking cursor is
   on a timer and is not pretending to be tokens.

**How long to wait is the model's business, not the system's.** In the recorded
feat-008 run (`glm-4.7`) the `echo` tool call landed at **+3.0 s** and the first
text delta at **+43.4 s**, with the whole turn about 80 s. `glm-5-turbo`'s
median task turn is 4 497 ms against `glm-4.7`'s 19 343 ms, so expect
proportionally sooner — but do not script a number for it. Wait for text, then
count lines.

### 3c. Close the tab (~5 s) — the shot

**First, read the instance id off the screen and keep it.** The frame log's
`attached` line carries `instance=<uuid> boots=<n>`, and the `instance` field
above it shows the same. You are going to compare both halves of that against
what appears after the reopen; that comparison is the shot's evidence and it is
yours to make, not the page's (see the note in 3d).

Once **five or six lines of the answer have rendered**, and while the cursor is
still blinking: **⌘W. Close the whole tab.**

Not the disconnect button. Closing the tab is the thing the demo is about, and
it drops the TCP connection with no WebSocket close frame — what an abruptly
killed tab actually produces.

**Count three seconds out loud with nothing attached.** The turn is still
running on the server, with no client.

### 3d. Reopen, and watch it catch up

```sh
open public/client.html
```

Re-enter the secret — it is deliberately not stored, and re-typing it on camera
is the point (see `public/client.html`'s header comment). Same thread,
`demo-live`. Click **connect**.

**What happens, in the order it appears:**

1. The **cursor** line reads `lastSeq N, M chars restored` — the page restores
   the text it had already rendered, from `localStorage`.
2. The frame log shows `--- sent {"type":"resume","lastSeq":N}`.
3. The `resumed` frame reports `replaying: K` — the events that arrived while
   nothing was attached.
4. The answer **fills in the gap and then keeps streaming live**, to the end.

**Point at the new `attached` line and compare it with the id you kept in 3c:**
same `instance=<uuid>`, same `boots=<n>`. `boots` is the load-bearing one — it
is a durable row the Durable Object increments **only in its constructor**, so
an unchanged `boots` means no object was constructed while the tab was gone.
The id lives only in instance memory, so a successor cannot fake it. Neither is
derived from the other.

> ⚠️ **Do not narrate the page's own "SAME instance as before" sentence.** It is
> printed on the `resumed` frame and compares that frame against the `attached`
> frame of the *same* connection, which arrived milliseconds earlier — so it
> reads `SAME` on every connection whether or not anything was evicted in
> between. It is not the cross-disconnect signal. The `instance` / `boots` pair
> you read yourself is. (Known defect in `public/client.html`, recorded in
> `docs/DECISIONS.md`; feat-021 did not change a shipped feature's page to fix
> it.)

**Say this out loud, because it is the honest half of the shot:** while a turn
is streaming, the turn's own awaited promise pins the Durable Object in memory.
So this shot demonstrates **resume across a dropped connection**. It does *not*
demonstrate hibernation, and calling it that would be a false claim.

### 3e. The check that makes it more than a nice animation (~10 s)

When the turn finishes, the summary line reports whether the text the client
reassembled is byte-identical to what the server stored.

**Look for `identical=true`.** The reassembly is a naive concatenation in
arrival order, deliberately *not* deduplicated by `seq` — deduplicating in the
checker would hide the exact defect the check exists to find.

The scripted version of this same check, with the gapless-sequence proof in
full, is `docs/evidence/feat-008.md`: 798 events across two connections, no
duplicated seq, no missing seq, 7 884 characters byte-identical to the stored
row.

---

## Shot 4 — the state outlived the object (~25 s)

Still on `demo-live`, with the turn finished:

1. Click **disconnect**.
2. Wait **15 seconds**. Say why: an idle Durable Object with an open
   hibernatable socket was measured evicted between 9 s and 10 s of silence —
   0/12 evictions at ≤9 s, 6/6 at ≥10 s (feat-008, one account, one deployment,
   twice; Cloudflare promises no such number).
3. Click **connect**.

**What to point at:** the new `attached` line shows a **different**
`instance=<uuid>` with `boots` **one higher** than the value you read in 3c —
and the full answer is still there, restored from the Durable Object's SQLite.

Again, read those two fields yourself; the page's SAME/DIFFERENT sentence is the
within-connection comparison described in 3d and will still say `SAME` here.
If `boots` has *not* risen, the object was still resident — say so and wait
longer, rather than describing what you wanted to happen.

**The precise claim, said out loud:** the object that served the first half of
this thread no longer exists, and the conversation does. What this shot shows is
**durability across a new instance**. Eviction *while a socket stays open* is a
stronger and separate demonstration; it is script-driven, and it is in
`docs/evidence/feat-008.md` under arm B.

---

## Shot 5 — the sandbox, attacked (~15 s)

```sh
bun scripts/feat020-attack.ts https://serverless-agent-runtime.saarthak-yadav.workers.dev demo-attack
```

**Observed: 8.1 s wall clock, zero model tokens.** Nine attacks plus two
controls, against the deployed Worker.

Let it scroll. Land on the last screen:

```
ALL 12 CHECKS PASSED — every attack failed.
```

**Point at attack 6** — `env.host.capabilities(victim)` is called *with* another
tenant's id and returns the caller's own filesystem, because
`SandboxHost.capabilities()` declares no parameter and reads the tenant out of
`props` bound when the Durable Object created the binding. There is no argument
for the model to supply.

**Say exactly this, and not more:** no credential was reachable by these nine
attacks, run against this deployment. That is not "the sandbox is secure". The
suite was proven able to fail first — a fake canary was put in the isolate's
`env` in a scratch build and the same script caught it and named it three ways.

---

## Shot 6 — the result (~25 s)

**On screen:** the results table in `README.md`.

**Say, in this order:**

1. The question was whether a curated nine-tool surface beats an open-ended
   `run_js`-only one, and whether the gap widens on weaker models.
2. Over 540 runs — 15 tasks, 2 arms, 3 models, k = 6 — **no difference was
   measurable at this n.** Every gap is inside a 4-task noise band; sign tests
   p = 0.73, 1.00, 1.00.
3. **The open-ended arm did the same work for 2.5–2.6× fewer tokens**, on every
   tier, and was slightly faster. That is the one difference outside the noise,
   and it is the interesting half of the result.
4. A tie is not a proof of equivalence, and the limits section says so.

End there. Do not add a conclusion the measurement does not support.

---

## If something goes wrong

| symptom | cause | what to do |
|---|---|---|
| every text delta arrives at once | you pointed the client at `wrangler dev` | use the deployed `wss://` url — local workerd coalesces the provider's SSE into ~16 KB blocks (measured, twice) |
| `missing or bad x-agent-secret` | `.dev.vars` unreadable, or the secret was rotated | re-read `.dev.vars`; the deployed secret is a Worker secret |
| first `run` call takes ~1.7 s | cold thread, constructing the Durable Object | expected; that is the 605 ms figure plus network. Warm it before recording |
| the turn outruns the recording | `glm-4.7` is the slowest tier here | switch the model dropdown to `glm-5-turbo` |
| the reopened tab shows nothing restored | `localStorage` blocked, or **forget cursor** was clicked | the page prints `--- localStorage is unavailable`; use a normal (non-private) window |
| `/health` reports a different version | someone deployed since | do not quote the numbers as belonging to this build; say the version you are on |

---

## What the recording must not claim

Four sentences that are wrong, and the ones to use instead:

| do not say | say |
|---|---|
| "it survived hibernation" (shot 3) | "it resumed across a dropped connection; nothing was evicted, and the page says so" |
| "the sandbox is secure" (shot 5) | "no credential was reachable by these nine attacks against this deployment" |
| "the two arms are equivalent" (shot 6) | "no difference was measurable at this n, inside a 4-task noise band" |
| "isolates start in 17 ms" as a platform fact | "17 ms median on a warm object, one account, one region, one client location" |
