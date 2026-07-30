# feat-002 — Worker Loader spike (local)

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

Binding is available in local wrangler dev 4.115.0. Config key is `worker_loaders: [{ binding: "LOADER" }]`; no experimental/beta flag was needed locally.

  $ bunx wrangler dev --port 8787
  Binding                             Resource                  Mode
  env.AGENT_THREAD (AgentThread)      Durable Object            local
  env.ZAI_API_KEY ("(hidden)")        Environment Variable      local
  env.LOADER                          Worker Loader             local

  $ curl -s localhost:8787/thread/demo/spike   (three consecutive calls)
  {"thread":"demo","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],"requestUrl":"https://isolate.invalid/"},"elapsedMs":2}
  {"thread":"demo","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],"requestUrl":"https://isolate.invalid/"},"elapsedMs":1}
  {"thread":"demo","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],"requestUrl":"https://isolate.invalid/"},"elapsedMs":1}

"hello from an isolate" is a literal that exists only inside SPIKE_MODULE in src/isolate.ts, so it originated in dynamically loaded code. callsInThisIsolate counts against the isolate's own globalThis and reads 1 every time -> LOADER.get(null, ...) really does return a fresh isolate per call, not a cached one. envKeys is [] -> the isolate receives no bindings and no secrets.

No eval() or new Function() anywhere: `grep -rn 'eval(\|new Function' src/` matches only two comment lines in src/isolate.ts explaining why they are not used.
