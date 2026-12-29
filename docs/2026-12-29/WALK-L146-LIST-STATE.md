# Walk — L146 / UX-GEN-07 shared admin list state machine

**Row:** `UX-GEN-07` (L146).
**Walk:** `W-20261229-010` / `WS-20261229-010` — **PASSED**.
**Head / stack:** `cfe24ab0` · generation 25 · fresh reset actually run
(`bun run env reset --yes`) at the primary checkout before this walk.
**Browser:** Playwright headless Chrome fallback (DSH sidebar browser tools were not exposed in
this session).
**Evidence outputs:** `l146-list-walk-final.out`, `l146-extra-pages.out` (in the run scratch
directory), screenshots under `docs/2026-12-29/walk-evidence/l146-*.png`.

## Environment note

L146 was verified and merged as part of `origin/main`; the full gate below was run at
`396602f3` (the L146 merged head) before the later URL-state work and docs commits landed. The
walk itself ran on the current main head `cfe24ab0`; `cfe24ab0` differs from the reset line only
in documentation. The navigation seed was freshly reset, the stack restarted healthy at
`cfe24ab0` (generation 25), and the walk was re-run after that reset.

## What was exercised live

| Area | Observed result |
|---|---|
| **Content loading** | Delayed `GET /api/admin/content/entries` held the first read; the list showed the shared labelled skeleton (`role="status"`, `aria-label="Loading content…"`, 6 pulse rows), then settled to 9 rows. |
| **Content empty next action** | Forced empty cursor page (Playwright route intercept): the shared empty card read “No entries yet.” and rendered the page-supplied **New entry** action. |
| **Content no-match + Clear** | Real search for `zzz-no-such-content-146`: URL became `/admin/content?q=zzz-no-such-content-146`; the shared no-match message read “No entries match these filters.” with **Clear filters**. Clicking Clear removed `q`, restored `/admin/content`, and 9 rows returned. |
| **Content inline error + Retry** | Forced 503 on the list read: shared error read “HTTP 503” with **Retry**, while the search toolbar remained visible. After re-enabling the real read, clicking Retry restored 9 rows and removed the error. |
| **Content pagination** | Shared footer rendered **Previous** and **Next** cursor buttons after the 9 rows. |
| **Forms** | Delayed `GET /api/forms`: shared labelled skeleton (`Loading forms…`, 3 pulse rows), then the Forms page with its create form and 1 existing form. |
| **Workflows runs** | Opened Run history, delayed `GET /api/workflows/runs`: shared labelled skeleton (`Loading runs…`, 3 pulse rows), then the run-history surface. |
| **Agents** | `/admin/settings/agents` loaded without errors; empty registry and task states showed the shared “No agents yet — register one above.” / “No agent tasks yet.” messages after settling. |
| **Integrations** | `/admin/settings/integrations` loaded; delivery and contacts cards showed “No deliveries yet.” / “No people yet.” after settling. |
| **Replay** | `/admin/settings/replay` loaded its sessions with the shared shell; no page errors. |
| **Platform tenants** | `/admin/platform` loaded 14 tenant rows with no error/loading state left over. |
| **Schedules** | Tenant direct URL is not available for this account (honest unavailable path); the shared shell is covered by its scoped tests. |

Only the injected 503 produced a console-resource error; no other page errors were reported.
The forced failure and forced empty response used Playwright route interception for the walk;
the normal states and no-match path used the real seeded stack. Unit tests cover the other
representable state transitions, including the shared shell itself.

## Full gate at the L146 merged head

- `bun run verify` at `396602f3`: **9,584 pass / 159 skip / 0 fail**, lint and format clean,
  all typechecks exit 0. Log: `verify-l146-merged-main.log`.
- `bun run build` at `396602f3`: all package builds exit 0. Log:
  `build-l146-merged-main.log`.
- Later commits to main (`e1ff74df` URL state, `8b0c6455` URL-state ledger, `cfe24ab0` flags
  ledger) contain no L146 code changes; the live walk above was run again at `cfe24ab0`.

## Residuals

- **Orders** is deliberately excluded until L156; UX-GEN-07 must not be claimed for Orders.
- Specialized sub-grids remain outside this core sweep and are named in
  [L146.md](../progress/L146.md): Forms submissions uses the shared state shell but keeps its
  select-all/expand table; Platform tenants uses the shared state shell but keeps its inline
  domain/locale expansion grid; the platform admin routes/panels manager, Audiences, and Access
  scope sections keep their bespoke interactive tables/lists.
- Full verify above predates the later L147/docs commits; each later lane carries its own gate.
