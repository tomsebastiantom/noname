# fix-misc-residual — replay/workflow helper spec-driven labels

**State:** implemented + scoped gates green; commit is the next action
**Branch / SHA:** `lane/fix-L25`, base `6d945109` (lane tip is the commit this file ships in)
**Wave:** spec-driven-ui residual cleanup
**Owns:** `packages/client/src/admin/components/replay/**`, `packages/client/src/admin/components/workflows/**`,
`packages/client/src/core/workflows/{json-schema,model}.ts`, replay/workflow catalog schema + layout labels
**Updated:** 2026-12-14T17:45:00-05:00

## Done

- ReplayPlayer has no default-label bundle: its labels are required flat props (`player*Label`,
  `player*Template`) passed by SessionReplayAdmin from the schema/seed; inline detail templates moved to
  `playerEmptyDetailTemplate`, `playerMissingDetailTemplate`, `playerPartialCountTemplate`,
  `playerEventCountTemplate`. SessionReplayAdmin derives its label type from
  `AdminComponentProps<"SessionReplayAdmin">`; byte units moved to `byteUnit*Label` seed labels.
- Workflow run/history sentence builders (`runs.ts`), send-preview messages (`preview.ts`) and schema hints
  (`core/workflows/json-schema.ts` `describeSchema`) no longer carry English defaults. All copy lives in
  `workflowsAdminLabelsSchema` + `workflowsAdminLabels` defaults and is threaded from the panel's flat
  props (`RunHistory`, `TemplatePreview`, `ParamEditor`). Call sites + tests updated.
- `core/workflows/model.ts` audited: no user-visible sentence copy; `"new-flow"`, `"end"`, `"member"` etc.
  are data/identifier defaults and were left unchanged.

## In flight

- Nothing.

## Next

1. Commit the lane work with `fix(client): replay/workflow helper spec-driven labels`.
2. Coordinator reviews/merges; no push from the lane.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-14 | Keep helper functions returning rendered strings but inject layout-owned label templates | (a) return structured codes rendered in TSX; (b) move templates to layout labels and thread them | (b) | Matches existing flat-prop/defaults pattern, keeps behavior and tests intact, no new copy surface | Revert commit |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | |
| Targeted vitest | replay/workflows/core workflows/catalog/layout + no-hardcoded-copy + catalogue tests | 0 | 20 files / 135 tests |
| Biome | `pnpm exec biome check <15 changed files>` | 0 | 15 files |
| Diff whitespace | `git diff --check` | 0 | |

## Evidence

- No live walk run in the lane; coordinator owns merge + live verification.
- Remaining non-copy literals: HTTP codes `403`/`404`, em-dash/dot separators, technical duration units
  (`d`, `h`, `m`, `s`) and identifier defaults listed above; all are data/punctuation, not prose copy.

## Blockers

- none

## Resume here

> Branch from `6d945109`. The change is complete on `lane/fix-L25`; run the gates above, then commit
> with `fix(client): replay/workflow helper spec-driven labels` and hand the SHA to the coordinator.
