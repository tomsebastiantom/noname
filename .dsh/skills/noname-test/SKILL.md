---
name: noname-test
description: >-
  Verify the running Noname stack end to end. Default path: drive DSH's own sidebar browser with the
  browser_tabs / browser_control / browser_page tools (no second Chromium, nothing to install).
  Fallback: Playwright MCP or playwright-core when the built-in browser is unavailable or a real
  screenshot/trace is required. Covers health, storefront, login, admin, orders and the visual editor.
whenToUse: >-
  After noname-dev has started the stack (or after a manual start). Use this to prove a change works
  in a real browser, to reproduce a UI bug, or to run the acceptance paths before handing work over.
  Assumes the stack is already running; this skill never restarts it.
---

# Noname Test Skill — verify in a real browser

> **Coordinated multi-agent runs:** this is a final-gate activity of the **environment lease holder**, not a lane check. Check `bun run env status --json`; if another owner holds the environment lease, do not drive the browser or treat shared-stack live output as evidence. Only the lease holder runs final acceptance walks, after other writers have stopped and the stack is stable from the merged revision. Lanes do not run their own browser/dev stack. The configured API port is `.env PORT` (currently 3300; legacy 3100 notes are stale).

Verifies the stack **without restarting it**. Two paths, in this order of preference.

**Live-walk queue:** request a walk with `bun run env walk request --row ... --what ... --surface ... --needs ...`
(any lead/worker); only the environment lease holder `walk claim`s it (from a healthy stack at merged `main` SHA)
and `walk complete`s it with the evidence path. Combined walks claim/complete comma-separated IDs under one walk
session; the shared document is `docs/progress/LIVE-WALKS.md`.

## Prerequisites

- The environment lease holder has run the stack (`bun run env start` / `ensure` with explicit `--owner`/`--run`, or `NONAME_OWNER`/`NONAME_RUN_ID` set): API at configured `.env PORT` (currently **3300**; old `:3100` notes are stale), edge **:8787**, client **:5173**. Record the stack generation and SHA from `bun run env status --json`.
- `hosts` has `127.0.0.1 yogastore.localhost`.
- Demo admin (from `noname-dev`): **`admin@zitadel.localhost` / `NonameAdmin1!`**.
- The DSH window must **not be minimised** — a minimised Electron window suspends the webview, so page reads fail and `screenshot` answers `error=minimized`. Restore it first.

## Path A — DSH's own sidebar browser (default)

Tools: `browser_tabs` → `browser_control` → `browser_page`. They drive the right-hand Browser panel; there is no second Chromium and no MCP session to keep open.

```
browser_tabs                                  # get a tab id; platform=desktop page_control=yes means full control
browser_control open  http://yogastore.localhost:5173
browser_page text     tab_id=<id>             # rendered text
browser_page elements tab_id=<id>             # form fields (type/name/autocomplete) + a usable selector
browser_page fill     tab_id=<id> fields=[{selector:"#email",value:"admin@zitadel.localhost"},{selector:"#password",value:"NonameAdmin1!"}] submit=true
browser_page click     tab_id=<id> text="Orders"
browser_control navigate tab_id=<id> url=http://yogastore.localhost:5173/admin/orders
```

**Rules learned from real runs (2026-11-27):**

1. **Wait, then read.** After a click or navigate, the SPA may still be routing; one immediate `text` can return the *previous* page (a click on "Orders" reported `/admin/orders` while the body was still "Layout templates"). Re-read the same tab, or `browser_page wait` for a selector, before asserting. A single fast read is not evidence.
2. **`screenshot` needs `restore: true`.** With it, the capture works (window screenshot + attachment, e.g. `browser-shots/…-tab11.png`). Without it the plugin returns a result containing `restored: undefined` (`index.js:823`), which DSH rejects as *"invalid output: value is not lossless JSON"* — the capture itself is fine, the serialization is not. Always pass `restore: true`; if you want a page-only image instead, use `image`/`images`.
3. **"Page failed to load" is ambiguous.** A page that is still loading and a page whose body is `Error: HTTP 400` both report 页面没有加载成功. Cross-check with `curl` before blaming the transport.
4. **Tabs belong to sessions.** `browser_tabs` lists other sessions' tabs as `[other-session]`; only `[active,on-screen]` tabs in your session render reliably.
5. **Login state persists in the tab** — do the whole flow in one tab so the session cookie survives.

## Path B — Playwright MCP / playwright-core (fallback)

Use it when: the profile is Web rather than Desktop (no built-in panel), the run must be headless in CI, you need screenshots/traces as artefacts, or you need isolated contexts.

With the MCP server registered (`@playwright/mcp` is already a root devDependency):

```powershell
bunx playwright-mcp --browser chrome --headless --port 8931
```

The client must call `initialize`, `notifications/initialized`, then `tools/call` for `browser_navigate`, `browser_wait_for`, `browser_snapshot`, `browser_fill_form`, `browser_click`, `browser_console_messages`. Keep the SSE session open for the whole flow so login state survives; keep the returned `.playwright-mcp/page-*.yml` and `console-*.log` as evidence.

Without an MCP session, drive `playwright-core` directly (no browser download — it uses installed Chrome):

```js
const { chromium } = require("playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
page.on("console", (m) => { if (m.type() === "error") console.log("console:", m.text()); });
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.goto("http://yogastore.localhost:5173/", { waitUntil: "domcontentloaded", timeout: 90_000 });
await page.screenshot({ path: ".playwright-mcp/storefront.png" });
```

## Step 1 — health before blaming the UI

```powershell
curl.exe -sf http://127.0.0.1:3100/health                    # API
curl.exe -sf http://127.0.0.1:8787/health                    # edge
curl.exe -s -H "Host: yogastore.localhost:5173" `
  http://127.0.0.1:5173/api/tenants/resolve/yogastore        # client proxy -> edge -> API
```

Expect `200` and `{"data":{"orgId":"…","slug":"yogastore"}}`. Compose ports for the infra are ZITADEL `:8080`, Nango `:3003`, ClickHouse `:8123`; on the k3s/Rancher profile they are NodePorts (`ZITADEL_ISSUER`, `CLICKHOUSE_URL` in `.env`), so read the env instead of assuming.

If `/api/tenants/resolve/...` returns a non-2xx while `/health` is 200, the problem is the edge→API hop or seeds — not the browser. If the storefront shows the literal text `Error: HTTP 400`, the API was probably still booting (~2 min for 25 domains): re-check health, then reload.

## Step 2 — acceptance paths

Start the stack with `bun run env start` or `bun run env ensure` (explicit `--owner`/`--run` or env identity; see `noname-dev`): it frees the ports by port, waits
for real readiness, and returns with the stack running. A TCP-open port is not readiness — the client binds `:5173`
before its first bundle exists. `bun run env status --json` gives generation, SHA and readiness.

Fresh reset+seed is not part of every walk: use `bun run env reset --yes` only for schema/seed/from-scratch claims,
wave closure or an owner request (supply `--owner <agent-id> --run <run-id>` or set `NONAME_OWNER`/`NONAME_RUN_ID`);
otherwise record `freshReset: false` with the generation/SHA. `--dry-run` is read-only; the reset allowlists the
dev database name (`app`).

**Verify cheaply, in this order — do not run the full suite to check one change:**

| Level | Command | Cost |
|---|---|---|
| L0 lint the change | `bun lint --no-script --changed` | ~3 s |
| L1 types, one package | `bun --filter @noname/server typecheck` | 3–30 s |
| L2 tests that touch it | `bun --no-env-file test --changed --parallel` | 10–60 s |
| L3 area + data | `bun --no-env-file test --shard=1/2 --parallel` + the health/tenant curls above | 2–5 min |
| L4 this skill's browser paths | Path A or B, one tab, serialised | 3–6 min |

Only one process should run a full-tree command (`bun run verify`, `bun run typecheck`, a bare `bun --no-env-file test`) at a
time — on a 4-core machine four of them are strictly slower than running them one after another.

Run the paths **in one tab, waiting for content between steps**.

| # | Path | Assert |
|---|---|---|
| 1 | `/` | hero renders ("Welcome to Noname"), CTA present. In the demo layout the CTA is **"Get started"** (not "Get started free"); clicking it currently produces no visible change — note it, do not treat it as a gate |
| 2 | `/login` | `#email`, `#password`, submit button; fill + submit with the demo admin |
| 3 | after login | header switches to **"Signed in" / "Sign out"**, `/` renders with "Edit page" |
| 4 | `/admin` | redirects to `/admin/settings/auth`; full nav: Overview, Pages, Content, Forms, Layouts, Orders, Settings, Observability, Account |
| 5 | `/admin/orders` | "Browse paid commerce orders and inspect their immutable evidence links" (empty state is fine) |
| 6 | `/?edit=true` | visual editor loads (canvas + layers + props panel) |
| 7 | preview bar | mint the token server-side, open `/api/preview/enter?token=…` while signed in, assert **"unpublished changes"**, click **Exit preview**, assert it is gone; negative case: no cookie → no bar |
| 8 | commerce checkout | server-derived pricing; `awaiting_payment` → provider callback → `paid`; replay the callback and confirm no duplicate transition; reload and confirm persisted machine state |

## Step 3 — regression checks

- No `console` errors or `pageerror` in the tab (Path A: read them via Path B, or `browser_page eval` for a quick probe).
- Login form submits and the header reflects the session.
- Every assertion reads the page **after** routing settles (rule 1).
- Anything you could not verify is reported as unverified — never inferred from a DOM guess.

## Step 4 — report

```
Health:      API 200 · edge 200 · tenant-resolve 200 (orgId …)
Path A/B:    DSH sidebar (tab11) · Playwright MCP · playwright-core
Flows:       1 storefront PASS · 2 login PASS · 4 admin PASS · 5 orders PASS · 6 editor …
Evidence:    text excerpts + tab id · screenshots/traces when Path B was used
Not verified: …
```
