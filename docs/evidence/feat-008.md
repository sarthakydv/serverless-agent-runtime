# feat-008 — Hibernation and resumable streams

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — resume across a dropped connection passes byte-for-byte, AND the Durable Object provably hibernates. Those are two different claims and they are reported as two. `bun run typecheck` clean; `bun test` 40 pass / 0 fail (was 37). Deployed version a410f505-15ab-4444-9f09-4e05e6dd4d6b, glm-4.7.

THE HONESTY PROBLEM, ADDRESSED FIRST. Closing a tab is not the same event as the DO being evicted: while a turn is streaming, the awaited promise inside webSocketMessage pins the instance for the whole turn, so a client that reconnects mid-stream is reconnecting to an object that never went anywhere. Demonstrating that and calling it hibernation would be false. So the evidence for which is which comes out of the RUNTIME, not from an assertion — every frame carries `instance`:
  id      crypto.randomUUID() held only in instance memory -> unchanged means NOTHING WAS EVICTED
  boots   a meta row incremented ONLY in the DO constructor -> rises means the class was instantiated again
  ageMs   Date.now() - constructedAt -> small on an old thread means the object is new
  sockets ctx.getWebSockets().length -> >=1 on a new instance means the CONNECTION outlived the INSTANCE
`boots` is durable so a successor can report it; `id` is not, so a successor cannot fake it. Neither is derived from the other. Reading any of it over HTTP is self-defeating (the request constructs the object it asks about), so every eviction number below comes from a frame on a socket that was ALREADY OPEN.

ARM A — THE SPEC'S ACCEPTANCE CHECK (bun scripts/resume-demo.ts <deployed> feat008-armA --arm a --cut-after 20). Connection A prompts, and after 20 text deltas the TCP connection is dropped WITH NO WEBSOCKET CLOSE FRAME — what an abruptly killed tab produces, not a negotiated close. 3s pass with nobody attached. Connection B opens and sends {"type":"resume","lastSeq":23}.

  A instance        id=1311a7e6-f248-45ce-829e-d94162509523 boots=1 ageMs=303 sockets=1
  A +3002ms   seq   2  tool_call echo {"text":"hibernation-anchor-20260730162929"}
  A +43414ms  seq   4  text      "The e"
  >>> KILLING THE SOCKET after 20 deltas, at seq 23. No close frame.
  A cut at seq 23 having rendered 135 chars from 20 deltas
  ... waiting 3s with nobody attached ...
  B attached        lastEventSeq=92        <- the turn advanced 69 events with NO client attached
  B instance        id=1311a7e6-f248-45ce-829e-d94162509523 boots=1 ageMs=47625 sockets=1
  B resumed         from=23 replaying=71 turnInFlight=true
  B +35231ms  seq 798  done  stopReason=stop echoCalls=1 textLen=7884

  connection A       seq 1..23 (23 events, 20 text)
  connection B       seq 24..798 (775 events, 774 text)  of which replayed 71
  delivered seqs     798 total, strictly increasing: true
  DUPLICATED seqs    none
  MISSING seqs       none (expected 1..798)
  client reassembled 7884 chars (A 135 + B 7749)
  stored messages    7884 chars across 4 rows written this turn
  BYTE-FOR-BYTE      client === stored messages row: true
  done.text          7884 chars; === last assistant row: true
  server-side events 798 rows since seq 0, gapless: true
  stored deltas      7884 chars; === client reassembled: true
  usage              {"input":776,"output":1471,"totalTokens":2247,"requests":2}

The reassembly is a NAIVE CONCATENATION IN ARRIVAL ORDER, deliberately not deduplicated by seq — deduplicating in the checker would hide the exact defect the check exists to find. Corroborated server-side out of the DO's own tables the way feat-007 did: 798 gapless event rows, stored deltas byte-identical to both the client's text and the messages row.

  EVICTION  A 1311a7e6-f248-45ce-829e-d94162509523
            B 1311a7e6-f248-45ce-829e-d94162509523
            SAME INSTANCE — NOTHING WAS EVICTED. boots stayed 1.
THIS ARM DEMONSTRATES RESUME ACROSS A DROPPED CONNECTION AND MAKES NO HIBERNATION CLAIM. The harness prints that conclusion itself rather than leaving it to be inferred.

ARM B — EVICTION, ON A SOCKET THAT NEVER RECONNECTS (--arm b --waits 10,20,40,80,160,320):
  C attached        lastEventSeq=798
  C instance        id=24dd046a-9d52-47b2-9eec-b92e3d70bff4 boots=2 ageMs=193 sockets=1
  idle(s)  instance id                            boots  ageMs  sockets  verdict
       10  0d2834a3-61f4-4be1-83e4-80720ae978c7      3      0        1  WOKEN — new instance
  EVICTION OBSERVED after 10s idle on an open socket.
    before  id=24dd046a-… boots=2 ageMs=193 sockets=1
    after   id=0d2834a3-… boots=3 ageMs=0   sockets=1
  running a turn on the woken instance, SAME SOCKET:
    answer      "The exact text echoed earlier in this thread was hibernation-anchor-20260730162929."
    echoCalls   1        contains anchor  true
    usage       {"input":1894,"output":22,"totalTokens":1916,"requests":1}

This is the strong form of the hibernation claim: THE SAME TCP CONNECTION, opened before the eviction and still open after it. A new object (boots 2->3, ageMs 0) received a frame on a socket its predecessor accepted, and sockets=1 says the runtime handed it that connection rather than anything reconnecting. The turn afterwards shows the wake is usable, not merely observable: the woken instance had no conversation in memory and recovered `hibernation-anchor-20260730162929` — a string that exists only in rows written before the eviction — plus echoCalls:1 from a meta row.

ARM C — THE TWO HALVES IN THE ORDER THAT TESTS THE CLAIM (--arm c --idle 25). Evict FIRST, then resume:
  going quiet for 25s — no socket, no HTTP, nothing touching this thread
  D attached        lastEventSeq=812
  D instance        id=34b62306-47fa-4789-8f1a-9b9be03eaf2d boots=5 ageMs=0 sockets=1
  D resumed         from=0 replaying=812 turnInFlight=false
  replayed events    812 of 812 promised
  seq 1..812, contiguous with no repeats: true
  replayed text      7967 chars
  stored messages    7967 chars across 6 rows
  BYTE-FOR-BYTE      replay === stored assistant messages: true
An instance that was 0 ms old replayed 812 events it had never produced, byte-identical to the stored transcript. Its memory was new, so every byte came out of the events table. That is what makes "the stream is the table, not the connection" demonstrated rather than described.

MEASUREMENT — HOW LONG AN IDLE DO WITH AN OPEN HIBERNATABLE WEBSOCKET STAYS RESIDENT (bun scripts/eviction-probe.ts, zero model tokens — it never prompts). One socket, opened once, silent between probes; each probe is a resume at the tip that replays nothing and exists only to elicit the instance identity:
  idle(s)  evicted        idle(s)  evicted
        1      0/3              6      0/3
        2      0/3              7      0/3
        5      0/3              8      0/3
       10      3/3              9      0/3
       20      3/3
THE BOUNDARY IS BETWEEN 9s AND 10s, and it is sharp: 0/12 at <=9s, 6/6 at >=10s, no mixed interval. Three independent signals agree on every row: boots rose by exactly one per wake (1->7) and never otherwise; ageMs climbed monotonically while resident (1225->25062 ms, and 6179->91658 ms in the narrowing run) and read 0 on every wake; sockets read 1 on every row including the wakes. The narrowing run's instance survived 91s of WALL CLOCK on a 9s cadence, so what is measured is the GAP, not total age. NOT a platform guarantee — one account, one Worker, one client location, idle thread, no load. Quote it as "measured at 10s on this deployment, twice", never as a property of Durable Objects.

REPRODUCTION — all three arms in one process on a fresh thread (--arm both --cut-after 20 --waits 15 --idle 25, thread feat008-full):
  ARM A  A id=d874b030-… boots=1 ageMs=1347 -> B id=d874b030-… boots=1 ageMs=10747  SAME OBJECT
         cut at seq 23; B attached at lastEventSeq=80; resumed from=23 replaying=66 turnInFlight=true
         delivered 724, increasing: true | DUPLICATED none | MISSING none (expected 1..724)
         client 6935 chars (A 129 + B 6806) === stored messages row 6935 chars: TRUE
         server-side 724 rows gapless: true; stored deltas === client: true
  ARM B  C id=d874b030-… boots=1 ageMs=50442  --15s idle-->  baf17a21-… boots=2 ageMs=0 sockets=1  WOKEN
         woken-instance turn recovered hibernation-anchor-20260730163754, echoCalls=1
  ARM C  D id=3e6c04ce-… boots=3 ageMs=0; resumed from=0 replaying=738; 738/738; seq 1..738 contiguous
         replay 7020 chars === stored assistant messages 7020 chars: TRUE
  SUMMARY  arm A PASS | arm B eviction YES | arm C PASS
Arm A's NEGATIVE result reproduced too — the mid-stream disconnect evicted nothing on this run as on the first.

WHAT WAS BUILT. `{type:"resume", lastSeq}` is now a real frame (feat-007 rejected it by name). serializeAttachment holds one bit per connection, `live`, and it closes a real hole: a socket is in ctx.getWebSockets() from the instant the upgrade completes, so without it a client reconnecting mid-turn would receive LIVE events before the ones it MISSED and render them out of order and then again on replay. Sockets are attached-but-not-live until their replay finishes. It goes through serializeAttachment rather than a Map on the instance precisely because the DO can be evicted between the upgrade and the resume frame. THE REPLAY HANDLER IS SYNCHRONOUS AND THAT IS THE CORRECTNESS ARGUMENT: no await between reading eventsSince(lastSeq) and marking the socket live, so no broadcast can interleave — nothing sent twice because the socket went live during its own replay, nothing dropped in the seam. A cursor ahead of the log is REFUSED, not clamped, verified deployed:
  {"type":"resume","lastSeq":99}  -> rejected: cannot resume from seq 99: this thread's log ends at 0
  {"type":"resume","lastSeq":-1}  -> rejected: `lastSeq` must not be negative
  {"type":"resume","lastSeq":"3"} -> rejected: `lastSeq` must be an integer
  {"type":"resume"}               -> rejected: `lastSeq` must be an integer
  {"type":"replay","lastSeq":0}   -> rejected: unknown frame type "replay"; expected "prompt" or "resume"
Clamping would look to the client like a successful resume onto a stream it is not synchronised with; "3" and 7.5 both satisfy SQLite's `WHERE seq > ?` and would replay something almost right. turnInFlight stayed in instance memory as feat-007 intended — after a wake it reads false, which is the truth — and is now reported on `resumed` so a client whose transcript ends without a `done` is TOLD the turn was cut off instead of waiting for tokens that are never coming.

public/client.html resumes for real: localStorage holds the cursor and the rendered text per thread, so a closed-and-reopened tab restores the pane and replays only what it missed. THE SECRET IS DELIBERATELY NOT STORED — it is long-lived and has already been rotated once for being written somewhere readable, so reopening means typing it again.

DEPLOYS ARE STILL NOT ATOMIC: immediately after `wrangler deploy` a 12-connection probe found 8/12 upgrades served by the NEW version and 4/12 by the old (attached frames with and without `instance`); 12/12 after 45s. The acceptance runs were taken only after that came back clean.

FEATURE SPEND: 6 410 tokens over 3 turns / 5 provider requests, summed from stored `done` events. The eviction measurements cost ZERO model tokens.

NOT ESTABLISHED: no mechanism for the 10s threshold (measured, not explained, not a guarantee); A TURN INTERRUPTED BY AN EVICTION IS LOST, NOT RESUMED — the provider stream dies with the object, the client is told (turnInFlight:false with no `done`), and nothing restarts it; one socket per test, one thread, no load (fan-out under hibernation is untested); replay is unbounded below eventsSince's 10 000-row limit and a client resuming from 0 on a long thread gets the whole thread, with no pagination and no cost measured; the demo RECORDING is not done — that is human-only work and feat-021 owns it.
