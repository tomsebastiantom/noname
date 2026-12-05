# Coordinator — progress

**State:** ready-to-dispatch (no lane in flight)
**Branch / SHA:** `main` @ `1248b6a2` (1 commit ahead of `origin/main`, unpushed)
**Updated:** 2026-12-04T22:35:00-05:00

## Done

- Code-quality audit programme **CLOSED** (187 FIXED / 1 PARTIAL / 2 SKIPPED / 0 OPEN) and every corpus document
  bannered — commit `1248b6a2`, 111 files, docs/scripts only.
- [Agent control plane](../2026-12-04/AGENT-CONTROL-PLANE.md): one coordinator owns the stack, full suite, browser
  and live gate; lanes return `GATE REQUEST`s.
- [Operating contract](../AGENT-OPERATING-CONTRACT.md) and this ledger: disk is the memory; root cause; decisions
  with architecture + OSS precedent; no partial work, no postponing; review + live e2e never skipped.
- [RFC backlog](../2026-12-04/RFC-BACKLOG-VERIFIED.md) (28 code workstreams) and
  [lane plan](../2026-12-04/LANE-PLAN.md) (18 lanes, 6 waves).

## In flight

- Nothing. No lane has been dispatched yet.

## Next

1. Confirm no other writer is staging: `git diff --cached --name-only` must be empty and `git status` must show
   only known non-lane files.
2. Restart the stack **from the dispatch SHA** (the running API :3100 / edge :8787 / client :5173 were started
   before `1248b6a2` and their source SHA is unknown); record the generation in `.dsh/run-state.json`.
3. Create `docs/progress/L1.md`, `L2.md`, `L3.md` from `TEMPLATE.md`, then dispatch Wave 1 with the briefs in
   [LANE-PLAN §10](../2026-12-04/LANE-PLAN.md).

## Decisions

| Date | Decision | Options (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-04 | Coordinator is the lead/integrator, not a separate agent | separate coordinator (Novu-style control plane); no coordinator; lead-as-coordinator | lead-as-coordinator | one queue, one lock table, one authority; no sync hop | promote a separate agent later; the state file and locks are unchanged |
| 2026-12-04 | Audit corpus closed by banner, not deletion | delete; archive; banner + closure index | banner + `AUDITS-CLOSED` | keeps provenance and links; one authoritative "closed" answer | remove banners if the pack is ever reopened (it is frozen at 190 rows) |
| 2026-12-04 | Progress is per-agent files under `docs/progress/` | one shared ledger; `.dsh` only (gitignored); per-agent committed files | per-agent committed files | no write conflicts, survives clones and context loss | move to `.dsh` if the files become noise |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| register guard | `npx vitest run packages/server/src/audit-register.test.ts` | 0 | 5/5 |
| lane map | node lane checker | 0 | 18 lanes / 6 waves / no overlap |
| links | local link checker | 0 | 10 entry docs |
| scripts lint | `npx biome check scripts/build-*.m*` | 0 | 2 files |
| docs site | `node scripts/check-docs-site.mjs` | 1 | 13 pre-existing cited-path errors, none from this work |

## Evidence

- Commit `1248b6a2`: 111 files changed, 1084 insertions, 110 deletions; no `packages/` file staged.
- `.dsh/run-state.json`: 18 lanes `planned`, stack generation 1 (source SHA unknown — restart required).
- `docs/progress/` created with `README.md`, `TEMPLATE.md`, this file.

## Blockers

- None for code. Three owner-only ops remain (production bucket policy, external OAuth IdP, credential rotation);
  they are recorded in the backlog as H1–H4 and do not block any lane.

## Resume here

> Read [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) and [LANE-PLAN](../2026-12-04/LANE-PLAN.md).
> Confirm `git status` has no other writer's staged files, restart the stack from `1248b6a2` (or newer), then
> dispatch L1/L2/L3 from LANE-PLAN §10 and write their files from `docs/progress/TEMPLATE.md`.
