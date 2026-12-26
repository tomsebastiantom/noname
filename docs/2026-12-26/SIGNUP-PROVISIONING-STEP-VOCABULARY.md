# Signup provisioning step vocabulary (L102 residual c)

**Status:** implemented in lane L110 (`lane/L110-signup-steps`), reworked to current-only per owner correction
(pre-prod, no backward compatibility); pending coordinator review/merge.
**Affected areas:** signup status contract/server/client, signup catalog labels, platform onboarding labels.

## Mechanism being fixed

The provisioning record has carried a `notification_templates` step since L102 (`provisioning/schema.ts:20-21`;
the step runs after `site_locale` and before `invite`), but the signup progress surface had three separate closed
copies of the earlier step list: the contract enum (`contracts/src/tenant.ts`), the service projection
`STEP_ORDER`/`stepsOf` (`signup/service.ts`), and the client catalog defaults plus `defaultSteps()`
(`catalog/src/core.ts`, `SignupForm.tsx`). The status endpoint therefore dropped the new step from every signup
progress response. Platform onboarding already stored steps as an open record and appended unknown keys, but had no
label or canonical order for the new step, so it rendered the raw key after `invite`.

## Decisions (pre-prod: one current vocabulary)

### 1. One ordered source, open step name

`SIGNUP_PROVISIONING_STEP_NAMES` (seven) lives once in `@noname/contracts`:
`directory, identity, eval_account, layouts, site_locale, notification_templates, invite`. The server's `stepsOf`
and the client's initial `defaultSteps()` both read this one order. The contract's step `name` is an open
`z.string().min(1)` so a future server step name still parses, while the status enum stays closed
(`pending/done/failed/unknown`).

This is not a compatibility layer: the server always reports the current seven. The open name field is forward
tolerance for future step names, and the client's label fallback (below) handles a future name without a label.
Precedent: the repo's platform provisioning record already uses `z.record` and appends unknown step keys.

Alternatives rejected: keeping a closed enum (a later server step breaks the whole status payload); dropping name
validation (empty/garbage names become orderable steps); adding a second vocabulary or version mode (unnecessary
pre-prod surface).

### 2. Server always projects the current seven

`stepsOf(progress)` has no mode and no second/fallback list: it always maps `SIGNUP_PROVISIONING_STEP_NAMES`,
defaulting a missing record key to `pending` and preserving recorded `done`/`failed`/`unknown`. A record written
before the new step existed (or backfilled before it) therefore shows `notification_templates` as pending until a
run records it; no second wire shape exists.

`signupStatusResultSchema.steps` remains an open-name array and the server's response is always the current seven.
There is no `?steps=` negotiation, no second step projection, and no older-client compatibility tests.

Alternatives rejected: any versioned status query or second step payload (owner correction: pre-prod current-only;
no compatibility).

### 3. Catalog labels and client fallback for future names

The signup catalog schema adds the required `notification_templates` label and `.catchall(z.string())` so a future
step can carry its own label without a catalog schema change. The default copy is
"Setting up your notifications", ordered between `site_locale` and `invite`. `SignupForm` renders
`steps[step.name] ?? fields.status`, so an unknown future name with no label shows the general progress copy
rather than a blank row. The client always uses the current seven-step order for its initial skeleton.

Alternatives rejected: raw-key fallback (unreadable); server-supplied labels (copy belongs to the layout catalog).

### 4. Platform onboarding: required current label and order

`PlatformTenantOnboarding` adds the required `stepNotificationTemplatesLabel` catalog prop (with the layout-default
copy "Setting up notifications") and places `notification_templates` between `site_locale` and `invite`; unknown
future keys still append after the known list. Panels must be reseeded/republished to carry the current required
prop — this lane deliberately keeps no old-panel optional fallback. The fr-CA pack and its seed parity test carry
the translation.

Alternatives rejected: an optional prop with a layout-default fallback for older published panels (owner
correction: no compatibility for older panels; pre-prod reseed/republish is the path).

## Rollback

No database migration. Reverting the lane commit(s) removes the vocabulary/labels/order changes; provisioning
`steps` remains additive JSON and pre-prod panels are reseeded from the current layout seed.

## Evidence limits

- Lane gates: scoped tests, typecheck of affected packages, biome. Full `pnpm verify`, build, dual review and the
  live signup walk are the coordinator's post-merge gates.
- Current platform onboarding panels must be reseeded/republished to carry `stepNotificationTemplatesLabel`
  (required); panels predating the required prop are intentionally invalid under the current catalog schema.
