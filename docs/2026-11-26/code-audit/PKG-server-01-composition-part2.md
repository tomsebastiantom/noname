> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/server` — audit (composition, shared kernel, cross-domain architecture) — part 2

> **Scope:** continuation of [`PKG-server-01-composition.md`](PKG-server-01-composition.md) —
> `PKG-server-01-composition.md` §3, findings `SRV-C-07` … `SRV-C-12`.
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

Part 1 carries the contract, the finding table, the root-cause table, findings `SRV-C-01` … `SRV-C-06`,
and the required §§4–6 (what is right, enforcement, not verified). Root causes are `LRC-1` … `LRC-7`,
defined in part 1 §2.

## 3. Findings in detail (continued)

### `SRV-C-07` — `shared/` imports upward into `domains/`, including one adapter
- **Symptom:** the layer everything depends on depends back on its dependents; a domain test loads
  ClickHouse/Redis/pg code it never asked for.
- **Evidence:** **7 of 42** non-test `shared/` files import `../domains/…`:
  [`metrics.ts:2`](../../../packages/server/src/platform/metrics.ts:2) `getClickHouseReadiness` from
  `domains/analytics/adapters/clickhouse` (state at `clickhouse.ts:127`),
  [`org.ts:9`](../../../packages/server/src/platform/org.ts:9) `../domains/auth/edge-assertion`,
  [`agent-registry-resolver.ts:1`](../../../packages/server/src/platform/agent-registry-resolver.ts:1)
  `domains/agent/adapters/registry-postgres`, plus `document-audit.ts:2-3`, `task-audit.ts:2`,
  `public-actor.ts:2`, `site-id.ts:2`.
- **Root cause:** LRC-1 inverted — because nothing declares ports, `shared/` reaches into whatever
  implements them.
- **Impact now:** importing `shared/metrics` loads a ClickHouse client path; the package graph has a cycle
  (`shared → domains → shared`, the return leg being 99 `domain-error` imports).
- **Impact at 10×:** load time and test isolation degrade with each new reverse edge.
- **Fix:** consumer-owned ports — `metrics.ts` takes a `ReadinessSource { ready(); attempts() }` registered
  exactly like [`setQueueDepthCollector`](../../../packages/server/src/platform/metrics.ts:196) already is;
  `agent-registry-resolver` declares a structural `RegisteredAgent` instead of importing the adapter's row;
  `edge-assertion` moves to `shared/http/` (a header verifier) or `shared/org.ts` takes a verifier callback.
- **OSS precedent:** the dependency inversion Fastify's `decorate`/`addHook` achieves — plugins expose
  capabilities, consumers never import a sibling's internals.
- **Effort / risk:** M / low; **Depends on:** `SRV-C-06`.
- **Do not:** add a `shared` barrel that hides the edge.

### `SRV-C-08` — the real shared kernel lives inside two domains; `shared/` is a utility grab-bag
- **Symptom:** the two things every context needs — tenant settings/content/layout access and request
  authorisation — are owned by `domains/documents` and `domains/auth`, so "shared" is where utilities go and
  "kernel" is where the coupling is.
- **Evidence:** `documents/ports` is imported by **54 files across 12 domains** (`agent, auth, capabilities,
  collab, edge, forms, integrations, machines, notifications, secrets, tenant` + root);
  `auth/guards`/`deny-unless` by **40 files across 22 domains** (all but `ai-generation`, `audiences`,
  `tenant-registry`, `schedules`). Meanwhile `shared/` mixes five pure utilities (`csv.ts`, `slugify.ts`,
  `pagination.ts`, `respond.ts`, `parse-body.ts`) with the actual kernel (`domain-error.ts`, `event-bus.ts`,
  `metrics.ts`, `redis*.ts`), and
  [`document-audit.ts:5-21`](../../../packages/server/src/platform/document-audit.ts:5) is a pass-through
  wrapper around `storage.recordDocumentOp` (a cast, no logic) — the signature of a boundary nobody decided.
- **Root cause:** LRC-1 (no admission rule for `shared/`).
- **Impact now:** any change to `TenantSettingsService` has a 54-file blast radius; `shared/` grows by
  accretion.
- **Impact at 10×:** documents and auth become mandatory upstreams for every new domain — two god domains
  replacing one god module.
- **Fix:** declare documents and auth as **upstream contexts** in
  `docs/2026-11-14/DOMAIN-BOUNDARIES.md` and move their cross-context ports to a new
  `packages/server/src/kernel/` (`tenant-settings.port.ts`, `content.port.ts`, `layout.port.ts`,
  `authorization.port.ts`, `http-guards.ts`) with the admission rule in the header: *values, ports and pure
  functions only — no adapters, no tables, no domain services*. `shared/` keeps transport and process
  concerns.
- **OSS precedent:** Symfony's `Kernel` vs. `Component`, and Medusa's `@medusajs/framework` vs.
  `@medusajs/modules/*`: framework primitives are separate from business modules.
- **Effort / risk:** M / low (moves files, changes import paths); **Depends on:** `SRV-C-04`.
- **Do not:** move the ports into the `@noname/shared` workspace package — that forces a release cycle per
  port change, and that package is 158 lines of pure helpers.

### `SRV-C-09` — observability is assembled per call site, and instrumentation starts too late
- **Symptom:** traces stop at every async boundary except two; request ids reach three places; one metric
  label is typed `string`, so nothing prevents an unbounded label set.
- **Evidence:** carriers are injected in **2 of 13** queues —
  [`agent/service.ts:40`](../../../packages/server/src/domains/agent/service.ts:40) and
  [`tenant/service.ts:36`](../../../packages/server/src/domains/tenant/service.ts:36) use
  [`injectTraceCarrier`](../../../packages/server/src/platform/bullmq-trace.ts:9); the other 11 in
  [`bullmq-queues.ts:2-20`](../../../packages/server/src/platform/bullmq-queues.ts:2) drop the span.
  `currentRequestId()` has **3** call sites (`release/{channel,environment,pointer}-service.ts`).
  Instrumentation starts after what it patches: [`tracing.ts:9`](../../../packages/server/src/tracing.ts:9)
  builds the SDK at module scope and [`index.ts:4`](../../../packages/server/src/index.ts:4) calls
  `startTracing()` in the module body, but ESM evaluates every static import first (`./bootstrap` at line 8
  → `drizzle.ts:1-2` → `postgres`; `event-bus` → `redis-fanout` → `ioredis`), and `package.json` starts with
  `node dist/index.js` — no preload. Cardinality:
  [`metrics.ts:71-76`](../../../packages/server/src/platform/metrics.ts:71) labels subscriber failures by
  `event`, fed from `publish(event: DomainEventName | string, …)`
  ([`event-bus.ts:58`](../../../packages/server/src/platform/event-bus.ts:58)) — the union is erased; and
  [`metrics.ts:329`](../../../packages/server/src/platform/metrics.ts:329)
  `recordAgentTokenRejection(reason: string)` is a free string at type level (today's 7 call sites are
  constants). The name union is not closed:
  [`provider-event-worker.ts:54`](../../../packages/server/src/domains/integrations/provider-event-worker.ts:54)
  publishes the literal `"provider.event.received"` and `:57` `PROVIDER_EVENT_NORMALIZED`, neither present
  in [`domain-events.ts:20-50`](../../../packages/server/src/domain-events.ts:20), so analytics'
  auto-subscribe silently excludes them.
- **Root cause:** LRC-6 — with no carrier in any signature, propagation is a per-site decision and the site
  that forgets is invisible.
- **Impact now:** a slow provision or delivery cannot be correlated to the request that caused it;
  dashboards cover 2 of 13 queue families.
- **Impact at 10×:** trace volume grows while coverage stays ~15%; cardinality safety stays a convention.
- **Fix:** carry context in the transport, once — `add()` in
  [`bullmq-queue.ts`](../../../packages/server/src/platform/bullmq-queue.ts) injects `injectTraceCarrier()`,
  workers extract in one shared job wrapper — then delete the 4 hand-written call sites. Type
  `publish`/`subscribe` to `DomainEventName` only, add the two provider events to `DOMAIN_EVENT_SOURCES`,
  and start OTel via preload (`node --import ./dist/otel-preload.js dist/index.js`).
- **OSS precedent:** OpenTelemetry's "initialize the SDK before the instrumented library" rule and BullMQ's
  job-level propagation; invariant: "the transport injects, the caller does not decide".
- **Effort / risk:** S / low; **Depends on:** none.
- **Do not:** sprinkle more `startActiveSpan` calls — that is the current failure mode.

### `SRV-C-10` — background-work lifecycle is half-owned by the root, half by each domain
- **Symptom:** whether a process runs background work is decided in two places, and one domain writes to the
  database and Redis at boot even on a process that will never run it.
- **Evidence:** **11** `workersEnabled()` gates live in domain modules (`agent/worker.ts:44`,
  `analytics/worker.ts:47`, `eval/worker.ts:16`, `extension-dispatcher.ts:124`,
  `provider-event-worker.ts:28`, `broadcast-worker.ts:19`, `notifications/worker.ts:80`,
  `schedules/worker.ts:49`, `tenant/worker.ts:18`, `provisioning/queue.ts:40`,
  `webhooks/outbound-worker.ts:23`), plus one in the root
  ([`bootstrap.ts:378`](../../../packages/server/src/bootstrap.ts:378)), and two shutdown tasks deliberately
  disagree — [`452-454`](../../../packages/server/src/bootstrap.ts:452) "Registered for both room managers
  rather than gated on `workersEnabled()`".
  [`984`](../../../packages/server/src/bootstrap.ts:984) calls `startProvisioningWorker` unconditionally
  (gate inside), while [`986-989`](../../../packages/server/src/bootstrap.ts:986) awaits
  `schedules.start()`, which runs `ensureDefaults()` and `upsertJobScheduler`
  ([`schedules/worker.ts:16-46`](../../../packages/server/src/domains/schedules/worker.ts:16)) — a DB write
  plus a Redis write on **every** boot, including `RUN_WORKERS=false` API replicas.
- **Root cause:** LRC-1 — a factory has no lifecycle contract, so "is this wanted here?" is answered per
  module.
- **Impact now:** API replicas still write schedule rows and scheduler keys at boot; shutdown behaviour
  differs per domain with no stated rule.
- **Impact at 10×:** boot cost and write amplification scale with replica count; a "worker-only" replica is
  not a reason-about-able set.
- **Fix:** `DomainModule.start()/stop()` receives `ctx.workerEnabled` and no domain reads the environment for
  this; `schedules` splits `register()` (worker processes) from `routes` (all processes).
- **OSS precedent:** Medusa's module loader/worker-mode split and BullMQ's "sandboxed processor vs. queue
  producer" — the process role, not the module, decides execution.
- **Effort / risk:** S / low; **Depends on:** `SRV-C-01`.
- **Do not:** add a second `if (workersEnabled())` around each call in `bootstrap.ts`.

### `SRV-C-11` — late-bound seams: two nullable callbacks and four forward references
- **Symptom:** the root declares a dependency before it exists and fills it later; if the order changes or a
  seam is called during construction the failure is a request-time `TypeError`, not a boot error.
- **Evidence:** `onAuthProviderPublished` null at
  [`255-256`](../../../packages/server/src/bootstrap.ts:255), read in the documents factory
  ([:265-268](../../../packages/server/src/bootstrap.ts:265)), assigned 50 lines later
  ([:307](../../../packages/server/src/bootstrap.ts:307)); `reportsExportHandler` null at
  [:458-466](../../../packages/server/src/bootstrap.ts:458) and read behind a runtime throw — `throw new
  Error("reports domain is not configured")` at [:487](../../../packages/server/src/bootstrap.ts:487) —
  assigned at [:781](../../../packages/server/src/bootstrap.ts:781). Four references go backwards to `const`s
  declared later: `audiences` ([:281-283](../../../packages/server/src/bootstrap.ts:281) →
  [:309](../../../packages/server/src/bootstrap.ts:309)), `evidence`
  ([:287](../../../packages/server/src/bootstrap.ts:287) → [:322](../../../packages/server/src/bootstrap.ts:322)),
  `tenantDirectory` ([`purgeTenant` :567](../../../packages/server/src/bootstrap.ts:567) →
  [:598](../../../packages/server/src/bootstrap.ts:598)), `releaseDomain`
  ([:602](../../../packages/server/src/bootstrap.ts:602) → [:645](../../../packages/server/src/bootstrap.ts:645)).
- **Root cause:** LRC-1.
- **Impact now:** TypeScript cannot flag these (closures capture bindings); the only protection is a comment
  — "Late-bound: audiences is created below" ([:280](../../../packages/server/src/bootstrap.ts:280)).
- **Impact at 10×:** seams grow with graph cycles; each is a latent temporal-coupling bug.
- **Fix:** the `SRV-C-01` registry resolves declared `deps` topologically, so a cycle is a boot error and no
  seam is needed; `reports`/`workflows` exchange a declared port instead of a mutable closure cell.
- **OSS precedent:** Symfony's container rejects a circular reference at compile time; Fastify refuses to
  `decorate` an already-decorated name.
- **Effort / risk:** M / low; **Depends on:** `SRV-C-01`.
- **Do not:** convert the seams to `let x!: T` — same order dependency, now silently uninitialised.

### `SRV-C-12` — encoding corruption in 245 of 542 source files
- **Symptom:** comments and doc strings carry mojibake for `—`, `→`, `§`, so text search and review over the
  server's documentation is unreliable.
- **Evidence:** counted — **245 of 542** non-test files match `Â|â€|â†|�`. Verified:
  [`notifications/index.ts:43`](../../../packages/server/src/domains/notifications/index.ts:43) "the audience
  â†’ recipients reverse index";
  [`provider-events.ts:2`](../../../packages/server/src/domains/integrations/provider-events.ts:2)
  "Nango-forwarded provider events â€” transport + attribution ONLY";
  [`bullmq-queues.ts:16`](../../../packages/server/src/platform/bullmq-queues.ts:16) "Scheduled platform work �
  one repeatable job". The repo's own [`../../../.gitattributes:5`](../../../.gitattributes:5) contains "â€""
  inside an explanatory comment — proof the corruption is committed text, not a terminal.
- **Root cause:** LRC-7.
- **Impact now:** grep for a comment phrase fails; reviewers learn to ignore comments.
- **Impact at 10×:** none functional, but every generated doc and log string inherits it.
- **Fix:** one re-encoding pass over the affected comments plus the gate in part 1 §5. Do **not** set
  `working-tree-encoding` in `.gitattributes`: the blobs are valid UTF-8 holding the wrong characters, so an
  attribute would not fix them.
- **OSS precedent:** ESLint's `no-irregular-whitespace` class of rules — mechanical, enforced in CI rather
  than in review.
- **Effort / risk:** S / low; **Depends on:** none.
- **Do not:** run a blind replace of `â€”` — some occurrences are inside user-visible strings.
