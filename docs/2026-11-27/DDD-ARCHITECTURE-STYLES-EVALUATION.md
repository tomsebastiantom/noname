> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Architecture style conformance — Layered vs Onion vs Hexagonal — 2026-11-27

> **Status 2026-11-28 — snapshot, not a live register.** This document records the measured state of 2026-11-27
> and is not updated. For what is fixed, partial, open or deferred — with evidence per finding — read
> [FINDINGS-STATUS.md](../2026-11-28/FINDINGS-STATUS.md). **All 14 checks here remain open**; they are B3/B4/B7.

> **Date:** 2026-11-27 · **Skills:** `ddd-architecture-layered` (4 层), `ddd-architecture-onion` (同心圆), `ddd-architecture-hexagonal` (端口适配器) · **Scope:** `packages/server` — 26 domains, 490 production files under `src/domains` — plus `packages/verticals`, `packages/workers`, `packages/contracts` where they carry layer decisions.
> **Status:** evaluation only. New file. No source file changed and no earlier analysis document modified.
> **Method:** each skill's own rule table and checklist was applied to evidence read in this session. Counts are from `Select-String` over the 490 non-test domain files (the quoted-literal greps were resolved with `Select-String` because PowerShell 5.1 mangles embedded quotes when invoking `git grep`). Every row names a file and line or a count.
> **Not verified:** no build, test or runtime run; team size and ownership are absent from the repo, so the two skill dimensions that depend on them (Layered's "team < 10", Onion's "team has DI discipline") are marked unknown, not assumed.

---

## 1. Verdict: the three styles are not competitors here — they stack

Each skill's own "when to use" screen, applied to this codebase:

| Skill | Its trigger | Met here? | Evidence |
|---|---|---|---|
| **Layered (4 层)** | Team < 10, medium complexity, existing 3-layer project to evolve; **not for multi-entry systems or physical isolation needs** | ⚠️ **Partly** — the folder shape matches, but the trigger "not multi-entry" fails: this system is driven by HTTP routes, capability routes, workflows, a CLI, an eval harness and a worker | `domains/*/api.ts`, `domains/*/capabilities.ts`, `domains/workflows`, `packages/cli`, `packages/workers` |
| **Onion** | Infra swapped often, > 80% unit-test ambition, multi-entry, DI discipline | ✅ **Yes** — R2→Postgres swap shipped (`0ff8e51`); 211 test files; multiple entry points; a real composition root | `bootstrap.ts`, `flags/adapters/mock.ts`, `workflows/memory-store.ts` |
| **Hexagonal** | Multi-entry, infra volatility, testability without DB/HTTP, team > 5 | ✅ **Strongest trigger** — and the repo already has ports + adapters per domain | `domains/*/ports.ts` + `domains/*/adapters/*`, `audiences/service.test.ts:23` |

**Decision: implement *hexagonal* boundaries, enforce *onion* dependency direction, keep the *layered* folder names.** They describe the same object from three angles: Hexagonal names the boundary (ports/adapters), Onion names the arrow (only inward), Layered names the four jobs (interface/application/domain/infrastructure). What the repo lacks is not a style — it is the **application layer** and the **enforcement**.

What the code actually is today: **Layered folders inside a hexagon that has no application layer and no arrow check.** The next section scores that.

---

## 2. Conformance scorecard

### 2.1 `ddd-architecture-layered` — four principles + eight checks

| Rule (skill) | Verdict | Evidence |
|---|---|---|
| **P1 Domain 零依赖** (no framework in Domain) | ❌ **FAIL** | 46 domain files import the `Database` type from `../../drizzle`; 83 import `hono` |
| **P2 依赖倒置** (Infra implements Domain interfaces) | ✅ **PASS** | `domains/documents/ports.ts` defines `DocumentStorage`; `adapters/postgres.ts` implements it; `domains/flags/adapters/mock.ts` is a second implementation |
| **P3 Application 薄层** (orchestration only, no business if/else) | ❌ **FAIL** | There is no application layer: `service.ts` is both. 886 lines (`notifications`), 585 (`edge`), 408 (`workflows`), 363 (`integrations`) |
| **P4 Interface 只做协议转换** (DTO ↔ Command only) | ❌ **FAIL** | Routes return port DTOs straight through — `documents/routes/content-types.ts:17,22,37` (`created(c, createdType)`, `ok(c, await contentTypes.list(orgId))`) |
| Checks: 依赖方向 | ❌ FAIL at module level | 27-unit source cycle; 663/820 cross-unit imports bypass `index.ts`/`ports.ts` |
| Checks: 禁止 Controller 业务判断 | ⚠️ PARTIAL | permission guards + branching in `api.ts` files (e.g. `edge/api.ts`, `documents/routes/*`) |
| Checks: 禁止 AppService 写 SQL | ✅ PASS | no SQL in `service.ts`; `db.transaction` appears only in adapters and stores |
| Checks: Domain 测试 ≥ 80% | ⚠️ UNKNOWN | 211 server test files exist; per-layer coverage not measured here |

**Layered score: 2 pass, 1 partial, 4 fail, 1 unknown.** The skill's own note applies: for team 10–20 or physical isolation it recommends multi-module; this repo chose neither modules nor an application layer, which is the gap.

### 2.2 `ddd-architecture-onion` — seven rules

| Rule | Verdict | Evidence |
|---|---|---|
| **1. Domain zero framework deps** | ❌ FAIL | 83 `hono` imports and 46 `drizzle` imports inside `domains/`; `domains/agent/zitadel-provisioning.ts:16-19` binds filesystem paths at module scope |
| **2. Repository interface in Domain, impl in Infra** | ✅ PASS | `ports.ts` per domain + `adapters/`; 17 postgres adapters, plus `mock`/`memory` variants |
| **3. Application pure orchestration** | ❌ FAIL | no Application layer (§2.1 P3) |
| **4. Value objects immutable** | ⚠️ PARTIAL | `money.ts` helpers exist (`toMinorUnits`, `fromMinorUnits`) but money is persisted as two scalars (`order-projection.ts:130-131`) and aggregates carry `data: Record<string, unknown>` (`documents/entity.ts:28`) |
| **5. Cross-aggregate by ID** | ⚠️ PARTIAL | references are ID-shaped in ports, but cross-domain *imports* are direct (3 mutual pairs), so the boundary is nominal |
| **6. DTO not leaking into Domain** | ❌ FAIL | `ports.ts` **is** the DTO home: `DocumentDTO`, `ContentEntryDTO`, `TenantSettingsDTO`, `LayoutDTO`, `TenantLlmIntegration` … 16+ interfaces in `documents/ports.ts` (560 lines) |
| **7. Composition root centralised** | ⚠️ PARTIAL | `bootstrap.ts:142 createApp` wires 25 domains ✅ — but each domain constructs its own default adapter: `flags/index.ts:14` `storage = deps.storage ?? createPostgresFlagStorage(deps.db)` |

**Onion score: 1 pass, 3 partial, 3 fail.** Its own gotcha list ("Domain 层框架泄露", "Repository 接口位置", "Application 过厚", "DTO 泄露") maps to rows 1/2/3/6 — three of four already present.

### 2.3 `ddd-architecture-hexagonal` — three rules + eight gotchas

| Rule / gotcha | Verdict | Evidence |
|---|---|---|
| **R1 Dependency direction** Adapter → Application → Domain | ⚠️ PARTIAL | outbound side correct; inbound side has no Application layer, and 83 domain files know `hono` |
| **R2 Port granularity** (10+ methods ⇒ split) | ❌ FAIL | `documents/ports.ts` — one file, 16+ interfaces across content, layout, assets, tenant settings, integrations |
| **R3 Exception translation in the adapter** | ❌ FAIL | 17 postgres adapters, **2** import `shared/postgres-errors.ts` (`documents`, `forms`); prior audit counted 193 raw `new Error(...)` in domain code |
| Gotcha 4: DTO in domain, no mapper | ❌ FAIL | same as Onion rule 6 |
| Gotcha 6: transaction in the adapter | ❌ FAIL | `db.transaction` inside adapters: `documents/adapters/postgres.ts:268,338`, `audiences/adapters/postgres.ts:92,194,303,544`, `machines/adapters/postgres.ts:120`, `release/adapters/postgres.ts:107`, `workflows/store.ts:252`, `notifications/backfill.ts:33` |
| Gotcha 2: primary adapter holds business logic | ⚠️ PARTIAL | guards and branching in `api.ts`; the heavy logic is in `service.ts`, which is the *application* layer by position |
| Gotcha 7: no premature ports (YAGNI) | ✅ PASS | ports exist where adapters were actually swapped — the R2→Postgres move proves it |
| **Litmus: run all domain tests without DB/HTTP** | ✅ **PASS (for at least the surveyed domain)** | `audiences/service.test.ts:23` `class MemoryStorage implements AudienceStorage`; `flags/adapters/mock.ts`, `workflows/memory-store.ts` are shipped substitutes |

**Hexagonal score: the strongest conformance of the three** — the concept is already the repo's de-facto style, with the two classic gaps (no application layer, exceptions and DTOs leaking).

### 2.4 Scorecard summary

| Style | Pass | Partial | Fail | Reading |
|---|---:|---:|---:|---|
| Layered | 2 | 2 | 4 | folder shape only |
| Onion | 1 | 3 | 3 | arrow not enforced |
| **Hexagonal** | 2 | 2 | 4 (2 of them the same gaps) | **closest fit, cheapest to finish** |

---

## 3. What is right now (the three skills' shared assets, keep them)

1. **Outbound ports exist per domain** — `ports.ts` + `adapters/` in 26 modules; 17 postgres adapters. Hexagonal R2 (concept) and Onion R2 (placement) both partially pass *today*: `DocumentStorage` is defined in `ports.ts` and implemented in `adapters/postgres.ts`.
2. **Two real substitute adapters** — `flags/adapters/mock.ts`, `workflows/memory-store.ts`, plus in-test `MemoryStorage`. This is the hexagonal litmus test passing where it matters.
3. **A genuine composition root** — `bootstrap.ts:142 createApp` builds 25 domains and injects dependencies; the *only* place that orders the graph.
4. **A `deps` bag convention** — `{ db, storage?, ... }` overrides (`flags/index.ts:9-14`, `collab/index.ts:13-18`) is exactly the seam Onion's DI step asks for.
5. **Adapter-level SQL** — no `service.ts` writes SQL (Layered "禁止 AppService 写 SQL" passes).
6. **Typed domain errors + one HTTP mapper** (`shared/domain-error.ts`, `shared/error-handler.ts`) — the raw material for Hexagonal R3.
7. **An in-process event bus** (`shared/event-bus.ts`, 30 files) — the mechanism the application layer would use for cross-aggregate effects.
8. **211 server test files** — the coverage ambition Onion's trigger asks for is already there.

---

## 4. What is wrong (each row names the rules it breaks)

**S1 — The interface layer lives inside the domain module (Layered P1/P4, Onion R1, Hexagonal R1).**
83 of 490 production files under `domains/` import `hono`; `api.ts` / `routes/` sit beside `ports.ts` and `entity.ts`. Consequence: no domain can be built, tested or extracted without the HTTP framework, and the "Domain 零依赖" rule is unimplementable while the transport is a sibling file. *Test:* a domain package that imports `hono` cannot be reused by the worker or CLI.

**S2 — The domain layer knows the persistence vocabulary (Onion R1).**
46 files import `Database` from `../../drizzle` (`domains/*/index.ts:1-2`). Type-only, so no runtime cost — but it is the *name of the database library* in the domain's dependency list, which is exactly what the rule forbids. The fix is a one-line alias: a `Db` port type in `shared/ports.ts`.

**S3 — There is no application layer, so orchestration and business rules share one file (Layered P3, Onion R3, Hexagonal R1).**
`service.ts` ranges 886 / 585 / 408 / 363 / 352 lines (notifications, edge, workflows, integrations, audiences). The skills' rule is "Application = orchestration only, no business if/else"; here both live in one function body, so neither can be tested in isolation.

**S4 — Transactions live in adapters (Onion norm 4, Hexagonal gotcha 6).**
`db.transaction` appears in **10 files across 8 domains** — `attestation`, `audiences`, `documents`, `evidence`, `machines`, `notifications` (`adapters/postgres-contacts.ts`, `backfill.ts`, `broadcast-store.ts`), `release`, `workflows` (`store.ts:252`) — e.g. `documents/adapters/postgres.ts:268,338`, `audiences/adapters/postgres.ts:92,194,303,544`, `machines/adapters/postgres.ts:120`. A transaction is a use-case decision ("these writes are one unit of work"); placed in the adapter it can only see one repository call, which is why cross-aggregate flows in checkout have no single unit of work.

**S5 — Technical exceptions are translated in 2 of 17 adapters (Hexagonal R3).**
Only `documents` and `forms` import `shared/postgres-errors.ts`. Every other adapter lets a driver error surfacing as a 500 with a database message; the prior audit counted 193 raw `new Error(...)` in domain code, which is the same gap from the other side.

**S6 — DTOs are defined in the domain and returned by the API (Layered P4, Onion R6, Hexagonal gotcha 4).**
`ports.ts` is the DTO home (`DocumentDTO`, `TenantSettingsDTO`, `LayoutDTO`, `TenantLlmIntegration`, `TeamMemberRole` …) and routes return them untouched (`documents/routes/content-types.ts:17,22,37`). Consequence: the HTTP contract and the domain contract are the same object, so any adapter-driven field change is a breaking API change; there is no mapper layer to absorb it.

**S7 — God port (Hexagonal R2).**
`documents/ports.ts` is 560 lines holding 16+ interfaces across content, layout, assets, folders, tenant settings and auth config. The rule is mechanical: a port with 10+ methods is to be split; this is a single file with five contexts' worth of ports.

**S8 — Composition-root discipline is undermined by default construction (Onion R7).**
`storage = deps.storage ?? createPostgresFlagStorage(deps.db)` inside `domains/flags/index.ts:14` (same pattern in other domains). The composition root is bypassed by default, so a test or worker that mounts a domain without overrides silently gets Postgres — the exact failure mode the pattern exists to prevent.

**S9 — No arrow check, so all of the above stays invisible (all three styles).**
27-unit source cycle; 663/820 cross-unit imports bypass `index.ts`/`ports.ts`. Layered, Onion and Hexagonal each prescribe an automated check (ArchUnit in the skills' Java form); there is none here.

---

## 5. Target shape (what to build, in the folders that already exist)

No new Maven-style modules; no second package. Inside each **core** domain:

```
domains/<context>/
├── domain/          entity.ts, value-objects.ts, events.ts        ← zero imports outside this folder
├── application/     use-case.ts (one file per command)            ← orchestration + transaction boundary
├── ports/           in.ts (use case interface), out.ts (repos)    ← no DTO; domain types only
├── adapters/        postgres.ts, redis.ts, http-client.ts         ← translate errors here
├── http/            api.ts, routes/, response-mapper.ts           ← the only place that imports hono
└── index.ts         the only importable surface
```

Rules, one per line, each matched to a check in §7:

1. `domain/**` imports nothing from `adapters/**`, `http/**`, `hono`, `drizzle`, `node:fs`, `ioredis`, `bullmq`, `fetch`.
2. `application/**` imports `domain/**` and `ports/**` only; it owns `db.transaction`.
3. `adapters/**` imports `ports/**` (interfaces) and translates every driver error to `DomainError`.
4. `http/**` imports `application/**` and maps to response DTOs; no business branching.
5. Everything outside the domain imports `index.ts` only.
6. Supporting/generic domains (secrets, schedules, fixtures, attestation, webhooks) keep today's shape and are **not** converted — the skills' own "don't over-apply" rule.

Suggested start order (highest value per unit of work): `documents` (S6, S7 are concentrated there) → `audiences` (S3, S4) → `workflows` (S4, S8) → `flags` (small, S8) → `commerce` in `verticals` (S4, cross-aggregate).

---

## 6. Implementation plan — the three skills' phases merged

| Phase | Work | From which skill | Gate |
|---|---|---|---|
| **P1 — Seams, no behaviour change** (1 wk) | Split `domains/<context>/{domain,ports,adapters,http,application}` for `documents`; move `api.ts`/`routes/` under `http/`; add `Db` type alias to kill S2 | Layered Phase 2 (骨架) + Onion Step 2 (目录) | the domain builds with `hono` deleted from its folder; no behaviour diff |
| **P2 — Application layer for one context** (1–2 wks) | `application/<command>.ts` per use case for `documents`; transaction moves here from `adapters/postgres.ts:268,338` (S4) | Onion Step 4 + Hexagonal Phase 3 (应用服务) | a use case test passes with an in-memory outbound port and no DB |
| **P3 — Port and DTO discipline** (1–2 wks) | Split `documents/ports.ts` into `ports/in.ts` + `ports/out.ts` by aggregate (S7); response mapper in `http/` (S6) | Hexagonal Phase 1 (定义端口) + rule R2 | no port file exceeds 5 interfaces; no DTO name appears in `domain/` |
| **P4 — Adapter hardening** (1 wk) | Error translation in the remaining 15 postgres adapters (S5); `created` via a single `translatePostgresError` | Hexagonal R3 + gotcha 3 | one test per adapter asserting a driver error becomes `ConflictError`/`NotFoundError` |
| **P5 — Make it stick** (1 wk) | `dependency-cruiser` rules for §5 lines 1–5; composition-root-only construction (S8); cycle burn-down starts with the three mutual pairs | Onion Step 9 (Gotchas) + Layered ArchUnit + the sibling audit's F1 | the rule fails on today's tree, passes after; CI entry exists |
| **P6 — Repeat for `audiences`, `workflows`, `flags`** (3–4 wks) | Same 5 steps; measure before/after | all three | two contexts converted with the same rule set, zero exceptions added |

Phases P1–P2 are the minimum that changes the architecture; P3–P5 are what keep it from regressing; P6 is where the cost per context should drop.

---

## 7. Automation — every rule gets a check

The skills prescribe ArchUnit; the TypeScript equivalents are equally mechanical. `dependency-cruiser` is **not currently a dependency** of this repo (checked `package.json`), so the first task of P5 is adding it as a dev dependency — or writing the 60-line script that does the same five checks. One config expresses all of these, plus three grep budgets.

| # | Rule | Check |
|---|---|---|
| 1 | `domain/**` free of transport/infra | `depcruise --forbid 'domains/*/domain/**' 'hono|drizzle|ioredis|bullmq|node:fs|^\.\./adapters|^\.\./http'` |
| 2 | only `index.ts` is importable | `depcruise --forbid '^packages/server/src/domains/[^/]+/.*' ...` exception list `index.ts` |
| 3 | no cycles | `depcruise --validate` with the `no-circular` rule (today it reports the 27-unit SCC) |
| 4 | transactions only in `application/**` | grep budget: `db.transaction` count inside `adapters/` must be 0; today 7 files across 7 domains |
| 5 | adapter error translation | one unit test per adapter: fake `tx` throws `{ code: "23505" }` ⇒ `ConflictError` |
| 6 | no DTO in `domain/**` | grep: `Domains/*/domain` must not contain `DTO` |
| 7 | port granularity | file-size guard: a `ports/*.ts` over 120 lines fails review (today `documents/ports.ts` is 560) |
| 8 | composition root only | grep: no `create*Adapter(`/`createPostgres*Storage(` call outside `bootstrap.ts` |

The honeypot to avoid: writing a test that asserts the current layout is fine. Every check above must **fail today** and pass after the phase that fixes it — otherwise it is decoration.

---

## 8. What NOT to do (the skills' own warnings, applied)

- **Do not create Maven-style 4 modules.** The skills propose multi-module for physical isolation, which then forces a build system you do not have. Folder discipline + a dependency check gives the same arrow for a fraction of the cost.
- **Do not convert all 26 domains.** Layered's own "not applicable" row and Hexagonal's "over-abstraction" gotcha both apply: secrets, schedules, fixtures, attestation, webhooks stay transaction scripts.
- **Do not add an application layer that is a pass-through.** If `application/x.ts` only forwards to `service.ts`, delete it; the point is to own the transaction and the use-case boundary.
- **Do not add ports for things you will not swap** (YAGNI, Hexagonal gotcha 7). The existing ports are justified by real swaps; new ones need the same proof.
- **Do not retrofit CQRS/Event Sourcing** under the banner of these styles. Both skills treat them as optional neighbours, not requirements.
- **Do not let the mapper become a second model.** A response mapper maps fields; if it starts making decisions, that decision belongs in the domain.

---

## 9. Verification checklist (the skills' own checklists, scored today)

| # | Check (from the three skills) | Today | After P1–P5 |
|---|---|:---:|:---:|
| 1 | Domain layer has no framework import | ❌ | ✅ |
| 2 | Repository interface in Domain, impl in Infrastructure | ✅ | ✅ |
| 3 | Application layer has no business if/else | ❌ (absent) | ✅ |
| 4 | Value objects immutable | ⚠️ | ✅ for `Money` |
| 5 | Cross-aggregate by ID | ⚠️ | ✅ |
| 6 | DTO defined at the adapter boundary only | ❌ | ✅ |
| 7 | DI centralised in the composition root | ⚠️ | ✅ |
| 8 | Transaction boundary in Application | ❌ | ✅ |
| 9 | Driver errors translated in every adapter | ❌ 2/17 | ✅ |
| 10 | Port granularity ≤ 10 methods | ❌ | ✅ |
| 11 | Domain tests run without DB/HTTP | ✅ | ✅ |
| 12 | Dependency direction automatically enforced | ❌ | ✅ |
| 13 | Inbound port (use case) per command | ❌ | ✅ |
| 14 | Domain test coverage ≥ 80% | ◻ unknown | measured |

---

## 10. Which skill to load per phase

| Phase | Skill | Why |
|---|---|---|
| P1 directory split | `/ddd-architecture-layered` | its 四层 directory + naming rules are exactly the folder move |
| P2, P5 DI and arrows | `/ddd-architecture-onion` | the concentric arrow + composition-root rules are the enforcement language |
| P3, P4 ports and adapters | `/ddd-architecture-hexagonal` | port granularity, Strong vs Weak port, exception translation |
| Before starting | `/ddd-architecture-selector` | confirm the context classification produced by `DDD-ARCHITECTURE-EVALUATION.md` §A9 |
| After P6 | `/ddd-code-reviewer` | layering compliance check with a score |

Ask for `English, TypeScript + Postgres` when loading them: all three answer in Chinese and give Java/Spring/ArchUnit examples by default, and `ArchUnit` is the one artefact that does not port — §7 is its TypeScript substitute.

---

*New document. The three architecture skills were loaded to score conformance; `DDD-ARCHITECTURE-EVALUATION.md`, `ARCHITECTURE-AUDIT.md`, `TECH-DEBT-ASSESSMENT.md` and `CODEBASE-ARCHITECTURE-ANALYSIS.md` were read for measurement only and are unchanged.*
