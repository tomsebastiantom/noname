# Signup provisioning step vocabulary (L102 residual c)

**Status:** implemented in lane L110 (`lane/L110-signup-steps`), pending coordinator review/merge.
**Affected areas:** signup status contract/server/client, signup catalog labels, platform onboarding labels.

## Mechanism being fixed

The provisioning record has carried a `notification_templates` step since L102 (`provisioning/schema.ts:20-21`;
the step runs after `site_locale` and before `invite`), but the signup progress surface had three separate closed
six-step copies: the contract enum (`contracts/src/tenant.ts`), the service projection `STEP_ORDER` /
`stepsOf` (`signup/service.ts`), and the client catalog defaults plus `defaultSteps()` (`catalog/src/core.ts`,
`SignupForm.tsx`). The status endpoint therefore dropped the new step from every signup progress response.
Platform onboarding already stored steps as an open record and appended unknown keys, but had no label/order for the
new step, so it rendered the raw key after `invite`.

Old browser bundles are already deployed and poll the anonymous status endpoint. Their schema closes the step name
to the legacy six, so simply emitting seven would make an old open tab fail validation of the whole status/retry
payload. The fix therefore has to be a negotiated wire vocabulary, not only a widened enum.

## Decisions

### 1. One ordered source, open step name

`SIGNUP_PROVISIONING_STEP_NAMES` (seven) lives once in `@noname/contracts`:
`directory, identity, eval_account, layouts, site_locale, notification_templates, invite`. The contract's step
`name` is an open `z.string().min(1)`; the status enum stays closed (`pending/done/failed/unknown`). The server's
`stepsOf` v2 projection and the client's initial `defaultSteps()` both read this one order.

Alternatives rejected: keeping a closed enum (a later server step breaks the whole status payload); dropping name
validation (empty/garbage names become orderable steps); casting around the closed type (still rejects at runtime).
Precedent: Stripe API guidance for open enums — clients tolerate unknown values rather than failing the response.

### 2. Status URL negotiation: default v1 six, opt-in v2 seven

`GET /api/signup/status` accepts the existing URL with an optional `?steps=`:

| Client | Server | Result |
|---|---|---|
| old client / old open tab (no `steps`) | new | frozen legacy six (its closed schema parses) |
| new client (always sends `steps=v2`) | old (ignores query key) | legacy six (the new open name schema parses) |
| old client | old | legacy six |
| new client | new | seven-step v2 vocabulary |

The legacy six is a frozen private server projection (`LEGACY_STEP_ORDER`), deliberately not derived from the v2
source, so a future v2 step cannot leak into an old client's closed vocabulary. In v2, a provisioning record written
before the new step existed (or backfilled before it) projects `notification_templates` as `pending`; a recorded
`done`/`failed`/`unknown` is reported as recorded. Legacy projection always omits `notification_templates`, even when
the record has a failed one.

Alternatives rejected: always emitting seven (old open tabs fail their schema); a new `/api/signup/status/v2` route
(new surface, duplicate contract, old server answers 404 to new clients); an `Accept` header (more plumbing than an
existing query parameter); client-side tolerance alone (the old client's closed schema fails before rendering).
Precedent: explicit version negotiation on an existing endpoint (API version query/header patterns) plus the repo's
platform onboarding open-record/unknown-key tolerance.

### 3. Catalog labels and client fallback

The signup catalog schema gains `notification_templates` with default copy
"Setting up your notifications"; the step-label object accepts future labels through `.catchall(z.string())`.
`SignupForm` renders `steps[step.name] ?? fields.status`, so a future server name with no label in an older panel
shows the general progress copy rather than a blank row. The new client requests `steps=v2` on every status poll.

Alternatives rejected: raw-key fallback (unreadable); server-supplied labels (copy belongs to the layout catalog);
leaving the catalog schema closed (future labels would need a schema deploy).

### 4. Platform onboarding: optional label and canonical order

`PlatformTenantOnboarding` gains the step label and places `notification_templates` between `site_locale` and
`invite`; unknown future keys still append after the known list. The catalog prop
`stepNotificationTemplatesLabel` is optional so an old published panel remains schema-valid; the component falls
back to `platformOnboardingLabels.stepNotificationTemplatesLabel`, and the layout default supplies the copy for new
panels. The fr-CA pack and its seed parity test carry the translation.

Alternatives rejected: a required prop (breaks panels published before it existed); relying only on unknown-key append
(raw key label after `invite`).

## Rollback

No database migration. Rollback can stop the client sending `steps=v2` (or ignore it server-side) and the endpoint
returns to the legacy six again; the open step name and added labels are backward-compatible, and the optional
platform label falls back when absent. Revert the lane commit(s) to remove the vocabulary/negotiation code.

## Evidence limits

- Lane gates: scoped tests, typecheck of affected packages, biome. Full `pnpm verify`, build, dual review and the
  live signup walk are the coordinator's post-merge gates.
- Old published platform panels without the new label remain valid and show the layout-default copy; re-seeding the
  admin panel is not required for correctness, only to carry the new prop into the stored panel.
