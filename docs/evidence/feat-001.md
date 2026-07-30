# feat-001 — Worker + Durable Object skeleton

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

wrangler 4.115.0, bun 1.2.15. `bun run typecheck` clean; `bun test` 4 pass / 0 fail.

Session 1 (wrangler dev --port 8787):
  $ curl -s localhost:8787/thread/demo/bump  -> {"thread":"demo","tenant":"demo","count":1}
  $ curl -s localhost:8787/thread/demo/bump  -> {"thread":"demo","tenant":"demo","count":2}
  $ curl -s localhost:8787/thread/demo/bump  -> {"thread":"demo","tenant":"demo","count":3}
  $ curl -s localhost:8787/thread/demo/count -> {"thread":"demo","tenant":"demo","count":3}
  $ curl -s localhost:8787/thread/other/count -> {"thread":"other","tenant":"other","count":0}  (separate DO instance, isolated)

  $ pkill -f 'wrangler dev --port 8787'
  $ curl -s -m 2 localhost:8787/health -> server is down (expected)

Session 2 (fresh wrangler dev, same .wrangler/state):
  $ curl -s localhost:8787/thread/demo/count -> {"thread":"demo","tenant":"demo","count":3}   <- survived restart
  $ curl -s localhost:8787/thread/demo/bump  -> {"thread":"demo","tenant":"demo","count":4}

Counter is a row in the DO's own SQLite (`meta` table), not KV storage. tenantId is captured in the DO constructor from ctx.id.name.
