# lead-wrangler-appdata — Wrangler AppData EPERM

**State:** fix merged to main and verified by two clean stack restarts; stack running
**Branch / SHA:** main @ 3a375f28 (base 962cd625)
**Wave:** owner-directed infra follow-up
**Owns:** `scripts/dev.mjs`, `scripts/dev-control.mjs`, `scripts/dev-control.test.mjs`, `scripts/README.md`
**Updated:** 2026-12-29T21:05-05:00

## Root cause (evidence)

- Wrangler 4.125.0 resolves its global config dir via `xdgAppPaths(".wrangler").config()`; on Windows with
  `XDG_CONFIG_HOME` unset that is `%APPDATA%\xdg.config\.wrangler` (`wrangler-dist/cli.js:824-828,855-869`).
- It writes two things there: the dev registry file `registry\<worker>` in `DevRegistry.register`
  (`miniflare/dist/src/index.js:109641-109669`, plain `writeFileSync`) and a log file
  `logs\wrangler-<timestamp>.log` (`wrangler-dist/cli.js:61435-61468`, `appendFile`).
- The supervised stack's Wrangler hit `EPERM` (errno -4048, syscall open) on both: the 01:50:54 restart failed
  writing `registry\noname-edge`, and the 01:51:29 successful start still logged
  `Failed to write to log file Error: EPERM ... logs\wrangler-2026-12-30_01-51-29_418.log`.
- Ruled out: ACLs (`icacls` shows `Tom Sebastian:(I)(OI)(CI)(F)` on `.wrangler`, `registry` and `logs`);
  Defender Controlled Folder Access (`EnableControlledFolderAccess=0`); ASR rules (none); direct writes from
  PowerShell, Node, Bun, nested Bun→Node and Bun→Bun all succeed; standalone `node wrangler.js dev --help`
  created a fresh AppData log successfully.
- Therefore the failure is specific to the Wrangler process launched by the detached stack supervisor writing
  into the AppData global-config location (a transient lock/denial around stack start/stop), not a broken ACL.
  The stale `noname-edge.bak-20261227` in that registry dir and the earlier lane notes confirm this has been
  recurring. The repeatable fix is to stop using the AppData location for the dev stack entirely.

## Done

- `wranglerConfigEnv(runDir, env)` in `scripts/dev-control.mjs` returns `WRANGLER_REGISTRY_PATH` and
  `WRANGLER_LOG_PATH` under `<runDir>/wrangler/{registry,logs}` unless explicitly overridden.
- `scripts/dev.mjs` `SERVICES.edge.env` now uses that helper; every stack start (foreground, detached start,
  ensure, restart) keeps Wrangler's registry and logs in the repo `.dsh/run/wrangler/...` path. Shell/env
  overrides still win.
- Unit test in `scripts/dev-control.test.mjs` covers defaults, explicit overrides and blank overrides.
- `scripts/README.md` documents the paths and override variables.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Script tests | `bun run test:scripts` | 0 | 198 pass / 0 fail, 6 files, 8.67s |
| Focused tests | `bun --no-env-file test --timeout=30000 scripts/dev-control.test.mjs scripts/dev-cli.test.mjs` | 0 | 24 pass / 0 fail, 9.04s |
| Lint | `bun run lint` | 0 | 3160 files, 1 pre-existing warning (DocumentHistoryPanel) |
| Format | `bun run format:check` | 0 | all 3230 files formatted |
| Stack restart #1 | `bun run env restart --json --owner lead --run 2026-12-26-admin-ux-rollout` (no Wrangler env vars in shell) | 0 | generation 44, sha 3a375f28, api/edge/client healthy; `EPERM_lines=0` in dev-stack.log; `WRANGLER_REGISTRY_PATH=[]`, `WRANGLER_LOG_PATH=[]` |
| Stack restart #2 | same command immediately after | 0 | generation 45, sha 3a375f28, all healthy; `EPERM_lines=0` |

## Evidence

- `dev-stack.log` after both restarts: 0 `EPERM` matches (before the fix, the gen-43 start logged one on a fresh
  timestamped log file and the failed restart failed writing `registry\noname-edge`).
- `.dsh/run/wrangler/registry/noname-edge` (146 bytes) and `.dsh/run/wrangler/logs/wrangler-*.log` now receive the
  Wrangler files; the AppData `registry` contains only the pre-existing `.bak-20261227` (untouched).

## Next

1. No code work remaining. Stack restarts verified twice; leases remain with lead for the running stack.

## Resume here

> Done at `3a375f28`. For future restarts use `bun run env restart --json --owner lead --run 2026-12-26-admin-ux-rollout`
> with no manual Wrangler env; `scripts/dev.mjs` sets the repo-local paths.
