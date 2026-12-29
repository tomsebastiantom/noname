# New-language idea (Blood-style) for Noname — fit analysis

**Status:** analysis and recommendation only — no code, spec, schema, contract or language surface
changed. Written 2026-12-29 (America/New_York).
**Owner question:** "Does this kind of language make sense for the Noname project?"
**Source:** Agentic OS session `session-546cd2c5-da08-4979-ae79-066806858104` — the 7-turn
conversation (recorded against `C:\Workspace\agenticos`) about building a Blood-like language:
TypeScript-looking syntax, static types and ownership, one IR for both a VM interpreter and LLVM
AOT compilation, "AI-native", and one language for UI and backend. The Blood facts below are what
that session read from its own checkout; they were not re-verified here.
**Base:** `main @ 735478db`; repo facts read at that revision.

## Question

The session proposed a general-purpose language in the shape of
[anomalyco/blood](https://github.com/anomalyco/blood): TypeScript-style surface, Blood-style
static semantics, one typed IR, an interpreter tier plus an LLVM/Wasm AOT tier, and generated
UI/API/AI interfaces. Does building or adopting that kind of language make sense for Noname?

## Answer

**No — not as a language project for Noname.** It would replace the wrong layer of the platform,
the value it promises does not bind to Noname's workloads, and its cost is a platform rewrite.
The useful part of the session is an architectural idea — one typed schema as the source of truth,
and safe execution of generated logic — which Noname already expresses at its spec layer or can
extend there. A new general-purpose language is not required for either.

## 1. What the source session established

Blood is self-hosted in Blood (its compiler is `.blood`, not Rust; Rust is confined to benchmark
oracles). A TypeScript-looking language is feasible as a new parser lowering into the existing
typed checker, ownership pass and LLVM backend — a syntax skin, not TypeScript compatibility.
The repository did not prove Blood is faster than Rust or TypeScript: its Wasm size numbers were
measured, its Wasm speed table was removed pending re-measurement, and Blood is pre-alpha with
known ownership-checker gaps. The session's own conclusion was that for most teams a new
general-purpose language is a hard sell; it is justified only by a specific blocked/unsafe/
expensive workload, and for enterprise internal web apps TypeScript + Zod often solves enough.

## 2. What Noname already is

Noname is an AI-native, declarative full-stack platform: "Describe what you want → AI generates
a spec → spec executes across UI (json-render), backend (published workflow documents), and
integrations (Nango)" ([package.json](../../package.json#L6)). The spec is **data**, not source
code in a language:

- **UI** is a JSON layout document in Postgres → edge schema → json-render `<Renderer>` driven by
  a component catalog ([spec-driven-ui](../../skills/spec-driven-ui/SKILL.md); the rule is
  "every org-facing page loads from layout spec + catalog — not a hand-written React route").
- **Backend logic** is published workflow documents, one per event, generated when a state
  machine version is published — the repo calls that step **compile**, "a declaration in,
  executable units out" ([RFC-WORKFLOW-008](../2026-12-11/RFC-WORKFLOW-008-PUBLISH-COMPILE.md#L12-L39)).
- **Stack** is TypeScript, with Bun as the workspace runner: Hono + Node.js API with 17 DDD
  domains, React 19 client, Cloudflare edge worker (wrangler), Postgres + ClickHouse + DragonflyDB
  ([README](../../README.md#L145-L161), [Architecture](../../README.md#L225-L244)).

So the layer the session imagined a language for — a typed spec compiled to executable units — is
already Noname's architecture, implemented in TypeScript. Adding a Blood-style compiled language
would duplicate or bypass it, not strengthen it.

## 3. Options

| Option | What changes | Cost / blast radius | Verdict |
|---|---|---|---|
| A. Build or adopt a Blood-style general-purpose language (TS-looking syntax, ownership, VM + LLVM, AI-native) | New compiler/runtime, rewritten UI renderer, server, edge and tooling; migration of seeds, tests, skills, contracts | Very high; whole platform; lose Cloudflare Workers + React/json-render ecosystem | **Rejected** |
| B. Keep TypeScript; do nothing to the spec layer | None | None; leaves typed-contract and generated-logic gaps as they are | Rejected as incomplete |
| C. Keep the declarative spec pipeline and extend it where it is weak | Strengthen typed catalog/edge-schema contracts; add capability limits and sandboxing to the existing workflow runtime only where generated logic needs them | Low–medium; inside existing layers; reversible | **Chosen** |
| D. Add a small typed expression DSL inside workflow documents | Parser + evaluator for one bounded language compiled to the existing workflow engine | Medium; one domain; reversible | Not now; revisit only if workflow conditions become the pain |

## 4. Why A loses

1. **It replaces the wrong layer.** Noname feeds AI-generated data to a data-driven UI and a
   workflow engine. Its "language" is the declarative layout/workflow spec plus the catalog
   contract; that is the product. A new compiled language would be a parallel path beside it.
2. **The benefits do not bind.** No-GC native performance, LLVM AOT, ownership and native GPU UI
   matter for latency-critical native apps. Noname is a content/business-app platform: the
   bottlenecks are LLM latency, Postgres/ClickHouse queries, spec generation and rendering — not
   TypeScript throughput. Its edge runs on Cloudflare Workers (V8 isolates: already sandboxed,
   globally deployed); a new runtime would need a Wasm build and a bridge into it while giving up
   React/json-render and the Workers ecosystem.
3. **The cost is a platform rewrite.** The API server (17 domains, ports/adapters/DDD), React 19
   client, edge worker, contract checks, seed pipeline, tests, agent skills and docs all assume
   TypeScript. A new language would also start with a model-training-data deficit: its AI
   advantage is not automatic (the session said this explicitly).
4. **The repo has already decided this shape.** When OpenUI Lang was evaluated as a new UI
   authoring language, the decision was to keep json-render Spec JSON canonical and at most add a
   restricted JSX-like compiler to the existing Spec — no second runtime, no second source of
   truth ([DECISION-SPEC-AUTHORING-SYNTAX](../2026-12-14/DECISION-SPEC-AUTHORING-SYNTAX.md)).
   Option A reproduces that rejected shape at a much larger scale.

## 5. What is worth borrowing from the session

- **One typed schema as source of truth** → belongs in the existing spec pipeline (layout
  document → edge schema → json-render Renderer, flat-props catalog contract, `check:contracts`),
  not in a compiler.
- **"Compile at publish"** → Noname already compiles state-machine versions into published
  workflow documents in TypeScript.
- **Safe execution of AI-generated logic** → if Noname ever needs untrusted generated logic, the
  right move is capability limits, budgets and sandboxing in the existing workflow runtime, not a
  VM + LLVM language. At most, a small typed expression DSL (option D) compiled to the current
  engine.

## 6. When to revisit

Only if Noname pivots to a workload the web stack cannot serve: shipping untrusted third-party
code plugins/agents that must run with capability sandboxes, deterministic replay and budgets, or
a native desktop/mobile UI where GC pauses and startup are measured as real problems. Neither is
the current platform, and option D is the bounded first step if workflow expressions become the
blocker.

## Verification

- Read: the agenticos session transcript (all text turns), this repo's `README.md`, `package.json`,
  `docs/AGENT-OPERATING-CONTRACT.md`, `CONTEXT.md`, `skills/spec-driven-ui/SKILL.md`,
  `docs/2026-12-11/RFC-WORKFLOW-008-PUBLISH-COMPILE.md`, and
  `docs/2026-12-14/DECISION-SPEC-AUTHORING-SYNTAX.md`.
- Not re-verified: Blood's repo facts, benchmarks and release state (taken from the source
  session, which read the checkout at `C:\Workspace\blood`).
- No code was changed and no runtime/browser walk was warranted; this document records a
  recommendation, not a delivered feature.
