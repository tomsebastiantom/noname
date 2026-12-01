# RFC — Kernel boundary (`SRV-C-08`)

**Status:** decided 2026-12-01 (owner): **extract an explicit kernel, in stages, interleaved.** Stage 1 (pure helpers → `platform/utils/`) has
landed; stages 2–4 remain. This document records the boundary and is updated as each stage lands, so it never disagrees with the tree.

## What the kernel is

The kernel is what a domain may not exist without: the vocabulary and contracts every domain speaks.

| kernel piece | why it is kernel | today |
|---|---|---|
| **run records / execution contract** (`DurableRun`) | five run records, four status vocabularies, six inline entry points — the lifecycle every durable thing shares | not built (§53, `SRV-EX-01`) |
| **auth guards + permission vocabulary** | 22 domains call the same guards | `domains/auth/**` (40 files) |
| **document ports** | 12 domains depend on the same document storage contract | `domains/documents/ports` (54 files) |
| **error taxonomy** | every domain raises and maps the same errors | `platform/domain-error.ts`, `error-handler.ts`, `postgres-errors.ts` |
| **request plumbing** | request id, request context, response envelope, contract parsing | `platform/request-context.ts`, `request-id.ts`, `respond.ts`, `parsed-response.ts` |

Kernel **infrastructure** (also kernel, different reason — it holds process-wide state): queues (`bullmq-*`), cache/redis clients, object
storage (`r2`), identity transport (`zitadel-*`), event bus, metrics/observability, SSE, lifecycle, readiness.

## What stays out (pure utilities)

No I/O, no env, no relative imports at all: `slugify`, `csv`, `canonical-json`, `ttl`, `late-bound` (now in `platform/utils/`), and
`aggregate-root` (a domain primitive with no dependencies). These may be imported by anything, in any order, including by the kernel.

Two files this document originally listed are **not** pure, corrected 2026-12-01 when stage 1 executed:

- `pagination` takes a Hono `Context` and reads its query — it is an HTTP adapter, so it moves with `kernel/http` in stage 2;
- `metric-labels` imports the domain-event vocabulary — it moves with `kernel/runtime` in stage 4.

The leaf rule is enforced by `server/tools/layering.ts` + `pure-helpers-guard.test.ts`.

## Best-guess target tree

```
packages/server/src/
  kernel/
    run/            # DurableRun port + status vocabulary (lands with §53)
    auth/           # guards + PermissionKey (moved from domains/auth)
    documents/      # document ports (moved; the domain keeps its services/adapters)
    errors/         # domain-error, error-handler, postgres-errors
    http/           # respond, parsed-response, request-context, request-id
    runtime/        # queue, redis, storage, identity, event bus, metrics, lifecycle
  platform/         # pure utilities only
  domains/          # features; may import kernel + platform
```

This is a **guess at the shape, not the file list**: who moves where is decided per stub in the executing round, and the run contract's
arrival may move things between `kernel/run` and `kernel/runtime`.

## Rules the extraction must leave behind (enforceable, not prose)

1. a **guard test** (not a comment) that fails when a pure utility imports anything from `kernel/runtime` or a domain;
2. a guard that fails when a domain imports a kernel *adapter* directly instead of the port it implements;
3. `domains/**` may import `kernel/**` and `platform/**`; `kernel/**` may import `platform/**`; `platform/**` imports nothing from either;
4. no re-export shims: a moved file's old path disappears in the same commit that updates its callers (the repo's standing rule).

## Why last

- `DurableRun` (§53) is the kernel's biggest future inhabitant and is not built; extracting before it means moving those files twice.
- Six decided rounds already touch kernel-adjacent code (§H workflow export permissions, §I tracing preload, §J integration operations).
  Moving files while those land turns each diff into a move-plus-change, which reviewers cannot read.
- Extraction is pure motion: its value is structural, and its cost is every import in 20+ domains. Doing it once, with a known boundary, is
  strictly cheaper than twice.

**Ordering:** after `DurableRun` (§53) and after the decided rounds §A–§K. The row records the trigger, so this is a sequenced decision, not
a deferred one.
