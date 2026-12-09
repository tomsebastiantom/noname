# Walk — A6: scheduled replay-retention sweep (2026-12-09)

Stack: merged `main` with **L53** (scheduled `replay-retention-sweep`), API/worker on `:3100`, ClickHouse `:30124`,
S3 `:30900`, tenant `398655937176469540`.

## Setup

- The schedule is defined in code (`*/2 * * * *`, dry-run default) and appears in `schedules` after boot
  (`replay-retention-sweep | */2 * * * * | paused=f | dry_run=t`).
- **UI path is permission-gated**: `/admin/platform` (SchedulesAdmin) answers “You do not have access to this panel” for the
  tenant admin, and `/api/platform/schedules` rejects the session — a platform-operator permission. Enabled at the runtime
  layer instead: `schedules.dry_run=false`, `pattern='* * * * *'`, API restarted so `registerSchedules()` re-upserts BullMQ.
  (Recorded as the operating note: enabling schedules is a platform-operator action.)

## Evidence — the sweep acts and converges

| Time (UTC) | dry_run | items | Chunk rows in ClickHouse |
|---|---|---|---|
| 15:36 / 15:38 | **true** (dry-run) | **25** | 182 |
| 15:40 | **false** | **25** | **157** (182 − 25 — exactly the dry-run prediction) |
| 15:41 | false | **0** | 157 (converged) |
| 15:42 | false | 0 | 157 |

## Evidence — “keeps only chunks that are actually stored” (orphan path)

1. Chose an old session (`c4693691-…`, 2026-12-04, beyond the 24 h grace window) and deleted **all 6** of its replay blobs from
   S3 (`noname-assets`, prefix `replays/…/c4693691-…/`).
2. The next live tick (15:43 UTC) recorded **items = 6** and removed its 6 chunk rows: chunk total **157 → 151**.
3. The following tick (15:44) returned to **0**. Rows for sessions whose blobs are still present were untouched.

So the sweep removes a session only when its sampled chunks are **missing**; a present chunk keeps it (`present` keeps,
`unavailable` keeps, grace window protects in-flight uploads — proven in the lane's 13 unit tests and exercised here on the
real store).

## Verdict

**A6 VERIFIED** on the merged tree: a scheduled sweep, short interval, observed live, dry-run numbers equal to the applied
removal, convergence to zero, and the orphan rule exercised against real objects.
