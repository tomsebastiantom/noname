> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Handoff brief — Noname verification & infra fixes — 2026-11-27

> Paste this whole file as the task for a fresh agent. It is self-contained: it states the ground truth
> measured today, the changes already made, what is approved to change, the exact commands, and how the work is
> verified. **Do not re-derive what is measured here; do re-verify anything you touch.**

---

## 0. Environment (measured 2026-11-27, do not guess)

| Thing | Truth |
|---|---|
| Repo | `C:\Workspace\noname` (pnpm workspace, Node **v24.19.0**, pnpm 11.12.0) |
| Machine | **4 physical / 8 logical cores, 15.7 GB** — parallel full-tree runs are strictly slower than serial |
| Infra | **already running in Rancher/k3s**, namespace `noname`, 10 pods Running 19 d. Do not start compose |
| Postgres | NodePort **30432** (`DATABASE_URL` in `.env`), 63 tables, 15 MB |
| Dragonfly | NodePort **30379**; **no PVC, no snapshot flags** — queue state is memory-only |
| ClickHouse / Vault / S3 / Nango / Jaeger / Keto | NodePorts 30123 / 30200 / 30900 / 30003 / 30686 / 30466-32470 |
| ZITADEL | **ClusterIP only** (`10.43.194.162:8080`), forwarded to `localhost:8080` **by Rancher Desktop itself** |
| App ports | API **:3100** (never 3000 — Windows reserves 2964–3063), edge **:8787**, client **:5173** |
| Storefront | `http://yogastore.localhost:5173` (hosts entry required) |
| Demo admin | `admin@zitadel.localhost` / the demo password in `.dsh/skills/noname-dev/SKILL.md` (not the README) |

Times measured today: API ready ~**24–30 s**, client ~**16 s**, edge ~**29 s**; `pnpm dev:stack` staggered total
**44 s** (parallel 64 s). API boot is bootstrap work, not a hang. `[edge-assertion] JWKS unreachable at boot` is a
fire-and-forget warm-up — harmless when the edge worker is not up yet.

---

## 1. Read first (in this order)

1. `.dsh/skills/noname-dev/SKILL.md` — start/restart/verify, `pnpm dev:stack`, restart matrix, readiness semantics.
2. `.dsh/skills/noname-test/SKILL.md` — verification ladder L0–L4, browser paths, the wait-then-read rule.
3. `docs/2026-11-27/VERIFICATION-PIPELINE-PLAN.md` — §12 restart matrix, §13 fix list, §14 script-vs-skill-vs-plugin.
4. `docs/2026-11-27/DATA-LAYER-POSTGRES-REDIS.md` — §1b live receipts (P2/P8/P9, R1–R9).
5. `docs/2026-11-27/REMEDIATION-ACTION-PLAN.md` — the 52-finding bundles. **Out of scope for this brief** except where listed in §3.

## 2. Already done today — verify, do not redo

- `scripts/dev.mjs` (+ `pnpm dev:stack`): frees 3100/8787/5173 **by port**, starts API first, waits for real
  readiness (health for api/edge, **the `compiled successfully` line** for the client), one ready line.
  Flags: `--parallel`, `--only api|edge|client`, `--no-kill`, `--timeout <s>`.
- `scripts/ensure-sdk.mjs`: skips the 3.2 s `@noname/browser-sdk` build when `dist` is newer than `src`.
- `packages/client/rspack.config.mjs`: `devtool: eval-cheap-module-source-map` in dev (compile 12–13 s → 8.9 s).
  **Do not add rspack's persistent cache back** — measured +4.5 s restore vs −1.9 s compile.
- `packages/server/tsconfig.test.json` + `typecheck:test` script: exposes **189 type errors in 211 test files**.
  This is a baseline to ratchet, not a task to finish.
- Ports corrected 3000 → 3100 in `scripts/smoke-browser.mjs` and the `noname-dev` skill.

## 3. Approved work (disjoint scopes — one agent per lane, no shared files)

### Lane A — Postgres guard rails (`packages/server/drizzle/` + one migration)
Closes DATA-LAYER **P2**, **P8**, **P9**.
1. New migration: `statement_timeout=30s`, `lock_timeout=5s`, `idle_in_transaction_session_timeout=60s`,
   `log_min_duration_statement=500ms`, `track_io_timing=on` (as `ALTER SYSTEM` + `pg_reload_conf()` in a doc note,
   not inside the migration transaction where they cannot apply).
2. `CREATE INDEX CONCURRENTLY schedule_runs_started_idx ON schedule_runs (started_at DESC);` — **must run outside
   the Drizzle migration transaction** (separate `psql`/script step). Recent-runs query currently: Seq Scan + Sort,
   3.0 ms on 5,614 rows.
3. `ALTER TABLE comms_deliveries SET (autovacuum_vacuum_scale_factor=0.02, autovacuum_analyze_scale_factor=0.02);`
   (36 dead / 10 live, `last_autovacuum = never`).
Gate: `EXPLAIN` shows Index Scan; `SHOW statement_timeout` = 30s; a deliberate `pg_sleep(60)` is cancelled and logged.

### Lane B — Dragonfly durability (`deploy/base/infra/dragonfly.yaml` + `docker-compose.yml`)
Closes DATA-LAYER **R1**, **R2**, **R3**, **R4**.
1. PVC mounted at `/data`, args `--dir=/data`, explicit `--maxmemory` (do **not** inherit 80 % of the 1 Gi limit),
   `resources.requests.cpu: "1"`, `--proactor_threads=2`.
2. Readiness probe: replace `redis-cli -h localhost ping` with a TCP check (`nc -z` or a long-lived client),
   `periodSeconds: 20`. Today: 81,360 connections / 123,410 PINGs in 10.8 days, and the slow log contains **only**
   `PING` at 11–14 ms.
3. Do **not** enable `cache_mode` on the queue instance — it would evict BullMQ jobs. Split cache/queue if you must.
Gate: **`kubectl get pvc -n noname` shows a bound claim mounted at `/data`**, then delete the pod and confirm (a) a
queued test job survives and (b) `DBSIZE` before/after the restart is equal. **Do not use a non-empty
`last_saved_file` as the proof**: measured 2026-11-27, the restarted pod reported `last_saved_file:
/data/dump-summary.dfs` with no PVC at all, because Dragonfly writes that file into its ephemeral container dir —
the check would pass while the state is still disposable. During that same restart the instance went from **152 keys
to 88** (−64) and the API logged a minute of `ECONNREFUSED 127.0.0.1:30379`: the loss this lane prevents has already
happened once for real.

### Lane C — Verification gate (`scripts/verify-ui.mjs` or a new `e2e/` package)
Closes VERIFICATION-PIPELINE **F4** (nothing gates a merge today; a skipped browser check is not a pass).
Five headless paths with assertions and a trace on failure, using the installed Chrome (`channel: "chrome"`,
`playwright-core` is already a dependency — do not download browsers):
`/` renders → `/login` with demo creds → `/admin` (redirects to `/admin/settings/auth`) → `/admin/orders` renders →
`/?edit=true` editor loads. Exit non-zero on failure; **fail, never skip**, when the stack is up but the driver cannot run.
Gate: a deliberately broken storefront fails the run with a trace, and a healthy run prints five PASS lines.

### Lane D — Verifier (read-only, one at a time)
Owns **all** full-tree commands. Runs `pnpm dev:stack`, then L3/L4, then reports. Never edits source.
Sequence: start stack → health curls → tenant resolve → lane gates → stop stack.

## 4. Out of scope (do not start)

- The 52-finding remediation bundles (aggregate/application-layer refactor, boundary pass, gates). Plan only.
- RLS, `PgBouncer`, keyset pagination, `count(*)` totals, GIN/trigram indexes (**trigger: `documents` > 10k rows**),
  uuidv7, Streams for fan-out, partitioning (**trigger: 100 GB**).
- Fixing the 189 test-typecheck errors — record the number, ratchet later.
- Rewriting the client off rspack (possible — federation is runtime-only — but a day+ of config work).

## 5. Rules that prevent the failures we hit today

1. **One owner for full-tree commands.** `pnpm verify`, `pnpm -r typecheck`, bare `vitest run`: one at a time.
   Fixers run L0→L2 scoped only (`biome check --changed`, `--filter <pkg> typecheck`, `vitest run --changed`).
2. **Restart only what changed** (matrix in `noname-dev`). HMR already covers server/client/worker source.
   `.env` → API only. `rspack.config` → client. `.dev.vars` → edge. Plugin → DSH restart.
3. **Wait, then read.** After a click/navigate one read can return the previous page — `wait` for a selector or
   re-read before asserting. A single fast read is not evidence.
4. **"Page failed to load" is ambiguous** — a pending load and a `400` body look identical. `curl` first.
5. **Screenshot needs `restore: true`** on `browser_page` (otherwise the result carries `restored: undefined` and DSH
   rejects it as non-lossless JSON); the capture is a window crop, so the window must not be minimised.
6. **Never write files with PowerShell's `UTF8` encoding** — it adds a BOM and breaks JSON consumers (this bit us on
   `packages/client/package.json`). Use an editor tool, or `[System.Text.UTF8Encoding]::new($false)`.
6b. **`--only client` is a compile check, not a UI.** With the edge worker down, the first `/api` call from the loaded page makes the rspack dev server exit (measured twice: exit 1 and 0xFFFFFFFF). Run `pnpm dev:stack`, or `--only api,edge`, when you need a page that works. An `on: { error }` proxy handler was tried and did not prevent the exit.\n7. **Do not invent numbers.** If it was not measured, say "not measured" and measure it.

## 6. Definition of done

A lane is done when: the change is in the tree, its gate passes **on the live stack**, the gate command is recorded in
the report, and `git status` shows only files inside that lane's scope. If a gate cannot pass, the lane reports the
exact command, the exact error, and what it would need — it does not mark itself done.

## 7. Report format (paste back verbatim)

```
Lane: A | B | C | D
Changed: <files, one per line>
Gate:    <command> → <result>
Measured: <before ×, after ×>
Not done / blocked: <exact reason or "none">
Risk:    <what could break, and the rollback>
```

---

*Written 2026-11-27 from the session that produced `scripts/dev.mjs`, the verification plan, and the data-layer review.
Every number above is a measurement from that session; no value here is an estimate unless labelled.*
