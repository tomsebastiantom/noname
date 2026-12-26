# Notification-template provisioning defaults (D-034)

**Status:** implemented in lane L102 (`lane/L102-provisioning-templates`, base `ac6dd9f7`), pending coordinator merge/review.
**Decision owner:** L102; **affected areas:** seeding, tenant provisioning, auth Team invite, platform contracts.

## Mechanism being fixed

`tenant_provisioning` runs directory → identity/eval → layouts → `site_locale` → ready, but never writes the
notification content type or a `welcome` template. Only the demo seed (`seed:demo`) wrote
`notification_email` definitions. `notifications.notify(trigger: "welcome")` resolves a published
`notification_email` row by `template_key`, throws `NotFoundError` when absent, and `inviteTeamUser` caught that
error broadly and logged a generic warning. A fresh platform-provisioned tenant therefore dropped the welcome
notification while still creating the account, role and set-password mail (D-034).

The design assumption that allowed it was **demo seed data = platform defaults**. The notification definitions
were owned by `@noname/fixtures`/the seeding profile, while provisioning needed them at runtime and the test-only
fixture package explicitly forbids runtime server imports. The fix makes platform notification defaults a
runtime-owned source and gives provisioning a first-class step, rather than teaching `notify()` to fall back.

## Decisions

### 1. Shared source: `@noname/notification-defaults`

Created `packages/notification-defaults`, a pure runtime package exporting the `notification_email` content type,
the welcome email spec/frame, and the welcome template seed. `@noname/server` and `@noname/seeding` both depend on
it. `@noname/fixtures` keeps the demo-only email specs (form/agent) and imports the shared frame builder; it no
longer defines or exports the welcome spec. `NOTIFICATION_TRIGGERS.welcome` reads the shared key.

This mirrors the repo's existing `@noname/layout-defaults` product-defaults pattern. It avoids a
server→seeding dependency (the server never imports the seeder), avoids copying the content-type/welcome bytes,
and keeps the fixtures package's "test/demo data, not shipped" policy intact.

OSS precedent: WordPress installs create default posts/categories per new site from core-defined defaults; Keycloak
realm provisioning creates default realm templates/client scopes from its definition set. Neither asks the
demo/seed tool to be the runtime authority.

### 2. Provisioning step: `notification_templates`

The run executes the step **after `site_locale` and before the terminal ready write**. Publishing a localized
content entry selects the tenant's enabled locales, which the `site_locale` step just made explicit, so the order
is required (and works for any explicit default, not only en-US).

The ensurer's contract is ensure-only:

- create the `notification_email` content type if it is absent; existing types are reported `present` and never
  rewritten (schema drift remains the demo seed/drift-sync concern; tenant edits are preserved);
- match the `welcome` row by normalized `data.template_key`;
- no row → create from the shared seed and publish with `all: true` and the created revision;
- published row → leave it completely untouched, including any unpublished tenant edits on that row;
- draft row → publish the tenant's existing draft copy as-is (no seed copy replaces it);
- duplicate `welcome` rows or an archived row → an explicit conflict that fails the step (the run does not
  become ready).

The step is recorded as `done`/`failed`/`unknown` in the provisioning record. The production composition
(`createTenantProvisioning` via `bootstrap.ts`) requires the ensurer; service tests/legacy compositions that omit
it record `unknown`, matching the existing `layouts` precedent. `backfill` also marks the new key `unknown` for
rows that predate it.

Only `welcome` is a provisioned default. The other demo templates (`agent-task-complete`,
`agent-review-requested`, form alerts) remain demo/tenant-authored content; they are not D-034 requirements and
are not silently invented for every tenant.

### 3. Missing template is an explicit invite outcome

`inviteTeamUser` no longer has a catch-all that hides the welcome failure. `notifications.notify` failures are
returned as typed `warnings` on the invite result and in the route response:

- `WELCOME_TEMPLATE_MISSING` when the notifications loader reports a missing notification template;
- `WELCOME_NOTIFICATION_FAILED` for any other notification failure.

The account, role and branded set-password mail remain authoritative and unaffected; the warning is additive and
optional on `teamRouteTable.invite.response`. A caller that predates the field still parses `{ userId }`.

Alternatives rejected:

- **Built-in fallback in `notify()`** — bypasses the CMS model, hides missing tenant configuration, and creates a
  second welcome definition that ignores tenant edits/locales.
- **Drop welcome from Team invite** — removes the product behavior D-034 says must work on a fresh tenant.
- **Fail the invite** — the account and role are already ACTIVE; throwing would present a failed invite for a
  tenant that exists and still needs its set-password mail. Typed warning is the truthful outcome.

### 4. Repair path for existing tenants

Added `POST /api/platform/tenants/notification-templates/repair` (platform operator, `releases:platform_write`),
backed by `repairNotificationTemplates`. It enumerates directory tenants, runs the same ensure-only ensurer for
each, records a `notification_templates` step on an existing provisioning record, and returns a summary with
`examined`, `ensured`, `failed`, `noRecord` and per-tenant results. Tenants without a record are still repaired
and reported `stepRecorded: false`; no record is fabricated. Re-running is a no-op for published templates. The
route response is contracted by `notificationTemplateRepairSummarySchema` and audited as
`platform.tenants.notification_templates_repaired`.

The alternative — telling operators to re-run full provisioning — was rejected because it repeats external IdP
steps and `eval_account`/site-locale work for a repair that only needs two content writes. Leaving it to
`seed:demo` was rejected because that is the hidden demo-only path the finding names.

### 5. Rollback

No database migration: the new step key is additive JSON in `tenant_provisioning.steps`. Rolling back removes the
step call, repair route and package dependencies; existing content rows (content type and templates) remain
normal tenant content and can be edited/archived through the CMS. The invite `warnings` field is optional, so
older clients continue to parse the response. Rollback does not delete tenant-authored welcome copy.

## Evidence limits

- Lane scope ran unit/typecheck/biome gates only; full `pnpm verify`/build, dual review, DDD review and the live
  browser walk are the coordinator's post-merge gates.
- The signup progress screen does not list the new step (explicit residual, owner coordinator/owner): its
  response contract has a closed step enum and the catalog/client signup step copy is outside this lane. The
  provisioning record and platform console record carry the step; extending the signup progress vocabulary is a
  follow-up copy/contract slice, not a hidden omission.
- The content type schema itself is created when absent; an existing drifted schema is not migrated by this
  step (the demo seed's `schemaDrifted` path remains the drift-sync tool). Welcome template creation still works
  because `channels` is optional.

## Review round 1 fixes (spec + standards)

- **Concurrent ensures no longer duplicate welcome.** `createNotificationTemplatesEnsurer` runs inside a
  transaction-scoped org lock; production wires `createNotificationTemplatesEnsurerForDb`
  (`packages/server/src/routes/tenant-provisioning.ts`) which takes
  `pg_advisory_xact_lock(hashtext(namespace), hashtext(orgId))` and builds the content services on the same
  transaction connection, so retries, workers and the repair route serialize per org without a second pool
  connection. A concurrent content-type create `CONFLICT` is treated as present. Unit test uses a serial
  transaction and two interleaved `Promise.all` ensures; the real-DB integration test runs two ensures
  concurrently and a pool=1 test.
- **Live-only, paged ensurer lookup.** The ensurer lists via `listEntriesPage` (environment `live`, cursor pages)
  instead of `findByType` (cap 200, includes preview clones). A welcome beyond 200 live entries is found; a
  preview clone with the same template key is not a duplicate. The notifications loader also ignores
  `environment: "preview"` rows, so a preview copy cannot shadow live welcome. Tests cover both.
- **Repair/backfill page every tenant.** `TenantListFilter` gains `offset`; the postgres directory adapter applies
  it; `listAllTenants` pages until a short page and is used by both `backfill` and the repair route, so a tenant
  past the default 500-row page is not silently skipped. Tests pin the page walk.
- **Typed warning surfaced in the Team UI.** `inviteTeamUser` client returns the parsed invite response
  (`inviteTeamUserResponseSchema`) instead of `apiFetchVoid`; the action writes `ADMIN_STATE.team.inviteWarnings`
  and `UsersAdminForm` renders an additional Alert beside the success notice. Tests cover the parsed warning,
  the state write and the rendered warning.
- **Platform repair action in the console.** `repairPlatformNotificationTemplates` action/capability
  (`releases:platform_write`), toolbar button, notice and error copy were added; optional label props keep old
  published panels valid, with fallback constants in `@noname/layout-defaults`. Action/component tests cover the
  request and rendered counts.
- **Failed step detail survives.** Both layouts and `notification_templates` now write one failed step carrying
  the report detail (previously the pre-merge detail was replaced by `failRun`'s detail-less re-merge). Test
  asserts the failed step retains its report.
- **Contracts and audit detail.** `notificationTemplateDefaultsReportSchema` replaces `z.unknown()` for the
  repair report; the repair audit metadata carries per-tenant `orgId`, `slug`, `ok`, `stepRecorded`, error and
  report. Tests assert the metadata.
- **Typed missing-template predicate and shared spelling.** `notifications/errors.ts` owns
  `NOTIFICATION_TEMPLATE_NOT_FOUND_ENTITY` and `isMissingNotificationTemplateError`; the notify/templated-email
  loaders and identity service use it. The identity service logs constructor name + message, and uses
  `WELCOME_NOTIFICATION_TEMPLATE_KEY` for the trigger and idempotency prefix. Seeding uses
  `NOTIFICATION_EMAIL_CONTENT_TYPE` for its API paths/name instead of hardcoded strings.
- **Untested branches covered:** duplicate-welcome conflict, archived conflict, content-type race catch,
  operator-route 403, repair paging, client warning UI, platform repair button/notice, and the real DB/content
  integration (site_locale → concurrent ensures → one live welcome → real notifications loader → rerun no-op).
- **Signup closed step enum:** explicit residual with owner coordinator/owner (see Evidence limits); the
  provisioning record carries `notification_templates`, while signup progress remains the six-step contract
  until the catalog/client signup step vocabulary is extended.

## Review round 2 (spec + standards delta)

- **check:surface P1:** the advisory lock moved out of `provisioning/adapters/` (it now lives in the route
  composition helper with the transaction-bound content services). No budget raised; `pnpm check:surface`
  passes (`surface ok (1803 files scanned)`).
- **Pool=1 deadlock P1:** the lock transaction no longer holds a pool connection while content operations borrow
  another. `createNotificationTemplatesEnsurerForDb` constructs `createPostgresDocumentStorage(tx)` and
  `createDocumentsService` on the lock transaction; a DB-gated pool=1 test passes.
- **Loader P2:** `loadPublishedNotificationEmail` now requires `environment === "live"` on both the UUID
  `findById` branch and the `findByType` fallback, and pages the fallback with `limit`/`offset` + live filter.
  Tests cover preview-by-UUID and a welcome beyond the first 200 templates.
- **Outbox cleanup P3:** the real-DB integration test deletes `outbox_events` rows for its unique test orgs
  in `afterAll`; the leftover rows from earlier pre-fix runs were also removed (verified 0 remaining for
  `org-notif-%`).
- **Tenant-safe warning copy P3:** the missing-template warning now says "Ask your platform administrator to
  repair the tenant's notification templates" instead of telling tenant staff to run a platform-only route.
- **Repair scope P3:** `repairTenantCandidates` excludes non-active directory rows (deleted/suspended/
  offboarding) and the platform org; the summary/contract/audit carry `skipped`. Tests pin the filter.
- **Paging comment P3:** `listAllTenants` no longer claims offset paging is deterministic under concurrent
  inserts/deletes; it is stable while the directory is unchanged, and repair/backfill are idempotent and
  rerunnable.
- **Explicit residual (owner coordinator/owner):**
  - a tenant editor creating a live `welcome` row between the ensurer's read and its create is not serialized by
    the platform org lock (a DB unique partial index on live template keys is the follow-up shape; the ensurer
    keeps the conflict explicit rather than overwriting);
  - repair walks active tenants synchronously per request and audits per-tenant results; for a very large estate a
    queued/batched repair with progress reporting is the follow-up (the current operator route is bounded by the
    active tenant count and is idempotent/rerunnable).

## Review round 3 (two P3s)

- **Ordered loader fallback:** `loadPublishedNotificationEmail` now resolves the fallback through
  `listEntriesPage` cursor pages (`created_at DESC, id ASC`, live-only) instead of unordered offset/limit
  `findByType`. The loader dependency type and notification service composition were narrowed to
  `findById`/`listEntriesPage`/`resolve`, and test mocks were updated. The paging test supplies an unordered
  `findByType` that throws if called and asserts the cursor pages are followed.
- **Console notice carries `skipped`:** `PlatformNotice.notificationTemplatesRepaired` and the action now carry
  `skipped`; the en and fr-CA notice templates render it; action/component tests assert `skipped` is stored and
  displayed. Existing labels/seed vocabulary tests updated.
- **Accepted/scheduled residuals (owner coordinator/owner):** the tenant-editor live-welcome race (follow-up
  unique partial index) and the queued/batched large-estate repair remain recorded here and in `L102.md`; they
  are scheduled follow-ups, not silent gaps.
