# Plan

## Goal

Replicate the core idea of camelAI's move off VMs — the *architecture*, not the
product — at a scale one person can build and fully explain.

Reference: "We rewrote our agent to run entirely in a Durable Object with Pi,
Agents SDK and Code Mode" (Miguel, CTO camelAI), and
https://github.com/qaml-ai/camelAI.

**Deliberately in scope:** agent in a Durable Object, filesystem over DO SQLite
with R2 spillover, bash replaced by model-written JS in per-request isolates,
capability-scoped sandbox, resumable streams.

**Deliberately out of scope:** multi-tenant SaaS, auth/billing, git history via
Cloudflare Artifacts, containers for builds and notebooks, the camelAI product
surface (data connections, dashboards, deploys). We are reproducing the
architectural idea, not the company.

## Milestones

| | Milestone | Why it exists |
|---|---|---|
| **M0** | De-risk bindings | Worker Loaders is the load-bearing unknown. Prove it locally *and* deployed before building on it. |
| **M1** | Agent in the DO | The loop and its state live at the edge, with resumable streaming. |
| **M2** | Filesystem | SQLite + R2 spillover, own grep and glob. |
| **M3** | Code mode | Bash replaced by isolates with capability stubs. |
| **M4** | Evidence | Evals, measurements, adversarial test, README. The part that makes it credible. |

Detailed tasks and acceptance checks: `docs/TASKS.md`.

## Sequencing note

M4 is not optional polish. Without it this is one more "I built an agent" repo.
With it, it is a project with a measured result — and the measured result
(constrained tool surface vs open-ended sandbox, across model sizes) is the
thing worth talking about in an interview.

## Decisions taken up front

- **Live deploy is the target**, but development happens locally against
  `wrangler dev`. The account is only needed for the M0.3 deploy gate and for
  R2 in M2.
- **Cost:** DO + SQLite are on the free plan; R2 wants a card on file but usage
  rounds to $0; we use no Containers, so Workers Paid is not required by the
  architecture. Expected bill: $0, possibly $5/mo.
- **Public repo, honest history.** Commits land as work happens.
- **Numbers come from measurements, never from the reference blog post.**

## Risks

| Risk | Mitigation |
|---|---|
| Worker Loaders gated or unavailable on a fresh account | M0.3 tests it before anything depends on it. If blocked: report, record, and decide together — do not substitute `eval()` and keep the claim. |
| pi's lower layers assume more of an OS than expected | M1.1 finds out early. Fallback is a hand-rolled loop against the same z.ai endpoint; the architecture claims survive, we lose the "built on pi" detail. |
| DO SQLite row limits differ from expectation | We measure rather than assume (T2.1). Whatever the number is, it becomes the documented threshold. |
| Eval suite is too easy and everything passes | A suite with no failures measures nothing. Tune until it discriminates. |
| Scope creep toward "a product" | Out-of-scope list above is binding. |

## Open questions

- Does the deployed Worker Loader binding work on a free account today? → M0.3
- What is the real DO SQLite row ceiling? → T2.1
- Does the constrained-vs-open-ended result reproduce? → T4.3

## Related work

Second CV project (`Browser AI Agent`, WebVoyager) is planned separately, in its
own session and its own repo. Its resume bullet currently carries bracketed
placeholders that must be filled with measured numbers too.
