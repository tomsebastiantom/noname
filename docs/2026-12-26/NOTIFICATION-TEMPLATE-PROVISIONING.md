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
- The signup progress screen does not list the new step: its response contract has a closed step enum and the
  lane does not own the client signup surface. The provisioning record and platform console record carry the step.
- The content type schema itself is created when absent; an existing drifted schema is not migrated by this
  step (the demo seed's `schemaDrifted` path remains the drift-sync tool). Welcome template creation still works
  because `channels` is optional.
