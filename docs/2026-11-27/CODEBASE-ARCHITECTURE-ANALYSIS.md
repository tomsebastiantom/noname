> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

﻿# Repository package analysis — 2026-11-27

> **Date:** 2026-11-27 · **Scope:** all 17 workspace packages under `packages/` (1,309 tracked `*.ts`/`*.tsx` files) · **Status:** analysis only; no source code changed.
> **Method:** static inspection of the tracked tree (`git ls-files`), `package.json` manifests, dependency edges, grep/count sampling, and direct reads of representative files. No build, test run, load test, or runtime verification was performed. Counts are reproducible with the commands noted inline.

---

## 1. Verdict

The repository is a **feature-rich modular monolith** with clear package boundaries on paper and uneven enforcement in code. The strongest parts are the explicit package split, the server domain layout (26 domains), and the presence of typed contracts/error primitives in isolated places. The main risks are **composition concentration** (`server` bootstrap + large domain services), **contract drift** across package boundaries, **weak machine gates** (most packages have no test script; root CI is absent from repo evidence), and **latent production-hardening gaps** already documented separately.

This is not a rewrite candidate. It is a consolidation candidate: shrink composition hubs, make package contracts executable, and add gates where the repo currently relies on convention.

---

## 2. Workspace snapshot

| Metric | Value | Evidence |
|---|---:|---|
| Workspace packages | 17 | `Get-ChildItem packages -Directory` |
| Tracked TS/TSX files | 1,309 | `git ls-files '*.ts' '*.tsx' | Measure-Object` |
| Server domains | 26 | `packages/server/src/domains/*` |
| Largest composition file | 992 lines | [`packages/server/src/bootstrap.ts`](../../packages/server/src/bootstrap.ts) |
| Largest server port file sampled | 627 lines | [`packages/server/src/domains/documents/ports.ts`](../../packages/server/src/domains/documents/ports.ts) |
| Largest domain service sampled | 957 lines | [`packages/server/src/domains/notifications/service.ts`](../../packages/server/src/domains/notifications/service.ts) |
| Largest workflow runner sampled | 852 lines | [`packages/server/src/domains/workflows/runner.ts`](../../packages/server/src/domains/workflows/runner.ts) |

### 2.1 Package size / script matrix

Source counts exclude `*.test.*`, `*.spec.*`, `*.stories.*`.

| Package | Src files | TS | TSX | Src lines | Test files | Internal deps | typecheck | lint | test | build | Private |
|---|---:|---:|---:|---:|---:|---:|:---:|:---:|:---:|:---:|:---:|
| `@noname/server` | 541 | 541 | 0 | 58,007 | 211 | 9 | yes | yes | yes | yes | yes |
| `@noname/client` | 291 | 169 | 122 | 34,511 | 21 | 8 | yes | yes | no | yes | yes |
| `@noname/eval` | 20 | 20 | 0 | 3,383 | 23 | 2 | yes | yes | no | no | yes |
| `@noname/extensions` | 15 | 11 | 4 | 2,944 | 3 | 2 | yes | yes | no | no | yes |
| `@noname/catalog` | 12 | 12 | 0 | 2,685 | 1 | 2 | yes | yes | no | no | yes |
| `@noname/seeding` | 7 | 7 | 0 | 2,391 | 3 | 7 | yes | yes | no | no | yes |
| `@noname/documents` | 15 | 15 | 0 | 2,255 | 9 | 1 | yes | yes | no | no | yes |
| `@noname/layout-defaults` | 3 | 3 | 0 | 2,145 | 0 | 3 | yes | yes | no | no | yes |
| `@noname/verticals` | 9 | 9 | 0 | 1,808 | 7 | 1 | yes | yes | no | no | yes |
| `@noname/browser-sdk` | 15 | 15 | 0 | 1,705 | 1 | 0 | yes | yes | no | yes | yes |
| `@noname/auth` | 17 | 17 | 0 | 1,420 | 12 | 1 | yes | yes | no | no | yes |
| `@noname/workers` | 20 | 20 | 0 | 1,414 | 13 | 3 | yes | yes | no | no | yes |
| `@noname/cli` | 2 | 2 | 0 | 447 | 0 | 1 | yes | yes | yes | yes | yes |
| `@noname/signing` | 4 | 4 | 0 | 237 | 1 | 0 | yes | yes | no | no | yes |
| `@noname/fixtures` | 3 | 3 | 0 | 126 | 0 | 0 | yes | yes | no | no | yes |
| `@noname/shared` | 4 | 4 | 0 | 115 | 2 | 0 | yes | yes | no | no | yes |
| `@noname/contracts` | 2 | 2 | 0 | 92 | 1 | 0 | yes | yes | no | no | yes |

**Observation:** every package exposes `typecheck` and `lint`; only `server` and `cli` expose `test`; build scripts exist only where a runtime artifact is expected (`server`, `client`, `browser-sdk`, `cli`). Test files exist in packages that do not expose a `test` script (`eval`, `extensions`, `documents`, `auth`, `workers`, `verticals`, `browser-sdk`, `signing`, `shared`, `contracts`, `catalog`, `seeding`). That creates a discoverability/gate gap: tests may exist but are not uniformly runnable from package-level contracts.

---
## 3. Dependency graph (internal)

Edges from `package.json` dependencies/devDependencies where target is `@noname/*`:

| From | To |
|---|---|
| `@noname/auth` | `@noname/signing` |
| `@noname/catalog` | `@noname/auth`, `@noname/shared` |
| `@noname/cli` | `@noname/eval` |
| `@noname/client` | `@noname/auth`, `@noname/browser-sdk`, `@noname/catalog`, `@noname/contracts`, `@noname/documents`, `@noname/extensions`, `@noname/layout-defaults`, `@noname/shared` |
| `@noname/documents` | `@noname/shared` |
| `@noname/eval` | `@noname/auth`, `@noname/catalog` |
| `@noname/extensions` | `@noname/catalog`, `@noname/documents` |
| `@noname/layout-defaults` | `@noname/catalog`, `@noname/documents`, `@noname/shared` |
| `@noname/seeding` | `@noname/auth`, `@noname/client`, `@noname/documents`, `@noname/fixtures`, `@noname/layout-defaults`, `@noname/server`, `@noname/verticals` |
| `@noname/server` | `@noname/auth`, `@noname/contracts`, `@noname/documents`, `@noname/eval`, `@noname/fixtures`, `@noname/layout-defaults`, `@noname/shared`, `@noname/signing`, `@noname/verticals` |
| `@noname/verticals` | `@noname/auth` |
| `@noname/workers` | `@noname/auth`, `@noname/documents`, `@noname/shared` |

```mermaid
graph LR
  auth --> signing
  catalog --> auth
  catalog --> shared
  cli --> eval
  client --> auth
  client --> browserSdk[browser-sdk]
  client --> catalog
  client --> contracts
  client --> documents
  client --> extensions
  client --> layoutDefaults[layout-defaults]
  client --> shared
  documents --> shared
  eval --> auth
  eval --> catalog
  extensions --> catalog
  extensions --> documents
  layoutDefaults --> catalog
  layoutDefaults --> documents
  layoutDefaults --> shared
  seeding --> auth
  seeding --> client
  seeding --> documents
  seeding --> fixtures
  seeding --> layoutDefaults
  seeding --> server
  seeding --> verticals
  server --> auth
  server --> contracts
  server --> documents
  server --> eval
  server --> fixtures
  server --> layoutDefaults
  server --> shared
  server --> signing
  server --> verticals
  verticals --> auth
  workers --> auth
  workers --> documents
  workers --> shared
```

### 3.1 Dependency observations

- **Server is a hub** (9 internal deps). Expected for composition, but it also imports `eval`, `fixtures`, and `layout-defaults` — packages that look like tooling/support, not core runtime contracts. This increases blast radius and startup coupling.
- **Client is a hub** (8 deps). Expected for an app shell, but it pulls `layout-defaults` and `extensions` directly, making UI composition sensitive to package-level changes.
- **Seeding depends on `server` and `client`**. Pragmatic for bootstrapping, but it makes seeding a high-coupling operational package rather than a narrow data/profile package.
- **Contracts is tiny and underused as a boundary**. Only server and client declare a dependency on `@noname/contracts`; the package exports edge schema contracts ([`packages/contracts/src/index.ts`](../../packages/contracts/src/index.ts)), which is good but narrow compared to the number of HTTP surfaces.
- **No package cycles are visible at package.json level**. Static manifest edges are acyclic in this snapshot; runtime/source-level cycles were not fully proven here (see "Not verified").

---
## 4. Per-package analysis

### 4.1 `@noname/server` (critical core)

**Role:** API/runtime composition root, domain services, routes, storage adapters, background workers, domain events.

**Evidence:** 541 src files / 58,007 lines / 211 test files; 26 domain directories; 992-line [`bootstrap.ts`](../../packages/server/src/bootstrap.ts); domain size leaders include `notifications` (104 files / 11,020 lines), `documents` (82 / 8,470), `auth` (68 / 6,905), `agent` (77 / 6,397), `workflows` (16 / 5,672).

**Strengths**
- Domain-oriented directory structure is consistent at top level (`index.ts/service.ts/ports.ts/routes/schema/adapters` appear in most domains).
- Central error types exist (`DomainError`, `NotFoundError`, `ValidationError`, etc.) in [`shared/domain-error.ts`](../../packages/server/src/platform/domain-error.ts) and a single Hono error mapper in [`shared/error-handler.ts`](../../packages/server/src/platform/error-handler.ts).
- Bootstrap registers observability/readiness/metrics endpoints and lifecycle hooks.

**Risks / smells**
- **God composition root.** `createApp()` in `bootstrap.ts` owns env checks, DB creation, domain construction, wiring, route registration, schedule handlers, report/export wiring, auth provisioning hooks, and worker startup in one 992-line function. This is a change-amplification hotspot.
- **Large services/ports.** `notifications/service.ts` (957 lines), `workflows/runner.ts` (852 lines), `documents/ports.ts` (627 lines) indicate concentrated behavior and wide interfaces.
- **Cross-domain imports exist.** Grep sample shows imports crossing domain boundaries (e.g. agent/mastra importing analytics/auth/documents/integrations/machines/secrets/collab). Some are expected orchestration; the risk is boundary erosion when "import neighbor domain internals" becomes normal.
- **Error model drift.** 193 `new Error(...)` throws in server domains (grep count) while a domain error taxonomy exists. Not every `new Error` is wrong, but it signals inconsistent failure semantics.
- **Empty catches / silent fallback risk.** 105 `catch {}` blocks in server src (89 under `domains/`, 14 under `shared`, 2 in `bootstrap.ts`). At this volume they require an explicit policy.
- **Localhost/dev defaults in server code.** 40 files contain `localhost`; several are tests or dev adapters, but some are runtime paths. See also [`ANALYSIS-DEV-ONLY-SHORTCUTS.md`](ANALYSIS-DEV-ONLY-SHORTCUTS.md).

**Rating:** High capability, high change risk. Primary refactor target is composition decomposition, not feature rewrite.

### 4.2 `@noname/client` (critical app shell)

**Role:** SPA/admin/storefront shell, route loading, catalog/extension composition, editor/admin surfaces.

**Evidence:** 291 src files / 34,511 lines / 21 test files; no `test` script. Large files include `AudiencesAdmin.tsx` (913), `FormsAdmin.tsx` (844), `RichTextTipTapEditor.tsx` (713), `EditorCanvas.tsx` (606), `use-app-page-loader.ts` (419).

**Strengths**
- Clear entrypoint ([`main.tsx`](../../packages/client/src/main.tsx)) with lazy editor loading and explicit auth callback branch.
- Uses `@noname/contracts` edge schema types in loader path ([`use-app-page-loader.ts`](../../packages/client/src/platform/use-app-page-loader.ts)), which is the right direction.

**Risks / smells**
- **No package test script despite 21 test files.** Confidence and CI behavior are ambiguous.
- **Large UI orchestration files.** Several admin/editor components are 600–900+ lines.
- **App loader complexity.** `use-app-page-loader.ts` handles auth gating, session checks, MFA redirects, catalog manifest loading, schema fetch, render mode branching, preview/audience override, observability sync, and render receipt posting.
- **Silent catches.** 34 empty catches in client src.
- **Localhost coupling in runtime UX/auth.** 15 files include localhost; some are user-facing fallbacks/messages and OAuth redirect composition.

**Rating:** Product-critical, UX-rich, but under-gated. Needs test gate + decomposition of loader/admin mega-components.

### 4.3 `@noname/eval`

**Role:** Evaluation/check framework for storefront/gate verification; used by CLI and server.

**Evidence:** 20 src files / 3,383 lines / 23 test files; no `test` script; depends on auth/catalog.

**Strengths**
- High test-file count relative to source size.
- Separated as a package, allowing CLI/server reuse.

**Risks / smells**
- **No `test` script** despite 23 test files.
- **No build script**; consumers rely on TS source/transpilation conventions.
- **Large check implementation.** `checks/browser.ts` is 638 lines (largest-file scan), a likely concentration point for brittle browser assertions.

**Rating:** Useful quality tool, but its own quality gate is underspecified.
### 4.4 `@noname/extensions`

**Role:** Extension/runtime components, including commerce storefront/admin UI pieces.

**Evidence:** 15 src files / 2,944 lines / 3 test files; 4 TSX files; depends on catalog/documents.

**Strengths**
- Small package with clear domain focus.

**Risks / smells**
- **Large UI files.** `commerce/orders-admin.tsx` (841 lines) and `commerce/storefront-components.tsx` (553 lines).
- **Low test density.** 3 test files for 15 src files, and no `test` script.
- **Boundary risk.** Extensions run close to trust/rendering boundaries; this package should have explicit security/contract tests around manifest/props/action handling — not verified here.

**Rating:** Moderate size, high leverage. Needs stronger tests around extension contract and UI state.

### 4.5 `@noname/catalog`

**Role:** Catalog schemas/types/helpers for UI/component definitions.

**Evidence:** 12 src files / 2,685 lines / 1 test file; depends on auth/shared.

**Strengths**
- Central location for catalog concerns.
- Has typecheck/lint scripts.

**Risks / smells**
- **Very low test coverage signal.** 1 test file for 2,685 lines.
- **Contract authority risk.** Catalog is a key boundary package; validation-on-write and schema-as-source should be treated as required invariants.

**Rating:** Small but structurally important; under-tested for its impact.

### 4.6 `@noname/seeding`

**Role:** Demo/platform/commerce seed profiles and initialization data.

**Evidence:** 7 src files / 2,391 lines / 3 test files; depends on auth/client/documents/fixtures/layout-defaults/server/verticals.

**Strengths**
- Isolates seed logic from runtime request paths.
- Has tests.

**Risks / smells**
- **Highest internal dependency fan-out (7).** Seeding is coupled to nearly every major domain package.
- **Large profile files.** `profiles/commerce/index.ts` (853) and `profiles/platform/index.ts` (727).
- **Operational sharp edges.** Seed scripts are powerful; idempotency/dry-run semantics need careful verification before production-like use.

**Rating:** Useful, but dangerous when treated casually. Keep strictly dev/staging scoped.

### 4.7 `@noname/documents`

**Role:** Document/content schemas, refs, locale utilities, catalog-prop helpers.

**Evidence:** 15 src files / 2,255 lines / 9 test files; depends on shared only.

**Strengths**
- Focused dependency surface.
- Reasonable test-file count.
- Provides shared document vocabulary used across server/client/extensions.

**Risks / smells**
- **Wide type surface.** [`documents/ports.ts`](../../packages/server/src/domains/documents/ports.ts) shows documents as a shared kernel for many document types. Powerful, but can become a god-port.
- **Schema evolution discipline needed.** Any document shape change has cross-package blast radius.

**Rating:** Healthy package shape; main risk is becoming a central dumping ground.

### 4.8 `@noname/layout-defaults`

**Role:** Default layout specs/labels/catalogue for seeding/runtime defaults.

**Evidence:** 3 src files / 2,145 lines / 0 test files; depends on catalog/documents/shared.

**Strengths**
- Simple package structure.
- Pure data/spec focus.

**Risks / smells**
- **No tests for 2,145 lines.** A regression in defaults can break first-run/admin/storefront experiences silently.
- **Data-heavy concentration.** Large spec/label files make review difficult; diff noise can hide semantic regressions.

**Rating:** Small by file count, large by impact. Add tests before editing.

### 4.9 `@noname/verticals`

**Role:** Vertical-specific commerce capabilities/machine guards/activity projectors.

**Evidence:** 9 src files / 1,808 lines / 7 test files; depends on auth.

**Strengths**
- Clear vertical boundary.
- Test presence around capabilities.

**Risks / smells**
- **Very large capability file.** `commerce/capabilities.ts` is 1,186 lines — highest in repo by sampled largest-file scan.
- **Cross-layer coupling risk.** If verticals grow by importing server internals rather than narrow contracts, they become hard to reuse/version.
- **Refund/order lifecycle complexity.** Prior audits identified high-severity lifecycle/refund ordering concerns; this package warrants focused invariant tests.

**Rating:** High-value domain package; should be split by capability/group and protected by invariant tests.
### 4.10 `@noname/browser-sdk`

**Role:** Client-side observability/analytics/flags/replay/trace SDK.

**Evidence:** 15 src files / 1,705 lines / 1 test file; no internal deps; has build script.

**Strengths**
- Isolated package with no internal workspace deps.
- Build script exists.

**Risks / smells**
- **Only 1 test file for 15 source files.** SDKs need contract tests for payload shape, redaction, consent, retry/offline behavior.
- **Privacy/compliance surface.** Any change here can create data exposure.
- **Versioning/release discipline.** Public-ish SDK behavior needs compatibility checks even if package is private.

**Rating:** Small but sensitive. Treat as security/privacy-sensitive library.

### 4.11 `@noname/auth`

**Role:** Shared auth primitives: permissions, guards, signing, edge assertions, JWT/userinfo helpers.

**Evidence:** 17 src files / 1,420 lines / 12 test files; depends on signing.

**Strengths**
- Good test-file density (12 tests / 17 src).
- Small, focused dependency.
- Centralizes permission vocabulary.

**Risks / smells**
- **Security-critical blast radius.** Bugs here affect server, workers, client, eval, seeding, verticals.
- **Policy complexity.** Role/permission expansion and edge assertion flows are easy to regress; tests should include deny-by-default and cross-tenant cases.

**Rating:** Foundational and relatively healthy; maintain strict review discipline.

### 4.12 `@noname/workers`

**Role:** Edge/runtime workers, proxy/public-route handling, HMAC/auth helpers.

**Evidence:** 20 src files / 1,414 lines / 13 test files; depends on auth/documents/shared.

**Strengths**
- Test files present.
- Focused scope compared to server.

**Risks / smells**
- **No package test script** despite 13 tests.
- **High-trust boundary.** Workers sign/forward identity and shape public traffic; security regressions are high impact.
- **Localhost/dev config bleed risk.** Worker code/config has had dev-only values in the past; production env overlay discipline is important.

**Rating:** Small, sensitive. Needs explicit test/build/release gate.

### 4.13 `@noname/cli`

**Role:** Developer/operator command wrapper (`init`, `dev`, `status`, `eval`).

**Evidence:** 2 src files / 447 lines / 0 test files; has `test` script (`vitest run --passWithNoTests`) and build script; depends on eval.

**Strengths**
- Small surface.
- Delegates eval logic to `@noname/eval`.

**Risks / smells**
- **No tests, pass-with-no-tests enabled.** Green test run can be meaningless.
- **Duplicate command surface.** CLI overlaps with root scripts and `scripts/*`; drift is likely.
- **User-facing operational behavior.** CLI errors/flags need snapshot/contract tests.

**Rating:** Low code volume, medium drift risk.

### 4.14 `@noname/signing`

**Role:** Cryptographic signing/canonicalization helpers.

**Evidence:** 4 src files / 237 lines / 1 test file; no internal deps.

**Strengths**
- Very small, isolated, no deps.
- Security-sensitive logic is concentrated.

**Risks / smells**
- **Small test surface for crypto-adjacent code.** Needs vectors/fuzz/property-like cases for canonicalization and verification.
- **API clarity.** Callers must understand what bytes are signed vs what envelope means.

**Rating:** Good shape, needs stronger verification depth.

### 4.15 `@noname/fixtures`

**Role:** Test/demo fixtures used outside tests (including seeding/server).

**Evidence:** 3 src files / 126 lines / 0 tests; no deps.

**Strengths**
- Tiny and simple.

**Risks / smells**
- **Not test-only in practice.** Imported by seeding/server package manifests; fixture changes can affect seeded/demo behavior.
- **No tests.** Cheap to add sanity tests/snapshots.

**Rating:** Low risk, but not harmless test data — treat as shared dependency.

### 4.16 `@noname/shared`

**Role:** Tiny pure shared helpers (slug, comms provider ids, scalar coercion).

**Evidence:** 4 src files / 115 lines / 2 test files; no deps.

**Strengths**
- Matches its own admission rule mostly: pure, dependency-free, tiny.
- Tests exist.

**Risks / smells**
- **Naming collision with `server/src/shared`.** Two "shared" concepts can confuse placement.
- **Domain vocabulary leakage risk.** `comms-providers` is domain vocabulary; keep under review so shared doesn't become a dumping ground.

**Rating:** Healthy utility kernel; guard its boundaries.

### 4.17 `@noname/contracts`

**Role:** Shared wire contracts (currently edge schema).

**Evidence:** 2 src files / 92 lines / 1 test file; no deps.

**Strengths**
- Right pattern: zod schema + inferred types.
- Already used by server/client edge paths.

**Risks / smells**
- **Too small for the problem it should solve.** One contract area exists while many HTTP surfaces remain ad hoc.
- **Adoption gap.** Contracts package cannot prevent drift unless route handlers and clients both import and enforce it.

**Rating:** Correct direction, under-adopted.

---
## 5. Cross-cutting findings

### 5.1 Architecture

| ID | Severity | Finding | Evidence | Why it matters | Recommendation |
|---|---|---|---|---|---|
| A-01 | S1 | Composition root concentration | [`packages/server/src/bootstrap.ts`](../../packages/server/src/bootstrap.ts) is 992 lines and wires most domains/services/routes/workers | Change amplification; high regression risk; hard to test in isolation | Extract per-domain registration modules with typed dependency bags; keep bootstrap thin |
| A-02 | S1 | Contracts under-adopted across HTTP boundaries | `@noname/contracts` has 2 src files / 92 lines; only server/client depend on it | Drift between server responses and client assumptions accumulates silently | Add contract-per-surface starting with flags/audiences/documents/notifications; enforce in route tests |
| A-03 | S2 | Server is a dependency hub with tooling/support packages | server deps include `eval`, `fixtures`, `layout-defaults` | Runtime core becomes coupled to non-runtime concerns | Move tooling-only deps behind dev/test entrypoints or explicit plugin/bootstrap modules |
| A-04 | S2 | Domain boundary erosion by cross-domain internal imports | cross-domain import samples from `agent/mastra/*` to analytics/auth/collab/documents/integrations/machines/secrets | "Modular monolith" turns into reachable-anything monolith | Allow imports only through domain public ports/index; add architecture lint/test |
| A-05 | S2 | Shared-kernel ambiguity | `@noname/shared` (package) vs `packages/server/src/platform` (66 files) | Developers place helpers in wrong layer; accidental coupling | Rename server shared to `platform`/`infra` and document package admission rules with a check |

### 5.2 Code quality / maintainability

| ID | Severity | Finding | Evidence | Why it matters | Recommendation |
|---|---|---|---|---|---|
| Q-01 | S2 | Large files concentrate behavior | 1,186-line `verticals/commerce/capabilities.ts`; 957-line notifications service; 913/844-line admin screens; 852-line workflows runner | Hard to review, test, and safely change | Split by responsibility; cap new growth with file-size/complexity guardrails where meaningful |
| Q-02 | S2 | Inconsistent error taxonomy usage | 193 `new Error(...)` in server domains; domain error classes exist in `shared/domain-error.ts` | Clients/operators get inconsistent status/code semantics; observability loses signal | Prefer domain errors at boundaries; lint for raw `Error` in domain/service layers with exceptions |
| Q-03 | S2 | Silent catches are common | 105 empty catches in server src; 34 in client src | Failures become invisible; debugging/prod incidents take longer | Replace with typed handling or `// best-effort: reason` + metric/log; lint empty catch blocks |
| Q-04 | S3 | Type escape hatches remain | 170 `as unknown as` in server src; 18 in client src (grep count) | Type system can be bypassed at risky boundaries | Track count, require justification comment, and ban in new code except adapter edges |
| Q-05 | S3 | Contracts package is a seed, not a system | `contracts/src/index.ts` exports only edge schema | Duplicate request/response types reappear elsewhere | Define contract ownership rule: every external HTTP shape has one zod schema |

### 5.3 Testing / release gates

| ID | Severity | Finding | Evidence | Why it matters | Recommendation |
|---|---|---|---|---|---|
| T-01 | S1 | Package-level test gates are inconsistent | Test files exist in many packages but only server/cli expose `test` scripts | Behavior may be untested in routine workflows/CI | Add `test` script to every package with tests; add root CI running package tests/workspace projects |
| T-02 | S2 | Some packages have zero tests despite size/impact | `layout-defaults` 2,145 lines / 0 tests; `client` 34,511 / 21 tests; `catalog` 2,685 / 1 | Regressions slip through UI/schema/defaults | Add smoke/contract tests: layout-defaults shape validation, catalog schema invariants, client loader/admin route smoke |
| T-03 | S2 | CLI test script passes with no tests | `@noname/cli` script: `vitest run --passWithNoTests`; 0 test files | False confidence | Add minimal CLI flag/help/exit-code tests; remove pass-with-no-tests |
| T-04 | S3 | Verification scripts are not standardized | many packages have typecheck/lint but no build/test; no repo CI file inspected in this pass | "Green" means different things per package | Define minimum package contract: `typecheck`, `lint`, `test` (or explicit `test:none` with reason), `build` when artifact exists |

### 5.4 Security / operations / runtime

| ID | Severity | Finding | Evidence | Why it matters | Recommendation |
|---|---|---|---|---|---|
| O-01 | S1 | Dev/prod hardening gaps already identified | existing [`ANALYSIS-DEV-ONLY-SHORTCUTS.md`](ANALYSIS-DEV-ONLY-SHORTCUTS.md) documents literal secret fallbacks, localhost redirects, dev-mode deploy posture | Real prod deployment can be silently insecure/broken | Execute that document's fix order before production exposure; add boot-time production env assertions |
| O-02 | S2 | Localhost strings present in runtime packages | 40 server files, 15 client files, plus catalog/workers contain `localhost` (grep) | Some are benign defaults/tests; others can leak into behavior or UX | Classify each occurrence: dev-only/test-only/runtime; eliminate runtime fallbacks in prod builds |
| O-03 | S2 | Edge/worker/auth boundaries are high trust and concentrated | workers/auth/signing packages are small but security-critical; server bootstrap wires secrets/tokens/providers | A small defect can become tenant-wide | Add explicit threat-model tests: signature verification, tenant binding, replay/idempotency, secret-required boot |
| O-04 | S3 | Observability exists, but client package lacks test gate | browser-sdk has 1 test file; client has no test script; observability init is in client bootstrap | Silent telemetry regressions reduce incident response ability | Add SDK contract tests and client smoke test for observability boot/no-op modes |

---
## 6. Package risk heatmap

| Package | Architectural risk | Code-quality risk | Test/gate risk | Security/ops risk | Overall |
|---|---:|---:|---:|---:|---|
| server | High | High | Medium | High | **High** |
| client | High | High | High | Medium | **High** |
| workers | Medium | Medium | High | High | **High** |
| extensions | Medium | Medium | High | Medium | **Medium-High** |
| catalog | Medium | Medium | High | Medium | **Medium-High** |
| verticals | Medium | High | Medium | Medium | **Medium-High** |
| layout-defaults | Low | Medium | High | Low | **Medium** |
| browser-sdk | Low | Medium | High | High | **Medium-High** |
| eval | Low | Medium | High | Low | **Medium** |
| seeding | Medium | Medium | Medium | Medium | **Medium** |
| auth | Low | Low | Medium | High | **Medium** |
| contracts | Low | Low | Medium | Low | **Medium** (under-adopted) |
| documents | Medium | Medium | Medium | Low | **Medium** |
| cli | Low | Low | High | Low | **Low-Medium** |
| signing | Low | Low | Medium | High | **Medium** |
| fixtures | Low | Low | Medium | Low | **Low** |
| shared | Low | Low | Medium | Low | **Low** |

Overall is qualitative: impact × likelihood × detectability.

---

## 7. Prioritized remediation backlog

### P0 (this week) — prevent silent failure / security drift

1. **Make prod misconfiguration loud.** Implement the boot-time env assertion and secret-fallback removal from [`ANALYSIS-DEV-ONLY-SHORTCUTS.md`](ANALYSIS-DEV-ONLY-SHORTCUTS.md).
2. **Standardize test scripts.** Every package with tests gets a `test` script; root workflow runs them. Remove `--passWithNoTests` where it hides absence.
3. **Contract-first boundary for edge/admin critical endpoints.** Expand `@noname/contracts` beyond edge schema; parse responses in client, validate payloads in server.

### P1 (next 2–4 weeks) — reduce change amplification

4. **Break up `server/bootstrap.ts`.** Move domain wiring into per-domain registration modules with typed dependency bags.
5. **Split mega-files by behavior.** Start with `verticals/commerce/capabilities.ts`, `notifications/service.ts`, `use-app-page-loader.ts`, and large admin screens.
6. **Empty-catch policy.** Allow only commented best-effort catches; log/metric or rethrow otherwise.

### P2 (quarter) — institutionalize boundaries

7. **Architecture tests.** Enforce no cross-domain internal imports, no client fetch outside API wrapper without contract, no runtime localhost fallback in production mode.
8. **Schema-as-source for catalog/contracts.** Generate types from zod schemas where possible; validate writes at boundaries.
9. **Package ownership docs.** For each package: purpose, public API, forbidden imports, test command, and release expectations.

---

## 8. Not verified

- **Runtime behavior.** No tests/builds were executed in this pass; findings are static.
- **Source-level import cycles.** Package.json edges are acyclic, but TS import graph cycles were not fully analyzed.
- **Dead code.** Exports with zero runtime consumers were not exhaustively proven.
- **Actual CI behavior.** No GitHub Actions/workflow files were inspected here; the "no CI gate" statement is limited to observed package scripts and prior audit context.
- **Whether all localhost references are harmful.** Many are test/dev fixtures; classification requires per-file intent review.
- **Security exploitability.** No authz/secret/webhook exploit attempts were run; security notes are risk signals, not confirmed vulnerabilities.

---

## 9. Suggested next checks (cheap, high value)

```powershell
# Raw Error usage in server domains
git grep -n "new Error(" -- packages/server/src/domains

# Empty catches in src (track trend)
git grep -n "catch {" -- "packages/*/src"

# Type escape hatches
git grep -n "as unknown as" -- "packages/*/src"

# Contract adoption surface
git grep -rn "@noname/contracts" -- packages

# Package test contract gaps (packages with test files but no test script)
# automate as scripts/audit/package-gates.ts
```

---

## 10. Relationship to existing docs

- [`docs/2026-11-26/code-audit/README.md`](../2026-11-26/code-audit/README.md) — comprehensive prior audit (190 findings / 12 root causes). This document is a fresh package-level snapshot, not a replacement.
- [`docs/2026-11-27/ANALYSIS-DEV-ONLY-SHORTCUTS.md`](ANALYSIS-DEV-ONLY-SHORTCUTS.md) — production-hardening/dev-shortcut findings; P0 here depends on it.
- [`docs/2026-11-26/BUILD-STATUS.md`](../2026-11-26/BUILD-STATUS.md) — build/register status; consult before implementation planning.

*End of analysis.*
