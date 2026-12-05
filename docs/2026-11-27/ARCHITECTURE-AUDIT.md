> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Architecture audit — 2026-11-27

> **Status 2026-11-28 — snapshot, not a live register.** This document records the measured state of 2026-11-27
> and is not updated. For what is fixed, partial, open or deferred — with evidence per finding — read
> [FINDINGS-STATUS.md](../2026-11-28/FINDINGS-STATUS.md). The issuer duplication (line 211) is already closed;
> everything else here is still open and owned by B3/B5/B8/B9.

> **Date:** 2026-11-27 · **Mode:** Architecture Audit · **Scope:** the whole workspace — 17 packages, 26
> `packages/server/src/domains/*` domains, 1,291 tracked `*.ts`/`*.tsx` files. Runtime edges were traced to
> `bootstrap.ts`, `packages/workers/src/index.ts` and the client entry; external systems appear only where a
> source edge reaches them.
> **Status:** audit only. No source file changed.
> **Method:** manifests read for every package; the import graph built from the tracked tree with relative
> specifiers resolved to files; a Tarjan SCC pass run twice (value-only and type-only edges separated);
> fan-in/fan-out and cross-unit import counts computed per unit; the named cycles and mutual pairs opened and
> read. Functions, seams and ownership were inspected by reading the files cited, not by grep alone.
> **Not verified:** no test, build, load or security run is part of this audit (see *Not verified*).

**Health Score:** 58/100

The package split is real and mostly well-directed; the failure is inside the largest package, where 26 domain
modules and a shared kernel form **one runtime dependency cycle** with no enforced public surface, and where
two runtime domains reach into a tooling package to get identity helpers. The architecture's own stated rule —
one direction, ports at the boundary — is not the rule the code follows, and the composition root is the only
thing that gives the graph an order.

---

## Module Dependency Graph

Solid arrows are source import edges from the depending module to its dependency (`package.json` plus resolved
imports); dotted arrows are non-import runtime boundaries (HTTP, TCP, JWKS). In the second graph, dotted arrows
mark the cycle-closing edges discussed in F1. External systems are grey. Colors are
applied after the findings: red = carries a Critical finding, yellow = Warning, green = assessed with no finding
or a Suggestion only. Green is not proof of unseen safety.

```mermaid
graph TD
  classDef crit fill:#ff6b6b,stroke:#c92a2a,color:#111
  classDef warn fill:#ffd43b,stroke:#b8860b,color:#111
  classDef ok fill:#51cf66,stroke:#2b8a3e,color:#111
  classDef ext fill:#dee2e6,stroke:#868e96,color:#111

  server["@noname/server<br/>541 files · 58k lines · 26 domains"]:::crit
  client["@noname/client<br/>291 files · SPA + editor"]:::ok
  workers["@noname/workers<br/>edge proxy · workerd"]:::ok
  eval["@noname/eval<br/>checks · playwright-core"]:::warn
  seeding["@noname/seeding<br/>seed profiles"]:::ok
  extensions["@noname/extensions"]:::ok
  catalog["@noname/catalog"]:::ok
  documents["@noname/documents"]:::ok
  layout["@noname/layout-defaults"]:::ok
  verticals["@noname/verticals"]:::ok
  auth["@noname/auth"]:::ok
  contracts["@noname/contracts<br/>2 files · 92 lines"]:::ok
  bsdk["@noname/browser-sdk"]:::ok
  signing["@noname/signing"]:::ok
  fixtures["@noname/fixtures"]:::ok
  shared["@noname/shared"]:::ok
  cli["@noname/cli"]:::ok

  pg[("PostgreSQL")]:::ext
  redis[("Redis")]:::ext
  r2[("R2 / S3")]:::ext
  ch[("ClickHouse")]:::ext
  zitadel[("ZITADEL (IdP)")]:::ext
  pw[("Playwright server")]:::ext

  client --> auth
  client --> bsdk
  client --> catalog
  client --> contracts
  client --> documents
  client --> extensions
  client --> layout
  client --> shared
  client -.->|"HTTP /api"| workers
  workers --> auth
  workers --> documents
  workers --> shared
  workers -.->|"HTTP API_ORIGIN"| server
  server --> auth
  server --> contracts
  server --> documents
  server --> shared
  server --> signing
  server --> verticals
  server --> layout
  server --> fixtures
  server --> eval
  eval --> auth
  eval --> catalog
  eval --> pw
  extensions --> catalog
  extensions --> documents
  layout --> catalog
  layout --> documents
  layout --> shared
  catalog --> auth
  catalog --> shared
  documents --> shared
  verticals --> auth
  auth --> signing
  seeding --> auth
  seeding --> client
  seeding --> documents
  seeding --> fixtures
  seeding --> layout
  seeding --> server
  seeding --> verticals
  cli --> eval
  server -.->|"TCP"| pg
  server -.->|"TCP"| redis
  server -.->|"S3 API"| r2
  server -.->|"HTTP"| ch
  server -.->|"OIDC / admin API"| zitadel
  workers -.->|"JWKS"| zitadel

```

The `server → eval` edge is drawn solid because it is a runtime import, and it is the subject of F2: through
`@noname/eval`'s barrel the API also reaches `playwright-core`.

The server's interior is where the findings are, so it is drawn separately. **All 26 domains, `server/shared`
and the app root collapse into a single strongly connected component** when type-only imports are erased. Only
the edges that close the cycle are drawn; the rest is sampled and stated as such.

```mermaid
graph LR
  classDef crit fill:#ff6b6b,stroke:#c92a2a,color:#111
  classDef warn fill:#ffd43b,stroke:#b8860b,color:#111
  classDef ok fill:#51cf66,stroke:#2b8a3e,color:#111

  root["server root<br/>bootstrap.ts · drizzle.ts · shared"]:::crit
  authD["domains/auth"]:::ok
  docsD["domains/documents"]:::ok
  releaseD["domains/release"]:::ok
  collabD["domains/collab"]:::ok
  agentD["domains/agent"]:::warn
  tenantD["domains/tenant<br/>catalog manifest + bundle"]:::warn
  registryD["domains/tenant-registry<br/>tenant records + provisioning"]:::warn
  evalD["domains/eval"]:::warn
  other["…21 other domains<br/>(audiences, flags, workflows, notifications,<br/>machines, secrets, evidence, forms, …)"]:::crit

  root --> other
  other --> root
  authD -.->|"asset-url.ts:1 → documents/contracts"| docsD
  docsD -.->|"routes/assets.ts:5 → auth/deny-unless"| authD
  authD -.->|"platform-access/api.ts:6 → release/platform-guard"| releaseD
  releaseD -.->|"api.ts:5 → auth/deny-unless"| authD
  collabD -.->|"richtext-yjs-room.ts:8 → agent/collab"| agentD
  agentD -.->|"agent-layout-collab-session.ts:7-12 → collab/*"| collabD
  evalD --> root
  tenantD --> root
  registryD --> root
  registryD -.->|"provisioning/adapters/zitadel.ts:1 → @noname/eval"| evalD
```

---

## Findings

### 🔴 Critical

**[R5] Dependency Disorder — the server's 26 domains are one runtime cycle with no importable surface (Critical)**
Symptom: a Tarjan SCC pass over value-only import edges (type-only imports erased, so the result is what the
runtime loads) returns **one component of 27 units** — `pkg:server`, `server:shared`, and every domain except
`ai-generation` (28 with type-only edges). Three production mutual pairs were opened and read: `domains/auth/asset-url.ts:1`
imports `../documents/contracts` while `domains/documents/routes/assets.ts:5` imports `../../auth/deny-unless`;
`domains/auth/platform-access/api.ts:6` imports `../../release/platform-guard` while `domains/release/api.ts:5`
imports `../auth/deny-unless`; `domains/collab/richtext-yjs-room.ts:8` imports
`../agent/collab/agent-richtext-yjs-editor` while `domains/agent/collab/agent-layout-collab-session.ts:7-12`
imports six modules from `../../collab/`. The cycle is not only in manifests: **663 of 820** cross-unit imports
(81%) name a path other than the owning domain's `index.ts`/`ports.ts`. Order exists only in the composition
root: `bootstrap.ts:142 createApp` constructs **25 domains** (the construction calls run from line 260 to line 964)
and hands each its dependencies, so the graph is acyclic in *execution* order and cyclic in *source* order.
Source: Martin — Clean Architecture — Acyclic Dependencies Principle · Dependency Inversion Principle; Brooks — The Mythical Man-Month, Ch. 4: Conceptual Integrity.
Consequence: **edge-and-change witness.** The rule under test is that a domain module may depend on another
domain's published contract, not its internals. Change `documents`' ref/asset contract — say the asset ref shape
that `auth/asset-url.ts` forwards — and `auth` must be edited although auth owns no document decision; the
reverse edit (auth's `denyUnless` signature) forces `documents/routes/assets.ts`, `release/api.ts` and their
tests. Neither module can be compiled or tested alone: importing `domains/auth` loads `documents/contracts`,
which loads `server/shared`, which loads `server/drizzle`. The boundary rule the package analysis proposes
(`A-04`) cannot be switched on as written — it fails on two thirds of the graph — which is why the remedy below
is a pass, not a lint flag. The same class appears in the client as a bounded 4-file value cycle (F7).
Remedy: declare one surface per domain (`index.ts` + `ports.ts`), move the three cycle-closing edges first
(`iconUrlFromAsset` into `documents`; `release/platform-guard` behind a port `auth` owns; the agent editor
adapter out of `collab` or behind `collab/ports`), then add an architecture check that fails on any import of
`domains/*/(?!index|ports)`. The composition root keeps constructing domains — that is correct — but it should
be the only place that enumerates them.
Debt intent: **accidental** — no document records the cycle as a decision.

### 🟡 Warning

**[R5] Dependency Disorder — a runtime domain gets its IdP credential helper from the eval tooling package (Warning)**
Symptom: `domains/tenant-registry/provisioning/adapters/zitadel.ts:1` imports `createServiceAccountToken` from
`@noname/eval` (and re-exports it at line 274). `@noname/eval`'s barrel re-exports the browser observer
(`packages/eval/src/index.ts:26`), which imports `playwright-core` (`packages/eval/src/observers/browser.ts:2`),
and `@noname/eval`'s manifest declares `playwright-core` and `axe-core` as dependencies. Meanwhile the same RFC
7523 service-account exchange already exists in the server: `server/shared/zitadel-token.ts` (types
`ServiceAccountKey`, `ZitadelTokenError`, an injectable `FetchLike`), used by `domains/agent/zitadel-provisioning.ts`.
Source: Martin — Clean Architecture — Dependency Inversion Principle · Stable Dependencies Principle; Ousterhout — A Philosophy of Software Design, Ch. 5: Information Hiding and Leakage.
Consequence: **edge-and-change witness.** The rule: a runtime domain may depend on runtime contracts, never on
the verification tooling. Because the import is a value import of a barrel, the API's module graph reaches a
browser automation library — the deployment image that installs the workspace installs `playwright-core` and
`axe-core` for a token exchange. Change `@noname/eval`'s export list (a check rename, a barrel tidy) and tenant
provisioning breaks at import time; change the IdP token exchange and it must be changed in two implementations.
The remedy is available locally: the token helper belongs next to `shared/zitadel-token.ts` or in
`@noname/auth`, and the adapter should import it from there.
Remedy: move `createServiceAccountToken` (and `ServiceAccountKey`) into `@noname/auth` or the server's
`shared/zitadel-token.ts`, have `cli`, `domains/eval/job.ts` and the provisioning adapter import it from that
home, and remove `@noname/eval` from `packages/server`'s runtime dependencies — the eval domain may keep a
dev-only dependency if the CLI needs it.
Debt intent: **accidental**.

**[R3] Knowledge Duplication — the ZITADEL issuer decision has an owner and seven re-implementations (Warning)**
Symptom: `domains/auth/adapters/zitadel/issuer.ts:1` owns the decision (`DEFAULT_ZITADEL_ISSUER`,
`zitadelIssuer()`), yet `process.env.ZITADEL_ISSUER ?? "http://localhost:8080"` is re-stated in seven production
modules: `bootstrap.ts:131`, `domains/agent/registry-service.ts:209`,
`domains/agent/zitadel-provisioning.ts:26,34,88,142,170`, `domains/auth/adapters/zitadel/jwks.ts:119`,
`domains/eval/job.ts:68`, `domains/tenant-registry/provisioning/adapters/zitadel.ts:38`,
`shared/agent-userinfo.ts:22`.
Source: Hunt & Thomas — The Pragmatic Programmer — DRY; Fowler — Refactoring — Duplicate Code.
Consequence: **one-sided change witness.** Change the default (or add trailing-slash normalisation, or a
`ZITADEL_ISSUER_OVERRIDE` for staging) in `issuer.ts` and the seven other modules keep the old value, so a `jwks`
fetch and the token audience disagree in exactly the environment where the change was wanted. The failure is
silent at boot and appears as an `iss` mismatch at verification time — the hardest kind of identity bug to
diagnose from logs.
Remedy: import `zitadelIssuer()` from `domains/auth/adapters/zitadel/issuer.ts` (or better, from a small
`shared/zitadel.ts`) in all seven places, and delete the literals; add one test that sets `ZITADEL_ISSUER` with a
trailing slash and asserts every consumer builds the same URL.
Debt intent: **accidental**.

**[R6] Domain Model Distortion — `domains/tenant` is not the tenant domain (Warning)**
Symptom: `domains/tenant` owns the catalogue manifest and bundle: its ports are `CatalogManifest`, `BuildStatus`
and `ManifestStore` (`domains/tenant/ports.ts`), its routes are `routes/catalog.ts`, `routes/components.ts`,
`routes/publishable-key.ts`, and its adapters are `adapters/bundler.ts`, `adapters/r2.ts`,
`adapters/redis-manifest-store.ts`. The tenant record itself — directory entry, plan, region, provisioning state
— lives in `domains/tenant-registry` (`TenantDirectoryEntry` in `domains/tenant-registry/ports.ts`, `directory.list`
in `api.ts:62`). The codebase also names the tenant `orgId` **422 times and `tenantId` zero times**
(`git grep -c` over `packages/server/src`), while the module names use the word `tenant`.
Source: Evans — Domain-Driven Design — Ubiquitous Language · Bounded Context; Fowler — Refactoring — Rename.
Consequence: the business calls this thing a tenant (the module names and the platform documentation do), the
code calls it an org, and the module that carries the tenant's name does something else. A change to "tenant
status" and a change to "what the storefront serves" are filed under sound-alike modules, so a reader navigates
to the wrong one and a reviewer approves a diff in the wrong domain. This is the specific cost: `domains/tenant`
is where an engineer looking for tenant lifecycle will start, and it is the building pipeline.
Remedy: rename the manifest/bundle domain to what it is (`domains/catalog-manifest` or `domains/publishing`),
rename `tenant-registry` to `domains/tenants` if the module names are to carry the business word, and record the
`org`/`tenant` equivalence in `CONTEXT.md`/the vocabulary doc so future code picks one. Do the rename as a
mechanical pass with no behaviour change.
Debt intent: **accidental**.

**[R5] Dependency Disorder — the eval sweep's cache has a hard-wired Redis collaborator (Warning)**
Symptom: `domains/eval/index.ts:24` injects the result store (`results: deps.results ?? createEvalResultStore()`),
but `domains/eval/job.ts:109` builds its own (`const store = mode === "sweep" && releaseId ? createEvalResultStore() : null`),
and `createEvalResultStore()` constructs `new Redis(getRedisConnection())` (`domains/eval/results.ts:19`) from
ambient env. The `EvalResultStore` interface exists and is the right seam; the job bypasses it.
Source: Feathers — Working Effectively with Legacy Code, Ch. 4: The Seam Model; Martin — Clean Architecture — Dependency Inversion Principle.
Consequence: **blocked check.** "A sweep reuses a clean pass and skips the checks" cannot be tested by
substituting a store; the test must mock the `ioredis` module (the pattern in
`domains/collab/collab-redis-relay.test.ts:34`). A Redis outage in the sweep path therefore cannot be exercised
at all — the cache-miss and cache-error branches are reachable in production and unreachable in test. The
smallest enabling change is one parameter: `job()` should take the store it already receives elsewhere.
Remedy: thread the store through `runEvalJob` (an optional `deps.store`, defaulting to `null`), delete the
in-job construction, and add one test with an in-memory `EvalResultStore` asserting the second sweep reports
`reused > 0` without running checks.
Debt intent: **accidental**.

**[R5] Dependency Disorder — ZITADEL machine provisioning binds filesystem, network and env at module scope (Warning)**
Symptom: `domains/agent/zitadel-provisioning.ts:16-19` computes `ROOT` from `import.meta.url`, `BACKEND_KEY` from
`process.env.ZITADEL_MACHINE_KEY_PATH` with a repo-relative fallback, and `AGENT_KEY_DIR` from `ROOT`; the module
then `readFileSync`s the backend key (`:24`), `writeFileSync`s agent keys, and calls `fetch` against the issuer
(`:34`), all from ambient configuration. No test file references the module (`git grep -ln zitadel-provisioning`
returns only the definition and `registry-service.ts`, its caller). The sibling adapter for tenant provisioning
(`domains/tenant-registry/provisioning/adapters/zitadel.ts`) takes its issuer and uses an injected fetch path.
Source: Feathers — Working Effectively with Legacy Code, Ch. 4: The Seam Model · Ch. 3: Sensing and Separation.
Consequence: **blocked checks.** Key rotation (`renameSync` over an existing key file) and the missing-key error
path can only be tested by touching the real repository `zitadel_keys/` directory and a live issuer, so neither
is tested; a rotation regression surfaces first in a provisioning run against a real identity provider. The seam
is one parameter bag (`{ keyDir, backendKeyPath, issuer, fetch }`), which the sibling adapter already proves is
enough.
Remedy: accept a deps object (`keyDir`, `backendKeyPath`, `issuer`, `fetch`) with the current values as defaults,
keep the module-level constants as the composition-root defaults, and add two tests with a temp directory and a
fake fetch: "rotates without leaving a partial file" and "missing backend key raises the typed error".
Debt intent: **accidental**.

### 🟢 Suggestion

**[R5] Dependency Disorder — the client editor shell and its registry form a local value cycle (Suggestion)**
Symptom: `client/src/editor/registry.ts:20` re-exports `EditPageView`; `EditPageView.tsx:9` imports
`editorRegistry` from `../../registry`; `hooks/use-edit-page-orchestration.ts:18` imports
`useEditorSessionData`; `hooks/use-editor-session-data.ts:12` imports `editorHandlers` from `../registry`. This is
the only file-level value cycle outside the server (one of eleven SCCs once type-only edges are counted).
Source: Martin — Clean Architecture — Acyclic Dependencies Principle.
Consequence: **edge-and-change witness.** Move `EditPageView` to a different folder (a rename any editor change
may trigger) and the registry's re-export must move with it, although neither module changes behaviour; the
cycle also means the registry is evaluated before the shell it exports, so module-level initialisation order in
the editor depends on import order rather than on a declared entry. No failure is proven today — the cost is
that the shell cannot be lazy-loaded or tree-shaken independently of the registry.
Remedy: stop re-exporting UI from `registry.ts`; register the shell at `main.tsx` (where the editor is already
lazily imported), leaving `registry.ts` as a registry of schemas/handlers that the shell imports one-way.
Debt intent: **accidental**.

**[R4] Accidental Complexity — `@noname/seeding` declares the client package and never imports it (Suggestion)**
Symptom: `packages/seeding/package.json:21` declares `"@noname/client": "workspace:*"`; `git grep -n 'noname/client' -- packages/seeding`
returns exactly that one line and no import in `packages/seeding/src`.
Source: Fowler — Refactoring — Lazy Class · Speculative Generality; McConnell — Code Complete — YAGNI.
Consequence: the seeder's dependency graph claims the SPA as a collaborator, so a client build break looks like a
seeding problem, and the seeding package's install/build order is wider than its work. The cost is small but it
is the kind of edge that later gets "used" for convenience and turns a data package into an app.
Remedy: delete the dependency line; if a future seed step needs client constants, import the specific package
that owns them (`@noname/documents`, `@noname/layout-defaults`) rather than the app shell.
Debt intent: **accidental** (leftover, no recorded decision).

---

## Testability Seam Assessment

Seams were traced at the boundaries that matter — database, filesystem, network — by asking whether the
collaborator can be replaced without editing the subject.

| Boundary | Seam | Evidence | Verdict |
|---|---|---|---|
| Database | Domain factories take `deps: { db, storage? }`; storage override is optional | `domains/flags/index.ts:9-14`, `domains/collab/index.ts:13` (`CollabDomainDeps.storage`), 211 server test files | **Open.** Substitution works; this is the pattern the rest should follow. |
| Rate limiting / breaker | `createAdmission({ counter, limits?, now? })` | `domains/notifications/admission.ts:30-38` | **Open** at the domain; the Redis-backed counter is a module singleton with a lazy client (`admission-redis.ts:6-16`), so a down-Redis test needs a module mock. |
| ZITADEL token exchange | `FetchLike` injectable in the token helper | `shared/zitadel-token.ts:19` | **Open** where the helper is used; seven modules still resolve the issuer from env directly (F3). |
| Eval result cache | `EvalResultStore` interface, injected in `domains/eval/index.ts:24` | `domains/eval/results.ts:10-13` | **Collapsed in the job** — `job.ts:109` constructs its own (F5). |
| Agent provisioning | none: `ROOT`/`BACKEND_KEY`/`AGENT_KEY_DIR` are module constants | `domains/agent/zitadel-provisioning.ts:16-19` | **Collapsed** (F6). |
| Report export storage | R2 with a filesystem fallback outside production | `domains/reports/storage.ts:107-123` | **Conditional** — a seam exists, but the production branch is chosen by `NODE_ENV`, which the deploy overlay pins to `development` (recorded in `ANALYSIS-DEV-ONLY-SHORTCUTS.md`). |
| Edge worker → API | `c.env.API_ORIGIN` binding, Hono app assembled per request | `packages/workers/src/index.ts:22-24` | **Open** — the worker is a pure function of bindings and fetch. |

No finding is raised for a missing interface as such: the two representative blocked checks are named in F5 and
F6, and the remaining boundaries hand back a substitutable collaborator today.

---

## Conway's Law Check

Not assessable, and deliberately not scored: the workspace carries **no ownership artifact** — no `CODEOWNERS`,
no team manifests, no ownership section in the package READMEs (`Get-ChildItem -Recurse -Filter CODEOWNERS`
returns only third-party files under `apps/docs/node_modules`). With one repository and no recorded team
mapping, module boundaries cannot be compared with team boundaries; inventing that mapping would produce a
finding about a structure nobody declared. What can be said from code alone: the package split (17 packages) is
finer-grained than any enforced boundary inside `server` (26 domains, 81% of whose cross-imports bypass the
surface), so if teams do map to packages, the domain layer is where two teams' edits will collide. That is a
consequence of F1, not a separate Conway finding.

## Summary

The highest-leverage action is the one F1 describes: one declared importable surface per server domain plus the
three cycle-breaking moves, which turns a 27-unit cycle into a layered graph and makes every later boundary rule
enforceable. Two smaller fixes remove whole classes of silent breakage: move the ZITADEL service-account helper
out of `@noname/eval` so the runtime stops depending on the verification tooling (F2), and route all seven issuer
reads through the module that already owns the decision (F3). The seam assessment is the encouraging half of the
report: the domain `deps`-bag pattern is real and used, so the two collapsed seams (F5, F6) are exceptions
rather than the architecture.

---

## What is new, and what is a re-verification

| Finding | Status |
|---|---|
| F1 — 27-unit runtime cycle, 663/820 imports past the domain surface, `createApp` as the only ordering | **New evidence for a known-suspect boundary.** `CODEBASE-ARCHITECTURE-ANALYSIS.md` §8 lists source-level cycles as unanalysed and `A-04` proposes the rule without measuring the cost of adopting it. The same measurement appears as the Critical finding in the [tech debt assessment](TECH-DEBT-ASSESSMENT.md), which reads it as change cost; this document reads it as boundary ownership. They agree because they use one pass over the same graph. |
| F2 — a runtime domain imports `@noname/eval` (→ `playwright-core`) for a token helper | **New.** The package analysis recorded `server → eval` as a fan-out concern (`A-03`); the concrete inversion and its browser-library consequence were not identified. |
| F3 — issuer decision re-implemented in seven modules | **New.** |
| F4 — `domains/tenant` is the catalogue-manifest domain; `orgId` 422 vs `tenantId` 0 | **New.** |
| F5 — eval sweep cache bypasses the injected store | **New.** |
| F6 — `agent/zitadel-provisioning.ts` has no seam and no test | **New.** |
| F7 — client editor value cycle (4 files) | **New** (the 2026-11-27 package analysis recorded file sizes for these modules, not the cycle). |
| F8 — `@noname/seeding` depends on `@noname/client` without importing it | **New.** |

Deliberately not re-reported: the four hand-maintained route tables in the edge worker (`WRK-05`), the
`@noname/contracts` under-adoption (`A-02`/`WRK-06`), the dev-grade deploy posture and literal secret fallbacks
(`ANALYSIS-DEV-ONLY-SHORTCUTS.md`), the missing CI workflow, and the single-writer/outbox/workflow-kernel
absences recorded as root causes in the 2026-11-26 audit. Where a finding here leans on one of those, it cites
it rather than re-scoring it.

---

## Not verified

- **Runtime wiring.** The graph is static and source-level. No server was started, no request traced, no test run
  (the suite was started earlier in this session and did not finish; no pass/fail count is claimed).
- **Team ownership.** Absent from the repository, so the Conway check is unscored rather than negative.
- **Production exposure.** No deployment state was inspected; severity follows the code and its boundary
  obligations.
- **Dynamic imports.** Literal `import("…")` specifiers are resolved; a computed specifier would be invisible to
  the scanner and would therefore be missing from the graph. None was found, but the scan cannot prove absence.
- **Whether a cycle is exercised at runtime.** The named pairs are value imports, so they are evaluated; nothing
  here claims a cycle caused an incident.
