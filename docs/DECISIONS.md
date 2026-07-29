# Decisions and measurements

Append-only log. Every number that ends up in the README or on a resume must
appear here first, with the command that produced it.

Format:

```
## <date> — <what was measured or decided>
**Ran:** <command / procedure>
**Got:** <raw result, error text, output>
**Concluded:** <the decision, and the margin or reasoning>
```

---

## Owed measurements

- [ ] Worker Loader availability, local and deployed (T0.2, T0.3)
- [ ] R2 round-trip, and whether the account required a card (T0.4)
- [ ] DO SQLite row-size ceiling → spillover threshold (T2.1)
- [ ] Final tool count and the justification for each (T2.5)
- [ ] Isolate cold start (T4.3)
- [ ] End-to-end turn latency (T4.3)
- [ ] Pass rates: constrained vs open-ended, per model tier (T4.3)
- [ ] Adversarial isolation test result (T4.4)

---

## 2026-07-30 — Toolchain versions pinned (feat-001)

**Ran:** `bun add -d wrangler @cloudflare/workers-types typescript`
**Got:** wrangler 4.115.0, @cloudflare/workers-types 5.20260729.1, typescript
7.0.2, bun 1.2.15, node v24.13.0 (only bun and wrangler are actually used).
**Concluded:** `compatibility_date` set to `2026-07-29` to match the types
package. Recorded because "which wrangler version did Worker Loaders work on?"
is a question this project has to be able to answer.

## 2026-07-30 — DO SQLite survives a `wrangler dev` restart (feat-001)

**Ran:** three `POST /thread/demo/bump` calls, then `pkill -f 'wrangler dev'`,
then a fresh `wrangler dev` and `GET /thread/demo/count`.
**Got:** `{"thread":"demo","tenant":"demo","count":3}` before the kill and the
same `count: 3` after the restart; the next bump returned 4. A second thread id
(`/thread/other/count`) returned `count: 0`, i.e. a distinct DO instance.
**Concluded:** local `wrangler dev` persists DO SQLite under `.wrangler/state`
across restarts with no `--persist-to` flag needed, so local development can
rely on durable state. The counter lives in a real SQLite table (`meta`), not
in the KV-style storage API, so this also confirms the SQLite backend is
actually enabled by the `new_sqlite_classes` migration.
