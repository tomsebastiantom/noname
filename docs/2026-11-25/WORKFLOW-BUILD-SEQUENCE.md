# WORKFLOW BUILD SEQUENCE — what gets built, in what order, and the gate between each step

**Date:** 2026-11-25
**Purpose:** one page that decides **order**, so work starts at the top and moves down one phase at a time.
**Companions:** [EPIC-WORKFLOW-ENGINE](EPIC-WORKFLOW-ENGINE.md) · [001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) · [002](RFC-WORKFLOW-002-RUNNER.md) · [003](RFC-WORKFLOW-003-LANDSCAPE.md) · [007](RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md)

---

## 1. The rule this file exists to enforce

> **One phase in progress. A phase starts only when the previous gate has evidence, not when the previous
> phase "feels done".**

The failure this prevents is the usual one: a builder UI written against a runner that does not exist, an
SDK generated from a manifest that is still moving, or a code step built because it was interesting.
Every phase below produces something a user can touch, and its gate is a test or a live proof.

## 2. The sequence

| # | Phase | Ships | Gate (evidence, not opinion) | Est. |
|---|---|---|---|---|
| **P0** | **Manifest + document schema** | `document.ts` (zod), `GET /api/workflows/capabilities` with `notYet`, publish-time validation | a definition with an unknown step is **rejected at publish**, naming the closest shape; the manifest/executor drift test exists; builder and agent read the *same* endpoint | 3–4 d |
| **P1** | **Runner** | tables, `advance()`, inline + durable drivers, resume scanner, budget | [002 §7](RFC-WORKFLOW-002-RUNNER.md) acceptance 1–7 pass, including "survives restart, fires once" | 1 wk |
| **P2** | **Vocabulary v1.1** | `transform` (JSONata), `foreach` + cap, `retry`/`catch`, sub-workflows | each is validated at publish; manifest updated in the same PR; no silent fallback | 1 wk |
| **P3** | **First consumer** | comms steps (`send` through the gate), `await` on a delivery callback | one real tenant flow live in staging: send → wait → branch, with consent/suppression honoured and the skip reason visible | 1 wk |
| **P4** | **Operator client** | step-list builder, inline validation, audience picker, template preview, run history + "why skipped" | an operator authors `send → wait → switch` **without writing JSON**; `document → render → edit → serialise` is identity; history answers the four questions in 001 §8 | 2 wk |
| **P5** | **Public API + SDK** | typed client generated from the manifest; token with scopes; projections | SDK is generated (no hand-written client types); one capability call works end-to-end with a scoped token | 1–2 wk |
| **P6** | **Code step** — only on trigger | `task` step (`js@1`), workerd host, SDK surface, `ctx.call`, limits | [007 §11](RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md) tests 1–10 pass **and** the trigger is recorded (three flows in a quarter that no composition gap explains) | ~1.5 wk |
| **P7** | **Compute** — only on a named job | bought sandbox (microsandbox / E2B / Containers), egress proxy, metering | one paying tenant, one named job, a price; vendor spike passed the same record/port tests | 3–5 d + vendor |

**P0 — built 2026-11-26.** Evidence in [RFC-WORKFLOW-004](RFC-WORKFLOW-004-VOCABULARY.md) §6: the grammar, the
**derived** manifest and the publish gate exist, with 29 tests including the schema↔manifest drift test.

**P1 — built 2026-11-26; gate met at the runner level.** Tables + migration, `advance()`, both drivers, event intake,
the `await` deadline branch, the resume sweep, the timeline, the executor↔manifest drift test, and a restart-survival
proof that closes and reopens the database between the two sends. One guarantee is explicitly the consumer's:
delivery-layer dedupe through the real `notify()` is COMMS-005/P3, not the runner.

**P2 — in progress (3 of 4).** `transform` (JSONata, with a determinism denylist), `retry`/`catch` and `foreach` (one
step, bounded, non-blocking nested steps) shipped 2026-11-26: grammar, manifest (`steps` + `modifiers`), publish-time
validation, executor registry, tests and live smoke. **Sub-workflows remain** — a run-state design (a pinned callee and
a parent/child link, plus an answer for a child that parks). The gate is unchanged: each lands validated at publish,
with its manifest entry, in the same PR.

## 3. Why this order and not another

- **P0 before P1.** The manifest is the contract every other surface reads. If it lands after the builder, the
  builder becomes a second source of truth (epic §3).
- **P1 before P2.** New step types are cheap to add *after* the loop exists; before it, each one is a guess
  about how the runner will call it.
- **P2 before P3.** Comms flows immediately need `transform` and `retry`; shipping the consumer first forces
  both into the consumer, where they do not belong.
- **P3 before P4.** The client should render flows that already run, not flows invented for the demo.
- **P4 before P5.** An SDK freezes a surface. Freezing it before an operator has used it freezes the wrong
  names — and the client is what generates the "stuck" evidence P6 depends on.
- **P6 and P7 last, and gated.** They are the only phases that add a sandbox and a vendor. Nothing above
  depends on them, which is exactly why they can wait.

## 4. Scope guards (what each phase must *not* do)

| Phase | Must not |
|---|---|
| P0 | implement a runner; invent UI-only fields |
| P1 | build a UI, an SDK, or a code step |
| P2 | add a step type without a manifest entry and a test |
| P3 | bypass `notify()`; add channel logic to the workflow |
| P4 | write to Postgres directly; add fields the runner does not read |
| P5 | expose a capability the client has not used; hand-write types |
| P6 | host compute; add a second unit |
| P7 | build a fleet; expose arbitrary egress |

## 5. When a gate fails

Do **not** start the next phase. Cut scope inside the current one and re-run the gate. The one exception:
a gate that fails because of an unknown external (a vendor, a provider) — record it, keep the phase open,
and move only the *independent* work inside it (e.g., manifest text, docs).

## 6. First three tasks (so "one by one" has a literal start)

1. ✅ **Done (2026-11-26).** `packages/server/src/domains/workflows/document.ts` — the zod grammar for the six steps,
   plus `capabilities` as a derived route and `POST /validate` as the publish gate. The `task` step is **not** in the
   grammar; P6 owns it. See [RFC-WORKFLOW-004](RFC-WORKFLOW-004-VOCABULARY.md).
2. ✅ **Done (2026-11-26).** `advance()` with both drivers: `send` (calling `notify`), `resolve`, `switch`, `wait`,
   `await`, `end`; parking, event intake, and the `await` deadline branch included.
3. ✅ **Done (2026-11-26).** `workflow_runs` + `workflow_run_events` (+ `workflow_definitions`), the idempotency key
   from [002 §4](RFC-WORKFLOW-002-RUNNER.md), the durable driver and the resume sweep (`workflows-resume`).

## 7. What runs in parallel and never blocks

- [003](RFC-WORKFLOW-003-LANDSCAPE.md) (landscape) — reference, no work.
- [007](RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md) (code step) — a side branch behind a trigger. It is **not**
  a dependency of P0–P5; if someone says "we cannot ship the runner until the sandbox is decided", the answer
  is this file.
- Compute (P7) — a separate product decision, bought when a job is named.

---

## Appendix — the one-line version

**Manifest → runner → vocabulary → comms consumer → operator client → SDK → (gated) code step → (gated) compute.**
One phase in progress; each gate is evidence; nothing below the line blocks anything above it.
