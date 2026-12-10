# Run-state snapshots

`run-state.json` is the coordinator's **live control panel** and it is deliberately **not tracked** (it changes every
round, holds per-machine leases/locks, and two machines would conflict on it). It lives at:

```
.dsh/run-state.json          # live state — ignored by git, safe to delete/reset
```

This folder keeps **point-in-time snapshots** so the history of a run is reviewable and a future coordinator can see
how the previous run ended without depending on a machine-local file.

## When to take one

At a **milestone or closure**, per the `backlog-coordinator` skill (§9 "Truth-up", completion checklist):

```powershell
Copy-Item .dsh\run-state.json docs\progress\run-state-snapshots\<YYYY-MM-DD>-<label>.json
```

Use labels like `close`, `wave-2`, `handoff`, and `stale-before-reset` when a new run refuses to reuse an old file. Do **not** commit the live file itself and do not edit a snapshot.

## What a snapshot contains

Shape (see `2026-12-09-close.json`): `updatedAt`, `updatedBy`, `base` revision, `rules`, `stack` ports/generation,
`locks`, `queue`, `lanes` (id → branch/worktree/revision), `coordinator` (round, lease), `suspended`, `walks`,
`browser` lease.

## Rules

- A snapshot is **evidence, not input**: a coordinator resumes from the live `.dsh/run-state.json`, never by copying a
  snapshot over it (that would resurrect stale leases). If a snapshot must seed a fresh run, copy it, then bump the
  coordinator lease generation and clear `locks`.
- Never put secrets in `rules`/`stack` before snapshotting — it is committed like any other doc.
- The outcome history itself lives in `docs/progress/` (`coordinator.md`, `WALKS.md`, lane ledgers) and the closure
  doc — a snapshot is the control panel, not the story.
