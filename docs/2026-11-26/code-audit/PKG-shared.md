> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/shared` — audit

> **Scope:** 6 files, 158 non-blank lines (4 source / 103; 2 test / 55) under `packages/shared/src` — the smallest
> package in the workspace. **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

`@noname/shared` is a **pure, dependency-free helper kernel** for logic that three or more packages already
duplicate. The README states four admission tests (3+ packages, pure, stable, one file per export) and an explicit
never-add list that includes *domain types, DTOs*, React, HTTP wrappers and config
([`README.md:13-31`](../../../packages/shared/README.md:13)), with a five-item checklist before a new export
([`README.md:35-41`](../../../packages/shared/README.md:35)).

- **Public surface** ([`index.ts:1-20`](../../../packages/shared/src/index.ts:1)): `coerceScalarString`;
  `COMMS_EMAIL_PROVIDERS` / `COMMS_SMS_PROVIDERS` / `COMMS_PROVIDERS` + three types + two predicates; and
  `normalizeStoreSlug` / `assertValidStoreSlug` / `isPreviewHost` / `storeSlugFromHost`.
- **Is it a kernel or a drawer?** Four files, each a single concern, each genuinely shared: `coerceScalarString`
  is used by **12 files in 4 packages** (client 2, documents 3, server 6, workers 1); `storeSlugFromHost` by
  **6 files in 2 packages** (client 4, workers 2) while the server imports the same file's validator; the comms
  provider list by catalog, client and server. It is a kernel by usage — but one of its four files holds another
  package's domain vocabulary (`SHD-01`).
- **Rules honored?** Mostly. There is **no zod, no React and no node import** in the package
  (`git grep -n 'from "zod"\|from "react"\|node:' -- packages/shared/src` → 0 hits), `package.json` has no
  `dependencies` ([`package.json:15-17`](../../../packages/shared/package.json:15)), and every symbol is pure.
  The *domain-types* prohibition is the one broken (`SHD-01`), and the README's own "Current exports" table is
  stale (`SHD-01`, `SHD-03`).
- **Consumers:** 29 TypeScript files import it — server 13, client 9, documents 3, workers 3, catalog 1
  (`git grep -l @noname/shared -- packages apps`, filtered to `*.ts(x)` and excluding the two comment-only
  mentions in `contracts/src/edge.ts` and `shared/src/index.ts`).
- **Must never do:** grow into a `utils/` drawer, own a domain's enums, or import anything. A single `"."` export
  with one file per concept is what makes it auditable at this size.
- **Name collision:** there is a second, unrelated "shared" — `packages/server/src/platform` — with **66 tracked
  files (42 non-test)**: db, redis, metrics, event bus, canonical JSON. Two different concepts share one word
  (`SHD-04`).

## 2. Findings

Local root causes (`LRC-S1…S5`).

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `SHD-01` | S2 | DDD | Shared kernel by accident: another context's vocabulary | [`comms-providers.ts:1-26`](../../../packages/shared/src/comms-providers.ts:1) | LRC-S1 |
| `SHD-02` | S2 | AX | Duplicated code: the copies the helper was created to delete survive | [`forms-api.ts:21`](../../../packages/client/src/core/forms-api.ts:21) | LRC-S2 |
| `SHD-03` | S3 | SM | Dead code in the public surface (2 of 12 exports unused) | [`store-slug.ts:42`](../../../packages/shared/src/store-slug.ts:42) | LRC-S3 |
| `SHD-04` | S3 | AX | Ambiguous ownership: two "shared" concepts, one name | 6 files vs 66 files | LRC-S4 |
| `SHD-05` | S3 | SM | Two functions over one concern that do not compose | [`store-slug.ts:48-55`](../../../packages/shared/src/store-slug.ts:48) | LRC-S5 |

## 3. Findings in detail

### `SHD-01` — The package's one file with a domain vocabulary contradicts the rule that admits files
- **Symptom:** a list of comms provider ids — a fact owned by the communications context — lives in the package
  whose README says "**not** a domain layer" and forbids "domain types, DTOs" in the never-add table. It is also
  used as the source of two zod enums over HTTP, so by RFC-CLEANUP-001 §9 it belongs in `@noname/contracts`.
- **Evidence:** [`comms-providers.ts:1`](../../../packages/shared/src/comms-providers.ts:1) starts with
  `/** Canonical comms provider ids (aligned with Novu email + SMS coverage). */` and contains **no `Used by:`
  header**, which the README's checklist requires ([`README.md:38`](../../../packages/shared/README.md:38)) —
  the other three source files do have one
  ([`coerce-scalar-string.ts:3`](../../../packages/shared/src/coerce-scalar-string.ts:3),
  [`store-slug.ts:3`](../../../packages/shared/src/store-slug.ts:3)). The README's "Current exports" table lists
  **2 rows** ([`README.md:45-50`](../../../packages/shared/README.md:45)) against **4 files** — the file was added
  without updating the document that governs admission. Its consumers treat it as the authority for a wire enum:
  [`admin-actions.ts:447`](../../../packages/catalog/src/admin-actions.ts:447) and
  [`comms.ts:13`](../../../packages/server/src/domains/integrations/routes/comms.ts:13) both do
  `z.enum(COMMS_PROVIDERS)`.
- **Root cause:** **LRC-S1** — the shared-kernel admission rule is prose with no mechanical check tying
  README ↔ files ↔ exports, so the rule cannot fail at review time and the first exception becomes precedent.
- **Impact now:** adding a provider is a comms-domain change that lands in a domain-agnostic package, and the
  package's own documentation lists a smaller surface than it exports, so "what is in shared?" has no reliable
  answer.
- **Impact at 10×:** every context contributes "just one enum" and the kernel becomes the integration point it
  was written to avoid; the RFC's one-home rule for HTTP-crossing types is defeated by a package older than it.
- **Fix:** move the provider vocabulary to `@noname/contracts` as `commsProviderSchema = z.enum([...])` (it is an
  action parameter and a route field — it crosses HTTP), keep a deprecated re-export from `@noname/shared` for one
  release, and delete the file. Then update the README table in the same commit. Invariant: *`@noname/shared` holds
  only logic with no owner outside the kernel.*
- **OSS precedent:** Evans' shared kernel is deliberately small and change-controlled precisely because every
  team pays for changes to it; one bounded context's vocabulary in the kernel is the failure mode the pattern
  warns about. It transfers because the cost is the same: shared code has no single owner.
- **Effort / risk:** S / low (2 import sites + 1 delete); **Depends on:** `CON-03` (contracts adoption order).
- **Do not:** rename the constants and leave them in place — the location is the finding.

### `SHD-02` — Two packages still parse the tenant slug by hand, and their copy is wrong on preview hosts
- **Symptom:** the helper that exists to make "which tenant is this host?" one answer has not replaced the copies
  it was created for. The surviving copies lack the `preview.` handling, so on a preview host they compute the
  tenant as `"preview"`.
- **Evidence:** [`store-slug.ts:47-56`](../../../packages/shared/src/store-slug.ts:47) strips the port, returns
  `null` for `localhost`/`127`, and skips a `preview.` label. The copies:
  [`forms-api.ts:21`](../../../packages/client/src/core/forms-api.ts:21) — `const slug = window.location.hostname.split(".")[0] ?? "";`
  and [`cart.ts:28`](../../../packages/extensions/src/commerce/cart.ts:28) — identical. Neither imports
  `@noname/shared` (`git grep -l storeSlugFromHost -- packages` → 6 production files, all in client and workers,
  none of them these two).
- **Root cause:** **LRC-S2** — no boundary rule forbids the local expression, and the helper is not discoverable
  at the point of use, so an existing local copy is cheaper than an import.
- **Impact now:** on `preview.yogastore.localhost`, the forms API and cart call `/api/tenants/preview/...`
  instead of `/api/tenants/yogastore/...`; `preview` is a reserved slug
  ([`store-slug.ts:19`](../../../packages/shared/src/store-slug.ts:19)), so the request 404s rather than leaking
  another tenant's data.
- **Impact at 10×:** every new surface (embed, extension, mobile web) re-derives the host parse and inherits the
  preview bug; the package's reason for existing is not achieved, which is why this is S2 rather than S4.
- **Fix:** import `storeSlugFromHost` in both files (a 2-line change each) and add the lint rule in §5 so the
  expression cannot come back. Invariant: *the first label of a host is computed in exactly one function.*
- **OSS precedent:** Nx's `enforce-module-boundaries` and ESLint's `no-restricted-syntax` exist because a
  boundary that is only documented loses to the code already in place; the check is what makes the shared helper
  win.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** add a second helper (`tenantFromLocation`) to `@noname/shared` instead of using the existing one.

### `SHD-03` — Two of twelve exports have no consumer at all
- **Symptom:** the public surface contains functions nobody calls: one API-surface cost with no benefit, in a
  package small enough that every symbol is reviewed.
- **Evidence:** `isPreviewHost` — 0 importers outside `packages/shared`
  (`git grep -l isPreviewHost -- packages` → only `shared/src/store-slug.ts`, `shared/src/index.ts`,
  `shared/src/store-slug.test.ts`); `isCommsEmailProviderName` — 0 importers
  (`git grep -l isCommsEmailProviderName -- packages` → its definition only). By contrast
  `isCommsProviderName` has 3 consumers and `storeSlugFromHost` 7 — the "for symmetry" exports are the unused
  ones ([`comms-providers.ts:24-26`](../../../packages/shared/src/comms-providers.ts:24),
  [`store-slug.ts:42-45`](../../../packages/shared/src/store-slug.ts:42)).
- **Root cause:** **LRC-S3** — exports are added by symmetry with a sibling and never removed, and no task checks
  whether a symbol has a consumer.
- **Impact now:** a reader cannot distinguish intended API from accidental; the README table does not list them
  either, so the only complete list is the barrel.
- **Impact at 10×:** the kernel's surface grows faster than its logic; every unused export is a compatibility
  obligation under SemVer and a candidate for accidental use.
- **Fix:** delete both, or make `isPreviewHost` the implementation used by `storeSlugFromHost` (one internal
  consumer is enough) and drop `isCommsEmailProviderName` (or use it in the form's email-provider branch). Add
  the dead-export check in §5.
- **OSS precedent:** SemVer treats every export as public API; mature TS libraries prune the barrel deliberately
  (every export carries a deprecation and support cost), and tools like `knip` exist to make the prune routine.
- **Effort / risk:** S / low; **Depends on:** `SHD-01` (moving comms providers deletes one of the two).
- **Do not:** keep them "in case a consumer appears" — that is the drawer rule the README forbids.

### `SHD-04` — Two different "shared" concepts with one name: a 4-file kernel and a 66-file server platform layer
- **Symptom:** `@noname/shared` and `packages/server/src/platform` are unrelated, both named "shared", and one is
  16× the size of the other. An import line or a diff hunk does not tell a reader which concept is meant, and the
  kernel's README points at a general "shared packages" rationale
  ([`README.md:7`](../../../packages/shared/README.md:7)) that does not distinguish them either.
- **Evidence:** `git ls-files packages/server/src/shared` → **66 files (42 non-test)**: db/redis adapters, metrics,
  event bus, `canonical-json.ts`, request context. `packages/shared` → **6 files**. Only **1** file under
  `server/src/shared` imports the `@noname/shared` package
  (`git grep -l @noname/shared -- packages/server/src/shared`), so the two "shared"s are not even coupled.
- **Root cause:** **LRC-S4** — naming by audience ("stuff several things use") instead of role; the server
  directory is really a platform/infrastructure layer, and the package is really a pure kernel.
- **Impact now:** new helpers land in the wrong one — e.g. `canonicalizeJson` is correctly Node-only in
  `server/src/shared`, but its name invites "move it to shared" (the signing audit records why that would break
  the worker).
- **Impact at 10×:** the word stops carrying information, so every placement decision is re-argued and
  cross-package imports creep into the server layer.
- **Fix:** rename `packages/server/src/platform` → `packages/server/src/platform` (mechanical: one import-rewrite
  pass, no behaviour change) and state the kernel's scope in one sentence at the top of its README. Invariant:
  *the directory name answers "whose layer is this?", not "who uses it?".*
- **OSS precedent:** Nx requires every lib to declare a `scope:`/`type:` tag because the directory label *is* the
  boundary; one label meaning two layers defeats module-boundary linting.
- **Effort / risk:** M / med (wide but mechanical rename); **Depends on:** nothing.
- **Do not:** rename the package instead — it is imported by 29 files in 5 packages, and "shared" is accurate for
  a kernel.

### `SHD-05` — The parser can return a slug the validator rejects, and nothing composes them
- **Symptom:** `storeSlugFromHost("www.yoga.example.com")` returns `"www"` — a reserved label — because the parser
  never consults the reserved set that the validator owns. Any custom domain served from `www.` resolves to a
  tenant that cannot exist.
- **Evidence:** [`store-slug.ts:8-22`](../../../packages/shared/src/store-slug.ts:8) lists `"www"`, `"api"`,
  `"admin"` as reserved; `assertValidStoreSlug` enforces the set
  ([`store-slug.ts:36-38`](../../../packages/shared/src/store-slug.ts:36)); but
  [`store-slug.ts:48-55`](../../../packages/shared/src/store-slug.ts:48) only special-cases `localhost`, `127` and
  `preview` and returns the first label otherwise. The client uses the parser without the validator
  ([`AdminNav.tsx:87`](../../../packages/client/src/admin/components/shell/AdminNav.tsx:87)), and
  `store-slug.test.ts` has no `www.`/`api.` case (tests cover `yogastore.localhost`, `localhost`,
  `preview.*` only).
- **Root cause:** **LRC-S5** — parse and validate were written as separate exports with no shared outcome type,
  so "is this a tenant host?" cannot be answered by the function that answers "which tenant?".
- **Impact now:** the first deployment on a `www.` host requests tenant `www` (storefront 404, admin prefetch to
  `/api/edge/schema/www`). Tenants named `api`, `admin` are unreachable-but-reserved — consistent — while `www`
  is the realistic case.
- **Impact at 10×:** custom domains are the expected 10× growth surface, and the failure appears as "the store
  does not load on our domain", not as a parse error.
- **Fix:** have `storeSlugFromHost` return `null` when the first label is in `RESERVED_STORE_SLUGS` (one branch,
  reusing the same set) and add `www.`/`api.`/`admin.` cases to the test; alternatively return
  `{ slug, reserved }` and let callers decide. Invariant: *a parsed slug is always a valid tenant slug.*
- **OSS precedent:** Express's `vhost` matches an explicitly declared host pattern and yields no match otherwise,
  rather than returning the first label; the route layer then has one meaning for "no tenant".
- **Effort / risk:** S / low; **Depends on:** `SHD-02` (same file, same test).
- **Do not:** special-case `www` only — `api`/`admin`/`app` have the same shape.

## 4. What is already right (protect it)

- **The dependency-free rule holds:** no `dependencies`, no `node:` imports, no React, no zod, no `process.env`
  ([`package.json:15-17`](../../../packages/shared/package.json:15)). This is what lets client, worker and server
  import it without a bundler branch — do not let an `@noname/*` import in.
- **One file per export, one `.` export.** At 4 files this is auditable; keep the shape when adding (the README's
  checklist is right even where it is not followed).
- **The 3-consumer rule is genuinely met by the two real helpers:** `coerceScalarString` (12 files / 4 packages)
  and `storeSlugFromHost` (6 files / 2 packages, plus the server importing the same file's validator) are the kind
  of duplication the package exists for.
- **`coerceScalarString` is total and defensive** — `null`/`undefined` → fallback, objects → fallback, no
  `[object Object]` ([`coerce-scalar-string.ts:5-9`](../../../packages/shared/src/coerce-scalar-string.ts:5));
  it has a colocated test.
- **`assertValidStoreSlug` fails loudly and specifically** (length, charset, reserved) with one message per rule
  ([`store-slug.ts:28-39`](../../../packages/shared/src/store-slug.ts:28)) — the reserved set is a real control,
  which is why `SHD-05` (the parser ignoring it) is worth fixing rather than deleting.
- **`storeSlugFromHost` strips the port and handles the preview label**, with tests for both
  ([`store-slug.test.ts:31-48`](../../../packages/shared/src/store-slug.test.ts:31)).

## 5. Enforcement (make it stay fixed)

1. **README ↔ code check.** A test in `packages/shared/src/index.test.ts` that parses the "Current exports" rows
   from `README.md` and asserts they equal the barrel's exported names and the files listed. Fails today
   (`SHD-01`, `SHD-03`); keeps the governing document honest.
2. **Dead-export check.** `knip --include exports` (or a 20-line script comparing exported names to
   `git grep -l <name>`) in CI with `packages/shared` in scope, failing on 0-consumer exports (`SHD-03`).
   Exempt names by an explicit `// keep: used by X` comment.
3. **Boundary lint.** Biome `noRestrictedSyntax` entry forbidding `location.hostname.split(".")[0]` and
   `.hostname.split(".")[0]` outside `packages/shared/src/store-slug.ts` (`SHD-02`).
4. **Host-name table test.** Extend `store-slug.test.ts` with `www.`, `api.`, `admin.`, `cdn.` hosts and the
   `preview.www.` combination; assert `null` (or the documented outcome) for each (`SHD-05`).
5. **Kernel stays dependency-free.** Assert `packages/shared/package.json` has no `dependencies` and that no file
   matches `from "zod"|from "react"|node:` — a 3-line test that makes the package's main property a build gate.

## 6. Not verified

- **Whether any deployment serves tenants on `www.`/`api.` hostnames.** The parser behaviour is proven from code
  and tests; the production host table was not inspected. One-step check: list the tenants' custom domains and
  compare against `RESERVED_STORE_SLUGS`.
- **Whether the comms provider list matches the live integrations adapters** (Novu/Resend/SES coverage) — the
  adapters were not compared to `COMMS_EMAIL_PROVIDERS`. One-step check:
  `git grep -n 'case "' -- packages/server/src/domains/integrations/adapters` and diff.
- **Whether a pre-commit hook (not just CI) enforces the README rules** — not inspected; if one exists it is not
  catching the two failures above, which is itself evidence for §5.
- **`SHD-04`'s rename cost**: 42 non-test files in `server/src/shared` plus every `../../shared/...` import were
  not counted separately; the effort estimate is a judgement, not a measurement.
