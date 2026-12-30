# ADR — Feature flag serving switch and off value

**Date:** 2026-12-30
**Status:** accepted
**Lane:** L167-flags-serving-switch

## Context

Noname's flag admin exposed a quick "Set default on/off" button only for an active, unscoped boolean flag whose targeting was empty or a single `always` rule. The button wrote `defaultValue`. For a flag with real targeting, no switch existed at all, and "inactive" flags were omitted from evaluation so callers used their own fallback. The result was three overlapping vocabularies in the row (`Active/Inactive` lifecycle, `On/Off` value, `Set default on/off` action), a kill switch that got harder to use as targeting grew, and no guarantee that "off" meant off for everyone.

The owner asked for the LaunchDarkly-style model: one serving switch on every flag, separate from the default value and targeting; archive is the only state that is not evaluated.

## Decision

1. **Status is the serving switch.** Keep the existing three-state `flag_status` enum and reinterpret it as the complete UI state. The predicate mapping lives in `domains/flags/shared/flag-status.ts` (isOn/isArchived/isServing + lifecycle guards):
   - `active` = **On**: evaluate scope → targeting rules → default value.
   - `inactive` = **Off**: serve `offValue` immediately for everyone, before scope and targeting. Rules, default, and scope stay stored and come back unchanged when the flag is turned On again.
   - `archived` = **retired**: excluded from evaluation and from the public flag list; callers get their own fallback. Archiving requires the flag to be Off first; unarchiving returns it Off.
2. **Add `offValue`** (jsonb NOT NULL) as the flag's explicit off variation.
   - `boolean` and `percentage`: fixed `false`; validated and not editable.
   - `multivariate`: arbitrary JSON, set on create to the supplied `offValue` or (when omitted) the flag's `defaultValue`; editable in the flag detail editor.
3. **Evaluation roster is every non-archived flag.** Storage `listActive`/`listActiveByKeys` become `listServing`/`listServingByKeys` (status ≠ archived). `POST /api/flags/evaluate` and `/evaluate-batch` therefore return Off flags with their off value and reason `flag_off`; archived flags are absent. The public flag metadata list also returns all non-archived flags.
4. **Preview** keeps evaluating the stored definition: archived returns `offValue` with `wouldServe: false`; Off returns `offValue` with `wouldServe: true`; scope mismatch still blocks serving when On.
5. **Create no longer synthesises an `always` rule.** An empty targeting array means the default value applies to everyone when On.
6. **Admin UI:** every non-archived row has a serving switch (checked = On). Status labels read On / Off / Archived. The quick-toggle helpers and "Set default on/off" copy are deleted. Targeting/default/scope and Off value live in Edit. The detail actions read Turn on / Turn off / Archive / Unarchive.

## Alternatives considered

- **Keep the quick toggle writing `defaultValue`** (previous L133 behavior). Safe for simple flags but the switch disappears exactly when targeting grows; it cannot be a kill switch and keeps the misleading action label.
- **Flagsmith-style base enabled switch on every flag.** Smaller, but segment overrides can still keep a segment enabled while the base is off, so the switch is not a guarantee of "off for everyone".
- **Add a separate `enabled` boolean beside the existing status.** Allows keeping inactive as "not evaluated", but creates two overlapping state machines and a migration. The three-state enum already expresses On/Off/Retired without dual sources of truth.
- **Off returns `defaultValue`** instead of a dedicated off value. Fails for boolean flags whose default is true, and makes the off value drift when an admin edits the default.
- **Scope check before the off check.** Means an Off flag scoped to another layout would not return its off value. Off short-circuits first; scope applies while On.

## Precedent

- LaunchDarkly: per-environment toggle turns Off by disabling targeting rules and serving the off variation (boolean default `false`); the default rule is separate; archive is cleanup and an archived flag serves the SDK fallback value. See the LaunchDarkly docs for "Turning flags on and off", "The off variation", and "Archiving and restoring flags".
- Flagsmith: per-environment `enabled` boolean separate from value; Archived is a list filter only and the flag is still returned; segment overrides can override state.

## Consequences

- One evaluation semantics change: previously `inactive` flags were omitted from evaluation; now they are evaluated and return `offValue`. Dev data is disposable: ship migration `0038_short_molly_hayes.sql` (`ADD COLUMN off_value jsonb NOT NULL`; no DB default and no data-conversion statement), reset/recreate the dev database and re-seed per the operating contract's no-backfill rule.
- Wire change: `flagDtoSchema` gains `offValue`; evaluation reason `flag_inactive` becomes `flag_off`. No compatibility layer.
- UI: the list row has a switch on every non-archived flag; boolean/percentage Off is always false; multivariate admins must choose an off value (defaults to defaultValue).

## Evidence

- Server: `packages/server/src/domains/flags/serving-switch.test.ts` (8 cases) covers Off returning
  `offValue` for audience members and scope-mismatched layouts while preserving targeting/default,
  Off→On restoring targeting, archived exclusion from the serving roster and preview `wouldServe:false`,
  boolean/percentage off fixed false with `offValue:true` rejected, multivariate off default/update,
  and create with empty targeting, plus aggregate-owned offValue derivation and lifecycle guards.
  `crud-pagination.test.ts` walks the public serving list past page 1 with its own cursor binding.
  Updated suites: `archive-lifecycle.test.ts`,
  `history-integrity.test.ts`, `evaluation-query.test.ts`, `cache-invalidation*.test.ts`,
  `evaluation-cap/publish.test.ts`, `adapters/bounded-reads.test.ts`, HTTP route tests.
- Client: `FeatureFlagsAdmin.test.tsx` covers one switch on targeted/multivariate rows, status-only
  Off/On writes (no defaultValue/targeting), archived rows without a switch, and multivariate off
  value saving; `flags-model.test.ts` covers off/archived summaries and offValue draft building;
  `flags-admin-parity.test.ts` and seeding parity tests pin catalog/schema/label/fr-CA parity.
- Lane gates: typecheck exit 0, lint exit 0 (one pre-existing DocumentHistoryPanel warning),
  check:contracts exit 0, flags suites green. Full suite on the lane: 9,657 pass / 168 skip / 20 fail;
  15 of the failures reproduce on parent `d03910c9` (AR-AA1 review queue, module-state,
  mount-uniqueness) and 5 are the known parallel `http-tracing` flake (they pass on parent when run
  alone). None are in flags or touched files.
- Parent-failing run: on merged-free worktree L62 at parent `d03910c9` (temporarily reserved and
  restored after), the six changed/new test files produced **38 pass / 25 fail** (63 tests).
  Named failures include: all 8 `serving-switch.test.ts` cases (listServing missing; offValue absent;
  boolean/percentage off not fixed; multivariate off not derived; create still synthesizes always);
  `FeatureFlagsAdmin.test.tsx` serving-switch + multivariate off-value + value-summary cases (no
  switch rendered, old labels missing); `flags-model.test.ts` off/archived summary and offValue
  build/draft cases; `flag-display.test.ts` `flag_off` mapping; `crud-pagination.test.ts` public
  serving page-2 walk; `crud-routes.test.ts` public serving-list filter case.
