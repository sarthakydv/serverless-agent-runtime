# feat-013 — File tool surface

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE, deployed (version 9aae53e6-210c-4659-b01a-2e41d880b895).

THE COUNT, read out of the running Worker rather than written down: GET
/thread/:id/tools reports 8 total = 7 file tools + 1 other (echo). read_file,
write_file, edit_file, list_dir, glob, grep, delete_path; echo is feat-005's
diagnostic, kept because /history still reports echoCalls and deleting earlier
evidence to round a count to eight is the failure this project is written
against. run_js (feat-014) will make it 9.

ACCEPTANCE - "create three files, then find which one mentions X": 4 runs on
fresh threads, 10/10 checks each, the last on the shipped version. Ground truth
is NOT the model's answer: it is read out of the write_file arguments the DO
actually executed and persisted, so grep's result is compared against what was
really written. Last run: 3 write_file calls (228/230/354 bytes, all inline),
grep {"pattern":"quartzite","from":"/notes"} -> one match at
/notes/lichen.md:1:318 with complete:true, candidates:3, filesSearched:3, and
done.text "/notes/lichen.md". Corroborated through /files (exactly three rows)
and /events?since=0 (4 stored tool calls, matching the socket).

MEASURED, and it changed the code: glm-4.7 emitted all seven tool calls in ONE
assistant message, and pi runs a batch under Promise.all unless a tool declares
itself sequential - so the first deployed run executed seven concurrent
operations against one FileStore and the results came back in an unrelated
order. All seven tools now declare executionMode: "sequential"; the identical
prompt on the fixed version shows each call followed by its own result, in the
model's order, with the read at step 3 correctly seeing pre-edit content.

MEASURED: a real model acts on complete:false. Given a capped grep
(limit 5, stoppedBy match-limit at /data/log.txt) and asked whether it could
know the total, glm-4.7 answered "No, because the grep result shows complete:
false and stoppedBy indicates it stopped at the 5-match limit."

Unit tests: 54 pass / 0 fail / 356 expect() in test/tools.test.ts; whole suite
230 / 0 / 1012 across 10 files, up from 176 / 0 / 655. bun run typecheck clean.
Five of the 54 are about the surface itself, including one asserting that no
tool schema contains a parameter named for a tenant, bucket, key or storage
location.

Turn latency, four acceptance runs: 21875 ms (cold), 10607, 10632, 9606. Not a
benchmark - provider-dominated, no repetition; T4.3 owes the real number. Cost
across six deployed turns: ~5500 input / ~1400 output / ~33600 cache-read
tokens.
